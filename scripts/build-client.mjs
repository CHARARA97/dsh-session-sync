/**
 * 构建根目录 client.js（宿主按 package.json 的 exports["./client"] 直接加载它）。
 *
 * 两条分支，产出的**外壳完全一致**（见 scripts/client-shell.mjs）：
 *
 *   1) esbuild 分支（存在时优先）：`bundle: true` + `format: 'cjs'` +
 *      `external: ['react']`，只构建 src/interfaces/client/entry.js，
 *      再把 esbuild 的 CJS 产物**套进我们自己的 factory 外壳**里 ——
 *      这样 `require('react')` 落在 factory 的 `require` 参数作用域内，
 *      react 由宿主提供，产物第一行仍是 `window.__ModuleLoader__.load({`。
 *   2) 零依赖分支：scripts/bundle-client.mjs（本机没有网络、装不上 esbuild，
 *      这是当前实际生效的路径；它必须始终可用）。
 *
 * ⚠ 本机没有 esbuild，分支 (1) 无法在此环境实跑。它按 esbuild 的公开行为写成：
 *    - `format:'cjs'` 时 external 模块保留为运行时 `require("react")`；
 *    - CJS 产物依赖 `module` / `exports` / `require` 三个自由变量，
 *      因此外壳必须显式提供前两个（见下面 buildWithEsbuild 的 module shim）；
 *    - 产物里不允许出现裸 `import`，所以入口自身不能 `import 'react'`
 *      （react 由 src/interfaces/client/react.js 静态导入，交给 external 处理）。
 *    装了 esbuild 之后请跑一次 `npm test` 复核这条分支。
 *
 * 产物是确定性的：两次构建逐字节相同（无时间戳、无绝对路径）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderShell, CLIENT_BUNDLE_ID } from './client-shell.mjs';
import { bundleClientSources } from './bundle-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_ROOT = path.join(root, 'src');
const ENTRY_ID = './interfaces/client/entry.js';
const CLIENT_SRC_ROOT = path.join(root, 'src', 'interfaces', 'client');
const CLIENT_OUTFILE = path.join(root, 'client.js');

/** 存在即用；不存在（或装了但加载失败）返回 null，交给零依赖分支 */
async function loadEsbuild() {
  try {
    const mod = await import('esbuild');
    const build = mod?.build || mod?.default?.build;
    return typeof build === 'function' ? { build } : null;
  } catch {
    return null;
  }
}

async function buildWithEsbuild(esbuild) {
  const result = await esbuild.build({
    entryPoints: [path.join(CLIENT_SRC_ROOT, 'entry.js')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: ['es2020'],
    // react 由宿主提供：external 让它保留为运行时 require('react')，
    // 而 factory 的 require 参数正好在作用域里。
    external: ['react'],
    logLevel: 'silent',
    legalComments: 'none',
    sourcemap: false,
  });
  const code = String(result.outputFiles[0].text).replace(/\n+$/, '');
  const indented = code.split('\n').map((l) => (l ? '    ' + l : l)).join('\n');
  const factoryBody = [
    '    // esbuild(CJS) 产物需要 module / exports；require 用 factory 的宿主 require。',
    '    const module = { exports: {} };',
    '    const exports = module.exports;',
    indented,
    '    return module.exports.client;',
  ].join('\n');
  return renderShell(factoryBody);
}

function buildWithBundler() {
  // 打包根取 src/（而不是 src/interfaces/client/）：客户端允许依赖 domain 与 shared
  // （见 docs/architecture.md 的分层规则），把根限制在客户端目录会逼着我们复制一份
  // 冲突情形登记表 —— 那正是这次要消灭的东西。
  return bundleClientSources({ clientRoot: SRC_ROOT, entryId: ENTRY_ID });
}

function assertShape(code) {
  const firstLine = code.split('\n', 1)[0];
  if (firstLine !== 'window.__ModuleLoader__.load({') {
    throw new Error(`产物形状不对：第一行应当是 window.__ModuleLoader__.load({，实际是 ${JSON.stringify(firstLine)}`);
  }
  if (!code.includes(JSON.stringify(CLIENT_BUNDLE_ID))) {
    throw new Error(`产物里没有 bundle id ${CLIENT_BUNDLE_ID}`);
  }
}

async function main() {
  const esbuild = await loadEsbuild();
  const code = esbuild ? await buildWithEsbuild(esbuild) : buildWithBundler();
  assertShape(code);
  fs.writeFileSync(CLIENT_OUTFILE, code, 'utf8');
  const bytes = Buffer.byteLength(code, 'utf8');
  process.stdout.write(
    `${esbuild ? 'esbuild' : '零依赖打包器（未找到 esbuild）'} → client.js（${bytes} 字节，${code.split('\n').length} 行）\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`构建失败：${err && err.stack ? err.stack : err}\n`);
  process.exitCode = 1;
});
