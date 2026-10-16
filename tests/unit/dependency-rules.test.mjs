/**
 * 依赖方向守卫。
 *
 * 架构（见 docs/architecture.md）只有一条硬规则：依赖必须单向。
 * 这条规则靠人自觉是守不住的 —— 加个测试，越界立刻失败。
 *
 *   interfaces ──► app ──► domain
 *        │          │
 *        │          ▼
 *        │       ports  ◄── adapters
 *        └──► composition ──► 全部
 *
 * 运行：node tests/unit/dependency-rules.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { step, finish } from '../helpers/harness.mjs';

const SRC = path.resolve(import.meta.dirname, '../../src');
const LAYERS = ['domain', 'ports', 'shared', 'adapters', 'app', 'interfaces', 'composition'];

/** 允许 import 的目标层 */
const ALLOWED = {
  domain: new Set(['domain', 'shared']),
  ports: new Set(['ports', 'shared']),
  shared: new Set(['shared']),
  adapters: new Set(['adapters', 'ports', 'shared']),
  app: new Set(['app', 'domain', 'ports', 'shared']),
  interfaces: new Set(['interfaces', 'app', 'domain', 'ports', 'shared']),
  composition: new Set(['composition', 'interfaces', 'app', 'domain', 'ports', 'adapters', 'shared']),
};

/** 只有这些层可以碰 Node 内置模块与第三方包 */
const MAY_USE_NODE = new Set(['adapters', 'interfaces', 'composition', 'app']);

/**
 * app 层的例外：可以用 `node:path` / `node:crypto` 这类**纯函数**模块，
 * 但绝不能直接碰 IO —— 读盘、起进程必须走端口。
 */
const APP_ALLOWED_NODE = new Set(['node:path', 'node:crypto']);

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

function layerOf(abs) {
  const rel = path.relative(SRC, abs).split(path.sep);
  return rel[0];
}

/** 抽取所有 import / export-from 的模块说明符 */
function specifiersOf(code) {
  const out = [];
  const re = /(?:^|\n)\s*(?:import|export)\s[\s\S]*?from\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(code))) out.push(m[1]);
  const sideEffect = /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
  while ((m = sideEffect.exec(code))) out.push(m[1]);
  return out;
}

function classifySpec(spec, fromAbs) {
  if (spec.startsWith('node:')) return { kind: 'node' };
  if (!spec.startsWith('.')) return { kind: 'package', spec };
  const target = path.resolve(path.dirname(fromAbs), spec);
  const rel = path.relative(SRC, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return { kind: 'outside', spec };
  return { kind: 'layer', layer: rel.split(path.sep)[0], spec };
}

const files = walk(SRC);

await step('src/ 下每个文件都处于已知分层', () => {
  assert.ok(files.length > 0, 'src/ 下没有任何 .js 文件');
  for (const abs of files) {
    const layer = layerOf(abs);
    assert.ok(LAYERS.includes(layer), `${path.relative(SRC, abs)} 位于未知分层「${layer}」`);
  }
});

await step('domain 与 ports 是纯的：不 import node: 内置模块或第三方包', () => {
  for (const abs of files) {
    const layer = layerOf(abs);
    if (MAY_USE_NODE.has(layer)) continue;
    for (const spec of specifiersOf(fs.readFileSync(abs, 'utf8'))) {
      const c = classifySpec(spec, abs);
      assert.notEqual(c.kind, 'node',
        `${path.relative(SRC, abs)} 引用了 Node 内置模块 ${spec} —— 应改为由端口注入`);
      assert.notEqual(c.kind, 'package',
        `${path.relative(SRC, abs)} 引用了第三方包 ${spec} —— ${layer} 层不应有外部依赖`);
    }
  }
});

await step('app 层只能碰纯函数内置模块，IO 一律走端口', () => {
  for (const abs of files) {
    if (layerOf(abs) !== 'app') continue;
    for (const spec of specifiersOf(fs.readFileSync(abs, 'utf8'))) {
      if (!spec.startsWith('node:')) continue;
      assert.ok(APP_ALLOWED_NODE.has(spec),
        `${path.relative(SRC, abs)} 引用了 ${spec} —— app 层不得直接 IO，应通过端口注入`);
    }
  }
});

await step('依赖只能顺着分层走，不能逆向或越级', () => {  for (const abs of files) {
    const layer = layerOf(abs);
    const allowed = ALLOWED[layer];
    if (!allowed) continue;
    for (const spec of specifiersOf(fs.readFileSync(abs, 'utf8'))) {
      const c = classifySpec(spec, abs);
      if (c.kind === 'layer') {
        assert.ok(allowed.has(c.layer),
          `${path.relative(SRC, abs)}（${layer}）不得 import ${c.layer} 层：${spec}`);
      }
      // 路径跑到 src/ 之外：只有 composition 允许（例如 ../index.js）
      if (c.kind === 'outside') {
        assert.equal(layer, 'composition',
          `${path.relative(SRC, abs)}（${layer}）不得 import src/ 之外的模块：${spec}`);
      }
    }
  }
});

await step('只有 composition 与 adapters 自己可以 import adapters', () => {
  for (const abs of files) {
    const layer = layerOf(abs);
    // adapters 之间共用底层实现（例如 git-cli 用 process/exec）是允许的：
    // 它们同属最外层的实现细节，不构成对上层抽象的穿透。
    if (layer === 'composition' || layer === 'adapters') continue;
    for (const spec of specifiersOf(fs.readFileSync(abs, 'utf8'))) {
      const c = classifySpec(spec, abs);
      assert.notEqual(c.layer, 'adapters',
        `${path.relative(SRC, abs)}（${layer}）直接 import 了适配器：${spec} —— 应通过端口注入`);
    }
  }
});

finish();
