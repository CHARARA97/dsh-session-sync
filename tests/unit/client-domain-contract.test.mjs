/**
 * 客户端 ↔ 领域层的契约。
 *
 * 这组测试的来历：结果卡写了 `tally.res.error`（`tallyOutcomes` 没有 `res` 字段），
 * 一渲染就抛 TypeError，整块面板变空白。渲染测试当时没执行到那条分支，所以全绿。
 *
 * 结论：**客户端消费领域函数的返回值时，字段必须被单独钉住**。
 * 渲染测试证明"画面能画出来"，这里证明"喂给画面的数据形状没错"。
 *
 * 运行：node tests/unit/client-domain-contract.test.mjs
 */
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';
import {
  tallyOutcomes, WORKSPACE_OUTCOMES, WORKSPACE_ERROR_KINDS,
  outcomeLabel, outcomeCode, outcomeLevel, errorLabel,
  ARCHIVE_FILTERS, SESSION_ORIGINS,
} from '../../src/domain/outcomes.js';

await step('tallyOutcomes 的返回字段就是这 7 个，多一个少一个都算破坏契约', () => {
  const t = tallyOutcomes([{ outcome: 'pushed' }]);
  assert.deepEqual(Object.keys(t).sort(),
    ['byOutcome', 'error', 'failed', 'ok', 'skip', 'total', 'warn'],
    '返回字段变了：客户端按这些名字取值，改名/加字段都要同步检查');
  // 明确钉住"没有 res 字段"——上一次事故就是访问了不存在的字段
  assert.equal('res' in t, false, 'tally 没有 res 字段；拼错会得到 undefined 并抛 TypeError');
});

await step('tallyOutcomes 的每个字段类型都符合客户端的使用方式', () => {
  const t = tallyOutcomes([
    { outcome: 'pushed' }, { outcome: 'ignored' }, { outcome: 'error', error: 'no-path' },
  ]);
  for (const k of ['total', 'ok', 'skip', 'warn', 'error']) {
    assert.equal(typeof t[k], 'number', `${k} 必须是数字`);
  }
  assert.ok(t.byOutcome && typeof t.byOutcome === 'object', 'byOutcome 必须是对象');
  assert.ok(Array.isArray(t.failed), 'failed 必须是数组');
  assert.equal(t.failed.length, 1);
});

await step('客户端用到的每个登记表查找函数都返回可渲染的字符串', () => {
  // 结果卡会把这些值直接拼进 JSX 文本，返回对象会在渲染期抛错
  for (const name of Object.keys(WORKSPACE_OUTCOMES)) {
    assert.equal(typeof outcomeLabel(name), 'string', `outcomeLabel(${name}) 必须是字符串`);
    assert.equal(typeof outcomeCode(name), 'string', `outcomeCode(${name}) 必须是字符串`);
    assert.equal(typeof outcomeLevel(name), 'string', `outcomeLevel(${name}) 必须是字符串`);
  }
  for (const name of Object.keys(WORKSPACE_ERROR_KINDS)) {
    assert.equal(typeof errorLabel(name), 'string', `errorLabel(${name}) 必须是字符串`);
  }
  // 未知值也要能安全渲染（客户端会把服务端传来的任意值原样拼进去）
  assert.equal(typeof outcomeLabel('不存在'), 'string');
  assert.equal(typeof errorLabel('一段自由文本报错'), 'string');
});

await step('客户端界面选项的数据源形状稳定', () => {
  for (const [value, spec] of Object.entries(ARCHIVE_FILTERS)) {
    assert.equal(typeof value, 'string');
    assert.equal(typeof spec.label, 'string', `ARCHIVE_FILTERS.${value} 缺少 label`);
    assert.match(spec.code, /^AR-\d{2}$/);
  }
  for (const [value, spec] of Object.entries(SESSION_ORIGINS)) {
    assert.equal(typeof value, 'string');
    assert.equal(typeof spec.label, 'string', `SESSION_ORIGINS.${value} 缺少 label`);
  }
});

finish();
