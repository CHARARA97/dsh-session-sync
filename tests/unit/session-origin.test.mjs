/**
 * 会话来源判定的真值表。
 *
 * 这组断言的来历：一度以为 `parentSession` 能判子代理，结果用户 fork 一个对话后
 * 发现——fork 出来的会话**同样带 `parentSession`**，但没有 `origin`、深度为 0。
 * 拿它当判据会把正常的「分叉对话」误标成「AI 子代理」并从列表里藏掉。
 * 所以这里专门钉住 fork 不被误判。
 *
 * 运行：node tests/unit/session-origin.test.mjs
 */
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';
import { originOf, isSubagent } from '../../src/domain/session-origin.js';

/** 本机上真实的三种会话头（取自 ~/.dsh/sessions） */
const REAL = {
  // 普通用户会话
  user: { type: 'session', version: 4, id: 'session-083542e6-…', isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
  // 用户主动 fork 的对话：有血统、有 fork 标记，但没有 origin
  fork: { type: 'session', version: 4, id: 'session-45a14021-…', parentSession: 'session-083542e6-…', isSeeded: true, delegationDepth: 0, agentPreset: 'standard' },
  // AI 派生的子代理会话
  subagent: { type: 'session', version: 4, id: '6bae2442-…', parentSession: 'session-083542e6-…', isSeeded: true, origin: 'subagent', delegationDepth: 1, agentPreset: 'standard' },
};

await step('DSH 契约：origin=subagent 判为子代理', () => {
  assert.equal(originOf(REAL.subagent), 'subagent');
  assert.equal(isSubagent(REAL.subagent), true);
});

await step('回归：用户 fork 的会话带 parentSession，但必须判为普通会话', () => {
  // 这是本用例存在的理由：parentSession 是 fork 血统，不是子代理标记
  assert.equal(originOf(REAL.fork), 'user');
  assert.equal(isSubagent(REAL.fork), false);
});

await step('兜底：只有深度、没有 origin 时仍能判出子代理', () => {
  assert.equal(originOf({ delegationDepth: 1 }), 'subagent');
  assert.equal(originOf({ delegationDepth: 2 }), 'subagent');
  // 但深度 0 不算
  assert.equal(originOf({ delegationDepth: 0 }), 'user');
});

await step('普通会话与缺字段：一律判为普通会话（宁可多显示，不可误藏）', () => {
  assert.equal(originOf(REAL.user), 'user');
  assert.equal(originOf({}), 'user');
  assert.equal(originOf(null), 'user');
  assert.equal(originOf(undefined), 'user');
  assert.equal(originOf('subagent'), 'user', '字符串不是会话头');
  assert.equal(originOf({ origin: 'unknown', delegationDepth: 0 }), 'user', '未知 origin 不冒充子代理');
});

await step('判定只看字段本身，不要求父会话存在（跨机同步来的子代理也能认出）', () => {
  assert.equal(originOf({ origin: 'subagent', parentSession: 'session-不在本机' }), 'subagent');
});

finish();
