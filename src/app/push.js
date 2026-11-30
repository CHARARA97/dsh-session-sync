/**
 * 推送（本机 → main）。
 *
 * 顺序（每一步都有理由）：
 *  1. 准备仓库 / 远端（无远端时用 gh 建或复用**私有**仓库，并确认私有）
 *  2. 只把**范围内**的改动提交成本机快照
 *  3. fetch 远端；远端还没有分支就是"首次上传"
 *  4. 否则走交付提交：**交付树从远端树出发**叠加本端能交付的单元
 *  5. 交付不了的登记待裁决，不阻塞其余单元（部分交付）
 *  6. 可选：逐个工作区推送到各自的 ws/<id> 分支
 *
 * 全程不修改本机工作树 / 本机 HEAD / 真实 index。
 */
import path from 'node:path';
import { clip, ts } from '../shared/format.js';
import { ok } from '../ports/git-port.js';
import { logTransfer } from './log-transfer.js';
import { resolveMainPaths, describeScope, workspaceTargets } from './scope.js';
import { decisionMap, pathIsMuted } from './prefs.js';
import { collectAttachments } from './attachments.js';

/**
 * @param {{git:object, fs:object, stores:object, host:object, home:string,
 *          deliverer:object, repoSetup:object, workspaceSync:object,
 *          recordHeldUnits:Function}} deps
 */
