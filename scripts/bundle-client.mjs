/**
 * 零依赖客户端打包器。
 *
 * 为什么要有它：这台机器没有网络，装不上 esbuild / rollup；但 `npm run build`
 * 在任何环境下都必须产出可加载的根目录 client.js。所以它是**兜底实现**，
 * 不是玩具 —— 一旦 `npm i -D esbuild`，scripts/build-client.mjs 会自动改用 esbuild，
 * 这里不需要改，业务代码更不需要改。
 *
 * 做的事（就三件）：
 *  1) 从 entry.js 出发，递归解析**静态相对 import**，深度优先拓扑排序（依赖在前），
 *     顺带检测循环依赖；
 *  2) 把每个 ESM 模块改写成 `(exports, module, __req) => { ... }` 形式，
 *     `import`/`export` 只支持固定几种写法（见 parseImport / parseExport），
 *     遇到别的写法直接报错，绝不静默产出坏 bundle；
 *  3) 注入一个极小的 `__req`（只解析 bundle 内的相对路径，裸模块名报错），
 *     再用 scripts/client-shell.mjs 的公共外壳包起来。
 *
 * `require('react')` 留给宿主：唯一允许的裸模块名就是 react，它会原样编译成
 * `require('react')`，由 factory 收到的宿主 require 提供。其它裸模块名在**构建期**报错。
 *
 * 产物是确定性的：模块顺序、缩进、换行都固定，不含时间戳/绝对路径，同样输入逐字节相同。
 */
import fs from 'node:fs';
import path from 'node:path';
import { renderShell, ENTRY_MODULE_ID } from './client-shell.mjs';

const IMPORT_NAMED = /^import\s*\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2;?$/;
const IMPORT_DEFAULT = /^import\s+([A-Za-z_$][\w$]*)\s+from\s*(['"])([^'"]+)\2;?$/;
const IMPORT_NS = /^import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*(['"])([^'"]+)\2;?$/;
const EXPORT_FN = /^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/;
const EXPORT_DECL = /^export\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/;
const EXPORT_LIST = /^export\s*\{([^}]*)\}\s*;?$/;

/** 唯一允许的宿主模块 */
const HOST_MODULES = new Set(['react']);

/** `./state/panel.js` + `../react.js` → `./react.js`（纯 posix，不做文件系统访问） */
function resolveModuleId(fromId, spec) {
  if (!spec.startsWith('.')) return null;
  const base = fromId.slice(0, fromId.lastIndexOf('/') + 1);
  const out = [];
  for (const part of (base + spec).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!out.length) throw new Error(`相对路径越出客户端源码根目录：${fromId} → ${spec}`);
      out.pop();
      continue;
    }
    out.push(part);
  }
  if (!out.length) throw new Error(`无法解析模块路径：${fromId} → ${spec}`);
  return './' + out.join('/');
}

/** `{imported, local}` → 解构写法 `a` 或 `a: b` */
function destructure(n) {
  return n.imported === n.local ? n.imported : `${n.imported}: ${n.local}`;
}

/** 解析一行（或已拼成一行的）import；不是 import 语句返回 null，是但不支持则抛错 */
function parseImport(trimmed, file, lineNo) {
  let m = IMPORT_NAMED.exec(trimmed);
  if (m) {
    const parts = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const names = parts.map((part) => {
      const as = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(part);
      if (!as) throw new Error(`${file}:${lineNo} 无法解析 import 里的 "${part}"`);
      return { imported: as[1], local: as[2] || as[1] };
    });
    return { kind: 'named', names, spec: m[3] };
  }
  m = IMPORT_DEFAULT.exec(trimmed);
  if (m) return { kind: 'default', names: [m[1]], spec: m[3] };
  m = IMPORT_NS.exec(trimmed);
  if (m) return { kind: 'ns', names: [m[1]], spec: m[3] };
  return null;
}

/** 解析一行 export；不是 export 语句返回 null */
function parseExport(trimmed) {
  let m = EXPORT_FN.exec(trimmed);
  if (m) return { kind: 'decl', name: m[1] };
  m = EXPORT_DECL.exec(trimmed);
  if (m) return { kind: 'decl', name: m[1] };
  m = EXPORT_LIST.exec(trimmed);
  if (m) {
    const raw = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const entries = raw.map((part) => {
      const as = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(part);
      if (!as) throw new Error(`无法解析 export { ... } 里的 "${part}"`);
      return { local: as[1], exported: as[2] || as[1] };
    });
    return { kind: 'list', entries };
  }
  return null;
}

/**
 * import 语句可以跨行（`import {\n a,\n b\n} from './x.js';`）：
 * 从 start 行开始拼，直到整句能被 parseImport 认出来。
 * @returns {{imp: object, end: number}|null}
 */
function readImportStatement(lines, start, file) {
  let text = lines[start];
  if (parseImport(text.trim(), file, start + 1)) {
    return { imp: parseImport(text.trim(), file, start + 1), end: start };
  }
  for (let i = start + 1; i < lines.length && i - start <= 20; i += 1) {
    text += '\n' + lines[i];
    const flat = text.replace(/\s+/g, ' ').trim();
    const imp = parseImport(flat, file, start + 1);
    if (imp) return { imp, end: i };
  }
  return null;
}

/**
 * 把一个模块扫成 { imports, body, exports }。
 * 收集依赖与改写模块体共用同一份结果，避免两处逻辑漂移。
 */
function parseModule(source, file) {
  const lines = source.split('\n');
  const imports = [];
  const body = [];
  const exports = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || /^import\b/.test(trimmed)) {
      const found = readImportStatement(lines, i, file);
      if (found) {
        imports.push(found.imp);
        i = found.end + 1;
        continue;
      }
      if (/^import\b/.test(trimmed)) {
        throw new Error(`${file}:${i + 1} 使用了不支持的 import 写法（只支持静态、相对路径或 react 的 import，且整句不超过 20 行）`);
      }
    }
    const exp = parseExport(trimmed);
    if (exp) {
      if (exp.kind === 'list') {
        for (const e of exp.entries) {
          exports.push(e.exported);
          // `export { a as b }` 在包装函数里等价于 `const b = a;` + 导出 b
          if (e.local !== e.exported) body.push(`const ${e.exported} = ${e.local};`);
        }
      } else {
        exports.push(exp.name);
        body.push(line.replace(/^(\s*)export\s+/, '$1'));
      }
      i += 1;
      continue;
    }
    if (/^export\b/.test(trimmed)) {
      throw new Error(`${file}:${i + 1} 使用了不支持的 export 写法（不要用 export default 或 as 重命名）`);
    }
    body.push(line);
    i += 1;
  }
  return { imports, body, exports };
}

