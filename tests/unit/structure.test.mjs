/**
 * 结构守卫：防止这次重构的成果被时间磨回去。
 *
 * 起点是一个 3117 行的类，同一套策略抄了四份，代价是两次真实的数据事故。
 * 所以「文件不能太大」「名字要有规矩」不是审美洁癖，是让"再抄一份"这种事
 * 没法悄悄发生。任何一条失败都**不要**改这个文件来绕过 —— 去拆那个文件。
 *
 * 运行：node tests/unit/structure.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = path.join(ROOT, 'src');

/** 单文件行数上限。超了就拆，别加白名单 —— 白名单会变成垃圾场。 */
const MAX_LINES = 400;

/** 允许超过上限的文件：必须写清理由，且只允许是"纯数据/表格"性质。 */
const SIZE_EXEMPT = new Map();

const LAYERS = ['domain', 'ports', 'shared', 'adapters', 'app', 'interfaces', 'composition'];

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, out);
    else if (ent.name.endsWith('.js')) out.push(abs);
  }
  return out;
}

const files = walk(SRC);
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');

await step(`src/ 下单个文件不超过 ${MAX_LINES} 行`, () => {
  const tooBig = [];
  for (const abs of files) {
    const r = rel(abs);
    if (SIZE_EXEMPT.has(r)) continue;
    const n = fs.readFileSync(abs, 'utf8').split('\n').length;
    if (n > MAX_LINES) tooBig.push(`${r}（${n} 行）`);
  }
  assert.deepEqual(tooBig, [], `以下文件超出 ${MAX_LINES} 行，请按职责拆分：\n  ${tooBig.join('\n  ')}`);
});

await step('文件名一律小写 kebab-case（React 组件文件除外）', () => {
  // 唯一的例外：浏览器端组件文件用 PascalCase，与组件名一致 ——
  // 这是 React 生态的通用约定，强行小写反而更难对照。
  const PASCAL_OK = path.join('src', 'interfaces', 'client', 'components') + path.sep;
  const bad = [];
  for (const abs of files) {
    const r = rel(abs);
    const base = path.basename(abs);
    if (r.includes(PASCAL_OK) && /^[A-Z][A-Za-z0-9]*\.js$/.test(base)) continue;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*\.js$/.test(base)) bad.push(r);
  }
  assert.deepEqual(bad, [], `命名不合法（要么小写 kebab-case，要么在 components/ 下用 PascalCase）：\n  ${bad.join('\n  ')}`);
});

await step('src/ 下没有空目录', () => {
  const empty = [];
  const visit = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (!entries.length) empty.push(rel(dir));
    for (const e of entries) if (e.isDirectory()) visit(path.join(dir, e.name));
  };
  visit(SRC);
  assert.deepEqual(empty, [], `空目录（要么放文件，要么删掉）：\n  ${empty.join('\n  ')}`);
});

await step('分层目录都在，且至少有一个文件', () => {
  for (const layer of LAYERS) {
    const dir = path.join(SRC, layer);
    assert.ok(fs.existsSync(dir), `缺少分层目录 src/${layer}/`);
    assert.ok(walk(dir).length > 0, `src/${layer}/ 是空的`);
  }
});

await step('app/ 的子目录按「用例」分，且不嵌套超过一层', () => {
  const appDir = path.join(SRC, 'app');
  for (const ent of fs.readdirSync(appDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const sub = path.join(appDir, ent.name);
    for (const inner of fs.readdirSync(sub, { withFileTypes: true })) {
      assert.ok(!inner.isDirectory(), `src/app/${ent.name}/${inner.name}/ 嵌套过深，用例目录只允许一层`);
    }
  }
});

await step('domain 层不读时钟、不用随机数（纯度要求）', () => {
  // 时间戳与随机数都必须由调用方注入，否则同一份输入会产生不同结果，
  // 「判定」就不可复现了 —— 这类代码一进 domain，测试就只能靠碰运气。
  const forbidden = /\b(Date\.now\(|new Date\(|Math\.random\(|performance\.now\()/;
  const bad = [];
  for (const abs of walk(path.join(SRC, 'domain'))) {
    if (forbidden.test(fs.readFileSync(abs, 'utf8'))) bad.push(rel(abs));
  }
  assert.deepEqual(bad, [], `domain 层出现了时钟/随机数：\n  ${bad.join('\n  ')}`);
});

finish();
