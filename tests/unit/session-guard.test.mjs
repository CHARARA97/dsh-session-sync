/**
 * 单测：domain/session-guard.js —— 「会话日志只增不减」不变量的唯一所有者。
 *
 * 全部断言，无打印。运行：node tests/unit/session-guard.test.mjs
 *
 * zstd 端口：`src/adapters/zstd-node/` 目前还不存在，这里就地用 node:zlib 的
 * 最小 codec（测试可以 import 内置模块，domain 不行）。
 */
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { step, finish } from '../helpers/harness.mjs';
import {
  classifySessionWrite, isSuperset, shrinksLocal, verifyAfterWrite,
  previewRepair, applyRepair,
} from '../../src/domain/session-guard.js';
import { decodeSessionLog, validateSessionLog, inspectSessionLog } from '../../src/domain/session-log.js';

/* ================= 最小 zstd 端口（局部 helper） ================= */

const HAS_ZSTD = typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function';
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

const zstd = {
  hasZstd: () => HAS_ZSTD,
  isZstd: (buf) => Buffer.isBuffer(buf) && buf.length >= 4 && ZSTD_MAGIC.every((b, i) => buf[i] === b),
  decode: (buf) => {
    try {
      const out = zlib.zstdDecompressSync(buf);
      return Buffer.isBuffer(out) ? out : null;
    } catch { return null; }
  },
  encode: (buf) => {
    try {
      const out = zlib.zstdCompressSync(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8'));
      return Buffer.isBuffer(out) ? out : null;
    } catch { return null; }
  },
  readFirstFrame: () => null,
};

const noZstd = null;

/* ================= 夹具 ================= */

const CWD = '/home/me/proj';

function H(id, extra = {}) {
  return { type: 'session', version: 4, id, createdAt: 1791000000000, cwd: CWD, isSeeded: false, ...extra };
}

function E(seq, extra = {}) {
  return {
    type: 'user/message',
    seq,
    time: 1791000000000 + seq,
    data: { role: 'user', content: [{ type: 'text', text: 'm' + seq }] },
    ...extra,
  };
}

function seqEvents(n) {
  const out = [];
  for (let s = 0; s < n; s += 1) out.push(E(s));
  return out;
}

function textOf(header, events) {
  return [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join('\n') + '\n';
}

function logBuf(header, events) {
  return Buffer.from(textOf(header, events), 'utf8');
}

function zlogBuf(header, events) {
  assert.ok(HAS_ZSTD, '本测试需要 node:zlib 的 zstd 支持（Node ≥ 22.15）');
  return zlib.zstdCompressSync(Buffer.from(textOf(header, events), 'utf8'));
}

/* ================= 1. classifySessionWrite：四个分支 ================= */

await step('classifySessionWrite：与磁盘相同 → same', () => {
  const disk = logBuf(H('s'), seqEvents(3));
  const r = classifySessionWrite(disk, disk, zstd);
  assert.equal(r.mode, 'same');
  assert.equal(r.buf, disk, 'same 时原样返回磁盘那一份');
});

await step('classifySessionWrite：intended 是磁盘的超集 → write', () => {
  const disk = logBuf(H('s'), seqEvents(2));
  const intended = logBuf(H('s'), seqEvents(5));
  const r = classifySessionWrite(intended, disk, zstd);
  assert.equal(r.mode, 'write');
  assert.equal(r.buf, intended, 'write 时写 intended');
});

await step('classifySessionWrite：磁盘才是超集（要写的是旧版）→ keep-disk', () => {
  const disk = logBuf(H('s'), seqEvents(5));
  const intended = logBuf(H('s'), seqEvents(2));
  const r = classifySessionWrite(intended, disk, zstd);
  assert.equal(r.mode, 'keep-disk');
  assert.equal(r.buf, disk, '绝不能拿旧版覆盖');
});

await step('classifySessionWrite：两边分叉 → conflict（保留磁盘，交给裁决）', () => {
  const disk = logBuf(H('s'), [E(0), E(1), E(2)]);
  const intended = logBuf(H('s'), [E(0), E(1), E(7)]);
  const r = classifySessionWrite(intended, disk, zstd);
  assert.equal(r.mode, 'conflict');
  assert.equal(r.buf, disk);
  // 解不开也算 conflict
  assert.equal(classifySessionWrite(logBuf(H('s'), seqEvents(1)), Buffer.from('garbage\n'), zstd).mode, 'conflict');
});

await step('classifySessionWrite：磁盘上没有这一份 → write（照抄旧 sessionLogSafeBuf）', () => {
  // 注意：旧实现（engine.js 1057）对"读不到 / 不存在"给的是 write，不是 same ——
  // 语义是「可以写」，不是「无需写」。新 API 只是把读盘挪给调用方，判定保持不变。
  const intended = logBuf(H('s'), seqEvents(2));
  const r = classifySessionWrite(intended, null, zstd);
  assert.equal(r.mode, 'write');
  assert.equal(r.buf, intended);
  assert.equal(classifySessionWrite(intended, undefined, zstd).mode, 'write');
});

await step('classifySessionWrite：压缩日志同样按内容判定', () => {
  const disk = zlogBuf(H('s'), seqEvents(2));
  const intended = zlogBuf(H('s'), seqEvents(4));
  assert.equal(classifySessionWrite(intended, disk, zstd).mode, 'write');
  assert.equal(classifySessionWrite(disk, intended, zstd).mode, 'keep-disk');
  assert.equal(classifySessionWrite(disk, disk, zstd).mode, 'same');
});

/* ================= 2. isSuperset / shrinksLocal 的方向性 ================= */

await step('isSuperset：只有"包含全部本机行"才为真', () => {
  const small = logBuf(H('s'), seqEvents(3));
  const big = logBuf(H('s'), seqEvents(5));
  const other = logBuf(H('s'), [E(0), E(1), E(9)]);

  assert.equal(isSuperset(big, small, zstd), true, '超集');
  assert.equal(isSuperset(small, big, zstd), false, '子集不是超集');
  assert.equal(isSuperset(small, small, zstd), true, '相等也是超集');
  assert.equal(isSuperset(other, small, zstd), false, '分叉不是超集');
  assert.equal(isSuperset(Buffer.from('garbage\n'), small, zstd), false, '解不开不是超集');
  assert.equal(isSuperset(null, small, zstd), false);
  assert.equal(isSuperset(small, null, zstd), false, '本机没有这一份 → 无从谈起');
});

await step('shrinksLocal：真实事故 —— 远端 3714 行覆盖本机 3905 行 → true', () => {
  // 事故原样：本机 3905 行的会话日志，被一次取回覆盖成远端 3714 行的旧版，丢掉 202 行。
  const local = logBuf(H('session-accident'), seqEvents(3904));    // 3905 行（表头 + 3904）
  const remote = logBuf(H('session-accident'), seqEvents(3713));   // 3714 行
  assert.equal(decodeSessionLog(local, zstd).rows.length, 3905);
  assert.equal(decodeSessionLog(remote, zstd).rows.length, 3714);

  assert.equal(isSuperset(remote, local, zstd), false, '旧版不是本机的超集');
  assert.equal(shrinksLocal(local, remote, zstd), true, '会截断本机 → 必须拦下快进');

  // 方向反过来：本机更短、远端是超集 → 安全
  assert.equal(isSuperset(local, remote, zstd), true);
  assert.equal(shrinksLocal(remote, local, zstd), false, '远端包含本机全部内容 → 可以快进');
});

await step('shrinksLocal：本机不存在 → false；远端缺这一份 → 保守判 true', () => {
  const remote = logBuf(H('s'), seqEvents(3));
  assert.equal(shrinksLocal(null, remote, zstd), false, '本机没有这一份 → 没有内容可丢');
  assert.equal(shrinksLocal(undefined, remote, zstd), false);
  assert.equal(shrinksLocal(remote, null, zstd), true, '远端没有内容可覆盖 → 会丢掉本机（保守）');
  assert.equal(shrinksLocal(remote, remote, zstd), false, '内容相同 → 不会变短');
});

/* ================= 3. verifyAfterWrite ================= */

await step('verifyAfterWrite：合法且是超集 → ok', () => {
  const before = logBuf(H('s'), seqEvents(3));
  const after = logBuf(H('s'), seqEvents(6));
  assert.deepEqual(verifyAfterWrite(before, after, zstd), { ok: true });
  assert.deepEqual(verifyAfterWrite(before, before, zstd), { ok: true }, '内容没变也算通过');
});

await step('verifyAfterWrite：写入结果变短 → shorter', () => {
  const before = logBuf(H('s'), seqEvents(6));
  const after = logBuf(H('s'), seqEvents(3));
  assert.deepEqual(verifyAfterWrite(before, after, zstd), { ok: false, reason: 'shorter' });
  assert.deepEqual(verifyAfterWrite(before, null, zstd), { ok: false, reason: 'shorter' }, '文件被写没了');
  assert.deepEqual(verifyAfterWrite(logBuf(H('s'), seqEvents(6)), Buffer.from('garbage\n'), zstd),
    { ok: false, reason: 'invalid' });
});

await step('verifyAfterWrite：内容更多但格式坏了 → invalid', () => {
  const before = logBuf(H('s'), seqEvents(2));                    // 0,1
  const after = logBuf(H('s'), [E(0), E(1), E(5)]);               // 0,1,5（gap）
  assert.equal(inspectSessionLog(after, zstd).problems[0].reason, 'gap');
  assert.deepEqual(verifyAfterWrite(before, after, zstd), { ok: false, reason: 'invalid' });
});

await step('verifyAfterWrite：写入前那一份解不开 → unreadable', () => {
  const after = logBuf(H('s'), seqEvents(3));
  assert.deepEqual(verifyAfterWrite(Buffer.from('garbage\n'), after, zstd),
    { ok: false, reason: 'unreadable' });
  assert.deepEqual(verifyAfterWrite(null, after, zstd), { ok: false, reason: 'unreadable' });
});

/* ================= 4. previewRepair / applyRepair ================= */

/** 损坏日志：seq 0..N-1 之后又接了一段旧 seq —— 真实事故的形状。 */
function corruptLog() {
  const header = H('session-corrupt');
  const events = [...seqEvents(10), E(3), E(4)];   // 0..9 之后接 3,4
  return { header, events, buf: logBuf(header, events) };
}

await step('previewRepair：保留/丢弃行数与 firstProblem 精确', () => {
  const { buf } = corruptLog();
  const p = previewRepair(buf, zstd);
  assert.equal(p.ok, true);
  assert.equal(p.alreadyValid, undefined);
  assert.equal(p.totalRows, 13, '表头 + 12 条事件');
  assert.equal(p.problemCount, 1, '只有第一处 rewind；后面 seq4 正好接上');
  assert.deepEqual(p.firstProblem, { line: 12, reason: 'rewind', expected: 10, got: 3 });
  assert.equal(p.keepRows, 11, '表头 + seq0..9');
  assert.equal(p.dropRows, 2, '丢弃 seq3、seq4 那两行');
  assert.deepEqual(p.droppedTypes, ['user/message']);
  assert.equal(p.droppedFrom, 1791000000003);
  assert.equal(p.droppedTo, 1791000000004);
  assert.equal(p.bytes, buf.length);
});

await step('applyRepair：截断后 validate 通过，且 seq 编号一个都没改', () => {
  const { buf } = corruptLog();
  const original = Buffer.from(buf);
  const r = applyRepair(buf, zstd);
  assert.equal(r.ok, true);
  assert.equal(r.keptRows, 11);
  assert.equal(r.droppedRows, 2);

  // 原始 Buffer 未被就地修改
  assert.equal(buf.equals(original), true);

  const d = decodeSessionLog(r.buf, zstd);
  assert.equal(validateSessionLog(d).ok, true, '截断后必须是合法日志');
  assert.equal(d.rows.length, 11);
  assert.equal(d.header.id, 'session-corrupt');
  // seq 编号未被重排/重编号：逐行与原件前缀完全一致
  const beforeRows = decodeSessionLog(buf, zstd).rows;
  assert.deepEqual(d.rows, beforeRows.slice(0, 11));
  assert.deepEqual(d.parsed.slice(1).map((x) => x.seq), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

await step('applyRepair：截断后是"最后一个合法前缀"，不是更短', () => {
  // 合法前缀更长时（断点出现在很后面），保留的应当是尽量多的行
  const header = H('session-late');
  const buf = logBuf(header, [...seqEvents(100), E(2)]);
  const p = previewRepair(buf, zstd);
  assert.equal(p.firstProblem.line, 102);
  assert.equal(p.keepRows, 101, '保留表头 + seq0..99');
  assert.equal(p.dropRows, 1);
  const r = applyRepair(buf, zstd);
  assert.equal(validateSessionLog(decodeSessionLog(r.buf, zstd)).ok, true);
});

await step('previewRepair / applyRepair：本来就合法 → 原样返回', () => {
  const buf = logBuf(H('s'), seqEvents(4));
  const p = previewRepair(buf, zstd);
  assert.deepEqual(p, { ok: true, alreadyValid: true, totalRows: 5 });
  const r = applyRepair(buf, zstd);
  assert.equal(r.ok, true);
  assert.equal(r.buf, buf, '合法时逐字节原样返回');
  assert.equal(r.keptRows, 5);
  assert.equal(r.droppedRows, 0);
});

await step('previewRepair / applyRepair：解不开 → ok:false（不适用截断）', () => {
  const garbage = Buffer.from('not json\n');
  const p = previewRepair(garbage, zstd);
  assert.equal(p.ok, false);
  assert.equal(typeof p.error, 'string');
  const r = applyRepair(garbage, zstd);
  assert.equal(r.ok, false);
  assert.equal(typeof r.error, 'string');
});

await step('applyRepair：压缩输入 → 压缩输出，且修复后可解码', () => {
  const { header, events } = corruptLog();
  const z = zlogBuf(header, events);
  assert.equal(zstd.isZstd(z), true);
  const r = applyRepair(z, zstd);
  assert.equal(r.ok, true);
  assert.equal(zstd.isZstd(r.buf), true, '输出必须仍是 zstd');
  const d = decodeSessionLog(r.buf, zstd);
  assert.equal(validateSessionLog(d).ok, true);
  assert.equal(d.rows.length, 11);
});

finish();