/** 深度优先收集模块，依赖在前；同时检测循环依赖与非法写法 */
function collectModules(clientRoot, entryId) {
  const visited = new Map();
  const ordered = [];
  const stack = [];

  const visit = (id) => {
    const st = visited.get(id);
    if (st === 'done') return;
    if (st === 'visiting') {
      const cycle = stack.slice(stack.indexOf(id)).concat(id).join(' → ');
      throw new Error(`客户端模块存在循环依赖：${cycle}`);
    }
    visited.set(id, 'visiting');
    stack.push(id);

    const abs = path.join(clientRoot, id);
    let source;
    try {
      source = fs.readFileSync(abs, 'utf8');
    } catch {
      throw new Error(`找不到客户端模块 ${id}（期望文件：${abs}）`);
    }
    // 注意：JSDoc 里的 `import('...')` 类型引用也会命中这条正则（踩过），
    // 所以报错里直接提醒可能是注释。
    if (/\bimport\s*\(/.test(source)) {
      throw new Error(`${id} 使用了动态 import()，客户端 bundle 只允许静态相对 import`
        + '（若只在 JSDoc 类型注释里，改成普通注释或去掉该写法）');
    }

    const parsed = parseModule(source, id);
    for (const imp of parsed.imports) {
      const spec = imp.spec;
      if (!spec.startsWith('.') && !HOST_MODULES.has(spec)) {
        throw new Error(`${id} 导入了不被支持的裸模块 "${spec}"：客户端 bundle 只允许相对路径 import，裸模块必须交给宿主 require（目前只有 react）`);
      }
      const depId = resolveModuleId(id, spec);
      if (depId) visit(depId);
    }

    stack.pop();
    visited.set(id, 'done');
    ordered.push({ id, abs, source });
  };

  visit(entryId);
  return ordered;
}

/** 一个 import 语句 → 模块体开头的绑定语句 */
function renderImport(imp, fromId, file, lineNo) {
  const spec = imp.spec;
  if (!spec.startsWith('.')) {
    // 宿主模块：原样交给 factory 的 require
    if (imp.kind === 'named') return `const { ${imp.names.map(destructure).join(', ')} } = require(${JSON.stringify(spec)});`;
    return `const ${imp.names[0]} = require(${JSON.stringify(spec)});`;
  }
  const id = resolveModuleId(fromId, spec);
  if (!id) throw new Error(`${file}:${lineNo} 无法解析 import "${spec}"`);
  if (imp.kind === 'default') return `const ${imp.names[0]} = __req(${JSON.stringify(id)}).default;`;
  if (imp.kind === 'ns') return `const ${imp.names[0]} = __req(${JSON.stringify(id)});`;
  return `const { ${imp.names.map(destructure).join(', ')} } = __req(${JSON.stringify(id)});`;
}

/**
 * ESM 模块 → 包装函数体。
 *
 * 只把 import 提成模块体开头的 `__req(...)` 绑定、只剥掉 `export ` 前缀，
 * **不重新缩进、不改动任何其它字符** —— 多行模板字符串（styles.js 里那整段 CSS）
 * 必须逐字节保持原样，tests/client 里有针对它的源码断言。
 */
function transformModule(mod) {
  const { imports, body, exports: exported } = parseModule(mod.source, mod.id);

  const dup = exported.find((n, i) => exported.indexOf(n) !== i);
  if (dup) throw new Error(`${mod.id} 重复导出 "${dup}"`);

  const importLines = imports.map((imp) => renderImport(imp, mod.id, mod.id, 0));
  const tail = exported.map((n) => `exports.${n} = ${n};`);
  return [...importLines, ...body, ...tail].join('\n');
}

/** 生成整个 factory 函数体（模块表 + 内部 require + 返回 client 定义） */
function renderFactoryBody(modules) {
  const out = [];
  out.push('    // —— 模块表（拓扑序：依赖在前，产物确定性） ——');
  out.push('    const __modules = {');
  for (const mod of modules) {
    out.push(`      ${JSON.stringify(mod.id)}: (exports, module, __req) => {`);
    out.push(transformModule(mod));
    out.push('      },');
  }
  out.push('    };');
  out.push('');
  out.push('    // —— 内部 require：只解析本 bundle 内的相对路径 ——');
  out.push('    const __cache = Object.create(null);');
  out.push('    function __req(id) {');
  out.push('      const def = __modules[id];');
  out.push('      if (!def) {');
  out.push("        throw new Error('dsh-chat-sync: 无法解析模块 ' + JSON.stringify(id)");
  out.push("          + '（内部 require 只解析本 bundle 内的相对路径；裸模块名必须交给宿主 require）');");
  out.push('      }');
  out.push('      let hit = __cache[id];');
  out.push('      if (!hit) {');
  out.push('        hit = __cache[id] = { exports: {} };');
  out.push('        def(hit.exports, hit, __req);');
  out.push('      }');
  out.push('      return hit.exports;');
  out.push('    }');
  out.push('');
  out.push(`    return __req(${JSON.stringify(ENTRY_MODULE_ID)}).client;`);
  return out.join('\n');
}

/** 零依赖构建：返回完整的 client.js 文本 */
export function bundleClientSources({ clientRoot, entryId = ENTRY_MODULE_ID } = {}) {
  if (!clientRoot) throw new Error('bundleClientSources 需要 clientRoot');
  const modules = collectModules(clientRoot, entryId);
  const entry = modules.find((m) => m.id === entryId);
  if (!/\bexport\s+(?:const|let|var|class|function)\s+client\b/.test(entry.source)) {
    throw new Error(`${entryId} 必须导出 client（宿主工厂的返回值）`);
  }
  return renderShell(renderFactoryBody(modules));
}

/** 便于自检/调试：返回模块 id 列表（拓扑序） */
export function listModuleIds({ clientRoot, entryId = ENTRY_MODULE_ID } = {}) {
  return collectModules(clientRoot, entryId).map((m) => m.id);
}
