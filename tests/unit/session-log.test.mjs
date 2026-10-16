/**
 * 单测：domain/session-log.js —— 会话日志的纯核。
 *
 * 全部断言，无打印。运行：node tests/unit/session-log.test.mjs
 *
 * zstd 端口：`src/adapters/zstd-node/` 目前还不存在（P1b 只允许新建四个文件），
 * 所以这里就地用一个**最小 codec**（node:zlib 的 zstd API）。测试可以 import 适配器/内置
 * 模块，domain 不行 —— 这正是本文件要验证的注入边界。
 */
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { step, finish } from '../helpers/harness.mjs';
import {
  decodeSessionLog, validateSessionLog, inspectSessionLog, mergeSessionLog,
  rewriteSessionId, eventCount,
} from '../../src/domain/session-log.js';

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

/** 端口缺失时的替身：domain 必须把它当"未压缩"处理。 */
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

/** N 条 seq 0..N-1 的合法事件。 */
function seqEvents(n) {
  const out = [];
  for (let s = 0; s < n; s += 1) out.push(E(s));
  return out;
}

function textOf(header, events) {
  return [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join('\n') + '\n';
}

/** 未压缩日志。 */
function logBuf(header, events) {
  return Buffer.from(textOf(header, events), 'utf8');
}

/** 压缩日志（需要 zstd 支持）。 */
function zlogBuf(header, events) {
  assert.ok(HAS_ZSTD, '本测试需要 node:zlib 的 zstd 支持（Node ≥ 22.15）');
  return zlib.zstdCompressSync(Buffer.from(textOf(header, events), 'utf8'));
}

/* ================= 1. 解码 ================= */

await step('合法日志：decode 出表头，validate 通过，行数正确', () => {
  const buf = logBuf(H('session-aaa'), [E(0), E(1), E(2)]);
  const d = decodeSessionLog(buf, noZstd);
  assert.ok(d, '必须能解码');
  assert.equal(d.header.type, 'session');
  assert.equal(d.header.id, 'session-aaa');
  assert.equal(d.header.cwd, CWD);
  assert.equal(d.rows.length, 4, '表头 + 3 条事件');
  assert.equal(d.parsed.length, 4);
  assert.equal(d.parsed[3].type, 'user/message');

  const v = validateSessionLog(d);
  assert.equal(v.ok, true);
  assert.deepEqual(v.problems, []);
  assert.equal(v.rowCount, 4);

  const ins = inspectSessionLog(buf, noZstd);
  assert.equal(ins.ok, true);
  assert.equal(ins.decoded.header.id, 'session-aaa');

  assert.equal(eventCount(d.parsed), 3);
  assert.equal(eventCount(d.rows), 3);
  assert.equal(eventCount(null), 0);
});

await step('压缩日志：端口注入时一样解码（且未压缩路径不受影响）', () => {
  const z = zlogBuf(H('session-zzz'), [E(0), E(1)]);
  assert.equal(zstd.isZstd(z), true);
  assert.equal(decodeSessionLog(z, zstd).header.id, 'session-zzz');
  // 不给端口 → 按未压缩处理 → 二进制当文本 → 解析不了
  assert.equal(decodeSessionLog(z, noZstd), null, '缺 zstd 端口时应判为解不开');
});

await step('解码失败的全部形状 → null', () => {
  assert.equal(decodeSessionLog(Buffer.alloc(0), zstd), null, '空 Buffer');
  assert.equal(decodeSessionLog('session', zstd), null, '非 Buffer');
  assert.equal(decodeSessionLog(null, zstd), null);
  assert.equal(decodeSessionLog(Buffer.from('not json\n'), zstd), null, 'JSON 解析失败');
  assert.equal(decodeSessionLog(Buffer.from('{"type":"other"}\n'), zstd), null, '表头 type 不对');
  assert.equal(decodeSessionLog(Buffer.from('\n  \n'), zstd), null, '全是空行');
  assert.equal(decodeSessionLog(Buffer.from('[1,2]\n'), zstd), null, '表头是数组');
  // 出现第二个 session 行 → 两份日志被拼在一起
  const two = [JSON.stringify(H('s')), JSON.stringify(E(0)), JSON.stringify(H('s'))].join('\n') + '\n';
  assert.equal(decodeSessionLog(Buffer.from(two), zstd), null, '第二个表头行');
  // 某一行不是普通对象
  const badRow = [JSON.stringify(H('s')), '"a string"'].join('\n') + '\n';
  assert.equal(decodeSessionLog(Buffer.from(badRow), zstd), null, '非对象行');
});

/* ================= 2. validate ================= */

await step('validate：seq 断点 → gap（expected/got 正确）', () => {
  const d = decodeSessionLog(logBuf(H('s'), [E(0), E(1), E(3)]), zstd);
  const v = validateSessionLog(d);
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems, [{ line: 4, reason: 'gap', expected: 2, got: 3 }]);
  assert.equal(v.rowCount, 4);
});

