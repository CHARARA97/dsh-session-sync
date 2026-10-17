/**
 * 取回一个工作区：能快进就快进，否则做一次真实的合并，冲突留档后回退。
 *
 * 为什么单独一层：取回侧与推送侧不对称 —— 这里**会改写工作树**
 * （`reset --hard` / `merge`），所以必须先把本机改动固定成快照、
 * 冲突时把远端版本留档再 `merge --abort`，保证"本机文件一个字节都不动"。
 * 这套保护逻辑与主数据取回同源，但作用在影子仓库上。
 */
import path from 'node:path';
import { unitKindOf, holdReasonText, sessionIdOfPath } from '../../domain/unit.js';
import { isRegenerableCache } from '../../shared/dsh-layout.js';
import { clip, ts } from '../../shared/format.js';
import { ok } from '../../ports/git-port.js';
import { logTransfer } from '../log-transfer.js';
import { isWorkspaceIgnored } from '../prefs.js';

/**
 * @param {{git:object, fs:object, stores:object, host:object,
 *          record:Function|null, log?:Function,
 *          resolveRealPath:Function, out:Function, snapshotLocalState:Function,
 *          changedFiles:Function, ensureMirror:Function, reportNested:Function}} deps
 */
export function createWorkspacePull({
  git, fs, stores, host,
  record = null, log = () => {},
  resolveRealPath, out, snapshotLocalState, changedFiles,
  ensureMirror, reportNested,
}) {
  /* ================= pull ================= */

  /**
   * 取回一个工作区：快进优先，合不动的停下来等裁决（工作树回退到操作前）。
   *
   * @returns {Promise<{id:string, title:string, path:string|null, pulled?:string,
   *   applied?:string[], upToDate?:boolean, skipped?:string, error?:string}>}
   */
  async function pullWorkspace(progress, cfg, ws, store) {
    const label = ws.title || path.basename(ws.path || '') || ws.id;
    const kindLabel = `工作区「${label}」`;

    // 规格里「整个工作区被忽略」= 不建影子仓库、不推不拉。
    // 旧实现只在推送侧做了这个检查，取回侧漏了 —— 这里补上（见文件头说明）。
    // 「整个工作区被忽略」的判定只有一份实现（prefs.js）
    if (isWorkspaceIgnored(stores, ws.id)) {
      progress.info('ws', `${kindLabel}在本机被忽略，跳过。`);
      return { id: ws.id, title: label, path: ws.path, outcome: 'ignored' };
    }

    const resolved = resolveRealPath(ws, cfg);
    const realPath = resolved.path;
    if (!realPath) {
      progress.error('ws', `${kindLabel}没有可用路径。`);
      return { id: ws.id, title: label, path: null, outcome: 'error', error: 'no-path' };
    }
    if (resolved.source === 'remapped') {
      progress.info('ws', `${kindLabel}记录路径 ${resolved.recorded} 不存在，已按本机主目录调整为 ${realPath}`);
    }
    try { fs.mkdirp(realPath); } catch {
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

    const fetch = await gitFor(['fetch', 'origin', '--prune', '--progress'], {
      timeoutMs: 1800000,
      onStderr: (d) => logTransfer(progress, 'ws-fetch', d),
    });
    if (!ok(fetch)) {
      const probe = await gitFor(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { timeoutMs: 120000 });
      if (!ok(probe) || String(probe.out).trim()) {
        const err = `读取远端失败：${clip(fetch.err || fetch.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, outcome: 'error', error: err };
      }
      progress.info('ws', `${kindLabel}远端尚无该分支，无需取回。`);
      return { id: ws.id, title: label, path: realPath, outcome: 'skipped', reason: 'no-remote' };
    }

    const remoteHead = await out(gitFor, ['rev-parse', '--verify', `refs/remotes/origin/${branch}`]);
    if (!remoteHead) {
      progress.info('ws', `${kindLabel}远端无内容。`);
      return { id: ws.id, title: label, path: realPath, outcome: 'skipped', reason: 'no-remote' };
    }

    let localHead = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
    if (!localHead) {
      progress.step('ws', `${kindLabel}本机无内容，从远端整体取回`);
      const rs = await gitFor(['reset', '--hard', `origin/${branch}`], { timeoutMs: 600000 });
      if (!ok(rs)) {
        const err = `取回失败：${clip(rs.err || rs.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, outcome: 'error', error: err };
      }
      const ls = await gitFor(['ls-files', '-z']);
      const applied = ok(ls) ? String(ls.out).split('\0').map((s) => s.trim()).filter(Boolean) : [];
      progress.done('ws', `${kindLabel}已取回至 ${realPath}`);
      return { id: ws.id, title: label, path: realPath, outcome: 'pulled', mode: 'reset', applied };
    }

    if (localHead === remoteHead) {
      progress.info('ws', `${kindLabel}已是最新。`);
      return { id: ws.id, title: label, path: realPath, outcome: 'upToDate' };
    }

    // 本机项目文件有未提交改动时，ff/merge 都会被 git 拒绝；先落一个本地快照。
    // 快照会产生一个新提交，所以之后必须重新读取 localHead，否则后面的
    // 「是否可快进」判断会基于过期的 HEAD 做出错误决定。
    await snapshotLocalState(progress, cfg, gitFor, kindLabel);
    localHead = (await out(gitFor, ['rev-parse', '--verify', 'HEAD'])) || localHead;

    const ancestor = await gitFor(['merge-base', '--is-ancestor', localHead, remoteHead]);
    if (ok(ancestor)) {
      progress.step('ws', `${kindLabel}快进至远端`);
      const mg = await gitFor(['merge', '--ff-only', `origin/${branch}`], { timeoutMs: 600000 });
      if (!ok(mg)) {
        const err = `快进失败：${clip(mg.err || mg.code)}`;
        progress.error('ws', `${kindLabel}${err}`);
        return { id: ws.id, title: label, path: realPath, outcome: 'error', error: err };
      }
      const after = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
      const applied = await changedFiles(gitFor, localHead, after);
      progress.done('ws', `${kindLabel}已快进至远端。`);
      return { id: ws.id, title: label, path: realPath, outcome: 'pulled', mode: 'ff', applied };
    }

    progress.step('ws', `${kindLabel}合并远端改动`);
    const merged = await mergeWorkspaceWithRemote(progress, cfg, ws, store, {
      repo: `ws:${ws.id}`, gitdir, gitFor, branch, realPath, label, kindLabel, localHead,
    });
    if (merged === 'conflict') {
      progress.error('ws', `${kindLabel}存在冲突，已中止合并，本机文件未改动。`);
      return { id: ws.id, title: label, path: realPath, outcome: 'error', error: 'conflict' };
    }
    if (merged === 'error') return { id: ws.id, title: label, path: realPath, outcome: 'error', error: 'merge' };
    if (merged === 'uptodate') return { id: ws.id, title: label, path: realPath, outcome: 'upToDate' };
    const after = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
    const applied = await changedFiles(gitFor, localHead, after);
    progress.done('ws', `${kindLabel}已与远端合并。`);
    return { id: ws.id, title: label, path: realPath, outcome: 'pulled', mode: 'merge', applied };
  }

  /**
   * 把远端分支合并进工作区影子仓库。
   *
   * 与旧插件的关键差别：**冲突不自动取本机**。
   * 这里先把远端版本抄一份留档，然后 `git merge --abort`，让工作树停在与操作前
   * 完全一致的状态，由用户逐项裁决。
   *
   * `sessionId` / 标题这类"这是什么文件"的判断来自 domain（`unitKindOf`）与
   * host 端口（会话标题），这里只负责编排。
   *
   * @returns {Promise<'ok'|'uptodate'|'conflict'|'error'>}
   */
  async function mergeWorkspaceWithRemote(progress, cfg, ws, store, ctx) {
    const { repo, gitdir, gitFor, branch, label, kindLabel } = ctx;
    const ref = `origin/${branch}`;

    let localHead = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
    const remoteHead = await out(gitFor, ['rev-parse', '--verify', ref]);
    if (!remoteHead) return 'uptodate';
    if (localHead && localHead === remoteHead) return 'uptodate';

    if (!localHead) {
      // 本机还没有任何提交（换台电脑第一次取回）：先把本机现状落成一个初始快照，
      // 这样本机已有的项目文件不会在随后的合并里被当成「多余文件」抹掉。
      await gitFor(['add', '-A'], { timeoutMs: 900000 });
      const cm = await gitFor(['commit', '-m', `${cfg.commitMessage}: 加入同步前的本机快照 (${ts()})`]);
      if (!ok(cm)) {
        progress.info('merge', `${kindLabel}本机为空，直接采用远端内容。`);
        const rs = await gitFor(['reset', '--hard', ref], { timeoutMs: 1800000 });
        if (ok(rs)) return 'ok';
        progress.error('merge', `${kindLabel}采用远端内容失败：${clip(rs.err || rs.code)}`);
        return 'error';
      }
      progress.info('merge', `${kindLabel}本机现状已先提交为初始快照，再进行合并。`);
      localHead = await out(gitFor, ['rev-parse', '--verify', 'HEAD']);
      if (!localHead) return 'error';
    }

    const base = await gitFor(['merge-base', localHead, remoteHead]);
    const unrelated = !ok(base);
    if (unrelated) {
      progress.info('merge', `${kindLabel}与本机没有共同历史，按「合并两段独立历史」处理（双方同路径不同内容会列为冲突）。`);
    }

    const mg = await gitFor(['merge', '--no-edit', ...(unrelated ? ['--allow-unrelated-histories'] : []), ref], {
      timeoutMs: 1800000,
    });
    // MERGE_HEAD 存在 = 合并停在半路（有冲突）。这是唯一可靠的判据。
    const merging = fs.exists(path.join(gitdir, 'MERGE_HEAD'));
    if (ok(mg)) return 'ok';
    if (!merging) {
      progress.error('merge', `${kindLabel}合并失败：${clip(mg.err || mg.out || mg.code)}`);
      return 'error';
    }

    // —— 有冲突：留档远端版本，然后原样回退 ——
    const cf = await gitFor(['diff', '--name-only', '--diff-filter=U']);
    const conflicted = ok(cf) ? String(cf.out).split('\n').map((l) => l.trim()).filter(Boolean) : [];
    progress.warn('merge', `${kindLabel}有 ${conflicted.length} 项冲突，正在逐项处理…`);

    // 会话投影缓存是 DSH 自己会重建的派生数据，冲突时保留本机即可 —— 让它上升到
    // 「需要你裁决」只会制造噪音（旧的 dsh-chatsync 也是这么处理的）。
    const remaining = [];
    for (const rel of conflicted) {
      if (!rel || rel.includes('\0')) continue;
      if (isRegenerableCache(rel)) {
        await gitFor(['checkout', '--ours', '--', rel]);
        await gitFor(['add', '--', rel]);
        progress.info('merge', `  ${kindLabel}${rel}：派生缓存，采用本机版本（DSH 会重建）。`);
        continue;
      }
      remaining.push(rel);
    }
    if (!remaining.length) {
      const left = await gitFor(['diff', '--name-only', '--diff-filter=U']);
      if (ok(left) && !String(left.out).trim()) {
        const cm = await gitFor(['commit', '-m', `${cfg.commitMessage}: 合并远端（派生缓存采用本机版本） (${ts()})`], { timeoutMs: 600000 });
        if (ok(cm)) {
          progress.done('merge', `${kindLabel}已合并远端改动（只有可再生缓存冲突，已自动取本机）。`);
          return 'ok';
        }
      }
    }

    for (const rel of remaining) {
      const kind = unitKindOf(rel);
      const sid = sessionIdOfPath(rel);
      const theirs = await gitFor(['show', `MERGE_HEAD:${rel}`], { binary: true, timeoutMs: 300000 });
      if (record && store) {
        await record(store, {
          repo,
          side: 'pull',
          relPath: rel,
          kind: kind === 'session-log' ? 'session-log' : 'file',
          reason: kind === 'session-log' ? 'divergent-session-history' : 'text-overlap',
          baseRef: null,
          theirsRef: ok(theirs) ? theirs.out : null,
          localRef: null,
          sessionId: sid || null,
          title: sid && host?.readSessionTitle ? (host.readSessionTitle(sid) || '') : null,
          workspaceLabel: label,
        });
      }
      progress.warn('conflict', `  ${kindLabel}${rel}：${holdReasonText(kind === 'session-log' ? 'divergent-session-history' : 'text-overlap')}；本机文件未改动，等待裁决。`);
    }

    const abort = await gitFor(['merge', '--abort'], { timeoutMs: 300000 });
    if (!ok(abort)) {
      progress.error('merge', `回退合并失败：${clip(abort.err || abort.code)}；工作树可能仍处于合并中状态。`);
    } else {
      progress.info('merge', `${kindLabel}已回退到合并前状态，本机文件未改动。`);
    }
    return 'conflict';
  }

  return { pullWorkspace };
}
