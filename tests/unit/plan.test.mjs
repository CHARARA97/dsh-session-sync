/**
 * plan.js / merge-policy.js 的纯单测。
 *
 * 这是整个重构的支点：push 与 pull 从同一份计划出发，
 * 所以"哪个单元被交付、哪个单元停手等裁决"可以完全脱离 git 来断言。
 *
 * 运行：node tests/unit/plan.test.mjs
 */
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';
import { buildPlan, planDelivery, planRetrieval, mergeUnitContent } from '../../src/domain/plan.js';
import { ACTION, deliveryAction, retrievalAction } from '../../src/domain/merge-policy.js';

/* ================= 夹具 ================= */

let shaCounter = 0;
const blobs = new Map();
const localFiles = new Map();

/** 把一份内容登记进"对象库"，返回 {sha, mode} */
function put(buf) {
  const sha = 'sha' + (++shaCounter).toString(16).padStart(6, '0');
  blobs.set(sha, Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8'));
  return { sha, mode: '100644' };
}

/** 造一份未压缩的会话日志（zstd 端口传 null 时按纯文本处理）
 *  `tag` 用来在同一批 seq 上造出内容不同的两份 —— 那才是"真分叉"；
 *  seq 缺号属于损坏（corrupt-session-log），两者别混。 */
function sessionLog(id, seqs, cwd = '/home/u/ws', tag = '') {
  const header = { type: 'session', version: 4, id, cwd };
  const rows = [header, ...seqs.map((s) => ({
    type: 'user/message',
    seq: s,
    time: 1791000000000 + s,
    data: { content: [{ type: 'text', text: 'm' + s + tag }] },
  }))];
  return Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function unit(path, state, opts = {}) {
  return {
    path,
    state,
    kind: opts.kind || 'text',
    base: opts.base || null,
    ours: opts.ours || null,
    theirs: opts.theirs || null,
  };
}

function makeDeps({ merges = new Map() } = {}) {
  return {
    readBlob: async (sha) => blobs.get(sha) ?? null,
    readLocal: (rel) => localFiles.get(rel) ?? null,
    threeWayMerge: async (rel, base, ours, theirs) => {
      if (merges.has(rel)) return merges.get(rel);
      return { ok: true, text: ours + theirs };
    },
    zstd: null,
  };
}

function snapshot(repo, units, { decisions = new Map(), forced = new Map() } = {}) {
  return { repo, units, decisions, forced };
}

function reset() {
  blobs.clear();
  localFiles.clear();
  shaCounter = 0;
}

/* ================= 表 B / 表 C 的动作映射 ================= */

await step('deliveryAction：A2/A6 用本机版本', () => {
  assert.equal(deliveryAction(unit('a', 'A2')).action, ACTION.OURS);
  assert.equal(deliveryAction(unit('a', 'A6')).action, ACTION.OURS);
});

await step('deliveryAction：A4/A8 去试合并，缓存直接取本机', () => {
  assert.equal(deliveryAction(unit('a', 'A4', { kind: 'text' })).action, ACTION.MERGE);
  assert.equal(deliveryAction(unit('a', 'A8', { kind: 'session-log' })).action, ACTION.MERGE);
  assert.equal(deliveryAction(unit('a', 'A4', { kind: 'cache' })).action, ACTION.CACHE_OURS);
});

await step('deliveryAction：删除类默认停手，且"任何非 delete 的决定"都视为保持现状', () => {
  assert.deepEqual(deliveryAction(unit('a', 'A9')), { action: ACTION.PROTECT_HOLD, reason: 'delete-local' });
  assert.deepEqual(deliveryAction(unit('a', 'A12')), { action: ACTION.PROTECT_HOLD, reason: 'delete-modify' });
  assert.deepEqual(deliveryAction(unit('a', 'A13')), { action: ACTION.PROTECT_HOLD, reason: 'modify-delete' });
  assert.equal(deliveryAction(unit('a', 'A9'), { decision: { choice: 'delete' } }).action, ACTION.DELETE);
  // 关键：旧版本写进去的 local / both 不该让这条冲突被永远重复问
  assert.equal(deliveryAction(unit('a', 'A9'), { decision: { choice: 'local' } }).action, ACTION.KEEP_REMOTE);
  assert.equal(deliveryAction(unit('a', 'A9'), { decision: { choice: 'both' } }).action, ACTION.KEEP_REMOTE);
});

await step('deliveryAction：A13 接受删除的两种写法，其余决定才是"保留本机"', () => {
  assert.equal(deliveryAction(unit('a', 'A13'), { decision: { choice: 'delete' } }).action, ACTION.KEEP_REMOTE);
  assert.equal(deliveryAction(unit('a', 'A13'), { decision: { choice: 'remote' } }).action, ACTION.KEEP_REMOTE);
  assert.equal(deliveryAction(unit('a', 'A13'), { decision: { choice: 'keep' } }).action, ACTION.OURS);
});

await step('deliveryAction：显式裁决（forced）跳过一切判断', () => {
  assert.equal(deliveryAction(unit('a', 'A9'), { forced: 'delete' }).action, ACTION.DELETE);
  assert.equal(deliveryAction(unit('a', 'A4'), { forced: 'ours' }).action, ACTION.OURS);
});

await step('deliveryAction：A1/A3/A7/A10/A11 什么都不做', () => {
  for (const s of ['A1', 'A3', 'A7', 'A10', 'A11']) {
    assert.equal(deliveryAction(unit('a', s)).action, ACTION.KEEP_REMOTE, s);
  }
});

await step('retrievalAction：忽略→保护；A3 交给 git；缓存取本机', () => {
  assert.equal(retrievalAction(unit('a', 'IGNORED')).action, ACTION.PROTECT);
  assert.equal(retrievalAction(unit('a', 'A3')).action, ACTION.PASSTHROUGH);
  assert.equal(retrievalAction(unit('a', 'A4', { kind: 'cache' })).action, ACTION.CACHE_OURS);
});

await step('retrievalAction：删除类按记忆分三种结果', () => {
  assert.deepEqual(retrievalAction(unit('a', 'A11')), { action: ACTION.PROTECT_HOLD, reason: 'remote-deleted' });
  assert.equal(retrievalAction(unit('a', 'A11'), { decision: { choice: 'delete' } }).action, ACTION.UNPROTECT);
  assert.equal(retrievalAction(unit('a', 'A11'), { decision: { choice: 'keep' } }).action, ACTION.PROTECT);
});

/* ================= 交付计划 ================= */

await step('交付：A2 的文本进 overlays，A3 不进', async () => {
  reset();
  const ours = put('本机内容');
  const theirs = put('远端内容');
  const plan = await planDelivery(snapshot('main', [
    unit('a.txt', 'A2', { ours }),
    unit('b.txt', 'A3', { ours: put('x'), theirs }),
  ]), makeDeps());
  assert.deepEqual(plan.overlays.map((o) => o.unit.path), ['a.txt']);
  assert.equal(plan.overlays[0].content.toString('utf8'), '本机内容');
  assert.equal(plan.holds.length, 0);
});

await step('交付：会话日志纯追加 → 自动拼接后交付', async () => {
  reset();
  const ours = put(sessionLog('s1', [0, 1, 2]));
  const theirs = put(sessionLog('s1', [0, 1]));
  const plan = await planDelivery(snapshot('main', [
    unit('sessions/--home-u-ws--/s1/session.v4.jsonl.zstd', 'A4', { kind: 'session-log', ours, theirs }),
  ]), makeDeps());
  assert.equal(plan.overlays.length, 1);
  assert.equal(plan.holds.length, 0);
  const lines = plan.overlays[0].content.toString('utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 4, '表头 + 3 条事件');
});

await step('交付：会话日志真分叉 → 停手，原因 divergent-session-history', async () => {
  reset();
  // 两边都合法（seq 连续），但同一 seq 上是不同内容 → 谁也不是谁的前缀
  const ours = put(sessionLog('s1', [0, 1, 2], '/home/u/ws', 'A'));
  const theirs = put(sessionLog('s1', [0, 1, 2], '/home/u/ws', 'B'));
  const plan = await planDelivery(snapshot('main', [
    unit('sessions/--home-u-ws--/s1/session.v4.jsonl.zstd', 'A4', { kind: 'session-log', ours, theirs }),
  ]), makeDeps());
  assert.equal(plan.overlays.length, 0);
  assert.equal(plan.holds.length, 1);
  assert.equal(plan.holds[0].reason, 'divergent-session-history');
});

await step('交付：本机会话日志损坏时绝不上传 —— 连强制覆盖也不行', async () => {
  reset();
  const broken = put(sessionLog('s1', [0, 2])); // seq 断点
  const theirs = put(sessionLog('s1', [0, 1]));
  const path = 'sessions/--home-u-ws--/s1/session.v4.jsonl.zstd';

  const held = await planDelivery(snapshot('main', [
    unit(path, 'A2', { kind: 'session-log', ours: broken }),
  ]), makeDeps());
  assert.equal(held.holds[0].reason, 'corrupt-session-log');

  const forced = await planDelivery(snapshot('main', [
    unit(path, 'A2', { kind: 'session-log', ours: broken }),
  ], { forced: new Map([[path, 'ours']]) }), makeDeps());
  assert.equal(forced.holds[0].reason, 'corrupt-session-log', 'forced=ours 也必须被拦下');

  const deleted = await planDelivery(snapshot('main', [
    unit(path, 'A2', { kind: 'session-log', ours: broken }),
  ], { forced: new Map([[path, 'delete']]) }), makeDeps());
  assert.equal(deleted.overlays.length, 1, '只有"删除"放行');
  assert.equal(deleted.overlays[0].content, null);
});

await step('交付保险：交付树里那版比本机磁盘更旧时，改用本机内容（真实事故的回归）', async () => {
  reset();
  const path = 'sessions/--home-u-ws--/s1/session.v4.jsonl.zstd';
  const older = put(sessionLog('s1', [0, 1]));          // 交付树（= 远端）那一版
  localFiles.set(path, sessionLog('s1', [0, 1, 2]));    // 本机磁盘更新

  const plan = await planDelivery(snapshot('main', [
    unit(path, 'A1', { kind: 'session-log', ours: older, theirs: older }),
  ]), makeDeps());

  assert.equal(plan.overlays.length, 1);
  assert.equal(plan.overlays[0].safety, 'keep-newest-rows');
  assert.equal(plan.overlays[0].content.toString('utf8'), localFiles.get(path).toString('utf8'));
  assert.ok(plan.notes.some((n) => n.level === 'warn' && n.stage === 'deliver'));
});

await step('交付保险：交付树已经是超集时不动它（不制造无谓的改动）', async () => {
  reset();
  const path = 'sessions/--home-u-ws--/s1/session.v4.jsonl.zstd';
  const newer = put(sessionLog('s1', [0, 1, 2]));
  localFiles.set(path, sessionLog('s1', [0, 1]));

  const plan = await planDelivery(snapshot('main', [
    unit(path, 'A1', { kind: 'session-log', ours: newer, theirs: newer }),
  ]), makeDeps());
  assert.equal(plan.overlays.length, 0);
});

await step('交付：被忽略的单元什么都不产生', async () => {
  reset();
  const plan = await planDelivery(snapshot('main', [
    unit('a.txt', 'IGNORED', { ours: put('x') }),
  ]), makeDeps());
  assert.equal(plan.overlays.length, 0);
  assert.equal(plan.holds.length, 0);
});

/* ================= 取回计划 ================= */

await step('取回：A3/A7 交给 git，纯追加的会话日志写回内容合并结果', async () => {
  reset();
  const ours = put(sessionLog('s1', [0, 1]));
  const theirs = put(sessionLog('s1', [0, 1, 2]));
  const plan = await planRetrieval(snapshot('main', [
    unit('a.txt', 'A3', { ours: put('a'), theirs: put('b') }),
    unit('sessions/--home-u-ws--/s1/session.v4.jsonl.zstd', 'A4', { kind: 'session-log', ours, theirs }),
  ]), makeDeps());
  assert.deepEqual(plan.passthrough, ['a.txt']);
  assert.equal(plan.contentMerges.length, 1);
  assert.equal(plan.protects.length, 0);
});

await step('取回：会话分叉 → 保护本机 + 登记待裁决', async () => {
  reset();
  const plan = await planRetrieval(snapshot('main', [
    unit('sessions/--home-u-ws--/s1/session.v4.jsonl.zstd', 'A4', {
      kind: 'session-log',
      ours: put(sessionLog('s1', [0, 1, 2], '/home/u/ws', 'A')),
      theirs: put(sessionLog('s1', [0, 1, 2], '/home/u/ws', 'B')),
    }),
  ]), makeDeps());
  assert.deepEqual(plan.protects, ['sessions/--home-u-ws--/s1/session.v4.jsonl.zstd']);
  assert.equal(plan.holds[0].reason, 'divergent-session-history');
});

await step('取回：远端删除按记忆决定"本机也删"还是"本机保留"', async () => {
  reset();
  const u = unit('a.txt', 'A11', { ours: put('a'), theirs: null });

  const ask = await planRetrieval(snapshot('main', [u]), makeDeps());
  assert.deepEqual(ask.protects, ['a.txt']);
  assert.equal(ask.holds[0].reason, 'remote-deleted');

  const del = await planRetrieval(snapshot('main', [u], {
    decisions: new Map([['main:a.txt', { choice: 'delete' }]]),
  }), makeDeps());
  assert.deepEqual(del.protects, []);
  assert.equal(del.holds.length, 0);

  const keep = await planRetrieval(snapshot('main', [u], {
    decisions: new Map([['main:a.txt', { choice: 'keep' }]]),
  }), makeDeps());
  assert.deepEqual(keep.protects, ['a.txt']);
  assert.equal(keep.holds.length, 0);
});

await step('取回：派生缓存两边都改 → 取本机，不产生裁决项', async () => {
  reset();
  const plan = await planRetrieval(snapshot('main', [
    unit('storages/session_projcache/sessions/s1.json', 'A4', { kind: 'cache', ours: put('{}'), theirs: put('{"x":1}') }),
  ]), makeDeps());
  assert.deepEqual(plan.caches, ['storages/session_projcache/sessions/s1.json']);
  assert.equal(plan.holds.length, 0);
});

await step('取回：忽略的单元被保护且不产生裁决项', async () => {
  reset();
  const plan = await planRetrieval(snapshot('main', [unit('a.txt', 'IGNORED')]), makeDeps());
  assert.deepEqual(plan.protects, ['a.txt']);
  assert.equal(plan.holds.length, 0);
});

/* ================= 统一入口与内容合并 ================= */

await step('buildPlan 按方向分派，且计划形状一致', async () => {
  reset();
  const snap = snapshot('main', [unit('a.txt', 'A2', { ours: put('x') })]);
  const push = await buildPlan(snap, 'push', makeDeps());
  const pull = await buildPlan(snap, 'pull', makeDeps());
  for (const plan of [push, pull]) {
    for (const key of ['units', 'overlays', 'holds', 'protects', 'contentMerges', 'caches', 'passthrough', 'notes']) {
      assert.ok(Array.isArray(plan[key]), `plan.${key} 必须是数组`);
    }
  }
  assert.equal(push.overlays.length, 1);
  assert.equal(pull.passthrough.length, 1); // A2 在取回侧交给 git
});

await step('mergeUnitContent：二进制两边都改 → binary-both-changed', async () => {
  reset();
  const u = unit('a.bin', 'A4', { kind: 'binary', ours: put(Buffer.from([0, 1, 2])), theirs: put(Buffer.from([0, 3, 4])) });
  const m = await mergeUnitContent(makeDeps(), u);
  assert.equal(m.ok, false);
  assert.equal(m.reason, 'binary-both-changed');
});

await step('mergeUnitContent：文本三路合并失败 → 沿用 git 给的原因', async () => {
  reset();
  const merges = new Map([['a.txt', { ok: false, reason: 'text-overlap' }]]);
  const u = unit('a.txt', 'A4', { kind: 'text', base: put('base\n'), ours: put('ours\n'), theirs: put('theirs\n') });
  const m = await mergeUnitContent(makeDeps({ merges }), u);
  assert.equal(m.ok, false);
  assert.equal(m.reason, 'text-overlap');
});

finish();
