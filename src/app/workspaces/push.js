/**
 * 推送一个工作区到它自己的 `ws/<id>` 分支。
 *
 * 为什么单独一层：走的是**和主数据完全相同的交付提交路径**
 * （`deliverer.deliverWithRetry`）—— 本机项目文件不被改动，冲突停下来等裁决。
 * 但它的 git 仓库是影子仓库、还要处理嵌套 git 仓库与忽略文件，
 * 这些前置步骤混进主数据推送里会让人看不清"哪一步是交付、哪一步是工作区特有"。
 */
import path from 'node:path';
import { holdReasonText, sessionIdOfPath } from '../../domain/unit.js';
import { clip, ts } from '../../shared/format.js';
import { ok } from '../../ports/git-port.js';
import { readBlob } from '../git.js';
import { logTransfer } from '../log-transfer.js';
import { isWorkspaceIgnored } from '../prefs.js';

/**
 * 造一个「这个路径被影子仓库排除」的判定函数。
 *
 * 为什么问 git 而不是自己解析 `info/exclude`：
 * `domain/ignore.js` 已经写明原则 —— 匹配只有 git 一份实现，自己在代码里再写
 * 一遍 glob 会与 git 的真实语义分叉（那正是最难查的 bug）。
 *
 * `readSnapshot` 的 `ignore(p)` 是同步调用，所以这里**一次**批量问清所有被排除的
 * 路径，之后用 Set 查；不能每个路径 spawn 一次 git。
 *
 * @param {(args:string[], opts?:object)=>Promise<object>} gitInRepo 绑定影子仓库的 git
 * @param {string} worktree 工作树绝对路径
 */
function makeExcludeIgnore(gitInRepo, worktree) {
  const ignored = new Set();

  /** 批量问 git：工作树里所有「存在但被排除」的路径 */
  async function prime() {
    // `ls-files --others --ignored --exclude-standard --directory` 列出被 exclude
    // 规则命中的未跟踪文件；目录以 `dir/` 形式出现，因此路径判断要按前缀匹配。
    const r = await gitInRepo(
      ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      { cwd: worktree, timeoutMs: 300000 },
    );
    if (!ok(r)) return;
    for (const item of String(r.out || '').split('\0')) {
      const t = item.trim();
      if (t) ignored.add(t.replace(/\/+$/, ''));
    }
  }

  const isIgnored = (rel) => {
    const p = String(rel || '').replace(/^\/+/, '');
    if (!p) return false;
    if (ignored.has(p)) return true;
    // 目录条目（`chillfocus/`）要覆盖它下面的所有文件
    let cut = p.lastIndexOf('/');
    while (cut > 0) {
      if (ignored.has(p.slice(0, cut))) return true;
      cut = p.lastIndexOf('/', cut - 1);
    }
    return false;
  };

  return Object.assign(isIgnored, { prime });
}

/**
 * @param {{git:object, fs:object, stores:object, host:object,
 *          deliverer:object, decisions?:Map, forced?:Map,
 *          record:Function|null, log?:Function,
 *          resolveRealPath:Function, out:Function,
 *          ensureMirror:Function, discoverGitlinks:Function, reportNested:Function,
 *          ensureIgnoreFile:Function}} deps
 */