export function createPush({ git, fs, stores, host, home, zstd, deliverer, repoSetup, workspaceSync, recordHeldUnits }) {
  async function push(run, opts, cfg) {
    const progress = run.progress;
    const result = {
      direction: 'push',
      scope: opts.scope,
      commits: [],
      pushed: [],
      conflicts: [],
      workspaces: [],
      pendingId: null,
      /** 引用了但本机没有的附件对象 sha256（推送成功也打不开会话，必须让调用方看到） */
      missingAttachments: [],
    };
    const store = stores.createPending();

    progress.step('repo', '检查本机仓库与远端配置');
    const repo = await repoSetup.ensureRepo(cfg);
    if (!repo.ok) { result.error = repo.error; return result; }

    let remote = cfg.remote;
    if (!remote) {
      progress.step('repo', '未配置远端，尝试通过 gh 创建或复用私有仓库');
      const boot = await repoSetup.bootstrapRemote(cfg);
      if (!boot.remote) { result.error = boot.error; return result; }
      remote = boot.remote;
      progress.info('repo', `远端就绪：${remote}${boot.created ? '（已新建私有仓库）' : '（已复用现有私有仓库）'}`);
      cfg.remote = remote;
    } else {
      progress.info('repo', `远端：${remote}（分支 ${cfg.branch}）`);
    }
    if (!(await repoSetup.guardPrivate(progress, remote))) {
      result.error = '远端未确认为私有仓库，已取消上传。';
      return result;
    }

    // —— 范围解析 ——
    let scope;
    try {
      scope = resolveMainPaths(
        { scope: opts.scope, sessionIds: opts.sessionIds },
        {
          sessions: host.localSessions(),
          home,
          exists: fs.exists,
          projCachePath: host.projCachePath,
          // 会话历史里引用的图片/文件对象必须一起搬，否则新机上会话打不开
          attachmentPathsOf: (s) => collectAttachments(home, s, fs, zstd),
        },
      );
    } catch (e) {
      result.error = String(e?.message || e);
      return result;
    }
    if (scope.missing?.length) {
      progress.warn('scope', `${scope.missing.length} 个会话在本机不存在，已跳过：${scope.missing.join(', ')}`);
    }
    if (scope.attachments?.missing?.length) {
      const list = scope.attachments.missing;
      result.missingAttachments = list;
      progress.warn('scope',
        `有 ${list.length} 个附件不在本机，推送后新机上这个会话将无法打开：`
        + `${list.slice(0, 3).map((s) => s.slice(0, 12)).join('、')}${list.length > 3 ? ' 等' : ''}`
        + '（附件按内容寻址存放在 attachments/v1/ 下，请先让它们回到本机）');
    } else if (scope.attachments?.total) {
      progress.info('scope', `附件：随会话一并同步 ${scope.attachments.total} 个对象`);
    }
    if (scope.mode === 'all') progress.info('scope', '范围：全部会话与主数据（整个 DSH 数据目录）');
    else progress.info('scope', `范围：${scope.sessionIds.length} 个会话及工作区登记表`, { sessions: scope.sessionIds });

    // —— 1) 只暂存范围内的路径 ——
    progress.step('stage', '暂存范围内的本机改动');
    let stagedPaths = [];
    if (scope.mode === 'all') {
      await git.run(['add', '-A'], { timeoutMs: 300000 });
    } else {
      stagedPaths = scope.paths.filter((p) => fs.exists(path.join(home, p)));
      if (stagedPaths.length) {
        const r = await git.run(['add', '-A', '--', ...stagedPaths], { timeoutMs: 300000 });
        if (!ok(r)) progress.warn('stage', `暂存部分路径失败：${clip(r.err || r.code)}`);
      }
    }

    // 只看（也只提交）本次范围内的路径：否则日志会把没选的会话也列出来，看着像要一起上传
    const st = await git.run(scope.mode === 'all'
      ? ['status', '--porcelain']
      : ['status', '--porcelain', '--', ...stagedPaths]);
    const changed = ok(st) ? String(st.out).split('\n').map((l) => l.trim()).filter(Boolean) : [];
    if (!changed.length) {
      progress.info('stage', '范围内无需提交的改动。');
    } else {
      progress.info('stage', `将提交 ${changed.length} 项改动：`, { files: changed.slice(0, 40) });
      for (const line of changed.slice(0, 40)) progress.info('stage', '  ' + line);
      if (changed.length > 40) progress.info('stage', `  …另有 ${changed.length - 40} 项`);

      const msg = `${cfg.commitMessage}: ${describeScope(opts, scope)} (${ts()})`;
      // 带 pathspec 提交：即使索引里还留着别处暂存的内容，也不会被这个提交带走
      const cm = scope.mode === 'all'
        ? await git.run(['commit', '-m', msg])
        : await git.run(['commit', '-m', msg, '--', ...stagedPaths]);
      if (!ok(cm)) {
        result.error = `git commit 失败：${clip(cm.err || cm.out)}`;
        progress.error('stage', result.error);
        return result;
      }
      const head = await git.run(['rev-parse', '--short', 'HEAD']);
      result.commits.push({ repo: 'main', sha: ok(head) ? String(head.out).trim() : null, message: msg });
      progress.done('stage', `已提交本机快照 ${ok(head) ? String(head.out).trim() : ''}`);
    }

    // —— 2) 读取远端，构造交付提交并推送 ——
    progress.step('fetch', `读取远端 ${cfg.branch} 分支状态`);
    const fetched = await repoSetup.fetchMain(progress, cfg);
    if (!fetched.ok) {
      result.error = fetched.error;
      progress.error('fetch', result.error);
      return result;
    }

    const remoteRef = await git.run(['rev-parse', '--verify', `refs/remotes/origin/${cfg.branch}`]);
    const localRef = await git.run(['rev-parse', '--verify', 'HEAD']);
    if (!ok(remoteRef)) {
      // 远端还没有这个分支 → 首次上传：没有远端树可作起点，直接推本机历史
      if (!ok(localRef)) {
        progress.info('deliver', '本机无提交，远端亦无历史，无需推送。');
        return result;
      }
      progress.step('deliver', `远端尚无 ${cfg.branch} 分支，执行首次上传`);
      const first = await git.run(['push', '-u', 'origin', `HEAD:refs/heads/${cfg.branch}`, '--progress'], {
        timeoutMs: 1800000,
        onStderr: (d) => logTransfer(progress, 'push', d),
      });
      if (!ok(first)) {
        result.error = `首次上传失败：${clip(first.err || first.code)}`;
        result.hardError = true;
        progress.error('deliver', result.error);
        return result;
      }
      result.pushed.push({ repo: 'main', sha: String(localRef.out).trim().slice(0, 7) });
      progress.done('deliver', `主数据已首次上传至 ${remote}（${cfg.branch}）。`);
    } else {
      progress.step('deliver', '逐条判定，构造交付提交');
      const ctx = {
        repo: 'main',
        git: (args, o) => git.run(args, o),
        ref: `refs/remotes/origin/${cfg.branch}`,
        branch: cfg.branch,
        kindLabel: '主数据',
        label: '主数据',
        decisions: decisionMap(stores),
        forced: new Map(),
        ignore: (p) => pathIsMuted(stores, p, 'main'),
        worktree: home,
        commitMessage: cfg.commitMessage,
      };
      const built = await deliverer.deliverWithRetry(progress, ctx, () => repoSetup.fetchMain(progress, cfg));
      if (!built.ok) {
        result.error = built.error || '构造交付提交失败。';
        result.hardError = true;
        progress.error('deliver', result.error);
        return result;
      }
      if (built.delivered?.length) {
        result.delivered = built.delivered;
        result.pushed.push({ repo: 'main', sha: built.commit ? built.commit.slice(0, 7) : null });
        progress.done('deliver', `远端已接受 ${built.delivered.length} 项本机改动；本机文件未改动。`);
      } else {
        progress.info('deliver', '无可交付给远端的改动。');
      }
      // 交付不了的登记待裁决（含远端版本留档，供界面展示两侧内容）
      if (built.plan) {
        await recordHeldUnits(progress, store, built.plan, {
          repo: 'main',
          git: (args, o) => git.run(args, o),
          label: '主数据',
        });
      }
    }

    // —— 3) 工作区文件 ——
    if (opts.includeWorkspace && !result.hardError) {
      const owner = host.sessionToWorkspace();
      const targets = workspaceTargets(opts, host.workspaceRecords(), (sid) => owner.get(sid));
      if (!targets.length) {
        progress.info('ws', '无匹配工作区。');
      } else {
        progress.step('ws', `开始同步 ${targets.length} 个工作区`);
        for (const ws of targets) {
          result.workspaces.push(await workspaceSync.pushWorkspace(progress, cfg, ws, result, store));
        }
      }
    } else {
      progress.info('ws', '本次不含工作区文件。');
    }

    // 工作区失败也算这次推送失败，否则 result.error 为空 → 界面显示「成功」的绿色
    const wsFailed = result.workspaces.filter((w) => w.error);
    if (wsFailed.length) {
      const brief = wsFailed.slice(0, 2).map((w) => `${w.title}（${clip(w.error)}）`).join('；')
        + (wsFailed.length > 2 ? `；…还有 ${wsFailed.length - 2} 个` : '');
      progress.error('ws', `${wsFailed.length} 个工作区同步失败：${brief}`);
      if (!result.error) result.error = `${wsFailed.length} 个工作区同步失败：${brief}`;
    }

    if (store.conflicts.length) {
      const manifest = stores.savePending(store);
      result.pendingId = manifest ? manifest.id : null;
      result.conflicts = store.conflicts;
      if (!result.error) {
        result.error = `${store.conflicts.length} 项无法自动合并，已暂停并等待裁决（相关内容未上传）。`;
      }
    }
    return result;
  }

  return { push };
}
