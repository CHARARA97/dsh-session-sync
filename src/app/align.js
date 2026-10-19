/**
 * 重新对齐（纯快进）。
 *
 * 「本机的 main 不是我的分支」：交付之后本机总是落后，落后的提交里也包含自己刚推上去的
 * 那批。所以界面不按分支术语说话，而是提供这个永远安全、不产生合并提交的动作。
 */
import { firstLine } from '../shared/format.js';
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
    if (!ok(remote)) return { ok: false, error: '远端尚无可用分支。' };
    if (!ok(local)) return { ok: false, error: '本机尚无提交。' };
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

    // 先数清两边各有多少独有提交。
    //
    // 这一步必须在 snapshotLocalState **之前**：分叉时快进必然失败，而先做快照
    // 会留下一个孤立的本机提交 —— 本来只是"落后"，一按对齐就变成了"分叉"，
    // 之后连取回都得多绕一步。真实事故就是这么产生的（远端一个空合并提交、
    // 本机一个孤立的「取回前的本机快照」，两边各领先 1）。
    const counts = await gitFor(['rev-list', '--left-right', '--count', `${ref}...HEAD`]);
    const [behind = 0, ahead = 0] = ok(counts)
      ? String(counts.out).trim().split(/\s+/).map(Number)
      : [0, 0];
    if (ahead > 0 && behind > 0) {
      return {
        ok: false,
        error: `本机有 ${ahead} 个远端没有的提交、远端有 ${behind} 个本机没有的提交，`
          + '两边已经分叉，纯快进不可能成功。请改用「开始取回」：'
          + '它会保留本机提交，并把远端那部分合并进来。',
      };
    }

    // 快进会改写工作树：先把本机改动固定成一个快照（只提交，不推送）
    const clean = await gitFor(['status', '--porcelain']);
    if (ok(clean) && String(clean.out).trim()) {
      await repoSetup.snapshotLocalState(log, cfg, { gitFor, kindLabel: '主数据' });
    }

    const ff = await gitFor(['merge', '--ff-only', ref], { timeoutMs: 900000 });
    if (!ok(ff)) {
      // git 的快进失败会把整段 advice 都喷出来（满屏「提示：」），
      // 只取第一行有用的，别把噪音塞给用户。
      return { ok: false, error: `纯快进失败：${firstLine(String(ff.err || ff.out || ff.code))}` };
    }
    return { ok: true, outcome: 'aligned' };
  }

  return { alignToRemote };
}
