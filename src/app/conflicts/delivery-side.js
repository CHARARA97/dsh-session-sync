/**
 * 推送侧（交付）待裁决的收尾：把选择翻译成 `forced` / `decisions`，
 * 然后**重跑同一个交付计划**并推送。
 *
 * 为什么单独一层：这里的动作与取回侧完全不对称 —— 它不碰工作树里的冲突标记，
 * 只是"往计划里喂一个显式选择"，再复用 `deliverer`。
 * 判定表仍然只有 `domain/merge-policy.js` 一份，这里只翻译选择。
 */
import path from 'node:path';
import { normRel } from '../../shared/paths.js';
import { ts, clip } from '../../shared/format.js';
import { decisionKey } from '../../domain/decisions.js';
import { DELETE_REASONS } from '../../domain/unit.js';
import { EFFECTS, effectOf, caseCode } from '../../domain/cases.js';
import { readBlob, ok } from '../git.js';
import { pushIssue } from './issues.js';

/**
 * @param {{git:object, fs:object, stores:object, home:string, deliverer:object,
 *          gf:Function, newSessionId:Function,
 *          fetchRemote:Function, pathIsMuted:Function,
 *          conflictStore:object, prefs:object}} deps
 */
export function createDeliverySide({
  git, fs, stores, home, deliverer, gf, newSessionId,
  fetchRemote, pathIsMuted, conflictStore, prefs,
}) {
  const { duplicateSessionToDisk, registerSessionInWorkspace } = conflictStore;
  const { setUnitDecision } = prefs;
  const prefsDecisionMap = prefs.decisionMap;

  /**
   * 推送侧（交付）待裁决的收尾。
   * 选择被翻译成两种动作，再交给 deliverer 重跑计划：
   *   - 本端优先（local / delete）→ 记进 `forced`，重新构造交付提交并推送
   *   - 采用远端（remote / both）→ 把 main 的版本落到本机（both 时另存为新会话/副本）
   */
  async function resolveDeliveryUnits(log, cfg, conflicts, choiceMap, result) {
    const branch = cfg.branch || 'main';
    const ref = `refs/remotes/origin/${branch}`;

    const fetched = await fetchRemote(log);
    if (!fetched.ok) log.warn('resolve', `读取远端失败：${fetched.error}`);

    const forced = new Map();      // path → 'ours' | 'delete'
    const takeRemote = [];
    const remember = new Map();    // 'repo:path' → 'delete' | 'keep'

    for (const c of conflicts) {
      const choice = choiceMap.get(c.id);
      const key = decisionKey(c.repo, c.path);
      const isDelete = DELETE_REASONS.includes(String(c.reason));

      // 删除类的决定必须记住：删除只在推送侧真正交付，不记的话每次推送都会重问
      if (isDelete) remember.set(key, choice);

      // **只按 effect 分派**，不再按 reason 写 if/else。
      // 以前这里对删除类用 `else` 兜底，`modify-delete` 收到 `local` 会走成
      // 「接受删除」并删掉本机文件 —— 现在非法组合在入口就被 assertChoice 挡掉，
      // 而每个合法组合的语义只由 cases.js 的 effect 决定。
      const effect = effectOf(c.reason, choice);

      if (effect === EFFECTS.PUSH_DELETE) {
        // 远端可能早就没有这个文件了（别的机器先删过，或记录已过期）。
        // 那时再"交付删除"无事可做，会让整次裁决以"无可交付内容"失败。
        const goneFromRemote = !ok(await git.run(['cat-file', '-e', `${ref}:${c.path}`]));
        if (goneFromRemote) {
          log.info('resolve', `${c.path}：远端已经没有它了，无需再交付删除。`);
        } else {
          forced.set(c.path, 'delete');
          log.info('resolve', `${c.path}：将删除同步至远端。`);
        }
        continue;
      }

      if (effect === EFFECTS.ACCEPT_DELETE) {
        takeRemote.push({ c, both: false });
        log.info('resolve', `${c.path}：接受删除，本机同时删除。`);
        continue;
      }

      if (effect === EFFECTS.KEEP_LOCAL) {
        forced.set(c.path, 'ours');
        log.info('resolve', `${c.path}：按裁决保留本机版本，交付至远端。`);
        continue;
      }

      if (effect === EFFECTS.TAKE_REMOTE) {
        takeRemote.push({ c, both: false });
        log.info('resolve', `${c.path}：采用远端版本覆盖本机。`);
        continue;
      }

      if (effect === EFFECTS.BOTH) {
        forced.set(c.path, 'ours');
        takeRemote.push({ c, both: true });
        log.info('resolve', `${c.path}：本机版本交付至远端，同时将远端版本保留到本机。`);
        continue;
      }

      if (effect === EFFECTS.KEEP_AS_IS) {
        log.info('resolve', `${c.path}：双方保持现状（远端不动，本机也不动）。`);
        continue;
      }

      // 走到这里说明登记表与实现不同步（校验已挡掉非法组合）
      pushIssue(result, 'no-side-impl', { path: c.path, detail: `${caseCode(c.reason)} / ${choice}` });
    }

    // 采用远端：落到本机工作树
    for (const { c, both } of takeRemote) {
      const exists = ok(await git.run(['cat-file', '-e', `${ref}:${c.path}`]));
      // 四个条件合起来只表达一件事：「这需要一个新会话来容纳远端那一支」。
      // 内联成四合一的可读性太差，命名后一眼能看出这是"会话版的两版均保留"。
      const importAsNewSession = both && c.kind === 'session-log' && c.sessionId && exists;
      if (importAsNewSession) {
        const shaRes = await git.run(['rev-parse', `${ref}:${c.path}`]);
        const blob = ok(shaRes) ? await readBlob(gf, String(shaRes.out).trim()) : null;
        const newId = newSessionId();
        const newPath = blob ? duplicateSessionToDisk(blob, newId, path.basename(c.path)) : null;
        if (newPath) {
          const newRel = normRel(path.relative(home, newPath));
          await git.run(['add', '-f', '--', newRel]);
          registerSessionInWorkspace(c.sessionId, newId);
          result.both.push({ id: c.id, newSessionId: newId, newPath: newRel });
          log.info('resolve', `远端那一支已导入为新会话 ${newId}。`);
        } else {
          pushIssue(result, 'import-session-failed', { path: c.path });
          log.error('resolve', `${c.path}: 无法导入远端会话，「两版均保留」失败。`);
        }
        continue;
      }
      if (exists) {
        await git.run(['checkout', ref, '--', c.path]);
        log.info('resolve', `已把远端的 ${c.path} 写入本机。`);
      } else {
        fs.unlink(path.join(home, c.path));
        await git.run(['rm', '--cached', '--quiet', '--ignore-unmatch', '--', c.path]);
        log.info('resolve', `远端已删除 ${c.path}，本机也删除。`);
      }
      result.resolved.push({ id: c.id, choice: choiceMap.get(c.id) });
    }

    // 本机侧的结果要先落成一个提交：交付提交的父提交是本机 HEAD，
    // 不提交的话本机改动不会出现在"相对 base 的差异"里。
    const st = await git.run(['status', '--porcelain']);
    if (ok(st) && String(st.out).trim()) {
      const cm = await git.run(['commit', '-m', `${cfg.commitMessage}: 按裁决应用取回结果 (${ts()})`], { timeoutMs: 600000 });
      if (ok(cm)) log.done('resolve', '本机侧的裁决结果已提交。');
      else log.warn('resolve', `提交失败：${clip(cm.err || cm.out)}`);
    }

    // 删除类的决定要**记下来**，否则每次推送都会重问同一个删除
    for (const [k, v] of remember) setUnitDecision(k, v);

    // 本端优先的那些：重新构造交付提交并推送
    if (forced.size) {
      if (!deliverer) {
        pushIssue(result, 'deliverer-missing');
        return;
      }
      log.step('resolve', '将「本机优先」的条目重新交付至远端');
      const ctx = {
        repo: 'main',
        git: gf,
        ref,
        branch,
        kindLabel: '主数据',
        label: '主数据',
        // 显式选择优先于一切 —— 但仍在待裁决记录里的路径会命中 pathIsMuted，
        // 所以必须先让 forced 里的条目豁免（否则"交付删除"当场被自己静音）。
        forced,
        decisions: prefsDecisionMap(stores),
        ignore: (p) => pathIsMuted(p, 'main') && !forced.has(p),
        worktree: home,
        commitMessage: cfg.commitMessage,
      };
      const build = await deliverer.deliverWithRetry(log, ctx, () => fetchRemote(log));
      if (!build.ok) { pushIssue(result, 'redeliver-failed', { detail: build.error || '' }); return; }
      if (build.delivered?.length) result.resolved.push({ delivered: build.delivered });
      const stillHeld = (build.plan?.holds || []).length;
      if (stillHeld) pushIssue(result, 'still-held', { detail: `${stillHeld} 项` });
    }
  }

  return { resolveDeliveryUnits };
}
