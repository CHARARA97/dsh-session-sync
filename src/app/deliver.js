/**
 * 交付原语 —— 「把一个仓库里本机能交付的单元推给它的远端分支」。
 *
 * push 主数据、push 工作区、以及裁决侧"保留本机/同步删除"的重新交付，
 * 走的都是这一条路。抽出来的意义：**只增不减**的保险、双父提交、
 * 临时索引、被拒重建这些不变量只有一份实现。
 *
 * 每次 `deliver` 都重新读快照、重新算计划 —— 远端动了，计划就得重算。
 */
import path from 'node:path';
import { readSnapshot } from './snapshot.js';
import { buildPlan } from '../domain/plan.js';
import { buildDeliveryCommit } from './delivery-commit.js';
import { pushDelivery } from './delivery-commit.js';
import { readBlob } from './git-read.js';
import { createThreeWayMerge } from './text-merge.js';

/**
 * @param {{git:object, fs:object, stores:object, home:string,
 *          zstd:import('../ports/zstd-port.js').ZstdPort}} deps
 */
export function createDeliverer({ git, fs, stores, home, zstd }) {
  // 三路合并只在临时文件上做，与具体仓库无关；cwd 取主仓库即可
  const threeWay = createThreeWayMerge({ git: (args, opts) => git.run(args, opts), fs, tmpDir: stores.tmpDir() });

  /**
   * 读快照 + 算计划。
   * @param {object} progress ProgressLog
   * @param {object} ctx 见 deliver 的说明
   */
  async function planFor(progress, ctx) {
    const snap = await readSnapshot({
      git: ctx.git,
      ref: ctx.ref,
      repo: ctx.repo,
      ignore: ctx.ignore || (() => false),
      decisions: ctx.decisions || new Map(),
      forced: ctx.forced || new Map(),
      onNote: (level, text) => (level === 'warn' ? progress.warn : progress.info).call(progress, 'unit', text),
    });
    if (!snap.ok) return { ok: false, error: snap.error };
    if (snap.noRemote) return { ok: true, noRemote: true };
    if (snap.noLocal) return { ok: true, noLocal: true };

    const worktree = ctx.worktree || home;
    const plan = await buildPlan(snap.snapshot, 'push', {
      readBlob: (sha) => readBlob(ctx.git, sha),
      readLocal: (rel) => fs.read(path.join(worktree, rel)),
      threeWayMerge: threeWay.merge,
      zstd,
    });
    return { ok: true, snapshot: snap, plan };
  }

  /**
   * 算计划 → 构造交付提交（不推送）。
   * @param {object} progress
   * @param {object} ctx { repo, git, ref, branch, kindLabel, label, decisions, forced,
   *                       ignore, worktree, commitMessage }
   */
  async function build(progress, ctx) {
    const planned = await planFor(progress, ctx);
    if (!planned.ok) return planned;
    if (planned.noRemote) return { ok: true, noRemote: true };
    if (planned.noLocal) return { ok: true, noLocal: true, commit: null, delivered: [] };

    const { snapshot, plan } = planned;
    for (const note of plan.notes) {
      const fn = note.level === 'error' ? progress.error : note.level === 'warn' ? progress.warn : progress.info;
      fn.call(progress, note.stage, note.text);
    }
    for (const h of plan.holds) {
      progress.warn('unit', `${ctx.kindLabel} ${h.unit.path}：停手等裁决（${h.reason}）；交付树保留远端版本。`);
    }

    const built = await buildDeliveryCommit({
      git: ctx.git,
      fs,
      tmpDir: stores.tmpDir(),
      overlays: plan.overlays,
      remoteHead: snapshot.remoteHead,
      localHead: snapshot.localHead,
      commitMessage: ctx.commitMessage,
      label: ctx.kindLabel,
      log: progress,
    });
    if (!built.ok) return built;
    return { ok: true, snapshot, plan, ...built };
  }

  /**
   * 构造并推送；被拒就重新 fetch + 重建。
   * `refetch` 由调用方提供（主仓库与工作区的 fetch 目标不同）。
   */
  async function deliverWithRetry(progress, ctx, refetch, attempts = 2) {
    return pushDelivery({
      git: ctx.git,
      branch: ctx.branch,
      log: progress,
      attempts,
      build: () => build(progress, ctx),
      refetch,
    });
  }

  return { planFor, build, deliverWithRetry };
}
