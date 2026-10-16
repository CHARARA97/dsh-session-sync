/**
 * 「会话日志只增不减」不变量的**唯一所有者**（P1b）。
 *
 * DSH 一直在往日志里追加。同步操作（合并 / 覆盖 / 写回 / 截断）如果拿着较早读到的
 * 内容整文件覆盖，就会把刚追加的行抹掉；而持有该会话的宿主随后按自己内存里的 seq
 * 继续写 —— 日志于是出现 seq 断点，再也解不开。
 * （真实事故：seq 2791 后面直接接了 1789；3905 行的日志被一次取回覆盖成 3714 行。）
 *
 * 本模块把旧 `SyncEngine` 里分散的四个判据收成纯函数：
 *   - `classifySessionWrite` 写盘前：要写的内容能不能写；
 *   - `isSuperset` / `shrinksLocal` 交付树与快进前的预检；
 *   - `verifyAfterWrite` 任何 git 写入之后的复核；
 *   - `previewRepair` / `applyRepair` 已经损坏时**唯一安全**的修法（截断）。
 *
 * 纯 domain：不读文件、不写文件、不读时钟、不 import `node:` 内置模块或第三方包。
 * 磁盘内容与 zstd 端口都由调用方传入。规范来源：旧 `lib/engine.js` 914–1132 行。
 */
import {
  decodeSessionLog, validateSessionLog, inspectSessionLog, mergeSessionLog, encodeSessionText,
} from './session-log.js';

/**
 * 写盘前的安全判定：`intended` 这份内容能不能覆盖磁盘上的 `disk`。
 *
 * 判定顺序**照抄旧 `sessionLogSafeBuf`**（engine.js 1054–1065）：
 *   1. 磁盘上没有这一份 → `write`（没有任何已存在的内容可丢）；
 *   2. 与 intended 完全相同 → `same`；
 *   3. `mergeSessionLog(disk, intended)` 解不开 → `conflict`（保留磁盘内容，交给裁决）；
 *   4. 结果是 `theirs`（intended 是磁盘内容的超集）→ `write`；
 *   5. 其余（`ours` = 磁盘才是超集、`equal`）→ `keep-disk`：要写的是旧版本，绝不能写。
 *
 * @param {Buffer} intended 打算写下去的字节
 * @param {Buffer|null} disk 磁盘上现有的字节（读不到传 null）
 * @param {object|null} zstd
 * @returns {{mode:'same'|'write'|'keep-disk'|'conflict', buf:Buffer}}
 */
export function classifySessionWrite(intended, disk, zstd = null) {
  // 旧实现把"读不到 / 磁盘没有这一份"当作 write，而不是 same —— 语义是
  // 「可以写」，不是「无需写」。新 API 让调用方把 disk 读好再传进来，判定保持不变。
  if (!Buffer.isBuffer(disk)) return { buf: intended, mode: 'write' };
  if (disk.equals(intended)) return { buf: disk, mode: 'same' };
  const m = mergeSessionLog(disk, intended, zstd);
  if (!m.ok) return { buf: disk, mode: 'conflict' };
  // m.mode === 'theirs' → intended 是超集，可以写；
  // m.mode === 'ours'   → 磁盘上是超集，说明要写的是旧版本，绝不能写。
  return m.mode === 'theirs' ? { buf: intended, mode: 'write' } : { buf: disk, mode: 'keep-disk' };
}

/**
 * `candidate` 是否把 `local` 全部包含进去（即 candidate 是 local 的超集）。
 *
 * 判据：`mergeSessionLog(local, candidate)` 为 ok 且 mode 为 `theirs` 或 `equal`。
 * 这是**交付树的最后一道保险**用的判据：交付树里那一版但凡不是本机磁盘内容的超集，
 * 就改用本机内容交付，否则本机已有的行会被回退给远端。
 *
 * @param {Buffer} candidate 待判定的版本（例如交付树里的那一版）
 * @param {Buffer} local 本机版本
 * @param {object|null} zstd
 * @returns {boolean}
 */
export function isSuperset(candidate, local, zstd = null) {
  if (!Buffer.isBuffer(candidate) || !Buffer.isBuffer(local)) return false;
  if (candidate.equals(local)) return true;
  const m = mergeSessionLog(local, candidate, zstd);
  return Boolean(m.ok) && m.mode === 'theirs';
}

/**
 * 用 `remote` 覆盖 `local` 会不会丢掉本机已有的内容（即 remote 不是 local 的超集）。
 *
 * 快进会把工作树换成远端那一版：只有远端是本机现有内容的**超集**才算安全，
 * 其余（更旧、分叉、解析不了、远端干脆没有这一份）一律不安全。
 * 本机不存在这一份 → `false`（没有内容可丢）。
 *
 * 注意这是"保守"判据：远端缺这一份时返回 true，调用方会因此改走逐条保护合并 ——
 * 安全方向，不会误放行一次会截断日志的快进。
 *
 * @param {Buffer|null} local
 * @param {Buffer|null} remote
 * @param {object|null} zstd
 * @returns {boolean}
 */
export function shrinksLocal(local, remote, zstd = null) {
  if (!Buffer.isBuffer(local)) return false;   // 本机没有这一份 → 谈不上变短
  if (!Buffer.isBuffer(remote)) return true;   // 远端没有内容可覆盖 → 会丢掉本机
  return !isSuperset(remote, local, zstd);
}

