/**
 * 运行结果守卫。
 *
 * 起因：每个工作区用例各拼一套布尔字段（`pushed` / `pulled` / `upToDate` /
 * `skipped` / `ignored` / `empty` / `error`），而且 `pulled` 有时是布尔、
 * 有时是"用哪种方式取回的"字符串。`summarize()` 只认得其中两个 ——
 * "3 个工作区有冲突待裁决"这类话根本说不出来；失败原因还把 `no-path`
 * 这种裸 token 直接拼给用户看。
 *
 * 运行：node tests/unit/outcomes.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';

import {
  WORKSPACE_OUTCOMES, WORKSPACE_OUTCOME_VALUES, WORKSPACE_ERROR_KINDS,
  isKnownOutcome, outcomeLabel, outcomeCode, outcomeLevel,
  tallyOutcomes, operationOk, errorLabel,
} from '../../src/domain/outcomes.js';
import { summarize } from '../../src/app/summarize.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const WS_DIR = path.join(ROOT, 'src', 'app', 'workspaces');

await step('每条结果都有唯一代号、合法级别与中文说法', () => {
  const codes = new Set();
  for (const [name, spec] of Object.entries(WORKSPACE_OUTCOMES)) {
    assert.match(spec.code, /^WS-\d{2}$/, `${name} 的代号不合法`);
    assert.equal(codes.has(spec.code), false, `代号重复：${spec.code}`);
    codes.add(spec.code);
    assert.ok(['ok', 'skip', 'warn', 'error'].includes(spec.level), `${name} 的级别不合法`);
    assert.ok(spec.label && spec.label.length > 1, `${name} 缺少中文说法`);
    assert.equal(outcomeCode(name), spec.code);
    assert.equal(outcomeLabel(name), spec.label);
    assert.equal(outcomeLevel(name), spec.level);
  }
});

await step('工作区用例产生的每个 outcome 都已登记', () => {
  const found = new Map();
  const re = /outcome:\s*(?:held && held\.length \? '([a-zA-Z]+)' : '([a-zA-Z]+)'|'([a-zA-Z]+)')/g;
  for (const name of fs.readdirSync(WS_DIR)) {
    if (!name.endsWith('.js')) continue;
    const code = fs.readFileSync(path.join(WS_DIR, name), 'utf8');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) {
      for (const v of [m[1], m[2], m[3]]) if (v) found.set(v, name);
    }
  }
  assert.ok(found.size >= 5, `只找到 ${found.size} 种结果，扫描规则是不是失效了？`);
  const unknown = [...found.keys()].filter((o) => !isKnownOutcome(o));
  assert.deepEqual(unknown, [], `以下结果没有登记：\n  ${unknown.join('\n  ')}`);
});

await step('工作区失败原因有中文说法，不再把裸 token 拼给用户', () => {
  for (const kind of Object.keys(WORKSPACE_ERROR_KINDS)) {
    const label = errorLabel(kind);
    assert.notEqual(label, kind, `${kind} 没有中文说法`);
    assert.match(label, /[\u4e00-\u9fa5]/, `${kind} 的文案不像中文：${label}`);
  }
  // 自由文本原样透传
  assert.equal(errorLabel('工作区影子仓库初始化失败：…'), '工作区影子仓库初始化失败：…');
});

await step('tallyOutcomes 按级别统计，且不会漏掉失败', () => {
  const t = tallyOutcomes([
    { outcome: 'pulled' }, { outcome: 'pulled' }, { outcome: 'upToDate' },
    { outcome: 'ignored' }, { outcome: 'held' }, { outcome: 'error', error: 'no-path' },
  ]);
  assert.equal(t.total, 6);
  assert.equal(t.ok, 3);
  assert.equal(t.skip, 1);
  assert.equal(t.warn, 1);
  assert.equal(t.error, 1);
  assert.equal(t.byOutcome.pulled, 2);
  assert.equal(t.failed.length, 1);

  // 防御：没声明 outcome 但有 error → 算失败；两者都没有 → 视为已是最新
  assert.equal(tallyOutcomes([{ error: 'boom' }]).error, 1);
  assert.equal(tallyOutcomes([{}]).byOutcome.upToDate, 1);
});

await step('operationOk：工作区失败必须让整次操作失败', () => {
  assert.equal(operationOk({ workspaces: [{ outcome: 'pushed' }] }), true);
  assert.equal(operationOk({ workspaces: [{ outcome: 'ignored' }] }), true);
  assert.equal(operationOk({ workspaces: [{ outcome: 'error', error: 'merge' }] }), false);
  assert.equal(operationOk({ workspaces: [], error: '有冲突待裁决' }), false);
  assert.equal(operationOk({ workspaces: [], hardError: true }), false);
});

await step('summarize 能说出"几个工作区各自怎么了"', () => {
  const push = summarize({
    direction: 'push',
    workspaces: [{ outcome: 'pushed' }, { outcome: 'pushed' }, { outcome: 'ignored' }],
    conflicts: [],
  });
  assert.match(push, /已推送 2 个工作区/);
  assert.match(push, /1 个工作区已忽略/);

  const pull = summarize({
    direction: 'pull',
    applied: ['a', 'b'],
    workspaces: [{ outcome: 'pulled' }, { outcome: 'held' }],
  });
  assert.match(pull, /写入 2 个文件/);
  assert.match(pull, /1 个工作区有冲突待裁决/);
});

await step('summarize 的失败原因用中文，且不再吞掉明细', () => {
  const s = summarize({
    direction: 'pull',
    workspaces: [
      { title: '项目A', outcome: 'error', error: 'no-path' },
      { title: '项目B', outcome: 'error', error: 'merge' },
    ],
    error: '2 个工作区同步失败',
  });
  assert.match(s, /本机没有可用的目录/, `应当翻译 no-path：${s}`);
  assert.match(s, /合并失败/, `应当翻译 merge：${s}`);
  assert.equal(s.includes('no-path'), false, '不该把裸 token 给用户看');
  assert.match(s, /2 个工作区失败/, '明细不该被 r.error 吞掉');
});

finish();
