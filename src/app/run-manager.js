/**
 * 一次同步操作的运行管理：单任务闸门 + 生命周期 + 结束行着色。
 *
 * 同一时刻只允许一个操作（`busy`）。这不是洁癖：推送与取回都会写本机文件、
 * 动远端分支，两个同时跑会互相踩。
 *
 * 结束那一行的颜色必须跟结果一致 —— 旧实现无论成败都走 `done`（绿色），
 * 于是"2 个工作区失败"被显示成成功色。
 */
import { randomUUID } from 'node:crypto';
import { summarize } from './summarize.js';
import { operationOk } from '../domain/outcomes.js';
import { MESSAGES } from '../shared/messages.js';

/**
 * @param {{git:object, stores:object, reporter:object,
 *          recoverInterruptedMerge:(progress:object)=>Promise<object>,
 *          push:(run:object, opts:object)=>Promise<object>,
 *          pull:(run:object, opts:object)=>Promise<object>}} deps
 */
export function createRunManager({ git, stores, reporter, recoverInterruptedMerge, push, pull }) {
  let currentRun = null;
  let lastRun = null;
  let inFlight = null;

  const manager = {
    get busy() { return Boolean(inFlight); },
    get currentRun() { return currentRun; },
    get lastRun() { return lastRun; },

    /** 同步等待的入口（agent 工具、内部调用）：resolve 出结果 */
    execute(opts) {
      if (inFlight) {
        return Promise.resolve({
          ok: false,
          error: MESSAGES.BUSY,
          runId: currentRun?.runId || null,
        });
      }

      const run = reporter.createRun({
        runId: randomUUID(),
        direction: opts.direction,
        scope: opts.scope,
        reason: opts.reason || '',
      });
      currentRun = run;

      const p = (async () => {
        try {
          const cfg = stores.loadConfig();
          if (git.gitMissing()) throw new Error(MESSAGES.GIT_MISSING);
          const probe = await git.run(['--version'], { timeoutMs: 20000 });
          if (probe.code !== 0) throw new Error(MESSAGES.GIT_MISSING);

          // 上一次可能被中断（合并停在半路）—— 先恢复干净再开始
          await recoverInterruptedMerge(run.progress);

          run.progress.step('start', `${opts.direction === 'push' ? '推送（本机 → 远端）' : '取回（远端 → 本机）'}开始：范围 ${opts.scope === 'all' ? '全部会话' : '选中的会话'}`);

          const result = opts.direction === 'push'
            ? await push(run, opts, cfg)
            : await pull(run, opts, cfg);

          run.result = result;
          // 把结果里的错误提到 run 上：界面读的是 run.error，
          // 不提上来就会出现「工作区失败了但卡片写着成功」。
          if (result.error) run.error = result.error;

          const endText = summarize(result);
          if (result.hardError || (result.error && !(result.conflicts || []).length)) {
            run.progress.error('end', endText);
          } else if (result.error || (result.conflicts || []).length) {
            run.progress.warn('end', endText);
          } else {
            run.progress.done('end', endText);
          }
          // 「这次算不算成功」只有一处判定：主数据 + 工作区结果统一看
          return { ok: operationOk(result), runId: run.runId, result };
        } catch (e) {
          const msg = String(e?.message || e);
          run.error = msg;
          run.progress.error('end', msg);
          return { ok: false, runId: run.runId, error: msg };
        } finally {
          run.running = false;
          run.finishedAt = Date.now();
          lastRun = run;
          inFlight = null;
        }
      })();

      inFlight = p;
      return p;
    },

    /** 供 HTTP `/run` 用：立即返回 runId，操作在后台继续 */
    start(opts) {
      if (inFlight) {
        return { ok: false, error: MESSAGES.BUSY, runId: currentRun?.runId || null };
      }
      const started = manager.execute(opts); // 故意不 await
      const runId = currentRun?.runId || null;
      started.catch(() => { /* 错误已经写进 run */ });
      return { ok: true, runId };
    },

    /** 操作期间外部只读地拿运行摘要（给 /api/ping、/api/progress） */
    summary() {
      const run = currentRun && currentRun.running ? currentRun : lastRun;
      return run ? run.summary() : null;
    },
  };

  return manager;
}
