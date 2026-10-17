/**
 * 显式强制覆盖单个单元（`mode='pull'` 用远端覆盖本机 / `mode='push'` 用本机覆盖远端）。
 *
 * 为什么单独一层：「强制覆盖」本身就是一种显式裁决 —— 它会先把该路径从待裁决
 * 记录里摘掉，再要么改本机工作树、要么重跑交付。这条路径既不属于取回侧也不属于
 * 推送侧，混进任一侧都会让那边的语义变浑。
 */
import path from 'node:path';
import { normRel } from '../../shared/paths.js';
import { ts, clip } from '../../shared/format.js';
import { ok } from '../git.js';
import { MESSAGES } from '../../shared/messages.js';
import { FORCE_MODES } from '../../domain/outcomes.js';

/**
 * @param {{git:object, fs:object, stores:object, home:string, deliverer:object,
 *          gf:Function, currentCfg:Function, newLog:Function, fetchRemote:Function,
 *          pathIsMuted:Function, conflictStore:object, prefs:object}} deps
 */
export function createForce({
  git, fs, stores, home, deliverer, gf, currentCfg, newLog,
  fetchRemote, pathIsMuted, conflictStore, prefs,
}) {
  const { recordHeldUnits } = conflictStore;
  const prefsDecisionMap = prefs.decisionMap;

  /**
   * 显式强制覆盖单个单元。
   *   mode='pull' → 无条件用 main 的版本覆盖本机这一份（不看本机改动）
   *   mode='push' → 无条件把本机这一份交付给 main（不看 main 的改动）
   *
   * 「强制覆盖」本身就是一种显式裁决：先把这个路径从待裁决记录里摘掉。
   */
  async function forceUnit(relPath, mode) {
    const p = normRel(relPath);
    if (!p) return { ok: false, error: '缺少路径。' };
    // 方向取值只认登记表里的两个（不再内联写 if）
    if (!Object.hasOwn(FORCE_MODES, String(mode))) return { ok: false, error: MESSAGES.FORCE_MODE };

    const cleared = stores.clearPendingForPath('main', p);
    const cfg = currentCfg();
    const branch = cfg.branch || 'main';
    const ref = `refs/remotes/origin/${branch}`;
    const log = newLog();

    const fetched = await fetchRemote(log);
    if (!fetched.ok) return { ok: false, error: fetched.error, log: log.all() };

    if (mode === 'pull') {
      const exists = await git.run(['cat-file', '-e', `${ref}:${p}`]);
      if (ok(exists)) {
        const co = await git.run(['checkout', ref, '--', p]);
        if (!ok(co)) return { ok: false, error: `采用远端失败：${clip(co.err || co.code)}`, log: log.all() };
      } else {
        fs.unlink(path.join(home, p));
        await git.run(['rm', '--cached', '--quiet', '--ignore-unmatch', '--', p]);
      }
      await git.run(['add', '-A', '--', p]);
      const st = await git.run(['status', '--porcelain', '--', p]);
      if (ok(st) && String(st.out).trim()) {
        await git.run(['commit', '-m', `${cfg.commitMessage}: 强制采用远端版本 ${p} (${ts()})`, '--', p], { timeoutMs: 300000 });
      }
      log.done('force', `${p}：已用远端版本覆盖本机。`);
      return { ok: true, mode, path: p, clearedPending: cleared, log: log.all() };
    }

    // 强制交付前先把这一份的本机改动提交进本端历史 —— 否则它不会出现在
    // 「本机相对 base 的改动」里，交付树也就无从叠加。
    await git.run(['add', '-A', '--', p]);
    const st0 = await git.run(['status', '--porcelain', '--', p]);
    if (ok(st0) && String(st0.out).trim()) {
      await git.run(['commit', '-m', `${cfg.commitMessage}: 强制交付前的本机快照 ${p} (${ts()})`, '--', p], { timeoutMs: 300000 });
    }

    if (!deliverer) return { ok: false, error: '没有可用的交付器（deliverer），无法强制交付。', log: log.all() };

    const store = stores.createPending();
    const forced = new Map([[p, 'ours']]);
    const ctx = {
      repo: 'main',
      git: gf,
      ref,
      branch,
      kindLabel: '主数据',
      label: '主数据',
      forced,
      decisions: prefsDecisionMap(stores),
      ignore: (x) => pathIsMuted(x, 'main') && !forced.has(x),
      worktree: home,
      commitMessage: cfg.commitMessage,
    };
    const build = await deliverer.deliverWithRetry(log, ctx, () => fetchRemote(log));
    if (!build.ok) return { ok: false, error: build.error || '交付失败', log: log.all() };
    if (build.plan) await recordHeldUnits(log, store, build.plan, { repo: 'main', git: gf, label: '主数据' });
    if (!build.delivered?.length) return { ok: false, error: '无可交付内容（本机可能与远端一致）。', log: log.all() };
    log.done('force', `${p}：已用本机版本覆盖远端。`);
    return { ok: true, mode, path: p, delivered: build.delivered, clearedPending: cleared, log: log.all() };
  }

  return { forceUnit };
}