/**
 * 任何 git 写入（快进 / 合并 / 恢复 / 写回截断结果）之后对**单个文件**的复核。
 *
 * 两条都要满足：
 *   1. 结果是**合法**日志（能解析、seq 连续）—— 否则 `invalid`；
 *   2. `before` 是 `after` 的前缀，即 after 是超集 —— 否则 `shorter`（本机已有的行丢了）。
 *
 * 宁可本次某个会话不同步，也不能让日志被截断或让坏日志被提交、推到另一台机器。
 *
 * @param {Buffer} before 写入前本机最新的一份
 * @param {Buffer|null} after 写入后的内容（文件被写没了传 null）
 * @param {object|null} zstd
 * @returns {{ok:boolean, reason?:'shorter'|'invalid'|'unreadable'}}
 */
export function verifyAfterWrite(before, after, zstd = null) {
  // 与旧 guardSessionLogs 的告警分支一致：格式问题优先报「不合法」，
  // 内容变少报「更短」。文件被写没了（after null）算内容丢失。
  if (!Buffer.isBuffer(after)) return { ok: false, reason: 'shorter' };
  const v = inspectSessionLog(after, zstd);
  if (!v.ok) return { ok: false, reason: 'invalid' };
  const m = mergeSessionLog(before, after, zstd);
  if (!m.ok) return { ok: false, reason: m.reason === 'unreadable' ? 'unreadable' : 'shorter' };
  // 'theirs' = after 是超集；'equal' = 内容没变。旧实现在此之前就 continue 掉了
  // 「内容未变」的文件，所以这里把 equal 也算通过。
  if (m.mode !== 'theirs' && m.mode !== 'equal') return { ok: false, reason: 'shorter' };
  return { ok: true };
}

/**
 * 预览「截断到最后一个合法前缀」会保留什么、丢掉什么。**只看不改。**
 *
 * 这是唯一安全的修复方式：保留表头 + 第一处问题之前的全部行，**不触碰任何 seq 编号**，
 * 因此不会让 `sourceEventSeqs` / `throughSeq` 这类引用指向错误的事件。
 * 代价是明确可见的 —— 对话会在某处提前结束。
 *
 * 纯计算部分照抄旧 `previewSessionRepair`（engine.js 931–961），去掉了读盘与路径。
 *
 * @param {Buffer} buf
 * @param {object|null} zstd
 * @returns {{ok:true, alreadyValid:true, totalRows:number}
 *   | {ok:true, totalRows:number, keepRows:number, dropRows:number, firstProblem:object,
 *      problemCount:number, droppedTypes:string[], droppedFrom:number|null, droppedTo:number|null, bytes:number}
 *   | {ok:false, error:string}}
 */
export function previewRepair(buf, zstd = null) {
  const decoded = decodeSessionLog(buf, zstd);
  if (!decoded) {
    return { ok: false, error: '这份日志无法解析（不是有效的会话日志），截断修复不适用 —— 请从备份或远端恢复。' };
  }
  const v = validateSessionLog(decoded);
  if (v.ok) return { ok: true, alreadyValid: true, totalRows: v.rowCount };

  const first = v.problems[0];
  const keep = Math.max(1, first.line - 1);          // 表头 + 第一个问题之前的所有行
  const dropped = decoded.parsed.slice(keep);
  const times = dropped.map((r) => (typeof r?.time === 'number' ? r.time : null)).filter((x) => x !== null);
  return {
    ok: true,
    totalRows: decoded.parsed.length,
    keepRows: keep,
    dropRows: dropped.length,
    firstProblem: first,
    problemCount: v.problems.length,
    droppedTypes: [...new Set(dropped.map((r) => r?.type).filter(Boolean))].slice(0, 8),
    droppedFrom: times.length ? Math.min(...times) : null,
    droppedTo: times.length ? Math.max(...times) : null,
    bytes: buf.length,
  };
}

/**
 * 真正执行截断（**纯计算**：不写盘、不备份 —— 备份与原子写是调用方的 IO 职责）。
 *
 * 输出与输入同为压缩或同为未压缩；重新编码失败则返回 `{ok:false}`，调用方不得改动文件。
 *
 * @param {Buffer} buf
 * @param {object|null} zstd
 * @returns {{ok:true, buf:Buffer, keptRows:number, droppedRows:number}|{ok:false, error:string}}
 */
export function applyRepair(buf, zstd = null) {
  const decoded = decodeSessionLog(buf, zstd);
  if (!decoded) {
    return { ok: false, error: '这份日志无法解析（不是有效的会话日志），截断修复不适用。' };
  }
  const v = validateSessionLog(decoded);
  // 本来就合法：原样返回（逐字节不变），不做无谓的重编码。
  if (v.ok) return { ok: true, buf, keptRows: v.rowCount, droppedRows: 0 };

  const keep = Math.max(1, v.problems[0].line - 1);
  const text = decoded.rows.slice(0, keep).join('\n') + '\n';
  const payload = encodeSessionText(buf, text, zstd);
  if (!payload) return { ok: false, error: '重新编码失败，未改动内容。' };
  return { ok: true, buf: payload, keptRows: keep, droppedRows: decoded.parsed.length - keep };
}
