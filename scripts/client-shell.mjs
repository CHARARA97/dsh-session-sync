/**
 * client.js 产物的外壳 —— 两条构建路径（esbuild / 零依赖打包器）共用这一份定义，
 * 保证「有没有装 esbuild」都产出同一种、宿主可加载的形状：
 *
 *   window.__ModuleLoader__.load({
 *     id: '@charara97/dsh-session-sync',
 *     factory: (require) => { ... },
 *   });
 *
 * 约定（改这里之前先看 package.json 的 exports["./client"]）：
 *  - 产物第一行就是 `window.__ModuleLoader__.load({`，宿主把它当单文件加载；
 *  - `factory` 收到的 `require` 是**宿主注入的**，本 bundle 只用它取 react；
 *    内部模块解析走打包器注入的 `__req`，它只认 bundle 内的相对路径，
 *    遇到裸模块名直接报错（裸模块必须交给宿主）。
 */

/** 浏览器端 bundle 的 id（与 package.json 的包名一致） */
export const CLIENT_BUNDLE_ID = '@charara97/dsh-session-sync';

/** 打包器里的入口模块 id（相对 src/interfaces/client/） */
export const ENTRY_MODULE_ID = './interfaces/client/entry.js';

/**
 * 把 factory 的函数体套进外壳。
 * @param {string} factoryBody 已经缩进好的函数体（含 return）
 * @returns {string} 完整的 client.js 文本（以 \n 结尾）
 */
export function renderShell(factoryBody) {
  return [
    'window.__ModuleLoader__.load({',
    `  id: ${JSON.stringify(CLIENT_BUNDLE_ID)},`,
    '  // 由 scripts/build-client.mjs 生成，请勿手改；改 src/interfaces/client/** 后重新构建。',
    '  factory: (require) => {',
    factoryBody,
    '  },',
    '});',
    '',
  ].join('\n');
}