export function createWorkspacePush({
  git, fs, stores, host, deliverer,
  decisions = new Map(), forced = new Map(),
  record = null, log = () => {},
  resolveRealPath, out,
  ensureMirror, discoverGitlinks, reportNested, ensureIgnoreFile,
}) {
  /* ================= push ================= */

  /**
   * 推送一个工作区。
   *
   * @returns {Promise<{id:string, title:string, path:string|null, pushed?:boolean,
   *   committed?:boolean, branch?:string, delivered?:number, held?:number,
   *   nested?:number, ignored?:boolean, empty?:boolean, upToDate?:boolean, error?:string}>}
   */
  async function pushWorkspace(progress, cfg, ws, result, store) {
    const label = ws.title || path.basename(ws.path || '') || ws.id;
    const kindLabel = `工作区「${label}」`;

    // 「整个工作区被忽略」的判定只有一份实现（prefs.js）
    if (isWorkspaceIgnored(stores, ws.id)) {
      progress.info('ws', `工作区「${label}」在本机被忽略，跳过。`);
      return { id: ws.id, title: label, path: ws.path, outcome: 'ignored' };
    }

    const resolved = resolveRealPath(ws, cfg);
    const realPath = resolved.path;
    if (!realPath) {
      progress.error('ws', `工作区「${label}」没有可用路径。`);
      return { id: ws.id, title: label, path: null, outcome: 'error', error: 'no-path' };
    }
    if (resolved.source === 'remapped') {
      progress.info('ws', `工作区「${label}」记录路径 ${resolved.recorded} 不存在，已按本机主目录调整为 ${realPath}`);
    }
    try { fs.mkdirp(realPath); } catch (e) {
      progress.error('ws', `工作区「${label}」目录不可用：${e?.message || e}`);
      return { id: ws.id, title: label, path: realPath, outcome: 'error', error: 'mkdir' };
    }

    const mirror = await ensureMirror(ws, realPath, cfg);
    if (!mirror.ok) {
      progress.error('ws', `${kindLabel}：${mirror.error}`);
      return { id: ws.id, title: label, path: realPath, outcome: 'error', error: mirror.error };
    }
    const { gitdir, branch, nested } = mirror;
    const gitFor = (args, opts) => git.inRepo(gitdir, realPath, args, opts);

    reportNested(progress, label, nested, cfg);
    ensureIgnoreFile(realPath, cfg);

    progress.step('ws', `${kindLabel}：暂存项目文件`);
    await gitFor(['add', '-A'], { timeoutMs: 600000 });

    // 嵌套 git 仓库（任意层级）会被记成 gitlink，父仓库提交必然失败
    // （尤其那些自己还没提交过的嵌套仓库）。让 git 自己报出哪些是 gitlink，
    // 从索引里摘掉并永久排除 —— 嵌套仓库由它自己的仓库管理，不参与同步。
    const links = await discoverGitlinks(gitFor, realPath);
    if (links.length) {
      await gitFor(['rm', '--cached', '-q', '--ignore-unmatch', '--', ...links], { timeoutMs: 300000 });
      if (stores.rememberGitlinks) stores.rememberGitlinks(ws.id, links);
      const shown = links.slice(0, 3).join('、');
      progress.warn('ws', `${kindLabel}里有 ${links.length} 个嵌套 git 仓库（${shown}${links.length > 3 ? '…' : ''}），已排除，不参与同步。`);
    }

    const st = await gitFor(['status', '--porcelain']);
    const changed = ok(st) ? String(st.out).split('\n').filter(Boolean) : [];
    let committed = false;
    if (changed.length) {
      const msg = `${cfg.commitMessage}: workspace ${label} (${ts()})`;
      const cm = await gitFor(['commit', '-m', msg]);
      if (!ok(cm)) {
        const err = `提交失败：${clip(cm.err || cm.out)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, outcome: 'error', error: err, changed: changed.length };
      }
      committed = true;
      progress.info('ws', `${kindLabel}已提交 ${changed.length} 项改动。`);
      if (Array.isArray(result?.commits)) result.commits.push({ repo: `ws:${ws.id}`, message: msg });
    } else {
      progress.info('ws', `${kindLabel}无未提交的改动。`);
    }

    const fetch = await gitFor(['fetch', 'origin', '--prune', '--progress'], {
      timeoutMs: 900000,
      onStderr: (d) => logTransfer(progress, 'ws-fetch', d),
    });
    if (!ok(fetch)) {
      const probe = await gitFor(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { timeoutMs: 120000 });
      const remoteExists = ok(probe) && Boolean(String(probe.out).trim());
      if (remoteExists || !ok(probe)) {
        const err = `读取远端失败：${clip(fetch.err || fetch.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, outcome: 'error', error: err, committed };
      }
      progress.info('ws', `${kindLabel}远端尚无该分支，执行首次上传。`);
    }

    const localHead = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
    if (!localHead) {
      progress.info('ws', `${kindLabel}无可提交内容，跳过（目标机器会自动创建该目录）。`);
      return { id: ws.id, title: label, path: realPath, outcome: 'empty', committed, nested: nested.length };
    }

    const ref = `refs/remotes/origin/${branch}`;
    const remoteHead = await out(gitFor, ['rev-parse', '--verify', ref]);

    // 远端还没有这个分支 → 首次上传，直接推本地历史
    if (!remoteHead) {
      const first = await gitFor(['push', '-u', 'origin', `HEAD:refs/heads/${branch}`, '--progress'], {
        timeoutMs: 1800000,
        onStderr: (d) => logTransfer(progress, 'ws-push', d),
      });
      if (!ok(first)) {
        const err = `首次上传失败：${clip(first.err || first.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, outcome: 'error', error: err, committed };
      }
      progress.done('ws', `${kindLabel}已首次推送至 ${branch}。`);
      return { id: ws.id, title: label, path: realPath, outcome: 'pushed', committed, branch, nested: nested.length };
    }

    // 先问清哪些路径被影子仓库排除（一次批量，见 makeExcludeIgnore）
    const excluded = makeExcludeIgnore(gitFor, realPath);
    await excluded.prime();

    // 已有远端 → 走和主数据一样的「交付提交」：本机项目文件不被改动。
    // 注意 gitFor 必须绑定**影子仓库**：主仓库的 git 会推错地方。
    const ctx = {
      repo: `ws:${ws.id}`,
      git: gitFor,
      ref,
      branch,
      kindLabel,
      label,
      decisions,
      forced,
      // 以前这里是 `() => false`：工作区侧的"本机认为它不参与"永远为假。
      // 后果是影子仓库 info/exclude 里排除掉的路径（嵌套 git 仓库、依赖目录）
      // 依然进入三方比较 —— local 树里没有它们（git 根本没 add），远端树里却有
      // 历史内容，于是被判成 A9「本机已删除」，一次冒出 155 项假冲突。
      // 现在把判定交回 git 自己（同 domain/ignore.js 的原则：匹配只有 git 一份实现）。
      ignore: excluded,
      worktree: realPath,
      commitMessage: cfg.commitMessage,
    };

    const refetch = async () => {
      const f = await gitFor(['fetch', 'origin', '--prune', '--progress'], {
        timeoutMs: 900000,
        onStderr: (d) => logTransfer(progress, 'ws-fetch', d),
      });
      return ok(f) ? { ok: true } : { ok: false, error: `${kindLabel}读取远端失败：${clip(f.err || f.code)}` };
    };

    const built = await deliverer.deliverWithRetry(progress, ctx, refetch);
    const held = await registerHeld(progress, built, ctx, store);
    if (!built.ok) {
      const err = built.error || '构造交付提交失败';
      progress.error('ws', `${kindLabel}${err}`);
      return { id: ws.id, title: label, path: realPath, outcome: 'error', error: err, committed, held };
    }
    if (!built.commit) {
      progress.info('ws', `${kindLabel}无可交付的新改动。`);
      return {
        id: ws.id, title: label, path: realPath,
        // 没东西可交付，但如果计划里有停手的单元，那也算「需要人看一眼」而不是「已是最新」
        outcome: held && held.length ? 'held' : 'upToDate',
        committed, held, nested: nested.length,
      };
    }
    progress.done('ws', `${kindLabel}已交付 ${built.delivered.length} 项改动到 ${branch}（本机文件未改动）。`);
    return {
      id: ws.id,
      title: label,
      path: realPath,
      outcome: 'pushed',
      committed,
      branch,
      delivered: built.delivered.length,
      held,
      nested: nested.length,
    };
  }

  /**
   * 把交付计划里"停手等裁决"的单元登记成待裁决项。
   * 没有注入 `recordConflict` 时只写日志 —— 本模块仍可独立使用。
   */
  async function registerHeld(progress, built, ctx, store) {
    const holds = built?.plan?.holds || [];
    if (!holds.length) return 0;
    for (const h of holds) {
      const unit = h.unit || { path: '' };
      const sid = sessionIdOfPath(unit.path);
      if (record && store) {
        const theirs = unit.theirs ? await readBlob(ctx.git, unit.theirs.sha) : null;
        await record(store, {
          repo: ctx.repo,
          side: 'delivery',
          relPath: unit.path,
          kind: unit.kind === 'session-log' ? 'session-log' : 'file',
          reason: h.reason,
          baseRef: null,
          theirsRef: theirs,
          localRef: null,
          sessionId: sid || null,
          title: sid && host?.readSessionTitle ? (host.readSessionTitle(sid) || '') : null,
          state: unit.state,
          workspaceLabel: ctx.label || null,
        });
      }
      progress.warn('conflict', `  ${ctx.kindLabel} ${unit.path}：${holdReasonText(h.reason)}；等待裁决。`);
    }
    return holds.length;
  }

  return { pushWorkspace };
}
