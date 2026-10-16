/**
 * 会话日志的纯 domain 核（P1b）。
 *
 * 只做四件事：**解码 / seq 校验 / 严格追加合并 / 换 id**，全部是纯函数 ——
 * 不读文件、不写文件、不读时钟、不 import `node:` 内置模块或第三方包。
 * zstd 编解码由调用方注入端口（`{ isZstd, decode, encode }`，形状见
 * `src/ports/zstd-port.js`）；端口为 null 或缺 `decode` 时，一律**按未压缩文本**处理。
 *
 * 为什么这么严：会话日志是追加式事件流 —— 表头之后每行带 `seq`，从 0 严格 +1。
 * 一旦某次写入让它变短、重排或出现断点，DSH 会拒绝加载**整个会话**；
 * 而 `sourceEventSeqs` / `throughSeq` 之类还按 seq 引用别的事件，
 * 重新编号等于悄悄改历史。所以这些判定必须能脱离磁盘与 git 单独测试。
 *
 * 规范来源：旧实现 `lib/session.js`（迁移自 dsh-chat-sync）。
 */

/**
 * 端口"能解压"的判据。缺 `decode` 的端口（或 null）视为没有 zstd 能力。
 * @param {object|null} zstd
 */
function canDecode(zstd) {
  return Boolean(zstd) && typeof zstd.decode === 'function';
}

/**
 * 这份字节流是不是 zstd —— 端口说了算（`isZstd`）。
 * 端口不提供 `isZstd` 时按未压缩处理，绝不自行 import 魔数常量。
 * @param {Buffer} buf
 * @param {object|null} zstd
 */
function isCompressed(buf, zstd) {
  if (!canDecode(zstd) || typeof zstd.isZstd !== 'function') return false;
  return Boolean(zstd.isZstd(buf));
}

/**
 * 取出日志文本：压缩就交给端口解，否则原样当 utf8 文本。
 * 解压失败返回 null（绝不能把"解不开"当成空日志）。
 * @param {Buffer} buf
 * @param {object|null} zstd
 * @returns {Buffer|null}
 */
function decodeToText(buf, zstd) {
  if (!isCompressed(buf, zstd)) return buf;
  const out = zstd.decode(buf);
  return out || null;
}

/**
 * 把一段文本按 `original` 的压缩形态编码回去：输入压缩则输出压缩，反之纯文本。
 * 端口缺 `encode` 或编码失败 → null，调用方据此放弃写入（绝不写半截文件）。
 * 导出是为了让 `session-guard.js` 的截断修复复用同一套"同压缩"规则。
 *
 * @param {Buffer} original 作为压缩形态参照的原始字节
 * @param {string} text
 * @param {object|null} zstd
 * @returns {Buffer|null}
 */
export function encodeSessionText(original, text, zstd = null) {
  if (isCompressed(original, zstd)) {
    if (typeof zstd.encode !== 'function') return null;
    const out = zstd.encode(text);
    if (!out) return null;
    return Buffer.isBuffer(out) ? out : Buffer.from(out);
  }
  return Buffer.from(String(text), 'utf8');
}

/**
 * 解码一份会话日志：返回逐行**原始 JSON 文本**（保序、保字节语义）与表头对象。
 *
 * 判定顺序与旧实现逐条一致：
 *   空 / 非 Buffer → null；解不出来 → null；按行 split 去空行；
 *   每行 JSON.parse；表头行必须 `type === 'session'`；
 *   任何一行不是普通对象 → null；出现第二个 `type === 'session'` → null。
 *
 * @param {Buffer} buf
 * @param {object|null} zstd zstd 端口；缺 decode 时按未压缩处理
 * @returns {{rows: string[], parsed: object[], header: object}|null}
 */
export function decodeSessionLog(buf, zstd = null) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  const text = decodeToText(buf, zstd);
  if (!text) return null;
  let str;
  try {
    str = Buffer.isBuffer(text) ? text.toString('utf8') : String(text);
  } catch {
    return null;
  }
  try {
    const rows = str.split('\n').filter((l) => l.trim());
    if (!rows.length) return null;
    const parsed = rows.map((l) => JSON.parse(l));
    if (!parsed[0] || parsed[0].type !== 'session') return null;
    if (parsed.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) return null;
    if (parsed.slice(1).some((r) => r.type === 'session')) return null;
    return { rows, parsed, header: parsed[0] };
  } catch {
    return null;
  }
}

/**
 * 校验已解析日志的格式不变量。
 *
 * 目前能确定的只有一条：除表头外每一行都要带 `seq`，从 0 开始、严格 +1、不重复。
 * 这不是多余检查 —— 真实事故里两个 DSH 宿主各自追加同一个会话，文件变成
 * 「seq 0..2791 后面又接了 1789」，DSH 直接拒绝加载整个会话。
 *
 * @param {{parsed: object[]}|null} decoded
 * @returns {{ok: boolean, problems: Array<{line:number, reason:string, expected?:number, got?:number}>, rowCount: number}}
 */
