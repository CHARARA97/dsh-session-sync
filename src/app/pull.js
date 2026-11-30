/**
 * 取回（main → 本机）。
 *
 * 取回永远是「把远端并入本机」：git 的分支是整份快照，没法只前进一个文件。
 * 不能自动覆盖的单元（忽略的、有未裁决冲突的、删除类的、真冲突的）会被**保护**住并登记。
 *
 * 这是全工程最危险的一段代码 —— 有两条真实事故在这里发生过：
 *  1. 快进分支跳过了守卫，把本机 3905 行的会话日志覆盖成远端 3714 行的旧版（丢 202 行）；
 *  2. 交付树把更旧的日志推回 main，之后一次快进又把本机截断。
 * 所以：**快进之前先问「会不会让任何日志变短」**，快进之后仍然要复核。
 */
import path from 'node:path';
import { clip, ts } from '../shared/format.js';
import { ok } from '../ports/git-port.js';
import { remoteTree } from './git.js';
import { readSnapshot } from './snapshot.js';
import { buildPlan } from '../domain/plan.js';
import { classifySessionWrite, verifyAfterWrite, shrinksLocal } from '../domain/session-guard.js';
import { isRegenerableCache } from '../shared/dsh-layout.js';
import { readBlob } from './git.js';
import { createThreeWayMerge } from './text-merge.js';
import { decisionMap, pathIsMuted, pendingPathSet } from './prefs.js';
import { workspaceTargets } from './scope.js';
import { attachmentsMissingFor } from './attachments.js';

/**
 * @param {{git:object, fs:object, stores:object, host:object, home:string,
 *          zstd:object, repoSetup:object, workspaceSync:object, recordConflict:Function}} deps
 */
