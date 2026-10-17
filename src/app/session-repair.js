/**
 * 会话日志修复与中断恢复（app 层：只负责读盘、备份、写入、文案）。
 *
 * 纯判定在 domain：
 *   - `domain/session-guard.js` 的 `previewRepair` / `applyRepair` —— 截断到最后一个
 *     合法前缀（**唯一安全**的修法），以及 `classifySessionWrite` —— 写盘前判定；
 *   - `domain/session-log.js` 的 `inspectSessionLog` —— 写后复核。
 * 这里不重写任何截断逻辑，也不 import `node:fs`：磁盘一律走 FsPort。
 *
 * 规范来源：旧 `lib/engine.js` 的 `previewSessionRepair` / `repairSessionLog`（914–1000）
 * 与 `recoverInterruptedMerge`（1000–1042）。迁移时修掉的两个毛病写在各自函数上。
 */
import path from 'node:path';
import { ts } from '../shared/format.js';
import { normRel } from '../shared/paths.js';
import { isSessionLogRel } from '../shared/dsh-layout.js';
import { ok } from '../ports/git-port.js';
import { previewRepair, applyRepair, classifySessionWrite } from '../domain/session-guard.js';
import { inspectSessionLog } from '../domain/session-log.js';
import { MESSAGES } from '../shared/messages.js';

/** 兜底日志：没有 progress 也不该抛（恢复流程里最需要的是"别把原来的错误盖成 TypeError"）。 */
const NOOP_LOG = {
  push() {}, info() {}, step() {}, warn() {}, error() {}, done() {},
  since() { return []; }, last() { return null; }, all() { return []; },
};

/**
 * @param {{git:import('../ports/git-port.js').GitPort,
 *          fs:import('../ports/fs-port.js').FsPort,
 *          stores:import('../ports/stores-port.js').StoresPort,
 *          home:string,
 *          zstd:import('../ports/zstd-port.js').ZstdPort,
 *          progressFactory?:() => object}} deps
 *   `progressFactory` —— 调用方没传 progress 时用它造一个（例如 `reporter.createLog`）。
 */