export function validateSessionLog(decoded) {
  const rows = decoded?.parsed;
  if (!Array.isArray(rows) || rows.length < 2) {
    return { ok: false, problems: [{ line: 1, reason: 'empty' }], rowCount: Array.isArray(rows) ? rows.length : 0 };
  }
  const problems = [];
  let expected = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (typeof r.seq !== 'number' || !Number.isInteger(r.seq) || r.seq < 0) {
      // 缺号不推进 expected：下一行仍然要接着这里期待的那个 seq。
      problems.push({ line: i + 1, reason: 'missing-seq' });
      continue;
    }
    if (r.seq !== expected) {
      problems.push({ line: i + 1, reason: r.seq > expected ? 'gap' : 'rewind', expected, got: r.seq });
      expected = r.seq + 1;
      continue;
    }
    expected += 1;
  }
  return { ok: problems.length === 0, problems, rowCount: rows.length };
}

/**
 * 校验一份会话日志 Buffer（解析不出来也算不通过）。
 * @param {Buffer} buf
 * @param {object|null} zstd
 */
export function inspectSessionLog(buf, zstd = null) {
  const decoded = decodeSessionLog(buf, zstd);
  if (!decoded) {
    return { ok: false, decoded: null, problems: [{ line: 0, reason: 'unreadable' }], rowCount: 0 };
  }
  return { ...validateSessionLog(decoded), decoded };
}

/**
 * 会话日志合并：只接受「严格追加」这一种本质无冲突的情况。
 *
 * 分叉（两边各自往后写了不同事件）不是判定错误，而是真实的两个版本 ——
 * 调用方必须把它抛给用户裁决，不能自己挑一边。
 *
 * 方向约定：`theirs` 表示第二个参数是第一个参数的**超集**（可以安全写第二个）。
 *
 * @param {Buffer} oursBuf
 * @param {Buffer} theirsBuf
 * @param {object|null} zstd
 * @returns {{ok:true, buf:Buffer, mode:'equal'|'ours'|'theirs'}|{ok:false, reason:'unreadable'|'header-mismatch'|'divergent'}}
 */
export function mergeSessionLog(oursBuf, theirsBuf, zstd = null) {
  // 旧实现假定两边都是 Buffer；这里把 null / 非 Buffer 也归到"解不开"，
  // 免得在 domain 里抛 TypeError（调用方只需处理 reason 枚举）。
  if (!Buffer.isBuffer(oursBuf) || !Buffer.isBuffer(theirsBuf)) return { ok: false, reason: 'unreadable' };
  if (oursBuf.equals(theirsBuf)) return { ok: true, buf: oursBuf, mode: 'equal' };
  const ours = decodeSessionLog(oursBuf, zstd);
  const theirs = decodeSessionLog(theirsBuf, zstd);
  if (!ours || !theirs) return { ok: false, reason: 'unreadable' };
  if (JSON.stringify(ours.header) !== JSON.stringify(theirs.header)) {
    // 表头不同（例如 cwd / agentPreset 被改过）不是行级冲突，但两边确实是不同的会话根；
    // 交给用户裁决，避免把两份历史混成一份无法解码的日志。
    return { ok: false, reason: 'header-mismatch' };
  }
  // 逐行**字符串**相等才算前缀 —— 保持旧实现的字节语义。
  const prefix = (a, b) => a.length <= b.length && a.every((row, i) => row === b[i]);
  if (prefix(ours.rows, theirs.rows)) return { ok: true, buf: theirsBuf, mode: 'theirs' };
  if (prefix(theirs.rows, ours.rows)) return { ok: true, buf: oursBuf, mode: 'ours' };
  return { ok: false, reason: 'divergent' };
}

/**
 * 把一份会话日志的**表头 id** 换成 newId，其余行逐字节保留。
 *
 * `seq` / `turn` / `step` 是格式自身的关系，重排或重编号都会毁掉日志 ——
 * 所以这里只重写第一行，后面原样拼接。输出与输入同为压缩或同为未压缩。
 *
 * @param {Buffer} buf
 * @param {string} newId
 * @param {object|null} zstd
 * @returns {Buffer|null}
 */
export function rewriteSessionId(buf, newId, zstd = null) {
  const decoded = decodeSessionLog(buf, zstd);
  if (!decoded) return null;
  const header = { ...decoded.header, id: newId };
  const rows = [JSON.stringify(header), ...decoded.rows.slice(1)];
  return encodeSessionText(buf, rows.join('\n') + '\n', zstd);
}

/**
 * 消息条数粗估：用事件行数近似（不含表头），用于冲突两侧的对比展示。
 * @param {object[]} rows
 */
export function eventCount(rows) {
  return Array.isArray(rows) ? Math.max(0, rows.length - 1) : 0;
}