export function createPull({ git, fs, stores, host, home, zstd, repoSetup, workspaceSync, recordConflict }) {
  const threeWay = createThreeWayMerge({ git: (args, o) => git.run(args, o), fs, tmpDir: stores.tmpDir() });
  const gitFor = (args, o) => git.run(args, o);

  /**
   * 远端那一版会不会让本机的会话日志**变短**。
   * 只有远端是本机内容的严格超集时才允许快进。
   */
  async function sessionLogsShrunkBy(ref, beforeLogs) {
    const out = [];
    for (const [rel, local] of beforeLogs) {
      const r = await gitFor(['show', `${ref}:${rel}`], { binary: true, timeoutMs: 120000 });
      if (!ok(r)) continue;                 // 远端没有这一份 → 不是"变短"
      if (!shrinksLocal(local, r.out, zstd)) continue;
      out.push(rel);
    }
    return out;
  }

  /**
   * 写入之后的复核：会话日志必须**既合法、又是写入前那一版的超集**。
   * 不满足就换回本机那一份，并把被替换的版本留档（本机专属，不参与同步）。
   */
  async function guardSessionLogs(progress, beforeLogs, result) {
    for (const [rel, before] of beforeLogs) {
      const abs = path.join(home, rel);
      const after = fs.read(abs);
      if (!after) continue;
      const v = verifyAfterWrite(before, after, zstd);
      if (v.ok) continue;

      const backup = stores.backupDir(`pull-${ts()}`);
      try {
        fs.mkdirp(path.dirname(path.join(backup, rel)));
        fs.write(path.join(backup, rel), after);
      } catch { /* 留档失败也要把文件换回来 */ }
      try {
        fs.writeAtomic(abs, before);
        await gitFor(['add', '--', rel]);
      } catch (e) {
        progress.error('guard', `${rel}：换回本机版本失败 ${String(e?.message || e)}`);
        continue;
      }
      result.protectedLogs = result.protectedLogs || [];
      result.protectedLogs.push(rel);
      progress.warn('guard', `${rel}：${v.reason === 'shorter' ? '会被改回更旧的版本' : '写后不再合法'}；`
        + `已换回本机版本（被替换的那份备份在 ${backup}）。`);
    }
  }

  async function pull(run, opts, cfg) {
    const progress = run.progress;
    const result = {
      direction: 'pull',
      scope: opts.scope,
      applied: [],
      merged: [],
      conflicts: [],
      skipped: [],
      workspaces: [],
      pendingId: null,
      /** 取回后仍然读不到的附件对象 sha256 —— 有它就说明某些会话还是打不开 */
      missingAttachments: [],
    };
    const store = stores.createPending();

    progress.step('repo', '检查本机仓库与远端配置');
    const repo = await repoSetup.ensureRepo(cfg);
    if (!repo.ok) { result.error = repo.error; return result; }
    if (!cfg.remote) {
      result.error = '尚未配置远端仓库，无法取回。请先执行一次推送或填写仓库地址。';
      progress.error('repo', result.error);
      return result;
    }

    progress.step('fetch', `读取远端 ${cfg.branch} 分支`);
    const fetched = await repoSetup.fetchMain(progress, cfg);
    if (!fetched.ok) { result.error = fetched.error; progress.error('fetch', result.error); return result; }

    const tree = await remoteTree(gitFor, cfg.branch);
    if (!tree.exists) {
      result.error = `远端尚无 ${cfg.branch} 分支数据，请先在本机执行一次推送。`;
      progress.error('fetch', result.error);
      return result;
    }
    progress.info('fetch', `远端 ${cfg.branch} = ${tree.head.slice(0, 7)}，共 ${tree.files.size} 个文件。`);

    const localHead = await gitFor(['rev-parse', '--verify', 'HEAD']);
    result.remoteHead = tree.head;
    result.localHeadBefore = ok(localHead) ? String(localHead.out).trim() : null;

    await pullAll(progress, cfg, result, store);

    if (opts.includeWorkspace && !result.hardError) {
      const owner = host.sessionToWorkspace();
      const targets = workspaceTargets(opts, host.workspaceRecords(), (sid) => owner.get(sid));
      if (!targets.length) progress.info('ws', '无匹配工作区。');
      else {
        progress.step('ws', `开始取回 ${targets.length} 个工作区`);
        for (const ws of targets) {
          result.workspaces.push(await workspaceSync.pullWorkspace(progress, cfg, ws, store));
        }
      }
    } else {
      progress.info('ws', '本次不含工作区文件。');
    }

    if (store.conflicts.length) {
      const manifest = stores.savePending(store);
      result.pendingId = manifest ? manifest.id : null;
      result.conflicts = store.conflicts;
      result.error = `${store.conflicts.length} 项冲突待裁决，本机文件未改动。`;
      progress.error('end', result.error);
    } else if (result.aligned && !result.hardError) {
      progress.done('end', '本机已与远端对齐。');
    }
    return result;
  }

  /**
   * 取回收尾：本次判定涉及的会话，历史里引用的附件对象是否都真的到本机了。
   *
   * 必须显式报告。附件没跟着过来时 DSH 不会说"缺附件"，而是等用户下次发消息
   * 才抛 `AttachmentError(ATTACHMENT_NOT_FOUND)`，再被上层包装成 `TRANSPORT` ——
   * 界面上只有"传输失败"，与真实原因毫无关系。
   */
  function reportAttachmentGaps(progress, result, plan) {
    const dirs = [...new Set(
      (plan.units || [])
        .filter((u) => u.kind === 'session-log')
        .map((u) => path.dirname(u.path)),
    )];
    if (!dirs.length) return;
    const got = attachmentsMissingFor(home, dirs, fs, zstd);
    if (!got.missing.length) {
      if (got.sessions) progress.info('pull', `附件：${got.sessions} 个会话引用的历史附件齐备。`);
      return;
    }
    result.missingAttachments = got.missing;
    const names = [...got.bySession.keys()].map((d) => path.basename(d));
    progress.warn('pull',
      `${got.bySession.size} 个会话缺少 ${got.missing.length} 个附件对象，取回后这些会话仍然无法继续：`
      + `${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}`
      + '（附件按内容寻址存放在 attachments/v1/{objects,file-objects} 下，需要单独找回）');
  }

  /** 取回主数据：算计划 → 快进或逐条保护合并 → 兜底 → 登记 */
  async function pullAll(progress, cfg, result, store) {
    const ref = `refs/remotes/origin/${cfg.branch}`;

    await repoSetup.snapshotLocalState(progress, cfg, { gitFor, kindLabel: '主数据' });

    const pendingSet = pendingPathSet(stores, 'main');
    const planned = await (async () => {
      const snap = await readSnapshot({
        git: gitFor,
        ref,
        repo: 'main',
        ignore: (p) => pathIsMuted(stores, p, 'main', pendingSet),
        decisions: decisionMap(stores),
        onNote: (level, text) => (level === 'warn' ? progress.warn : progress.info).call(progress, 'unit', text),
      });
      if (!snap.ok) return { ok: false, error: snap.error };
      if (snap.noRemote) return { ok: false, error: '远端尚无可用分支。' };
      if (snap.noLocal) return { ok: false, error: '本机仓库尚未初始化，请先执行一次推送。' };
      const plan = await buildPlan(snap.snapshot, 'pull', {
        readBlob: (sha) => readBlob(gitFor, sha),
        readLocal: (rel) => fs.read(path.join(home, rel)),
        threeWayMerge: threeWay.merge,
        zstd,
      });
      return { ok: true, snapshot: snap, plan };
    })();

    if (!planned.ok) { result.hardError = true; result.error = planned.error; progress.error('pull', planned.error); return; }

    const { snapshot, plan } = planned;
    for (const note of plan.notes) {
      const fn = note.level === 'error' ? progress.error : note.level === 'warn' ? progress.warn : progress.info;
      fn.call(progress, note.stage, note.text);
    }

    const protects = new Set(plan.protects);
    const holds = [...plan.holds];
    const caches = plan.caches;

    // 合并会改写工作树，而会话日志正被 DSH 持续追加 —— 先记下来，合并完再核对。
    // 只记这次判定涉及的会话日志，不把整个 sessions 目录读进内存。
    const beforeLogs = new Map();
    for (const u of plan.units) {
      if (u.kind !== 'session-log') continue;
      const buf = fs.read(path.join(home, u.path));
      if (buf) beforeLogs.set(u.path, buf);
    }

    if (!holds.length && !protects.size) result.aligned = true;

    // —— 能纯快进就快进（干净、不留合并提交）——
    // 但快进直接改写工作树：万一远端那一版比本机现有的短，本机日志就被截断了。
    const anc = await gitFor(['merge-base', '--is-ancestor', snapshot.localHead, snapshot.remoteHead]);
    if (ok(anc) && !protects.size && !plan.contentMerges.length && !holds.length) {
      if (snapshot.localHead === snapshot.remoteHead) {
        progress.info('pull', '本机与远端一致。');
        return;
      }
      const shrink = await sessionLogsShrunkBy(ref, beforeLogs);
      if (shrink.length) {
        progress.warn('pull', `不快进：远端那一版会让 ${shrink.length} 份会话日志变短`
          + `（${shrink.slice(0, 2).join('、')}${shrink.length > 2 ? ' 等' : ''}），改用逐条保护合并。`);
      } else {
        progress.step('pull', '快进至远端');
        const ff = await gitFor(['merge', '--ff-only', ref], { timeoutMs: 900000 });
        if (ok(ff)) {
          await guardSessionLogs(progress, beforeLogs, result);
          result.localHeadAfter = String((await gitFor(['rev-parse', 'HEAD'])).out).trim();
          await computeApplied(result, snapshot.localHead);
          reportAttachmentGaps(progress, result, plan);
          progress.done('pull', '已快进至远端。');
          return;
        }
        progress.warn('pull', `快进失败，改用逐条合并：${clip(ff.err || ff.code)}`);
      }
    }

    // —— 逐条保护合并 ——
    progress.step('pull', '并入远端改动（逐条保护）');
    const mergeHeadPath = path.join(home, '.git', 'MERGE_HEAD');
    let mg = await gitFor(['merge', '--no-commit', '--no-ff', ref], { timeoutMs: 1800000 });
    let merging = fs.exists(mergeHeadPath);
    if (!merging && !ok(mg)) {
      await gitFor(['merge', '--no-commit', '--no-ff', '--allow-unrelated-histories', ref], { timeoutMs: 1800000 });
      merging = fs.exists(mergeHeadPath);
    }
    if (!merging && !ok(mg)) {
      result.hardError = true;
      result.error = `合并远端失败：${clip(mg.err || mg.code)}`;
      progress.error('pull', result.error);
      return;
    }

    // 内容合并（A4：纯追加的会话日志 / 非重叠的文本）
    for (const cm of plan.contentMerges) {
      const rel = cm.unit.path;
      const abs = path.join(home, rel);
      try {
        fs.mkdirp(path.dirname(abs));
        if (cm.unit.kind === 'session-log') {
          // 从判定到写回之间 DSH 很可能又追加了行 —— 写之前重新读一次磁盘
          const cls = classifySessionWrite(cm.content, fs.read(abs), zstd);
          if (cls.mode === 'keep-disk') {
            progress.warn('pull', `${rel}：磁盘上又追加了新内容，保留较新的那一份，不覆盖。`);
            continue;
          }
          if (cls.mode === 'conflict') {
            protects.add(rel);
            holds.push({ unit: cm.unit, reason: 'divergent-session-history' });
            progress.warn('pull', `${rel}：无法与磁盘上的内容安全拼接，保留本机并登记待裁决。`);
            continue;
          }
          fs.writeAtomic(abs, cls.buf);
        } else {
          fs.writeAtomic(abs, cm.content);
        }
        await gitFor(['add', '--', rel]);
        result.merged.push({ path: rel, mode: 'append' });
        progress.info('pull', `${rel}：双方均为纯追加，已自动合并。`);
      } catch (e) {
        progress.error('pull', `${rel}：写回合并结果失败 ${String(e?.message || e)}`);
      }
    }

    // 派生缓存：取本机（规格 §7.1 唯一的自动裁决例外）
    for (const rel of caches) {
      await gitFor(['checkout', 'HEAD', '--', rel]);
      await gitFor(['add', '--', rel]);
    }

    // 保护：恢复本机版本
    for (const rel of protects) {
      const exists = await gitFor(['cat-file', '-e', `HEAD:${rel}`]);
      if (ok(exists)) { await gitFor(['checkout', 'HEAD', '--', rel]); await gitFor(['add', '--', rel]); }
      else { await gitFor(['rm', '--cached', '--quiet', '--ignore-unmatch', '--', rel]); }
    }

    await guardSessionLogs(progress, beforeLogs, result);

    // 兜底：git 自己产生的、我们没预判到的冲突（例如无共同历史下的 add/add）。
    // 一律恢复本机版本并登记待裁决 —— 绝不能把冲突标记提交进去。
    const leftU = await gitFor(['diff', '--name-only', '--diff-filter=U']);
    const unmerged = ok(leftU) ? String(leftU.out).split('\n').map((x) => x.trim()).filter(Boolean) : [];
    for (const rel of unmerged) {
      const exists = await gitFor(['cat-file', '-e', `HEAD:${rel}`]);
      if (ok(exists)) { await gitFor(['checkout', 'HEAD', '--', rel]); await gitFor(['add', '--', rel]); }
      else { await gitFor(['rm', '--cached', '--quiet', '--ignore-unmatch', '--', rel]); }
      if (protects.has(rel)) continue;
      protects.add(rel);
      const unit = plan.units.find((u) => u.path === rel)
        || { path: rel, kind: undefined, theirs: null, state: 'A8' };
      holds.push({ unit, reason: 'text-overlap' });
      progress.warn('conflict', `${rel}：git 报告双方均已修改，已恢复本机版本并登记待裁决。`);
    }

    for (const h of holds) {
      const meta = describeConflictPath({ path: h.unit.path });
      const theirs = h.unit.theirs ? await readBlob(gitFor, h.unit.theirs.sha) : null;
      await recordConflict(store, {
        repo: 'main',
        relPath: h.unit.path,
        kind: h.unit.kind === 'session-log' ? 'session-log' : 'file',
        reason: h.reason,
        theirsRef: theirs,
        sessionId: meta.sessionId,
        title: meta.title,
        state: h.unit.state,
      });
      progress.warn('conflict', `${h.unit.path}：${h.reason}；本机文件未改动，等待裁决。`);
    }

    const cm = await gitFor(['commit', '-m', `${cfg.commitMessage}: 取回远端改动 (${ts()})`], { timeoutMs: 600000 });
    if (!ok(cm)) {
      progress.warn('pull', `合并收尾提交失败：${clip(cm.err || cm.out)}`);
    } else {
      result.localHeadAfter = String(cm.out).trim();
      await computeApplied(result, snapshot.localHead);
      progress.done('pull', '远端改动已并入本机。');
    }
    if (!holds.length) result.aligned = true;
    reportAttachmentGaps(progress, result, plan);
  }

  /** 取回后工作树里实际变化的文件（修掉旧实现 `result.applied` 永远为空的毛病） */
  async function computeApplied(result, beforeHead) {
    if (!beforeHead || !result.localHeadAfter) return;
    const r = await gitFor(['diff', '--name-only', beforeHead, result.localHeadAfter], { timeoutMs: 300000 });
    if (!ok(r)) return;
    result.applied = String(r.out).split('\n').map((x) => x.trim()).filter(Boolean);
  }

  /** 冲突项的人话标签（会话 id / 标题） */
  function describeConflictPath(unit) {
    const rel = unit.path;
    const sid = /^sessions\/[^/]+\/([^/]+)\//.exec(rel);
    const sessionId = sid ? sid[1] : null;
    return {
      path: rel,
      sessionId,
      title: sessionId ? (host.readSessionTitle(sessionId) || '') : '',
      kind: isRegenerableCache(rel) ? 'cache' : undefined,
    };
  }

  return { pull };
}
