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
  WORKSPACE_OUTCOMES, WORKSPACE_OUTCOME_VALUES, WORKSPACE_ERROR_KINDS, OUTCOME_FAMILIES,
  REPO_STATES, SESSION_STATES, SESSION_ORIGINS, ARCHIVE_FILTERS, VALIDATION_PROBLEMS, SESSION_WRITE_MODES,
  MERGE_OUTCOMES, WRITE_VERIFY_RESULTS, UNIT_KINDS, WORKSPACE_PULL_MODES,
  CONTENT_MERGE_MODES, FORCE_MODES, ALIGN_OUTCOMES, RESOLVE_OUTCOMES, RESOLVE_ERRORS,
  RUN_SOURCES, SCOPE_MODES,
  isKnownOutcome, outcomeLabel, outcomeCode, outcomeLevel, labelOf, codeOf,
  tallyOutcomes, operationOk, errorLabel,
} from '../../src/domain/outcomes.js';
import { summarize } from '../../src/app/summarize.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const WS_DIR = path.join(ROOT, 'src', 'app', 'workspaces');


/* ================= 所有族：结构、代号、文案 ================= */

/** 全部状态/结果族（新增族忘了登记在这张表里，下面的"完整性"检查会漏，所以两边都列） */
const ALL_FAMILIES = {
  WORKSPACE_OUTCOMES, WORKSPACE_ERROR_KINDS,
  REPO_STATES, SESSION_STATES, SESSION_ORIGINS, ARCHIVE_FILTERS, VALIDATION_PROBLEMS, SESSION_WRITE_MODES,
  MERGE_OUTCOMES, WRITE_VERIFY_RESULTS, UNIT_KINDS, WORKSPACE_PULL_MODES,
  CONTENT_MERGE_MODES, FORCE_MODES, ALIGN_OUTCOMES, RESOLVE_OUTCOMES, RESOLVE_ERRORS,
  RUN_SOURCES, SCOPE_MODES,
};

await step('每个族都是 { 值: {code,label} } 结构，没有裸字符串族', () => {
  for (const [name, registry] of Object.entries(ALL_FAMILIES)) {
    const keys = Object.keys(registry);
    assert.ok(keys.length > 0, `族 ${name} 是空的`);
    for (const k of keys) {
      const spec = registry[k];
      assert.equal(typeof spec, 'object', `${name}.${k} 应当是 {code,label} 而不是裸字符串`);
      assert.equal(typeof spec.code, 'string', `${name}.${k} 缺少 code`);
      assert.equal(typeof spec.label, 'string', `${name}.${k} 缺少中文文案`);
      assert.match(spec.code, /^[A-Z]{2}-\d{2}$/, `${name}.${k} 的代号不合法：${spec.code}`);
      assert.match(spec.label, /[\u4e00-\u9fa5]/, `${name}.${k} 的文案不像中文：${spec.label}`);
      // 通用查询必须与直接读结构一致
      assert.equal(codeOf(registry, k), spec.code);
      assert.equal(labelOf(registry, k), spec.label);
    }
  }
});

await step('代号全局唯一（跨族也不重复，否则 grep 会指向两条）', () => {
  const seen = new Map();
  for (const [name, registry] of Object.entries(ALL_FAMILIES)) {
    for (const [k, spec] of Object.entries(registry)) {
      assert.equal(seen.has(spec.code), false,
        `代号 ${spec.code} 同时属于 ${seen.get(spec.code)} 与 ${name}.${k}`);
      seen.set(spec.code, `${name}.${k}`);
    }
  }
  // 当前 16 个族共 59 条；数量下降说明有族被删或没纳入 ALL_FAMILIES
  assert.ok(seen.size >= 55, `代号总数偏少（${seen.size}），是不是有族没纳入 ALL_FAMILIES？`);
});

await step('OUTCOME_FAMILIES 覆盖了所有族，没有漏登记也没有多余项', () => {
  const listed = new Set();
  for (const list of Object.values(OUTCOME_FAMILIES)) for (const v of list) listed.add(v);
  for (const [name, registry] of Object.entries(ALL_FAMILIES)) {
    for (const k of Object.keys(registry)) {
      assert.ok(listed.has(k), `${name}.${k} 没有出现在 OUTCOME_FAMILIES 里，familiesOf() 会查不到`);
    }
  }
});

await step('未登记的值：labelOf 原样返回、codeOf 返回 null（绝不吞信息）', () => {
  assert.equal(labelOf(REPO_STATES, '不存在的状态'), '不存在的状态');
  assert.equal(codeOf(REPO_STATES, '不存在的状态'), null);
});

/* ================= mode: 字面量必须可追溯 ================= */

