/**
 * 重新对齐（纯快进）。
 *
 * 「本机的 main 不是我的分支」：交付之后本机总是落后，落后的提交里也包含自己刚推上去的
 * 那批。所以界面不按分支术语说话，而是提供这个永远安全、不产生合并提交的动作。
 */
import { clip } from '../shared/format.js';
import { ok } from '../ports/git-port.js';

/** 没有 progress 时的空实现（对齐是只读为主的动作，不一定有 Run） */
const NOOP_LOG = {
  info() {}, step() {}, warn() {}, error() {}, done() {},
  last: () => null, all: () => [], since: () => [],
};

/**
 * @param {{git:object, stores:object, repoSetup:object}} deps
 */
export function createAlign({ git, stores, repoSetup }) {
  /**
   * @param {object} [progress] ProgressLog（可省）
   */
  async function alignToRemote(progress = null) {
    const log = progress || NOOP_LOG;
    const cfg = stores.loadConfig();
    const gitFor = (args, o) => git.run(args, o);
    const ref = `refs/remotes/origin/${cfg.branch}`;

    const fetched = await repoSetup.fetchMain(log, cfg);
    if (!fetched.ok) return { ok: false, error: fetched.error };

    const local = await gitFor(['rev-parse', '--verify', 'HEAD']);
    const remote = await gitFor(['rev-parse', '--verify', ref]);
    if (!ok(remote)) return { ok: false, error: '远端还没有可对齐的分支。' };
    if (!ok(local)) return { ok: false, error: '本机还没有任何提交。' };
    if (String(local.out).trim() === String(remote.out).trim()) return { ok: true, outcome: 'upToDate' };

    // 远端已经是本机的祖先 → 本机包含远端全部内容（领先的那些是本机自己已交付的记录）
    const remoteInLocal = await gitFor([
      'merge-base', '--is-ancestor', String(remote.out).trim(), String(local.out).trim(),
    ]);
    if (ok(remoteInLocal)) {
      const counts = await gitFor(['rev-list', '--left-right', '--count', `${ref}...HEAD`]);
      const [behind, ahead] = ok(counts) ? String(counts.out).trim().split(/\s+/).map(Number) : [0, 0];
      return { ok: true, outcome: 'upToDate', ahead: ahead || 0, behind: behind || 0 };
    }

    // 快进会改写工作树：先把本机改动固定成一个快照（只提交，不推送）
    const clean = await gitFor(['status', '--porcelain']);
    if (ok(clean) && String(clean.out).trim()) {
      await repoSetup.snapshotLocalState(log, cfg, { gitFor, kindLabel: '主数据' });
    }

    const ff = await gitFor(['merge', '--ff-only', ref], { timeoutMs: 900000 });
    if (!ok(ff)) {
      return { ok: false, error: `纯快进失败（本机有远端没有的提交）：${clip(ff.err || ff.code)}` };
    }
    return { ok: true, outcome: 'aligned' };
  }

  return { alignToRemote };
}