await step('validate：seq 回退 → rewind', () => {
  const d = decodeSessionLog(logBuf(H('s'), [E(0), E(1), E(2), E(1)]), zstd);
  const v = validateSessionLog(d);
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems, [{ line: 5, reason: 'rewind', expected: 3, got: 1 }]);
});

await step('validate：缺 seq / 非整数 seq → missing-seq（expected 不推进）', () => {
  const noSeq = { type: 'user/message', time: 1, data: {} };
  const v1 = validateSessionLog(decodeSessionLog(logBuf(H('s'), [E(0), noSeq, E(1)]), zstd));
  assert.equal(v1.ok, false);
  assert.deepEqual(v1.problems, [{ line: 3, reason: 'missing-seq' }]);

  const v2 = validateSessionLog(decodeSessionLog(logBuf(H('s'), [E(0), E(1, { seq: 1.5 })]), zstd));
  assert.deepEqual(v2.problems, [{ line: 3, reason: 'missing-seq' }]);

  const v3 = validateSessionLog(decodeSessionLog(logBuf(H('s'), [E(0), E(-1)]), zstd));
  assert.deepEqual(v3.problems, [{ line: 3, reason: 'missing-seq' }]);
});

await step('validate：空日志（只有表头）/ 没有 decoded → empty', () => {
  const v = validateSessionLog(decodeSessionLog(logBuf(H('s'), []), zstd));
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems, [{ line: 1, reason: 'empty' }]);
  assert.equal(v.rowCount, 1);

  assert.deepEqual(validateSessionLog(null), { ok: false, problems: [{ line: 1, reason: 'empty' }], rowCount: 0 });
});

await step('inspect：解析不出来 → unreadable（line 0，decoded null）', () => {
  const v = inspectSessionLog(Buffer.from('not json\n'), zstd);
  assert.equal(v.ok, false);
  assert.equal(v.decoded, null);
  assert.deepEqual(v.problems, [{ line: 0, reason: 'unreadable' }]);
  assert.equal(v.rowCount, 0);
  assert.equal(inspectSessionLog(Buffer.alloc(0), zstd).problems[0].reason, 'unreadable');
});

/* ================= 3. merge ================= */

await step('merge：完全相同 → equal', () => {
  const a = logBuf(H('s'), seqEvents(3));
  const m = mergeSessionLog(a, a, zstd);
  assert.equal(m.ok, true);
  assert.equal(m.mode, 'equal');
  assert.equal(m.buf, a, 'equal 时返回第一个参数本身');
});

await step('merge：A 是 B 的前缀 → theirs（可写 B）', () => {
  const a = logBuf(H('s'), seqEvents(3));            // 0..2
  const b = logBuf(H('s'), seqEvents(5));            // 0..4
  const m = mergeSessionLog(a, b, zstd);
  assert.equal(m.ok, true);
  assert.equal(m.mode, 'theirs');
  assert.equal(m.buf, b);
});

await step('merge：B 是 A 的前缀 → ours（磁盘上才是超集）', () => {
  const a = logBuf(H('s'), seqEvents(5));
  const b = logBuf(H('s'), seqEvents(3));
  const m = mergeSessionLog(a, b, zstd);
  assert.equal(m.ok, true);
  assert.equal(m.mode, 'ours');
  assert.equal(m.buf, a);
});

