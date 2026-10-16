/**
 * 公开面守卫：**每一个 export 都必须有别的文件在用它**，否则它就不是"公开 API"，
 * 只是把内部实现暴露了出去。
 *
 * 起因：审计发现 198 个导出里有 56 个在 src 里从没被 import，其中约 20 个
 * 连测试都没碰过 —— 典型的"先写个 API 备着"。这类代码不会被任何测试保护，
 * 却会被读者当成契约，最后要么腐烂要么误导。
 *
 * 判定：一个导出算"有人用"，当且仅当**另一个文件**（src / index.js / scripts / tests）
 * 引用了它。同文件内部使用不算 —— 那就别 export。
 *
 * 运行：node tests/unit/exports.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');

/**
 * 允许"没有代码消费者"的导出，每条都要写清理由。
 * 只允许两类：(1) 由宿主/外部工具调用的入口；(2) 端口契约常量。
 * 往这里加业务函数 = 把死代码合法化，评审时必须拒绝。
 */
const ALLOW = new Map([
  ['apply', 'Cordis 宿主入口，由 DSH 宿主调用（index.js）'],
  ['name', '同上'],
  ['inject', '同上'],
  ['client', '浏览器模块入口，由宿主的 ModuleLoader 取用（scripts/client-shell.mjs 引用）'],
  ['GIT_PORT_METHODS', '端口契约常量，由 tests/unit/ports.test.mjs 核对'],
  ['FS_PORT_METHODS', '同上'],
  ['ZSTD_PORT_METHODS', '同上'],
  ['STORES_PORT_METHODS', '同上'],
  ['HOST_PORT_METHODS', '同上'],
  ['REPORTER_PORT_METHODS', '同上'],
]);

const DEF_RES = [
  /^export\s+(?:async\s+)?(?:function|class|const|let)\s+([A-Za-z_$][\w$]*)/gm,
  /^export\s*\{([^}]*)\}/gm,
];
const NAMED_IMPORT_RE = /import\s*\{([^}]*)\}\s*from/g;

function listFiles(dir, exts, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) listFiles(abs, exts, out);
    else if (exts.some((e) => ent.name.endsWith(e))) out.push(abs);
  }
  return out;
}

const srcFiles = listFiles(path.join(ROOT, 'src'), ['.js']);
const consumerFiles = [
  ...srcFiles,
  path.join(ROOT, 'index.js'),
  ...listFiles(path.join(ROOT, 'scripts'), ['.mjs', '.js']),
  ...listFiles(path.join(ROOT, 'tests'), ['.mjs']),
].filter((f) => fs.existsSync(f));

/** name → 定义它的文件 */
const defined = new Map();
/** name → 引用它的文件（只统计 import 语句） */
const referenced = new Map();

for (const abs of srcFiles) {
  const code = fs.readFileSync(abs, 'utf8');
  for (const re of DEF_RES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) {
      const body = m[1];
      const names = body.includes(',') || body.includes(' as ')
        ? body.split(',').map((x) => x.trim().split(/\s+as\s+/).pop().trim())
        : [body.trim()];
      for (const n of names) {
        if (!n) continue;
        if (!defined.has(n)) defined.set(n, new Set());
        defined.get(n).add(abs);
      }
    }
  }
}

for (const abs of consumerFiles) {
  const code = fs.readFileSync(abs, 'utf8');
  NAMED_IMPORT_RE.lastIndex = 0;
  let m;
  while ((m = NAMED_IMPORT_RE.exec(code))) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (!name) continue;
      if (!referenced.has(name)) referenced.set(name, new Set());
      referenced.get(name).add(abs);
    }
  }
}

const usedElsewhere = (name) => {
  const defs = defined.get(name);
  const refs = referenced.get(name);
  return Boolean(refs) && [...refs].some((f) => !defs.has(f));
};

/** 只看"生产代码"消费者（src / index.js / scripts），测试不算 —— ALLOW 里的端口常量正是给测试用的 */
const usedByProduction = (name) => {
  const refs = referenced.get(name);
  if (!refs) return false;
  return [...refs].some((f) => !f.includes(`${path.sep}tests${path.sep}`));
};

await step('src 里的每个 export 都有另一个文件在用它', () => {
  const orphans = [];
  for (const [name, defs] of defined) {
    if (ALLOW.has(name)) continue;
    if (usedElsewhere(name)) continue;
    orphans.push(`${name}  (定义在 ${[...defs].map((f) => path.relative(ROOT, f)).join(', ')})`);
  }
  assert.deepEqual(orphans, [],
    '以下导出没有任何外部消费者。要么删掉 export（同文件内部用就别导出），'
    + '要么删掉这段死代码；确实要给宿主/外部工具用的，加进 ALLOW 并写明理由：\n  '
    + orphans.join('\n  '));
});

await step('ALLOW 清单里没有过期条目（有消费者了就要删掉）', () => {
  const stale = [];
  for (const name of ALLOW.keys()) {
    if (defined.has(name) && usedByProduction(name)) stale.push(name);
  }
  assert.deepEqual(stale, [], `以下条目已经有真实消费者了，请从 ALLOW 里删掉：\n  ${stale.join('\n  ')}`);
});

finish();
