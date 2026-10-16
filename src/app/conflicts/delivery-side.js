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
import { readBlob, ok } from '../git.js';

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
      const isDelete = DELETE_REASONS.includes(String(c.reason));
      const key = decisionKey(c.repo, c.path);

      if (isDelete) {
        // 删除类：同一个选项在不同状态下的含义不同，必须按 reason 精确执行
        remember.set(key, choice);
        // 远端可能早就没有这个文件了（别的机器先删过，或这条记录已经过期）。
        // 那时再"交付删除"无事可做，会让整次裁决以"无可交付内容"失败。
        const goneFromRemote = async () => !ok(await git.run(['cat-file', '-e', `${ref}:${c.path}`]));

        if (c.reason === 'delete-local') {          // 本机删了、main 没动
          if (choice === 'delete') {
            if (await goneFromRemote()) log.info('resolve', `${c.path}：远端已经没有它了，无需再交付删除。`);
            else { forced.set(c.path, 'delete'); log.info('resolve', `${c.path}：将删除同步至远端。`); }
          } else log.info('resolve', `${c.path}：远端保持原样，本机继续不含该文件。`);
        } else if (c.reason === 'delete-modify') {  // 本机删了、main 又改了
          if (choice === 'delete') {
            if (await goneFromRemote()) log.info('resolve', `${c.path}：远端已经没有它了，无需再交付删除。`);
            else { forced.set(c.path, 'delete'); log.info('resolve', `${c.path}：保留删除，并同步至远端。`); }
          } else { takeRemote.push({ c, both: false }); log.info('resolve', `${c.path}：采用远端版本。`); }
        } else if (c.reason === 'modify-delete') {  // main 删了、本机又改了
          if (choice === 'keep') { forced.set(c.path, 'ours'); log.info('resolve', `${c.path}：保留本机版本并推送至远端。`); }
          else { takeRemote.push({ c, both: false }); log.info('resolve', `${c.path}：接受删除，本机同时删除。`); }
        } else {                                   // remote-deleted：main 删了、本机没动
          if (choice === 'delete') { takeRemote.push({ c, both: false }); log.info('resolve', `${c.path}：本机同时删除。`); }
          else log.info('resolve', `${c.path}：本机保留，远端保持已删除。`);
        }
        continue;
      }

      if (choice === 'local') {
        // 「保留本机」= 把本机这一版交付给 main，**不是删除**
        forced.set(c.path, 'ours');
        log.info('resolve', `${c.path}：按裁决将本机版本交付至远端。`);
        continue;
      }
      if (choice === 'remote') {
        takeRemote.push({ c, both: false });
        log.info('resolve', `${c.path}：采用远端版本覆盖本机。`);
        continue;
      }
      if (choice === 'both') {
        forced.set(c.path, 'ours');
        takeRemote.push({ c, both: true });
        log.info('resolve', `${c.path}：本机版本交付至远端，同时将远端版本保留到本机。`);
        continue;
      }
      // keep / 未知选择：什么都不做（main 保持原样，本机保持原样）
    }

    // 采用远端：落到本机工作树
    for (const { c, both } of takeRemote) {
      const exists = ok(await git.run(['cat-file', '-e', `${ref}:${c.path}`]));
      if (both && c.kind === 'session-log' && c.sessionId && exists) {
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
          result.errors.push(`${c.path}: 无法将远端会话导入为新会话（日志无法解析）。`);
          log.error('resolve', `${c.path}: 无法导入远端会话，「两边都留」失败。`);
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
        result.errors.push('没有可用的交付器（deliverer），无法把「本机优先」的裁决交付到远端。');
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
      if (!build.ok) { result.errors.push(build.error || '重新交付失败'); return; }
      if (build.delivered?.length) result.resolved.push({ delivered: build.delivered });
      const stillHeld = (build.plan?.holds || []).length;
      if (stillHeld) result.errors.push(`还有 ${stillHeld} 项在重新交付时仍无法自动处理`);
    }
  }

  return { resolveDeliveryUnits };
}