export function createSessionRepair({ git, fs, stores, home, zstd, progressFactory }) {
  const g = (args, opts) => git.run(args, opts);

  const logFor = (progress) => progress
    || (typeof progressFactory === 'function' ? progressFactory() : NOOP_LOG);

  /** 路径校验：不是会话日志就明确拒绝（绝不拿别的文件去"截断"）。 */
  function resolveLogRel(rel) {
    const p = normRel(rel);
    if (!p || !isSessionLogRel(p)) return { ok: false, error: MESSAGES.NOT_SESSION_LOG };
    const abs = path.join(home, p);
    if (!fs.exists(abs)) return { ok: false, error: MESSAGES.NO_SUCH_FILE };
    return { ok: true, rel: p, abs };
  }

  /**
   * 预览「截断到最后一个合法前缀」会保留什么、丢掉什么。**只看不改。**
   *
   * 这是唯一安全的修复方式：不触碰任何 seq 编号，因此 `sourceEventSeqs` /
   * `throughSeq` 这类引用不会指向错误的事件。代价是对话会在某处提前结束。
   *
   * @returns {Promise<{ok:true, alreadyValid?:boolean, rel:string, totalRows:number,
   *                    keepRows?:number, dropRows?:number, firstProblem?:object,
   *                    problemCount?:number, droppedTypes?:string[],
   *                    droppedFrom?:number|null, droppedTo?:number|null, bytes?:number}
   *           | {ok:false, error:string}>}
   */
  async function preview(rel) {
    const found = resolveLogRel(rel);
    if (!found.ok) return found;
    const buf = fs.read(found.abs);
    if (!buf) return { ok: false, error: MESSAGES.NO_SUCH_FILE };
    const pv = previewRepair(buf, zstd);
    if (!pv.ok) return pv;
    // rel 由本层补回：domain 只看见字节
    return { ...pv, rel: found.rel };
  }

  /**
   * 截断到最后一个合法前缀：**先备份原件，再原子写，最后复核**。
   *
   * 修掉旧实现的两个毛病：
   *  (a) 旧 `repairSessionLog` 先 `previewSessionRepair()`（读一次盘），再为真正的
   *      截断重读一次 —— 两次读取之间 DSH 可能又追加了行，于是**备份的是第一次读到的
   *      内容、截断的是第二次读到的内容**（TOCTOU）。这里只读一次 `original`，
   *      预览、备份、截断全部基于同一份字节。
   *  (b) 旧的备份路径用 `sessionBackupDir()` 自己生成时间戳、而返回给用户的
   *      `backup` 又是另一次 `ts()` —— 文案里的路径与实际目录可能差一秒。
   *      这里 `ts()` 只调用一次并复用。
   *
   * 另外：第一处问题就在第 2 行时，截断后只剩表头，`validateSessionLog` 会判 `empty`
   * —— 那是"首个事件就损坏"，截断救不回来。旧实现在**写完盘之后**才发现这件事，
   * 留下一个更坏的文件。这里在写入之前就拦下，磁盘一个字节都不动。
   */
  async function repair(rel) {
    const found = resolveLogRel(rel);
    if (!found.ok) return found;
    const original = fs.read(found.abs);
    if (!original) return { ok: false, error: MESSAGES.NO_SUCH_FILE };

    const pv = previewRepair(original, zstd);
    if (!pv.ok) return pv;
    if (pv.alreadyValid) return { ok: true, rel: found.rel, alreadyValid: true };

    if (pv.keepRows < 2) {
      return {
        ok: false,
        error: '首个事件就损坏（第 2 行），截断后只剩表头、不再是合法日志 —— '
          + '截断无法修复这份日志，请从备份或远端恢复。磁盘未做任何改动。',
      };
    }

    const applied = applyRepair(original, zstd);
    if (!applied.ok) return { ok: false, error: applied.error };

    // 先在内存里复核，通过了才落盘 —— 保证磁盘上永远不出现"更坏的文件"。
    const inMemory = inspectSessionLog(applied.buf, zstd);
    if (!inMemory.ok) {
      return { ok: false, error: `截断结果未通过校验（${inMemory.problems[0]?.reason || 'unknown'}），磁盘未做任何改动。` };
    }

    // 时间戳只取一次：备份目录与文案里的路径必须是同一个
    const stamp = ts();
    const backup = path.join(stores.backupDir(stamp), found.rel);
    fs.mkdirp(path.dirname(backup));
    // 原件逐字节留存（原子写：备份本身也不允许写一半）
    fs.writeAtomic(backup, original);

    fs.writeAtomic(found.abs, applied.buf);

    const after = inspectSessionLog(fs.read(found.abs), zstd);
    if (!after.ok) {
      return {
        ok: false,
        error: `修复后仍未通过校验（${after.problems[0]?.reason || 'unknown'}）；原件在 ${backup}`,
        backup,
      };
    }

    return {
      ok: true,
      rel: found.rel,
      keptRows: applied.keptRows,
      droppedRows: applied.droppedRows,
      rowCount: after.rowCount,
      backup,
    };
  }

  /**
   * 上一次操作中途被打断（git 停在合并中）时，恢复到操作前的状态。
   *
   * 不能直接 `git merge --abort` 了事：它会把工作树重置回 HEAD，而 HEAD 是中断前
   * 那次快照，之后 DSH 又往会话日志里追加过行 —— 那些行会一起丢掉。所以先把
   * 「比 HEAD 新的会话日志」读进内存，回退之后再按 `classifySessionWrite` 判定放回
   * （只增不减：磁盘上已是超集就保持不动，写回旧版本一律禁止）。
   *
   * @param {object} [progress] ProgressLogPort（缺省用 `progressFactory()` 或空实现）
   * @returns {Promise<{recovered:boolean, error?:string}>}
   */
  async function recoverInterruptedMerge(progress) {
    const log = logFor(progress);
    const gitdir = path.join(home, '.git');
    if (!fs.exists(path.join(gitdir, 'MERGE_HEAD'))) return { recovered: false };

    log.warn('start', '检测到上一次操作被中断（仓库停在合并中），正在恢复到操作前的状态…');

    // 1) 抢救：工作树里与 HEAD 不同的会话日志（合并可能会把它们重置掉）
    const newer = new Map();
    const diff = await g(['diff', '--name-only', 'HEAD', '--', 'sessions'], { timeoutMs: 300000 });
    const paths = ok(diff) ? String(diff.out).split('\n').map((x) => x.trim()).filter(Boolean) : [];
    for (const rel of paths) {
      if (!isSessionLogRel(rel)) continue;
      const buf = fs.read(path.join(home, rel));
      if (buf) newer.set(normRel(rel), buf);
    }

    // 2) 回退到合并前
    const abort = await g(['merge', '--abort'], { timeoutMs: 600000 });
    if (!ok(abort)) {
      const error = `回退失败：${String(abort.err || abort.code).trim()}；请手动检查 ${gitdir} 的状态。`;
      log.error('start', error);
      return { recovered: false, error };
    }

    // 3) 放回被抢救的内容 —— 只有"磁盘上那一版更旧"时才写（只增不减）
    for (const [rel, intended] of newer) {
      const disk = fs.read(path.join(home, rel));
      const safe = classifySessionWrite(intended, disk, zstd);
      if (safe.mode !== 'write') continue;
      fs.writeAtomic(path.join(home, rel), safe.buf);
    }
    if (newer.size) log.warn('start', `已保留 ${newer.size} 个在中断期间追加过内容的会话日志。`);
    log.warn('start', '已恢复到操作前的状态。');
    return { recovered: true };
  }

  return { preview, repair, recoverInterruptedMerge };
}
