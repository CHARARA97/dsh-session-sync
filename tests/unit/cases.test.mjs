/**
 * 用例登记表守卫。
 *
 * 这个文件存在的理由：同一套"情形 → 选项 → 含义"以前被独立解释了四次，
 * 代价是文案漂移、两个原因没有文案、以及一个**数据丢失** bug
 * （推送侧对删除类用 `else` 兜底，`modify-delete` 收到 `local` 会删掉本机文件）。
 *
 * 所以这里不测"文案对不对"，而是测**结构不可能绕过登记表**：
 *   1. 代码里出现的每一个 `reason` 字面量都必须登记；
 *   2. 每条登记都必须是完整的（code / 文案 / 选项 / 效果）；
 *   3. 每个 (情形, 裁决) 组合只有一种效果，非法组合必须被拒绝；
 *   4. 客户端不得再自定义一份原因文案。
 *
 * 运行：node tests/unit/cases.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';

import {
  CONFLICT_CASES, CONFLICT_REASONS, DELETE_REASONS, REPAIRABLE_REASONS,
  DECISIONS, DECISION_VALUES, EFFECT_VALUES, EFFECTS,
  assertChoice, caseCode, caseLabel, caseLogText, effectOf, familiesOf, CASE_FAMILIES, DEFAULT_ON_CONFLICT,
  defaultSide,
  isDeleteReason, isRepairableReason, isKnownCase, isValidChoice, optionsFor,
} from '../../src/domain/cases.js';
import { holdReasonText, HOLD_REASONS } from '../../src/domain/unit.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = path.join(ROOT, 'src');

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, out);
    else if (ent.name.endsWith('.js')) out.push(abs);
  }
  return out;
}
const srcFiles = walk(SRC);

/* ================= 1. 代码里出现的情形必须登记 ================= */

/** 会产生"冲突原因"的文件：它们的 reason 字面量必须落在 CONFLICT_CASES 里 */
const CONFLICT_PRODUCERS = [
  'src/domain/plan.js',
  'src/app/text-merge.js',
  'src/app/pull.js',
];

function reasonLiterals() {
  const found = new Map(); // reason → Set<relPath>
  const re = /reason:\s*'([a-z][a-z0-9-]+)'/g;
  for (const abs of srcFiles) {
    const code = fs.readFileSync(abs, 'utf8');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) {
      const r = m[1];
      if (!found.has(r)) found.set(r, new Set());
      found.get(r).add(path.relative(ROOT, abs).split(path.sep).join('/'));
    }
  }
  return found;
}

await step('代码里每个 `reason: …` 字面量都属于某个已登记的情形族', () => {
  const orphan = [...reasonLiterals().entries()]
    .filter(([r]) => familiesOf(r).length === 0)
    .map(([r, files]) => `${r}  (${[...files].join(', ')})`);
  assert.deepEqual(orphan, [],
    '以下原因不属于任何已登记的情形族（src/domain/cases.js 的 CASE_FAMILIES）：\n  '
    + orphan.join('\n  '));
});

await step('情形族目录完整：每个族非空，且 conflict 族与登记表一致', () => {
  const families = Object.entries(CASE_FAMILIES);
  assert.ok(families.length >= 8, `情形族太少（${families.length}），是不是漏登记了？`);
  for (const [name, list] of families) {
    assert.ok(Array.isArray(list) && list.length > 0, `情形族 ${name} 是空的`);
    assert.equal(new Set(list).size, list.length, `情形族 ${name} 有重复值`);
  }
  assert.deepEqual([...CASE_FAMILIES.conflict].sort(), [...CONFLICT_REASONS].sort());
});

await step('冲突产生处给出的原因必须登记为 CONFLICT_CASE', () => {
  const bad = [];
  for (const [reason, files] of reasonLiterals()) {
    for (const f of files) {
      if (!CONFLICT_PRODUCERS.includes(f)) continue;
      if (!isKnownCase(reason)) bad.push(`${reason}  (来自 ${f})`);
    }
  }
  assert.deepEqual(bad, [],
    `以下冲突原因没有登记，界面会显示英文代号且入口无法校验：\n  ${bad.join('\n  ')}`);
});