await step('代码里每个 `mode: \'…\'` 都属于某个已登记族（git 文件模式除外）', () => {
  const modeValues = new Set();
  const re = /mode:\s*'([a-zA-Z0-9-]+)'/g;
  const SRC = path.join(ROOT, 'src');
  const walk = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, out);
      else if (ent.name.endsWith('.js')) out.push(abs);
    }
    return out;
  };
  for (const abs of walk(SRC)) {
    const code = fs.readFileSync(abs, 'utf8');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) modeValues.add(m[1]);
  }
  // 100644 这类是 git 的文件模式，不是语义模式
  const semantic = [...modeValues].filter((v) => !/^\d{6}$/.test(v));
  assert.ok(semantic.length >= 5, `只找到 ${semantic.length} 个 mode 值，扫描规则是不是失效了？`);
  const known = new Set();
  for (const list of Object.values(OUTCOME_FAMILIES)) for (const v of list) known.add(v);
  const unknown = semantic.filter((v) => !known.has(v));
  assert.deepEqual(unknown, [], `以下 mode 值没有登记，界面上会显示英文代号：\n  ${unknown.join('\n  ')}`);
});


await step('裁决问题条目：每处 pushIssue 用的代号都已登记', () => {
  const SRC = path.join(ROOT, 'src');
  const walk = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, out);
      else if (ent.name.endsWith('.js')) out.push(abs);
    }
    return out;
  };
  const re = /pushIssue\([^,]+,\s*'([a-z-]+)'/g;
  const used = new Set();
  for (const abs of walk(SRC)) {
    const code = fs.readFileSync(abs, 'utf8');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) used.add(m[1]);
  }
  assert.ok(used.size >= 6, `只找到 ${used.size} 个问题代号，扫描规则是不是失效了？`);
  const unknown = [...used].filter((c) => !Object.hasOwn(RESOLVE_ERRORS, c));
  assert.deepEqual(unknown, [], `以下问题代号没有登记，界面上只能看到英文：\n  ${unknown.join('\n  ')}`);
});

await step('代码里每个 `outcome: \'…\'` 都属于某个已登记族', () => {
  const SRC = path.join(ROOT, 'src');
  const walk = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, out);
      else if (ent.name.endsWith('.js')) out.push(abs);
    }
    return out;
  };
  const re = /outcome:\s*'([a-zA-Z-]+)'/g;
  const used = new Set();
  for (const abs of walk(SRC)) {
    const code = fs.readFileSync(abs, 'utf8');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) used.add(m[1]);
  }
  assert.ok(used.size >= 5, `只找到 ${used.size} 个 outcome 值，扫描规则是不是失效了？`);
  const known = new Set();
  for (const list of Object.values(OUTCOME_FAMILIES)) for (const v of list) known.add(v);
  const unknown = [...used].filter((v) => !known.has(v));
  assert.deepEqual(unknown, [], `以下 outcome 没有登记：\n  ${unknown.join('\n  ')}`);
});

/* ================= 客户端不得再映射服务端枚举 ================= */

await step('客户端不再硬编码服务端状态的中文（文案由宿主端下发）', () => {
  const clientDir = path.join(ROOT, 'src', 'interfaces', 'client');
  const walk = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, out);
      else if (ent.name.endsWith('.js')) out.push(abs);
    }
    return out;
  };
  const enums = [
    ...Object.keys(REPO_STATES), ...Object.keys(SESSION_STATES),
    ...Object.keys(VALIDATION_PROBLEMS), ...Object.keys(WRITE_VERIFY_RESULTS),
  ];
  const offenders = [];
  for (const abs of walk(clientDir)) {
    const code = fs.readFileSync(abs, 'utf8');
    // 只看代码行，跳过注释里的说明
    const codeOnly = code.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
    for (const v of enums) {
      if (v.length < 4) continue;
      if (new RegExp(`['"]${v}['"]`).test(codeOnly)) {
        offenders.push(`${path.relative(ROOT, abs)} 硬编码了 "${v}"`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    `客户端必须用宿主端下发的 label，不要自己映射：\n  ${offenders.join('\n  ')}`);
});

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
  // 工作区侧有两种写法，都要扫到：
  //   1. 直接返回字面量：`{ outcome: 'ignored' }`（只有"寄存器路径"和"无 path"两处这样写）
  //   2. 统一构造器：`done('pushed', {...})`，含三元 `done(cond ? 'held' : 'upToDate', ...)`
  const found = new Map();
  const patterns = [
    /\boutcome:\s*'([a-zA-Z-]+)'/g,
    // `(?<!\\.)` 排除 `progress.done('ws', …)` 这类属性调用（那是过程日志的 stage 名）
    /(?<!\.)\bdone\(\s*(?:[^,()]*?\?\s*'([a-zA-Z-]+)'\s*:\s*'([a-zA-Z-]+)'|'([a-zA-Z-]+)')/g,
  ];
  for (const name of fs.readdirSync(WS_DIR)) {
    if (!name.endsWith('.js')) continue;
    const code = fs.readFileSync(path.join(WS_DIR, name), 'utf8');
    for (const re of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(code))) {
        for (const v of m.slice(1)) if (v) found.set(v, name);
      }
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