await step('merge：两边各自追加 → divergent（真冲突，不自动选边）', () => {
  const a = logBuf(H('s'), [E(0), E(1), E(2)]);
  const b = logBuf(H('s'), [E(0), E(1), E(7)]);
  const m = mergeSessionLog(a, b, zstd);
  assert.equal(m.ok, false);
  assert.equal(m.reason, 'divergent');
});

await step('merge：表头不同 → header-mismatch（优先于前缀判断）', () => {
  const a = logBuf(H('s1'), seqEvents(1));
  const b = logBuf(H('s2'), seqEvents(4));           // 行前缀成立，但表头不同
  const m = mergeSessionLog(a, b, zstd);
  assert.equal(m.ok, false);
  assert.equal(m.reason, 'header-mismatch');

  const m2 = mergeSessionLog(logBuf(H('s', { cwd: '/a' }), seqEvents(1)), logBuf(H('s', { cwd: '/b' }), seqEvents(1)), zstd);
  assert.equal(m2.reason, 'header-mismatch', 'cwd 被改过也算表头不同');
});

await step('merge：任一侧解不开 → unreadable（含非 Buffer 的硬化）', () => {
  const good = logBuf(H('s'), seqEvents(1));
  assert.equal(mergeSessionLog(good, Buffer.from('garbage\n'), zstd).reason, 'unreadable');
  assert.equal(mergeSessionLog(Buffer.from('garbage\n'), good, zstd).reason, 'unreadable');
  assert.equal(mergeSessionLog(null, good, zstd).reason, 'unreadable');
  assert.equal(mergeSessionLog(good, undefined, zstd).reason, 'unreadable');
});

await step('merge：压缩输入同样成立（端口被穿透使用）', () => {
  const a = zlogBuf(H('s'), seqEvents(3));
  const b = zlogBuf(H('s'), seqEvents(5));
  const m = mergeSessionLog(a, b, zstd);
  assert.equal(m.ok, true);
  assert.equal(m.mode, 'theirs');
  assert.equal(zstd.isZstd(m.buf), true);
});

/* ================= 4. rewriteSessionId ================= */

await step('rewriteSessionId：只有表头 id 变，其余行逐字节保留', () => {
  const src = logBuf(H('session-old'), seqEvents(3));
  const before = src.toString('utf8');
  const out = rewriteSessionId(src, 'session-new', noZstd);
  assert.ok(Buffer.isBuffer(out), '必须返回 Buffer');

  const afterLines = out.toString('utf8').split('\n');
  const beforeLines = before.split('\n');
  assert.deepEqual(afterLines.slice(1), beforeLines.slice(1), '除表头外每一行（含空尾行）逐字节相同');

  const d = decodeSessionLog(out, noZstd);
  assert.equal(d.header.id, 'session-new');
  assert.equal(d.header.cwd, CWD, '表头其余字段不动');
  assert.equal(d.header.version, 4);
  assert.deepEqual(d.parsed.slice(1).map((r) => r.seq), [0, 1, 2], 'seq 一个都没改');

  // 原始 Buffer 未被改动（纯函数，不就地修改）
  assert.equal(decodeSessionLog(src, noZstd).header.id, 'session-old');
  assert.equal(src.toString('utf8'), before);
});

await step('rewriteSessionId：压缩输入 → 压缩输出；未压缩输入 → 未压缩输出', () => {
  const z = zlogBuf(H('session-old'), seqEvents(3));
  const outZ = rewriteSessionId(z, 'session-new', zstd);
  assert.ok(outZ, '压缩重写必须成功');
  assert.equal(zstd.isZstd(outZ), true, '输出必须仍是 zstd');
  const dz = decodeSessionLog(outZ, zstd);
  assert.equal(dz.header.id, 'session-new');
  assert.equal(dz.rows.length, 4);

  const plain = logBuf(H('session-old'), seqEvents(1));
  const outP = rewriteSessionId(plain, 'session-new', zstd);
  assert.equal(zstd.isZstd(outP), false, '未压缩输入不得被压缩');
});

await step('rewriteSessionId：解不开 → null', () => {
  assert.equal(rewriteSessionId(Buffer.from('garbage\n'), 'x', zstd), null);
  assert.equal(rewriteSessionId(Buffer.alloc(0), 'x', zstd), null);
});

finish();