await step('每条冲突情形都确实会被产生（不是死条目）', () => {
  const allSrc = srcFiles
    .filter((f) => !f.endsWith(path.join('domain', 'cases.js')))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
  const never = CONFLICT_REASONS.filter((r) => !new RegExp(`['"]${r}['"]`).test(allSrc));
  assert.deepEqual(never, [], `以下情形已登记但代码里从不产生：\n  ${never.join('\n  ')}`);
});

/* ================= 2. 每条登记都完整 ================= */

await step('默认动作统一为「停手等裁决」，没有隐式自动选边', () => {
  assert.equal(DEFAULT_ON_CONFLICT, 'hold');
});

await step('每个情形都有合法默认侧（pull / delivery），且只有 A9 在推送侧', () => {
  for (const reason of CONFLICT_REASONS) {
    assert.ok(['pull', 'delivery'].includes(defaultSide(reason)), `${reason} 的默认侧不合法`);
  }
  // A9 只可能在推送侧被发现；早期记录没有 side 字段时靠这条推断
  assert.equal(defaultSide('delete-local'), 'delivery');
  assert.equal(defaultSide('text-overlap'), 'pull');
});

await step('每条登记都有唯一的 CC-xx 代号', () => {
  const codes = CONFLICT_REASONS.map((r) => caseCode(r));
  for (const [r, c] of codes.entries()) {
    assert.match(c, /^CC-\d{2}$/, `${CONFLICT_REASONS[r]} 的代号不合法：${c}`);
  }
  assert.equal(new Set(codes).size, codes.length, '存在重复代号，grep 会指向多条');
});

await step('每条登记都有界面文案、日志文案与非空选项', () => {
  for (const reason of CONFLICT_REASONS) {
    const c = CONFLICT_CASES[reason];
    assert.ok(c.label && c.label.length > 2, `${reason} 缺少界面文案`);
    assert.ok(c.logText && c.logText.length > 2, `${reason} 缺少日志文案`);
    assert.ok(Array.isArray(c.options) && c.options.length >= 2, `${reason} 的选项少于两个`);
    assert.ok(['content', 'corrupt', 'delete'].includes(c.family), `${reason} 的 family 不合法`);
  }
});

await step('每个选项都有 值 / 文案 / 效果，且效果在闭集内', () => {
  for (const reason of CONFLICT_REASONS) {
    const seen = new Set();
    for (const o of CONFLICT_CASES[reason].options) {
      assert.ok(DECISION_VALUES.includes(o.value), `${reason} 的选项值 ${o.value} 不在 DECISIONS 里`);
      assert.ok(!seen.has(o.value), `${reason} 的选项 ${o.value} 重复`);
      seen.add(o.value);
      assert.ok(o.label && o.label.length > 0, `${reason}.${o.value} 缺少按钮文案`);
      assert.ok(EFFECT_VALUES.has(o.effect), `${reason}.${o.value} 的效果 ${o.effect} 不在 EFFECTS 里`);
      assert.equal(effectOf(reason, o.value), o.effect, `${reason}.${o.value} 的 effectOf 与登记不一致`);
    }
  }
});

/* ================= 3. 组合只有一个效果，非法组合被拒 ================= */

await step('内容类只给三选一，删除类只给两选一', () => {
  for (const reason of CONFLICT_REASONS) {
    const values = optionsFor(reason).map((o) => o.value);
    if (isDeleteReason(reason)) {
      assert.deepEqual([...values].sort(), ['delete', 'keep'], `${reason} 是删除类，只能有 delete/keep`);
    } else {
      assert.deepEqual([...values].sort(), ['both', 'local', 'remote'], `${reason} 是内容类，只能有三选一`);
    }
  }
});

await step('assertChoice：合法组合返回效果，非法组合抛错且带代号', () => {
  for (const reason of CONFLICT_REASONS) {
    for (const o of CONFLICT_CASES[reason].options) {
      assert.equal(assertChoice(reason, o.value), o.effect);
    }
    for (const bad of DECISION_VALUES.filter((d) => !isValidChoice(reason, d))) {
      assert.throws(() => assertChoice(reason, bad),
        (e) => e.message.includes(caseCode(reason)),
        `${reason} + ${bad} 应当被拒绝并带上 ${caseCode(reason)}`);
    }
  }
  assert.throws(() => assertChoice('不存在的-情形', 'local'), /没有在 src\/domain\/cases\.js 登记/);
});

