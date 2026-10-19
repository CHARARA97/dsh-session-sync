/**
 * dsh-chat-sync —— DSH 会话与工作区文件同步（宿主端入口）。
 *
 * 这个文件**只做装配**：算一个构建标记、把组装根与两个驱动适配器接起来、注册清理。
 * 所有业务在 src/ 里：
 *   src/domain      纯判定（状态分类、合并策略、计划、日志不变量）
 *   src/ports       端口契约
 *   src/adapters    IO 实现（git / fs / zstd / 状态存储 / DSH 布局 / 过程日志）
 *   src/app         用例编排（push / pull / 工作区 / 裁决 / 对齐 / 修复 / 状态）
 *   src/interfaces  驱动适配器（HTTP 路由、agent 工具、浏览器端 UI）
 *   src/composition 组装根
 *
 * 界面入口：设置 → 会话同步（settings.section）+ 侧栏底部按钮（sidebar.footer.action）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngine } from './src/composition/create-engine.js';
import { registerHttpRoutes } from './src/interfaces/http/routes.js';
import { createChatSyncTool } from './src/interfaces/agent/tool.js';
import { createZstdPort } from './src/adapters/zstd-node/index.js';

/**
 * 这一代代码的构建标记：取源文件里最新的 mtime。
 * 用来一眼看出「运行中的是哪一代」—— 宿主模块被 ESM 缓存时，改文件不会自动生效。
 */
const BUILD = (() => {
  try {
    let newest = 0;
    const consider = (abs) => {
      try {
        const st = fs.statSync(abs);
        if (st.mtimeMs > newest) newest = st.mtimeMs;
      } catch { /* 文件可能还没生成 */ }
    };
    for (const f of ['index.js', 'client.js']) consider(new URL('./' + f, import.meta.url));
    const walk = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(abs);
        else if (ent.name.endsWith('.js')) consider(abs);
      }
    };
    walk(new URL('./src', import.meta.url).pathname);
    return new Date(newest).toISOString();
  } catch { return 'unknown'; }
})();

const name = 'dsh-chat-sync';
const inject = ['webServer'];
const PREFIX = '/chat-sync/api/';

function makeLogger(ctx) {
  return (level, msg) => {
    const line = `[dsh-chat-sync] ${msg}`;
    try {
      const l = ctx.logger;
      if (typeof l === 'function') { l(line); return; }
      if (l && typeof l[level] === 'function') { l[level](line); return; }
    } catch { /* 落到 console */ }
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };
}

function apply(ctx, config = {}) {
  const home = config.home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const overrides = { ...config };
  delete overrides.home;
  const log = makeLogger(ctx);

  const engine = createEngine({ home, overrides, log });
  const disposers = [];

  // HTTP：界面用的接口（前缀 /chat-sync/api/）
  disposers.push(...registerHttpRoutes({
    webServer: ctx.webServer,
    services: engine,
    home,
    build: BUILD,
    zstd: createZstdPort(),
    prefix: PREFIX,
    log,
  }));

  // agent 工具：与界面走同一套用例，没有第二份逻辑
  try {
    disposers.push(ctx.tools.register(createChatSyncTool({ services: engine, home })));
  } catch (err) {
    log('warn', '工具注册失败：' + String(err?.message || err));
  }

  ctx.effect(() => () => {
    for (const d of disposers) { try { d(); } catch { /* ignore */ } }
    disposers.length = 0;
  });

  const cfg = engine.loadConfig();
  log('info', `dsh-chat-sync 已启动（home=${home}，分支=${cfg.branch}，远端=${cfg.remote || '(未配置，首次 push 时可自动创建私有仓库)'}）。`);
  log('info', `界面：设置 → 会话同步；侧栏底部按钮。API 前缀 ${PREFIX}。构建 ${BUILD}`);
}

export { name, inject, apply };
