/**
 * 交付提交（delivery commit）—— 推送方向的**唯一写原语**。
 *
 * 不变量（有单测盯着，别改）：
 *  1. **不碰本机工作树、不碰本机 HEAD、不碰真实 index**。全部动作发生在一个
 *     临时 `GIT_INDEX_FILE` 上。这就是"推送永远不强迫你拉取"的实现方式。
 *  2. 交付提交必须**双父**：`commit-tree <tree> -p <remoteHead> -p <localHead>`。
 *     单父的话本机 HEAD 永远不会成为 main 的祖先 → 本机永久分叉 →
 *     merge-base 不前进 → 每次推送都要重新交付累积的全部改动，
 *     而且本机再也无法用快进追上。
 *  3. 交付树与远端树完全相同时**不推送**（只报告待裁决项）。
 *  4. 推送被拒（远端又动了）→ 重新 fetch、重建、重试。
 *
 * 起点是**远端树**而不是本机树：main 是立即可信的，交付只是往上叠加本端改得动的单元。
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { clip, ts } from '../../shared/format.js';
import { logTransfer } from '../log-transfer.js';

const REJECTED = /non-fast-forward|fetch first|\[rejected\]|stale info|cannot lock ref/i;

/**
 * 构造交付提交对象（不推送）。
 *
 * @param {{git:(args:string[],opts?:object)=>Promise<object>, fs:object, tmpDir:string,
 *          overlays:Array<{unit:{path:string}, content:Buffer|null, mode?:string}>,
 *          remoteHead:string, localHead:string, commitMessage:string, label?:string,
 *          log:object}} deps
 * @returns {Promise<{ok:true, commit:string|null, tree?:string, message?:string,
 *                    delivered:string[], nothingNew?:boolean} | {ok:false, error:string}>}
 */
export async function buildDeliveryCommit({
  git, fs, tmpDir, overlays, remoteHead, localHead, commitMessage, label = '主数据', log,
}) {
  if (!overlays.length) return { ok: true, commit: null, delivered: [], nothingNew: true };

  const idx = path.join(tmpDir, 'deliver-index-' + randomUUID().slice(0, 8));
  // 所有 git 调用都带上这个临时索引：真实 index 一个字节都不动
  const gi = (args, opts = {}) => git(args, { ...opts, env: { GIT_INDEX_FILE: idx } });

  try {
    const rt = await gi(['read-tree', remoteHead]);
    if (rt.code !== 0) return { ok: false, error: `read-tree 失败：${clip(rt.err || rt.code)}` };

    for (const ov of overlays) {
      if (ov.content === null) {
        await gi(['update-index', '--force-remove', '--', ov.unit.path]);
        continue;
      }
      const h = await git(['hash-object', '-w', '--stdin'], { stdin: ov.content, timeoutMs: 120000 });
      if (h.code !== 0) return { ok: false, error: `hash-object 失败：${clip(h.err || h.code)}` };
      const up = await gi([
        'update-index', '--add', '--cacheinfo',
        `${ov.mode || '100644'},${String(h.out).trim()},${ov.unit.path}`,
      ]);
      if (up.code !== 0) return { ok: false, error: `update-index 失败：${clip(up.err || up.code)}` };
    }

    const wt = await gi(['write-tree']);
    if (wt.code !== 0) return { ok: false, error: `write-tree 失败：${clip(wt.err || wt.code)}` };
    const tree = String(wt.out).trim();

    const remoteTree = await git(['rev-parse', `${remoteHead}^{tree}`]);
    if (remoteTree.code === 0 && String(remoteTree.out).trim() === tree) {
      log?.info?.('deliver', `${label}：交付树与远端一致，没有需要推送的改动。`);
      return { ok: true, commit: null, delivered: [], nothingNew: true };
    }

    const message = `${commitMessage}: 交付 ${overlays.length} 项改动到 ${label} (${ts()})`;
    // 双父：远端 + 本机 HEAD。缺了第二个父，本机就永远追不上 main。
    const ct = await git(['commit-tree', tree, '-p', remoteHead, '-p', localHead, '-m', message], { timeoutMs: 120000 });
    if (ct.code !== 0) return { ok: false, error: `commit-tree 失败：${clip(ct.err || ct.code)}` };

    return {
      ok: true,
      commit: String(ct.out).trim(),
      tree,
      message,
      delivered: overlays.map((o) => o.unit.path),
    };
  } finally {
    try { fs.unlink(idx); } catch { /* 临时索引清理失败不影响结果 */ }
  }
}

/**
 * 构造并推送；被拒就重新 fetch + 重建。
 *
 * @param {{git, branch:string, build:()=>Promise<object>, refetch:()=>Promise<{ok:boolean,error?:string}>,
 *          log:object, attempts?:number}} deps
 *   `build` 每次调用都应重新读快照并重新算计划 —— 远端动了，计划就得重算。
 */
export async function pushDelivery({ git, branch, build, refetch, log, attempts = 2 }) {
  for (let i = 0; i < attempts; i += 1) {
    const built = await build();
    if (!built.ok) return built;
    if (!built.commit) return built;

    log.info('deliver', `已构造交付提交 ${built.commit.slice(0, 7)}（${built.delivered.length} 项改动）。`);
    const p = await git(['push', 'origin', `${built.commit}:refs/heads/${branch}`, '--progress'], {
      timeoutMs: 1800000,
      onStderr: (d) => logTransfer(log, 'push', d),
    });
    if (p.code === 0) return built;

    if (!REJECTED.test(p.err || '')) {
      return { ok: false, error: `push 失败：${clip(p.err || p.code)}` };
    }
    log.warn('deliver', `推送被拒（远端已更新），重新读取并重建交付提交（第 ${i + 1} 次）`);
    const again = await refetch();
    if (!again.ok) return { ok: false, error: again.error };
  }
  return { ok: false, error: '推送持续被拒，请稍后重试。' };
}