await step('删除类的 keep 不会产生「把本机重新上传」这种效果', () => {
  // 回归那条数据丢失：modify-delete 曾把 local 当成"接受删除"。
  // 现在 local 对该情形根本非法；而 keep 必须是 keep-local（保留本机），
  // remote-deleted 的 keep 必须是 keep-as-is（本机留着但不重传）。
  assert.equal(effectOf('modify-delete', 'keep'), EFFECTS.KEEP_LOCAL);
  assert.equal(effectOf('remote-deleted', 'keep'), EFFECTS.KEEP_AS_IS);
  assert.equal(effectOf('delete-local', 'keep'), EFFECTS.KEEP_AS_IS);
  assert.equal(isValidChoice('modify-delete', 'local'), false);
  assert.equal(isValidChoice('delete-local', 'local'), false);
});

/* ================= 4. 派生视图一致 ================= */

await step('DELETE_REASONS / REPAIRABLE_REASONS 与 family 一致', () => {
  assert.deepEqual([...DELETE_REASONS].sort(), [...CONFLICT_REASONS.filter((r) => CONFLICT_CASES[r].family === 'delete')].sort());
  assert.deepEqual([...REPAIRABLE_REASONS].sort(), [...CONFLICT_REASONS.filter((r) => CONFLICT_CASES[r].family === 'corrupt')].sort());
  assert.equal(DELETE_REASONS.length, 4, '删除类应当恰好 4 种');
  assert.equal(isDeleteReason('delete-local'), true);
  assert.equal(isDeleteReason('text-overlap'), false);
  assert.equal(isRepairableReason('corrupt-session-log'), true);
  assert.equal(isRepairableReason('text-overlap'), false);
});

await step('HOLD_REASONS 与登记表同一份，holdReasonText 返回日志文案', () => {
  assert.deepEqual([...HOLD_REASONS].sort(), [...CONFLICT_REASONS].sort());
  for (const reason of CONFLICT_REASONS) {
    assert.equal(holdReasonText(reason), caseLogText(reason));
  }
  assert.equal(holdReasonText('未知'), '未知', '未知原因原样返回，不吞信息');
});

await step('DECISIONS 覆盖了所有选项值，没有多余项', () => {
  const used = new Set();
  for (const reason of CONFLICT_REASONS) {
    for (const o of CONFLICT_CASES[reason].options) used.add(o.value);
  }
  assert.deepEqual([...used].sort(), [...DECISION_VALUES].sort(), 'DECISIONS 与登记表用到的选项值不一致');
  for (const v of DECISION_VALUES) assert.ok(DECISIONS[v], `${v} 缺少统称文案`);
});

await step('曾经没有文案的两个原因现在有文案', () => {
  for (const r of ['json-invalid-after-merge', 'merge-file-failed']) {
    assert.ok(isKnownCase(r), `${r} 必须登记`);
    assert.ok(caseLabel(r) && caseLabel(r) !== r, `${r} 应当有中文文案`);
  }
});

/* ================= 5. 客户端不得有第二份分类学 ================= */

await step('客户端不再自定义原因文案或删除类清单', () => {
  const clientDir = path.join(SRC, 'interfaces', 'client');
  const offenders = [];
  for (const abs of walk(clientDir)) {
    const code = fs.readFileSync(abs, 'utf8');
    for (const reason of CONFLICT_REASONS) {
      // 客户端里不该出现 `'divergent-session-history': '…'` 这种映射
      if (new RegExp(`['"]${reason}['"]\\s*:`).test(code)) {
        offenders.push(`${path.relative(ROOT, abs)} 定义了 ${reason} 的文案`);
      }
    }
    if (/DELETE_REASONS\s*=\s*\[/.test(code)) {
      offenders.push(`${path.relative(ROOT, abs)} 自己定义了 DELETE_REASONS`);
    }
  }
  assert.deepEqual(offenders, [], `客户端必须从 src/domain/cases.js 派生：\n  ${offenders.join('\n  ')}`);
});

await step('客户端的冲突选项入口引自登记表', () => {
  const p = path.join(SRC, 'interfaces', 'client', 'conflict-options.js');
  const code = fs.readFileSync(p, 'utf8');
  assert.match(code, /from '\.\.\/\.\.\/domain\/cases\.js'/,
    'conflict-options.js 必须从 domain/cases.js 导入，否则两端会再次漂移');
});

finish();
