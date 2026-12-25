window.__ModuleLoader__.load({
  id: "@charara97/dsh-session-sync",
  // 由 scripts/build-client.mjs 生成，请勿手改；改 src/interfaces/client/** 后重新构建。
  factory: (require) => {
    // —— 模块表（拓扑序：依赖在前，产物确定性） ——
    const __modules = {
      "./interfaces/client/react.js": (exports, module, __req) => {
const React = require("react");
/**
 * 与宿主 react 的唯一接触面。
 *
 * 这是整个客户端**唯一** import 裸模块的地方：`import React from 'react'` 会被
 * 打包器编译成 `require('react')`，而 `require` 是宿主在
 * `window.__ModuleLoader__.load({ factory })` 里注入给我们的 ——
 * React 由宿主在浏览器里提供，我们既不打包也不加载它。
 *
 * 其它模块一律从这里取 h / hooks，绝不自己 import react，
 * 这样「宿主提供 React」这条契约只有一个落点。
 */

/** createElement 的短别名（原 bundle 里叫 e） */
function h(type, props, ...children) {
  return React.createElement(type, props, ...children);
}

function useState(...args) { return React.useState(...args); }
function useRef(...args) { return React.useRef(...args); }
function useMemo(...args) { return React.useMemo(...args); }
function useCallback(...args) { return React.useCallback(...args); }
function useEffect(...args) { return React.useEffect(...args); }

/**
 * Component 基类 —— 只给错误边界用。
 *
 * React 的错误边界必须是类组件（`getDerivedStateFromError` / `componentDidCatch`
 * 没有 hooks 等价物）。除这一点之外，整个客户端仍只用函数组件。
 */
const Component = React.Component;

exports.h = h;
exports.useState = useState;
exports.useRef = useRef;
exports.useMemo = useMemo;
exports.useCallback = useCallback;
exports.useEffect = useEffect;
exports.Component = Component;
      },
      "./interfaces/client/api.js": (exports, module, __req) => {
/**
 * 后端 HTTP 接口的唯一落点：API 前缀 + 两个极薄的 JSON 封装。
 *
 * 界面与宿主端的契约全部走这里（见 tests/client/render.test.mjs 的假 fetch 路由表）。
 * 约定：宿主端**错误也返回 HTTP 200**，body 是 { ok:false, error }，所以这里
 * 不做 HTTP 状态判断，只把 JSON 原样交给调用方。
 */
const API = '/chat-sync/api/';

async function jget(p) {
  const r = await fetch(API + p, { headers: { Accept: 'application/json' } });
  return r.json();
}

async function jpost(p, body) {
  const r = await fetch(API + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return r.json();
}

/**
 * 客户端异常上报：把前端崩掉的堆栈送到宿主日志。
 *
 * 为什么需要它：插件在浏览器里抛异常时，用户能看到的只是"面板空白"，
 * 宿主日志里一行都没有 —— 只能靠猜测时间线（"同步之后才出现"）定位。
 * 现在异常会带着区域名与组件栈写进日志，下次看 `~/.dsh/logs` 即可。
 *
 * 刻意用 `sendBeacon`/`keepalive` 语义之外的最简形式：失败就算了，
 * 不能因为上报本身再引发新的异常。
 */
async function reportClientError(detail) {
  try {
    await fetch(API + 'client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify(detail || {}),
    });
  } catch { /* 上报是尽力而为 */ }
}

exports.jget = jget;
exports.jpost = jpost;
exports.reportClientError = reportClientError;
      },
      "./interfaces/client/store.js": (exports, module, __req) => {
const { useState, useEffect } = __req("./interfaces/client/react.js");
/**
 * 跨槽位共享状态。
 *
 * 侧栏按钮（sidebar.footer.action）和浮层（shell.overlay）/设置页（settings.section）
 * 是三个独立注册的槽位，彼此拿不到对方的 props，所以「浮层开没开」「侧栏按钮要不要显示」
 * 只能放在模块级的小 store 里 —— 这也是全客户端唯一的共享状态。
 */

function makeStore(initial) {
  const s = {
    value: initial,
    listeners: new Set(),
    set(v) { s.value = v; for (const fn of s.listeners) { try { fn(v); } catch { /* ignore */ } } },
    subscribe(fn) { s.listeners.add(fn); return () => s.listeners.delete(fn); },
  };
  return s;
}

/** 浮层是否打开 */
const overlay = makeStore(false);

/** 侧栏左下角是否显示同步按钮（由 chat-sync.json 的 showSidebarButton 同步过来） */
const sidebarPref = makeStore(true);

function useStore(store) {
  const [v, setV] = useState(store.value);
  useEffect(() => store.subscribe(setV), [store]);
  return v;
}

exports.overlay = overlay;
exports.sidebarPref = sidebarPref;
exports.useStore = useStore;
      },
      "./interfaces/client/components/SyncIcon.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
/**
 * 侧栏按钮 / 浮层标题用的同步图标。
 */

function SyncIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 15, height: 15, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('path', { d: 'M4.5 2.5v11M2 5l2.5-2.5L7 5' }),
      h('path', { d: 'M11.5 13.5v-11M9 11l2.5 2.5L14 11' }));
    }

exports.SyncIcon = SyncIcon;
      },
      "./interfaces/client/components/SidebarButton.js": (exports, module, __req) => {
const { h, useState, useEffect } = __req("./interfaces/client/react.js");
const { jget } = __req("./interfaces/client/api.js");
const { overlay, sidebarPref, useStore } = __req("./interfaces/client/store.js");
const { SyncIcon } = __req("./interfaces/client/components/SyncIcon.js");
/**
 * 侧栏左下角的「会话同步」按钮：空闲时按 6s、运行中按 1.5s 轮询 ping，
 * 只为了显示「同步中…」与转圈；点击开关 shell.overlay 里的浮层。
 *
 * 这个槽位是「与设置并排的一行」，所以只能是一个内联胶囊（见 styles.js 的 .dcs-side）。
 */

function SidebarButton(props) {
  const { t } = props;
  const open = useStore(overlay);
  const visible = useStore(sidebarPref);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const s = await jget('ping');
        if (!alive) return;
        setRunning(Boolean(s && s.running));
        if (s && typeof s.showSidebarButton === 'boolean') sidebarPref.set(s.showSidebarButton);
      } catch { /* ignore */ }
    };
    tick();
    const id = setInterval(tick, running ? 1500 : 6000);
    return () => { alive = false; clearInterval(id); };
  }, [running]);
  if (!visible) return null;
  const wide = props.wide !== false;
  return h('button', {
    className: wide ? 'dcs-side' : 'dcs-side compact',
    type: 'button',
    title: t('openPanel'),
    'aria-expanded': open ? 'true' : 'false',
    onClick: () => overlay.set(!open),
  },
  h('span', { className: 'dcs-side-icon' }, running ? h('span', { className: 'dcs-spin' }) : h(SyncIcon, null)),
  wide ? h('span', null, running ? t('running') : t('title')) : null);
}

exports.SidebarButton = SidebarButton;
      },
      "./interfaces/client/styles.js": (exports, module, __req) => {
/**
 * 面板样式。
 *
 * 刻意对齐宿主自己的控件实现（dsh-client-ui-primitives 的 Button / SegmentedControl /
 * Checkbox / Input / settings-form fields）：同一套 radius / elevation / focus-ring 令牌
 * 与尺寸，明暗主题都跟着宿主走。
 *
 * 两处反复踩过的坑，改动前先看 tests/client/render.test.mjs 里的源码断言：
 *  - .dcs-grid 必须用 minmax(0,1fr)：裸 1fr 的最小尺寸是 auto，长内容会撑破轨道；
 *  - --dsw-alias-brand-primary 是填充色，它上面的文字必须用
 *    --dsw-alias-label-primary-foreground。
 */
const CSS = `
.dcs-root{display:flex;flex-direction:column;gap:14px;font-size:13px;line-height:1.6;
  color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dcs-root *{box-sizing:border-box}

.dcs-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dcs-h{font-size:15px;font-weight:600;line-height:1.4}

.dcs-card{background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l2);
  border-radius:var(--dsw-radius-md);padding:12px 14px}

.dcs-sec{display:flex;flex-direction:column;gap:6px}
.dcs-lab{font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}
.dcs-note{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.dcs-warn{font-size:12px;line-height:1.6;color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary))}
.dcs-err{font-size:12px;line-height:1.6;color:var(--dsw-alias-state-error-primary)}
.dcs-ok{font-size:12px;line-height:1.6;color:var(--dsw-alias-state-success-primary)}

/* Button：尺寸与变体照抄 primitives/Button.module.css，只换了类名前缀 */
.dcs-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;
  height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;
  color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}
.dcs-btn:disabled{cursor:not-allowed;opacity:.4}
.dcs-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dcs-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dcs-btn-ghost:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.dcs-btn-outline{border:0.5px solid var(--dsw-alias-border-l3)}
.dcs-btn-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dcs-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.dcs-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
/* 宿主 Button 的 md 尺寸，用于页面里的主操作 */
.dcs-btn-md{height:36px;padding:0 14px;font-size:14px;line-height:22px;border-radius:var(--dsw-radius-md)}
.dcs-btn-danger{color:var(--dsw-alias-state-error-primary)}
.dcs-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}

.dcs-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dcs-spread{flex:1;min-width:0}

/* SegmentedControl：轨道 + 指示块，照抄 primitives/SegmentedControl.module.css */
.dcs-seg{position:relative;display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:4px;
  border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover);width:fit-content;max-width:100%}
.dcs-seg-ind{position:absolute;top:4px;left:4px;height:calc(100% - 8px);
  width:calc((100% - 8px - 2px * (var(--dcs-n) - 1)) / var(--dcs-n));
  border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);
  box-shadow:var(--dsw-elevation-soft);pointer-events:none;
  transform:translateX(calc(var(--dcs-i) * (100% + 2px)));transition:transform 160ms ease}
.dcs-seg>button{position:relative;z-index:1;height:28px;padding:0 16px;border:0;border-radius:var(--dsw-radius-sm);
  background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;
  font-weight:500;white-space:nowrap;cursor:pointer;transition:color 120ms ease}
.dcs-seg>button:hover:not(:disabled),.dcs-seg>button[data-on="1"]{color:var(--dsw-alias-label-primary)}
.dcs-seg>button:disabled{cursor:default;opacity:.4}
.dcs-seg>button:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media (prefers-reduced-motion: reduce){.dcs-seg-ind,.dcs-seg>button{transition:none}}

/* Checkbox：照抄 primitives/Checkbox.module.css */
.dcs-check{display:inline-flex;align-items:center;gap:6px;font-size:13px;line-height:20px;
  color:var(--dsw-alias-label-primary);cursor:pointer}
.dcs-check input{flex:0 0 auto;width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:inherit}
.dcs-check input:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dcs-check:has(input:disabled){cursor:default;opacity:.5}

/* Input：照抄 settings-form/fields.module.css 的 .input */
.dcs-in{width:100%;height:34px;padding:0 12px;border:0.5px solid var(--dsw-alias-border-l4);
  border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);font:inherit;font-size:13px;
  line-height:1.5;color:var(--dsw-alias-label-primary)}
.dcs-in::placeholder{color:var(--dsw-alias-label-dimmed)}
.dcs-in:focus-visible{outline:none;border-color:var(--dsw-alias-state-business-primary)}

.dcs-list{border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);
  background:var(--dsw-alias-bg-layer-3);max-height:220px;overflow:auto}
.dcs-item{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;cursor:pointer;
  border-top:0.5px solid var(--dsw-alias-border-l1)}
.dcs-item:first-child{border-top:0}
.dcs-item[data-static="1"]{cursor:default}
.dcs-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcs-item[data-on="1"]{background:var(--dsw-alias-interactive-bg-active)}
/* 已归档行置灰：与 DSH 侧边栏一致，提示"它平时不在侧栏里" */
.dcs-item[data-archived="1"] .dcs-t1,.dcs-item[data-archived="1"] .dcs-t2{opacity:.55}
.dcs-item input[type=radio],.dcs-item input[type=checkbox]{margin-top:2px;flex:0 0 auto;width:16px;height:16px;accent-color:var(--dsw-alias-brand-primary)}
.dcs-txt{flex:1;min-width:0}
.dcs-t1{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.dcs-t2{font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary);overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;margin-top:1px}

/* Pill：照抄 primitives/Pill.module.css */
.dcs-pill{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:11px;
  line-height:18px;white-space:nowrap;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.dcs-pill.is-same{color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary)}
.dcs-pill.is-differs{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));background:var(--dsw-alias-state-warn-tertiary)}
.dcs-pill.is-remote-only{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary)}
.dcs-pill.is-local-only{color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2)}

.dcs-kv{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin:0;font-size:12.5px}
.dcs-kv dt{color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dcs-kv dd{margin:0;min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}

.dcs-log{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.65;
  background:var(--dsw-alias-markdown-code-block);border-radius:var(--dsw-radius-md);padding:10px 12px;
  max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-all;color:var(--dsw-alias-label-primary)}
.dcs-log .l-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary))}
.dcs-log .l-error{color:var(--dsw-alias-state-error-primary)}
.dcs-log .l-done{color:var(--dsw-alias-state-success-primary)}
.dcs-log .l-step{color:var(--dsw-alias-state-business-primary);font-weight:600}
.dcs-log .t{color:var(--dsw-alias-label-tertiary);margin-right:6px}

/* 传输进度条：日志只留 100% 行，这里负责「还在动」的证据 */
.dcs-transfer{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:var(--dsw-radius-sm);
  background:var(--dsw-alias-markdown-code-block);font-size:11.5px}
.dcs-transfer-row{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dcs-transfer-phase{font-weight:600;color:var(--dsw-alias-label-primary)}
.dcs-transfer-detail{color:var(--dsw-alias-label-secondary);
  font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px}
.dcs-transfer-track{height:6px;border-radius:999px;background:var(--dsw-alias-border-l2);overflow:hidden}
.dcs-transfer-fill{height:100%;background:var(--dsw-alias-state-business-primary);transition:width .3s}
.dcs-transfer-idle,.dcs-transfer-wait{font-size:11.5px;color:var(--dsw-alias-label-secondary)}

.dcs-cf{border-top:0.5px solid var(--dsw-alias-border-l2);padding-top:10px;margin-top:10px}
.dcs-cf:first-of-type{border-top:0;padding-top:0;margin-top:0}
.dcs-cf-h{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcs-pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.6;
  white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-height:150px;overflow-y:auto;
  overflow-x:hidden;background:var(--dsw-alias-markdown-code-block);
  border-radius:var(--dsw-radius-sm);padding:8px;margin:4px 0 0;color:var(--dsw-alias-label-secondary)}
/* 必须写 minmax(0,1fr)：裸 1fr 的最小尺寸是 auto，内容一长（长路径、连排英文、
   无空格的 JSON）轨道就会被撑破容器，而且两列宽度还会不一致。
   再让子项 min-width:0，否则它同样拒绝收缩。 */
.dcs-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.dcs-grid>*{min-width:0}
@media (max-width:600px){.dcs-grid{grid-template-columns:minmax(0,1fr)}}

.dcs-spin{display:inline-block;width:12px;height:12px;border:2px solid var(--dsw-alias-border-l3);
  border-top-color:var(--dsw-alias-label-primary);border-radius:50%;animation:dcs-rot .8s linear infinite}
@keyframes dcs-rot{to{transform:rotate(360deg)}}

/* 浮层用 bg-layer-1（宿主定义的「主要抬升表面」），配软投影。
   shell.overlay 这一层本身是 pointer-events:none 的穿透层，条目必须自己开回来，
   否则面板点不动、点击会落到下面的应用上。 */
.dcs-overlay{position:fixed;left:12px;bottom:60px;width:460px;max-width:calc(100vw - 24px);min-width:0;max-height:78vh;
  overflow:auto;z-index:60;pointer-events:auto;padding:16px;background:var(--dsw-alias-bg-layer-1);
  border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);
  box-shadow:var(--dsw-elevation-soft),0 12px 32px #00000040}

/* 侧栏底部按钮：这个槽位是「与设置并排的一行」，所以只能是一个内联胶囊，
   不能用 width:100%（会挤压「设置」）。 */
.dcs-side{display:inline-flex;align-items:center;gap:6px;flex:none;box-sizing:border-box;height:28px;
  padding:0 10px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:14px;background:transparent;
  color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:20px;cursor:pointer;white-space:nowrap}
.dcs-side:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcs-side:active{background:var(--dsw-alias-interactive-bg-active)}
.dcs-side:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dcs-side-icon{display:inline-flex;width:14px;height:14px;align-items:center;justify-content:center;flex:0 0 auto}
.dcs-side.compact{justify-content:center;padding:0;width:28px}
`;

exports.CSS = CSS;
      },
      "./domain/classify.js": (exports, module, __req) => {
/**
 * 规格表 A：单元状态的分类（纯函数）。
 *
 * 只回答「三个版本存不存在、相不相等」，不看内容、不读盘、不调 git。
 * `b` / `l` / `r` 是 `{ sha, mode }` 或 null（分别代表共同祖先 B、本端 L、远端 R）。
 *
 * 判定顺序**本身就是规格** —— 逐条照抄旧实现 `lib/engine.js` 的 `classifyState`。
 * 顺序错了会改变行为，例如把 `same(l, b)` 提到删除分支之前，A11 就会被误判成 A3。
 *
 * 注意：**本函数不产出 A10（双方均已删除）**。第一行 `same(l, r)` 对「两边都不存在」
 * 成立，会直接返回 A1；原来那行 `if (b && !l && !r) return 'A10'` 是死代码，已删除。
 * A10 的编号与文案保留（`STATE_LABEL`），因为旧版本记录与界面可能还引用它。
 */

/**
 * 规格表 A 的判定。
 * @param {{sha:string, mode?:string}|null} b 共同祖先版本
 * @param {{sha:string, mode?:string}|null} l 本端版本
 * @param {{sha:string, mode?:string}|null} r 远端版本
 * @returns {'A1'|'A2'|'A3'|'A4'|'A6'|'A7'|'A8'|'A9'|'A11'|'A12'|'A13'}
 */
function classifyState(b, l, r) {
  const same = (x, y) => Boolean(x && y && x.sha === y.sha) || (!x && !y);
  if (same(l, r)) return 'A1';                        // 已同步
  if (!b && l && !r) return 'A6';                     // 本端新增
  if (!b && !l && r) return 'A7';                     // 远端新增
  if (!b && l && r) return 'A8';                      // 双方独立新增同一 id
  if (b && !l && r) return same(r, b) ? 'A9' : 'A12'; // 本端删除（远端未改 / 远端也改了）
  if (b && l && !r) return same(l, b) ? 'A11' : 'A13';// 远端删除（本端未改 / 本端也改了）
  if (same(l, b)) return 'A3';                        // 仅远端改
  if (same(r, b)) return 'A2';                        // 仅本端改
  return 'A4';                                        // 两边都改 —— 是否可拼接交给内容层
}

/** 表 A 的状态 → 给人看的说法（界面文案，属对外契约，逐字照抄）。 */
const STATE_LABEL = Object.freeze({
  A1: '已同步',
  A2: '仅本机已修改',
  A3: '仅远端已修改',
  A4: '双方已修改·可自动合并',
  A5: '双方已修改·待裁决',
  A6: '本机新增',
  A7: '远端新增',
  A8: '双方各自新增',
  A9: '本机已删除',
  A10: '双方均已删除',          // 保留编号：分类器不产出，见上方说明
  A11: '远端已删除',
  A12: '本机已删除·远端已修改',
  A13: '远端已删除·本机已修改',
  IGNORED: '已忽略',
});

/**
 * 需要人裁决的状态（旧 `unitStates()` 的 `needsDecision` 用的就是这个集合）。
 * 注意含 A5 —— 它是内容层判定失败后的状态名。
 */
const NEEDS_DECISION_STATES = Object.freeze([
  'A5', 'A8', 'A9', 'A11', 'A12', 'A13',
]);

/**
 * 界面「条目状态」表的排序权重：越需要人关注越靠前。
 * 逐字照抄旧 `unitStates()` 里的 rank 表。
 */
const STATE_RANK = Object.freeze({
  A5: 0, A8: 0, A9: 0, A11: 0, A12: 0, A13: 0,
  A4: 1,
  A2: 2, A6: 2,
  A3: 3, A7: 3,
  A1: 4,
  IGNORED: 5,
});

exports.classifyState = classifyState;
exports.STATE_LABEL = STATE_LABEL;
exports.NEEDS_DECISION_STATES = NEEDS_DECISION_STATES;
exports.STATE_RANK = STATE_RANK;
      },
      "./domain/outcomes.js": (exports, module, __req) => {
/**
 * 状态与结果登记表 —— 同步域里"这是个什么状态 / 什么结果"的唯一目录。
 *
 * 为什么单独一个文件：`cases.js` 管的是**冲突情形**（一个冲突该怎么裁决），
 * 这里管的是**状态与结果**（一次操作 / 一个文件 / 一次写入处于什么状态）。
 * 两者都会显示给用户，都需要稳定代号便于溯源，但生命周期不同。
 *
 * 约定（由 tests/unit/outcomes.test.mjs 强制）：
 *   1. 每个族都是 `{ 值: { code, label } }` 结构，**没有裸字符串族**；
 *   2. 代号在本文件内唯一，形如 `<前缀>-NN`；
 *   3. 凡是会显示给用户的状态，中文文案只在这里写一次 ——
 *      服务端算好随载荷下发（`stateLabel` / `reasonLabel`），客户端只渲染不解释。
 */

/* ================= 通用查询 ================= */

/** 取一条登记（未知返回 null） */
function specOf(registry, key) {
  return Object.prototype.hasOwnProperty.call(registry, String(key)) ? registry[String(key)] : null;
}

/** 中文文案；未知值原样返回（绝不吞掉信息） */
function labelOf(registry, key) {
  return specOf(registry, key)?.label ?? String(key ?? '');
}

/** 稳定代号；未知返回 null */
function codeOf(registry, key) {
  return specOf(registry, key)?.code ?? null;
}

/* ================= 一次操作的结果（工作区粒度） ================= */

/**
 * @typedef {object} OutcomeSpec
 * @property {string} code    永久代号，日志与报障都用它
 * @property {'ok'|'skip'|'warn'|'error'} [level]
 * @property {string} label   给人看的一句话
 */

/** @type {Record<string, OutcomeSpec>} */
const WORKSPACE_OUTCOMES = Object.freeze({
  pushed: { code: 'WS-01', level: 'ok', label: '已推送' },
  pulled: { code: 'WS-02', level: 'ok', label: '已取回' },
  upToDate: { code: 'WS-03', level: 'ok', label: '已是最新' },
  empty: { code: 'WS-04', level: 'ok', label: '没有可同步的改动' },
  ignored: { code: 'WS-05', level: 'skip', label: '已忽略' },
  skipped: { code: 'WS-06', level: 'skip', label: '已跳过' },
  held: { code: 'WS-07', level: 'warn', label: '有待裁决冲突' },
  error: { code: 'WS-08', level: 'error', label: '失败' },
});

const WORKSPACE_OUTCOME_VALUES = Object.freeze(Object.keys(WORKSPACE_OUTCOMES));

function isKnownOutcome(outcome) {
  return specOf(WORKSPACE_OUTCOMES, outcome) !== null;
}

function outcomeLabel(outcome) {
  return labelOf(WORKSPACE_OUTCOMES, outcome);
}

function outcomeCode(outcome) {
  return codeOf(WORKSPACE_OUTCOMES, outcome);
}

/** 这个结果算是成功、可忽略、需要人看一眼，还是失败 */
function outcomeLevel(outcome) {
  return specOf(WORKSPACE_OUTCOMES, outcome)?.level ?? 'error';
}

/**
 * 工作区失败的**原因代号**（与 outcome 分开：那是"结果类别"，这是"为什么失败"）。
 */
const WORKSPACE_ERROR_KINDS = Object.freeze({
  'no-path': { code: 'WE-01', label: '本机没有可用的目录' },
  mkdir: { code: 'WE-02', label: '无法创建目录' },
  conflict: { code: 'WE-03', label: '有冲突待裁决' },
  merge: { code: 'WE-04', label: '合并失败' },
});

/** 失败原因 → 给人看的一句话；未登记的（通常是完整报错文本）原样返回 */
function errorLabel(err) {
  return labelOf(WORKSPACE_ERROR_KINDS, err);
}

/**
 * 工作区结果的统计结果。
 *
 * 加类型不是为了 IDE 好看：曾经有代码写成 `tally.res.error`（这里没有 res 字段），
 * 结果卡一渲染就抛 TypeError，整块面板变空白。字段名写错必须能被静态检查抓住。
 *
 * @typedef {object} Tally
 * @property {number} total    工作区总数
 * @property {number} ok       成功（level = ok）
 * @property {number} skip     跳过（level = skip）
 * @property {number} warn     需人工看一眼（level = warn）
 * @property {number} error    失败（level = error）
 * @property {Record<string, number>} byOutcome  各 outcome 的计数
 * @property {Array<object>} failed             失败的条目本身
 */

/**
 * 统计一组工作区结果。
 * @param {Array<{outcome?:string, error?:string}>} list
 * @returns {Tally}
 */
function tallyOutcomes(list = []) {
  const tally = { total: list.length, ok: 0, skip: 0, warn: 0, error: 0, byOutcome: {}, failed: [] };
  for (const item of list) {
    // 未声明 outcome 但带 error 的，一律按失败算（防御：宁可多报失败，不可漏报）
    const outcome = item?.outcome || (item?.error ? 'error' : 'upToDate');
    const level = outcomeLevel(outcome);
    tally[level] += 1;
    tally.byOutcome[outcome] = (tally.byOutcome[outcome] || 0) + 1;
    if (level === 'error') tally.failed.push(item);
  }
  return tally;
}

/** 一次操作（push / pull）的整体结果：主数据 + 工作区一起看。唯一判定处。 */
function operationOk(result) {
  if (!result) return false;
  if (result.hardError) return false;
  if (tallyOutcomes(result.workspaces || []).error) return false;
  return !result.error;
}

/* ================= 仓库 / 历史状态 ================= */

/**
 * 仓库层面的状态（`readSnapshot` 与各用例的 early return）。
 * 会显示给用户（「条目状态」表的空态说明），所以文案在这里。
 */
const REPO_STATES = Object.freeze({
  'no-remote': { code: 'RS-01', label: '远端尚无可用分支' },
  'no-local': { code: 'RS-02', label: '本机尚无提交' },
  unrelated: { code: 'RS-03', label: '本机与远端无共同历史' },
  empty: { code: 'RS-04', label: '本次范围内无改动' },
  uptodate: { code: 'RS-05', label: '本机与远端一致' },
});

/* ================= 会话来源 ================= */

/**
 * 会话由谁发起。判据见 `domain/session-origin.js`（唯一判据点）。
 * 只有两态：用户主动 fork 出来的对话仍属「用户会话」——它是用户发起的分支，
 * 不是 AI 派生的子代理。
 */
const SESSION_ORIGINS = Object.freeze({
  user: { code: 'OR-01', label: '用户会话' },
  subagent: { code: 'OR-02', label: '子代理会话' },
});

/* ================= 已归档会话的视图筛选 ================= */

/**
 * 「单个会话」选择窗口对已归档会话的显隐，三选一。
 * 与 DSH 侧边栏的视图选项逐项对应（官方默认就是「隐藏已归档」）。
 * 归档状态本身是**共享数据**（随主数据同步），而"是否显示"是本机偏好。
 */
const ARCHIVE_FILTERS = Object.freeze({
  hide: { code: 'AR-01', label: '隐藏已归档' },
  all: { code: 'AR-02', label: '全部对话' },
  only: { code: 'AR-03', label: '仅显示已归档' },
});

/* ================= 会话概览状态 ================= */

/**
 * 「某个会话相对远端」的概览状态（`status().sessions[].state`）。
 * 服务端随每个会话下发 `stateLabel`，客户端不再自己映射。
 */
const SESSION_STATES = Object.freeze({
  same: { code: 'SS-01', label: '一致' },
  differs: { code: 'SS-02', label: '与远端不同' },
  'remote-only': { code: 'SS-03', label: '仅远端' },
  'local-only': { code: 'SS-04', label: '仅本机' },
});

/* ================= 会话日志：校验 / 写入 / 合并 ================= */

/** 日志校验问题（修复预览里会显示这几句话） */
const VALIDATION_PROBLEMS = Object.freeze({
  empty: { code: 'VP-01', label: '日志为空，或仅余表头' },
  'missing-seq': { code: 'VP-02', label: '该行缺少 seq' },
  gap: { code: 'VP-03', label: 'seq 跳号' },
  rewind: { code: 'VP-04', label: 'seq 倒退（重复旧行）' },
  unreadable: { code: 'VP-05', label: '日志无法解析' },
});

/** 写前分类 / 写后复核的结果 */
const SESSION_WRITE_MODES = Object.freeze({
  same: { code: 'SW-01', label: '内容相同，无需写入' },
  write: { code: 'SW-02', label: '可以写入' },
  'keep-disk': { code: 'SW-03', label: '磁盘版本更新，保留磁盘版本' },
  conflict: { code: 'SW-04', label: '无法安全拼接' },
});

/** 严格的"纯追加"合并结果 */
const MERGE_OUTCOMES = Object.freeze({
  equal: { code: 'MO-01', label: '两版完全相同' },
  ours: { code: 'MO-02', label: '本机是远端的超集' },
  theirs: { code: 'MO-03', label: '远端是本机的超集' },
  divergent: { code: 'MO-04', label: '双方各自新增，无法拼接' },
  'header-mismatch': { code: 'MO-05', label: '表头不一致' },
  unreadable: { code: 'MO-06', label: '日志无法解析' },
});

/** 写后复核的拒绝原因 */
const WRITE_VERIFY_RESULTS = Object.freeze({
  shorter: { code: 'WV-01', label: '将比写入前更短' },
  invalid: { code: 'WV-02', label: '写后不再合法' },
  unreadable: { code: 'WV-03', label: '写后无法解析' },
});

/* ================= 其它：单元类型 / 取回方式 / 方向 ================= */

/** 单元类型 */
const UNIT_KINDS = Object.freeze({
  'session-log': { code: 'UK-01', label: '会话日志' },
  cache: { code: 'UK-02', label: '派生缓存' },
  text: { code: 'UK-03', label: '文本' },
  binary: { code: 'UK-04', label: '二进制' },
});

/** 工作区取回的方式（`outcome: 'pulled'` 的 `mode`） */
const WORKSPACE_PULL_MODES = Object.freeze({
  ff: { code: 'WP-01', label: '快进' },
  merge: { code: 'WP-02', label: '合并' },
  reset: { code: 'WP-03', label: '重置到远端' },
});

/** 内容合并写回的方式（`result.merged[].mode`） */
const CONTENT_MERGE_MODES = Object.freeze({
  append: { code: 'CM-01', label: '纯追加拼接' },
});

/** 一次操作的范围（`resolveMainPaths` 的 `mode`） */
const SCOPE_MODES = Object.freeze({
  all: { code: 'SL-01', label: '全部会话' },
  session: { code: 'SL-02', label: '单个会话' },
});

/** 强制覆盖的方向 */
const FORCE_MODES = Object.freeze({
  pull: { code: 'FM-01', label: '以远端覆盖本机' },
  push: { code: 'FM-02', label: '以本机覆盖远端' },
});

/** 对齐（纯快进）的结果 */
const ALIGN_OUTCOMES = Object.freeze({
  upToDate: { code: 'AL-01', label: '本机已包含远端全部内容' },
  aligned: { code: 'AL-02', label: '已快进至远端' },
});

/** 裁决过程中可能出现的错误（每处 push 都带代号，便于从界面文字直达产生点） */
const RESOLVE_ERRORS = Object.freeze({
  'no-side-impl': { code: 'RE-01', label: '该情形在当前方向尚未实现' },
  'import-session-failed': { code: 'RE-02', label: '无法将远端会话导入为新会话' },
  'no-theirs-copy': { code: 'RE-03', label: '没有留存远端版本，无法「两版均保留」' },
  'commit-failed': { code: 'RE-04', label: '提交裁决结果失败' },
  'resolve-failed': { code: 'RE-05', label: '裁决过程中出错' },
  'deliverer-missing': { code: 'RE-06', label: '无可用交付器，无法将「本机优先」交付至远端' },
  'redeliver-failed': { code: 'RE-07', label: '重新交付失败' },
  'still-held': { code: 'RE-08', label: '重新交付时仍有单元无法自动处理' },
  'workspace-missing': { code: 'RE-09', label: '工作区已不在登记表中' },
  'workspace-no-path': { code: 'RE-10', label: '工作区在本机无可用路径' },
  'workspace-sync-missing': { code: 'RE-11', label: '工作区同步尚未接入' },
  'workspace-mirror-failed': { code: 'RE-12', label: '工作区影子仓库不可用' },
  'invalid-choice': { code: 'RE-13', label: '裁决与情形不匹配' },
  'unknown-case': { code: 'RE-14', label: '冲突情形未登记' },
});

/** 裁决的结果 */
const RESOLVE_OUTCOMES = Object.freeze({
  applied: { code: 'RV-01', label: '已按裁决处理' },
  'needs-choice': { code: 'RV-02', label: '尚未选择任何一项' },
});

/* ================= 运行来源 ================= */

/** 一次操作的发起来源（`RunState.reason`），不是冲突情形 */
const RUN_SOURCES = Object.freeze({
  web: { code: 'SR-01', label: '界面' },
  'agent-tool': { code: 'SR-02', label: 'agent 工具' },
  'resolve-conflicts': { code: 'SR-03', label: '冲突裁决' },
  test: { code: 'SR-04', label: '测试' },
});

/**
 * 所有**状态/结果**族：族名 → 该族的值集合。
 * `cases.js` 的 `familiesOf()` 把它与冲突情形合并成完整索引。
 */
const OUTCOME_FAMILIES = Object.freeze({
  repoState: Object.keys(REPO_STATES),
  sessionOrigin: Object.keys(SESSION_ORIGINS),
  archiveFilter: Object.keys(ARCHIVE_FILTERS),
  sessionState: Object.keys(SESSION_STATES),
  validationProblem: Object.keys(VALIDATION_PROBLEMS),
  sessionWrite: Object.keys(SESSION_WRITE_MODES),
  mergeOutcome: Object.keys(MERGE_OUTCOMES),
  writeVerify: Object.keys(WRITE_VERIFY_RESULTS),
  unitKind: Object.keys(UNIT_KINDS),
  workspaceOutcome: Object.keys(WORKSPACE_OUTCOMES),
  workspaceError: Object.keys(WORKSPACE_ERROR_KINDS),
  workspacePullMode: Object.keys(WORKSPACE_PULL_MODES),
  contentMergeMode: Object.keys(CONTENT_MERGE_MODES),
  scopeMode: Object.keys(SCOPE_MODES),
  forceMode: Object.keys(FORCE_MODES),
  alignOutcome: Object.keys(ALIGN_OUTCOMES),
  resolveOutcome: Object.keys(RESOLVE_OUTCOMES),
  resolveError: Object.keys(RESOLVE_ERRORS),
  runSource: Object.keys(RUN_SOURCES),
});

exports.labelOf = labelOf;
exports.codeOf = codeOf;
exports.WORKSPACE_OUTCOMES = WORKSPACE_OUTCOMES;
exports.WORKSPACE_OUTCOME_VALUES = WORKSPACE_OUTCOME_VALUES;
exports.isKnownOutcome = isKnownOutcome;
exports.outcomeLabel = outcomeLabel;
exports.outcomeCode = outcomeCode;
exports.outcomeLevel = outcomeLevel;
exports.WORKSPACE_ERROR_KINDS = WORKSPACE_ERROR_KINDS;
exports.errorLabel = errorLabel;
exports.tallyOutcomes = tallyOutcomes;
exports.operationOk = operationOk;
exports.REPO_STATES = REPO_STATES;
exports.SESSION_ORIGINS = SESSION_ORIGINS;
exports.ARCHIVE_FILTERS = ARCHIVE_FILTERS;
exports.SESSION_STATES = SESSION_STATES;
exports.VALIDATION_PROBLEMS = VALIDATION_PROBLEMS;
exports.SESSION_WRITE_MODES = SESSION_WRITE_MODES;
exports.MERGE_OUTCOMES = MERGE_OUTCOMES;
exports.WRITE_VERIFY_RESULTS = WRITE_VERIFY_RESULTS;
exports.UNIT_KINDS = UNIT_KINDS;
exports.WORKSPACE_PULL_MODES = WORKSPACE_PULL_MODES;
exports.CONTENT_MERGE_MODES = CONTENT_MERGE_MODES;
exports.SCOPE_MODES = SCOPE_MODES;
exports.FORCE_MODES = FORCE_MODES;
exports.ALIGN_OUTCOMES = ALIGN_OUTCOMES;
exports.RESOLVE_ERRORS = RESOLVE_ERRORS;
exports.RESOLVE_OUTCOMES = RESOLVE_OUTCOMES;
exports.RUN_SOURCES = RUN_SOURCES;
exports.OUTCOME_FAMILIES = OUTCOME_FAMILIES;
      },
      "./domain/cases.js": (exports, module, __req) => {
const { STATE_LABEL, NEEDS_DECISION_STATES, STATE_RANK } = __req("./domain/classify.js");
const { OUTCOME_FAMILIES } = __req("./domain/outcomes.js");
/**
 * 用例登记表 —— **同步域里所有"情形"的唯一目录**。
 *
 * 为什么要有这个文件：同一个情形（例如「远端删了、本机又改了」）以前被独立解释了四次
 * ——`merge-policy`（动作）、`pull-side`（取回侧）、`delivery-side`（推送侧）、
 * `client`（文案与选项）。于是出现了三种真实后果：
 *   1. 同一原因在服务端与客户端的文案已经漂了（11 个里只有 4 个一致）；
 *   2. 两个原因（`json-invalid-after-merge` / `merge-file-failed`）在两边都没有文案，
 *      界面直接显示英文代号；
 *   3. **数据丢失**：推送侧对删除类原因用 `else` 兜底，`modify-delete` 收到 `local`
 *      会走「接受删除」，把本机文件删掉 —— 而取回侧对同一输入的行为是"保留本机"。
 *
 * 现在的约定：
 *   - 每个情形有**永久 code**（`CC-xx`）。日志、待裁决记录、测试与 bug 报告都用它，
 *     `grep CC-10` 就能从现象直达唯一处置点。
 *   - 每个情形在这里声明：界面文案、过程日志文案、**可用的裁决**、每个裁决的**语义效果**。
 *   - 选项由这里派生（客户端不再拥有第二份分类学）。
 *   - 入口处的 `assertChoice` 用它校验，非法组合在**动任何文件之前**被拒绝。
 *
 * 新增一种情形 = 只改这个文件 + 在两侧各实现一个 effect（若引入新 effect 才需要改侧）。
 */

/* ================= 裁决选择 ================= */

/**
 * 五种裁决选择的**唯一声明处**。
 * HTTP 校验、agent 工具的参数枚举、客户端按钮文案都从这里派生。
 */
const DECISIONS = Object.freeze({
  local: '保留本机',
  remote: '采用远端',
  both: '两版均保留',
  delete: '删除',
  keep: '保留',
});

const DECISION_VALUES = Object.freeze(Object.keys(DECISIONS));

/* ================= 裁决的语义效果 ================= */

/**
 * 一个裁决落地后**到底发生什么**。两侧各自实现这 6 种效果，但含义只在这里定义。
 *
 * | effect | 推送侧（本机 → main） | 取回侧（main → 本机） |
 * | --- | --- | --- |
 * | `keep-local` | 把本机版本交付上去 | 保留本机版本 |
 * | `take-remote` | 交付树保留 main | 把 main 的版本写到本机 |
 * | `both` | 交付本机，同时把 main 的版本另存 | 保留本机，同时把远端版本另存 |
 * | `push-delete` | 交付一个删除 | 记下决定，删除在下次推送交付 |
 * | `keep-deleted-local` | 什么都不做（本机保持已删除） | 记下决定，本机保持已删除 |
 * | `accept-delete` | 交付树保留 main（即已删除） | 本机也删除 |
 */
const EFFECTS = Object.freeze({
  /** 本机这一版成为结果（推送：交付本机版本；取回：保留本机文件） */
  KEEP_LOCAL: 'keep-local',
  /** 远端那一版成为结果（推送：交付树保留 main；取回：把 main 的版本写到本机） */
  TAKE_REMOTE: 'take-remote',
  /** 两版均保留：本机版本生效，同时把远端版本另存 */
  BOTH: 'both',
  /** 把本机的删除交付到远端（取回侧只记决定，删除留到下次推送） */
  PUSH_DELETE: 'push-delete',
  /** 远端删除生效：推送侧交付树保留 main 的删除；取回侧本机也删掉 */
  ACCEPT_DELETE: 'accept-delete',
  /**
   * 双方都保持现状，只把决定记下来。
   * 覆盖 `delete-local + 保留`（本机继续不含该文件、远端不动）与
   * `remote-deleted + 保留`（本机留着文件、但不重新上传）。
   * 这一条曾经被误当成 `keep-local`，那样会把本机文件重新推回远端。
   */
  KEEP_AS_IS: 'keep-as-is',
});

const EFFECT_VALUES = new Set(Object.values(EFFECTS));

/** 内容类冲突的三个选项（含"两版均保留"） */
const CONTENT_OPTIONS = Object.freeze([
  { value: 'local', label: DECISIONS.local, effect: EFFECTS.KEEP_LOCAL },
  { value: 'remote', label: DECISIONS.remote, effect: EFFECTS.TAKE_REMOTE },
  { value: 'both', label: DECISIONS.both, effect: EFFECTS.BOTH },
]);

/** 删除类的两种选择；同一个词在不同情形下含义不同，所以每个情形各自给文案 */
const deleteOption = (value, label, effect) => ({ value, label, effect });

/* ================= 情形登记表 ================= */

/**
 * @typedef {object} ConflictCase
 * @property {string} code         永久代号，`CC-01` 起
 * @property {'content'|'corrupt'|'delete'} family
 * @property {string} label        界面文案（短、给用户看）
 * @property {string} logText      过程日志文案（长、给排查看）
 * @property {Array<{value:string,label:string,effect:string}>} options
 */

/** @type {Record<string, ConflictCase>} */
const CONFLICT_CASES = Object.freeze({
  /* ---------- 内容类：两边都改，能在内容层尝试合并，合不动就停 ---------- */
  'divergent-session-history': {
    code: 'CC-01',
    family: 'content',
    label: '会话双方均有新增内容，无法拼接',
    logText: '会话双方均有新增内容，序列号冲突，无法安全拼接',
    options: CONTENT_OPTIONS,
  },
  'header-mismatch': {
    code: 'CC-02',
    family: 'content',
    label: '会话表头不一致',
    logText: '会话表头不一致（cwd / agentPreset 等不同，两份历史无法合并为一份）',
    options: CONTENT_OPTIONS,
  },
  unreadable: {
    code: 'CC-03',
    family: 'corrupt',
    label: '会话日志无法解析',
    logText: '会话日志无法解析',
    options: CONTENT_OPTIONS,
  },
  'corrupt-session-log': {
    code: 'CC-04',
    family: 'corrupt',
    label: '会话日志已损坏（seq 不连续或重复）',
    logText: '会话日志已损坏（seq 不连续或重复），不会上传，以免将损坏同步至其他机器',
    options: CONTENT_OPTIONS,
  },
  'text-overlap': {
    code: 'CC-05',
    family: 'content',
    label: '文件双方修改同一位置',
    logText: '文件双方修改同一位置',
    options: CONTENT_OPTIONS,
  },
  'binary-both-changed': {
    code: 'CC-06',
    family: 'content',
    label: '二进制文件双方均已修改',
    logText: '二进制文件双方均已修改',
    options: CONTENT_OPTIONS,
  },
  'no-common-base': {
    code: 'CC-07',
    family: 'content',
    label: '无共同历史，无法判定改动来源',
    logText: '无共同历史，无法判定改动来源',
    options: CONTENT_OPTIONS,
  },
  // 下面两个是"内容层合并失败"，以前在两端都没有文案（界面直接显示英文代号）
  'json-invalid-after-merge': {
    code: 'CC-08',
    family: 'content',
    label: '自动合并的结果不是合法 JSON',
    logText: '文本三方合并的结果不是合法 JSON，已放弃本次自动合并',
    options: CONTENT_OPTIONS,
  },
  'merge-file-failed': {
    code: 'CC-09',
    family: 'content',
    label: '自动合并失败',
    logText: 'git merge-file 执行失败，无法自动合并',
    options: CONTENT_OPTIONS,
  },

  /* ---------- 删除类：删除绝不自动传播，必须人裁决 ---------- */
  'delete-local': {
    code: 'CC-10',
    family: 'delete',
    // A9（本机删除、远端未改）只可能在**推送侧**被发现；
    // 早期版本的待裁决记录没有 side 字段，靠这条推断，否则它会被送进取回侧。
    sideHint: 'delivery',
    label: '本机已删除，远端未修改',
    logText: '本机已删除，远端未修改；删除不会自动传播',
    options: [
      deleteOption('delete', '同步删除到远端', EFFECTS.PUSH_DELETE),
      deleteOption('keep', '仅本机删除', EFFECTS.KEEP_AS_IS),
    ],
  },
  'remote-deleted': {
    code: 'CC-11',
    family: 'delete',
    label: '远端已删除，本机未修改',
    logText: '远端已删除，本机未修改；删除不会自动生效',
    options: [
      deleteOption('delete', '本机同时删除', EFFECTS.ACCEPT_DELETE),
      deleteOption('keep', '本机保留', EFFECTS.KEEP_AS_IS),
    ],
  },
  'delete-modify': {
    code: 'CC-12',
    family: 'delete',
    label: '本机已删除，远端已修改',
    logText: '本机已删除，远端已修改',
    options: [
      deleteOption('delete', '保留删除', EFFECTS.PUSH_DELETE),
      deleteOption('keep', '采用远端版本', EFFECTS.TAKE_REMOTE),
    ],
  },
  'modify-delete': {
    code: 'CC-13',
    family: 'delete',
    label: '远端已删除，本机已修改',
    logText: '远端已删除，本机已修改',
    options: [
      deleteOption('delete', '接受删除', EFFECTS.ACCEPT_DELETE),
      deleteOption('keep', '保留本机版本', EFFECTS.KEEP_LOCAL),
    ],
  },
});

/**
 * 发现一个冲突时的**默认动作**：一律停手等裁决。
 *
 * 全工程只有这一个默认值 —— 没有"内容冲突默认取本机"这种隐式规则。
 * 唯一的自动裁决例外是会话投影缓存（派生数据，见 `merge-policy` 的 `cache-ours`），
 * 它压根不会变成冲突。
 */
const DEFAULT_ON_CONFLICT = 'hold';

/** 所有情形代号 **/
const CONFLICT_REASONS = Object.freeze(Object.keys(CONFLICT_CASES));

/** 删除类情形（删除不自动传播，裁决只有"删除/保留"两选） */
const DELETE_REASONS = Object.freeze(
  CONFLICT_REASONS.filter((r) => CONFLICT_CASES[r].family === 'delete'),
);

/** 需要"先修再裁决"的情形（界面优先给「预览修复」） */
const REPAIRABLE_REASONS = Object.freeze(
  CONFLICT_REASONS.filter((r) => CONFLICT_CASES[r].family === 'corrupt'),
);

/* ================= 派生查询 ================= */

function isKnownCase(reason) {
  return Object.hasOwn(CONFLICT_CASES, String(reason ?? ''));
}

/** 情形代号（未知情形返回 null，便于日志里显式标注） */
function caseCode(reason) {
  return CONFLICT_CASES[reason]?.code ?? null;
}

/** 界面文案；未知情形返回原文（绝不吞掉信息） */
function caseLabel(reason) {
  return CONFLICT_CASES[reason]?.label ?? String(reason ?? '');
}

/** 过程日志文案；未知情形返回原文 */
function caseLogText(reason) {
  return CONFLICT_CASES[reason]?.logText ?? String(reason ?? '');
}

/** 某个情形可用的裁决（含文案与效果）；未知情形退回内容类三选一 */
function optionsFor(reason) {
  // 未登记的情形返回空数组，**不能**退回内容类选项：
  // 那会让界面显示「保留本机 / 采用远端 / 两版均保留」，而服务端的 assertChoice
  // 会直接拒绝 —— 用户看着能选、点了必失败。宁可显示"没有可用选项"。
  return CONFLICT_CASES[reason]?.options ?? [];
}

/**
 * 这个情形默认在哪一侧产生：`'delivery'`（推送）或 `'pull'`（取回）。
 * 只用于兼容"早期记录没有 side 字段"的情况 —— 不是运行时的判定。
 */
function defaultSide(reason) {
  return CONFLICT_CASES[reason]?.sideHint || 'pull';
}

function isDeleteReason(reason) {
  return CONFLICT_CASES[reason]?.family === 'delete';
}

function isRepairableReason(reason) {
  return CONFLICT_CASES[reason]?.family === 'corrupt';
}

/** 这个 (情形, 裁决) 组合合法吗？ */
function isValidChoice(reason, choice) {
  return optionsFor(reason).some((o) => o.value === choice);
}

/**
 * 一个合法组合的语义效果。
 * @returns {string|null} `EFFECTS.*`；非法组合返回 null
 */
function effectOf(reason, choice) {
  return optionsFor(reason).find((o) => o.value === choice)?.effect ?? null;
}

/**
 * 入口校验：非法组合必须在**动任何文件之前**被拒绝。
 * @throws {Error} 带稳定代号，便于从报错直达登记表
 */
function assertChoice(reason, choice) {
  if (!isKnownCase(reason)) {
    throw new Error(`未知的冲突情形「${reason}」：没有在 src/domain/cases.js 登记。`);
  }
  if (!isValidChoice(reason, choice)) {
    const c = CONFLICT_CASES[reason];
    const allowed = c.options.map((o) => o.value).join(' / ');
    throw new Error(
      `${c.code}「${c.label}」不支持裁决「${choice}」：可选 ${allowed}。`,
    );
  }
  return effectOf(reason, choice);
}

/* ================= 其它情形目录 =================
 * 状态/结果类的情形登记在 `outcomes.js`（带 code + 中文文案）；
 * 这里只把它们与冲突情形合并成**一个索引**，对外统一用
 * `CASE_FAMILIES` / `familiesOf()` 查询。
 */

/**
 * 单元状态（规格表 A）。定义本来就在 `classify.js`，这里 re-export 是为了让
 * "所有情形去哪查"只有一个入口。
 */


/** 所有已登记的"情形族"，键是族名，值是字面量集合 */
const CASE_FAMILIES = Object.freeze({
  conflict: CONFLICT_REASONS,
  unitState: Object.keys(STATE_LABEL),
  ...OUTCOME_FAMILIES,
});

/** 某个字面量属于哪一族（可能是多族，例如 unreadable） */
function familiesOf(value) {
  const v = String(value ?? '');
  return Object.entries(CASE_FAMILIES)
    .filter(([, list]) => list.includes(v))
    .map(([name]) => name);
}

exports.DECISIONS = DECISIONS;
exports.DECISION_VALUES = DECISION_VALUES;
exports.EFFECTS = EFFECTS;
exports.CONFLICT_CASES = CONFLICT_CASES;
exports.DEFAULT_ON_CONFLICT = DEFAULT_ON_CONFLICT;
exports.CONFLICT_REASONS = CONFLICT_REASONS;
exports.DELETE_REASONS = DELETE_REASONS;
exports.REPAIRABLE_REASONS = REPAIRABLE_REASONS;
exports.isKnownCase = isKnownCase;
exports.caseCode = caseCode;
exports.caseLabel = caseLabel;
exports.caseLogText = caseLogText;
exports.optionsFor = optionsFor;
exports.defaultSide = defaultSide;
exports.isDeleteReason = isDeleteReason;
exports.isRepairableReason = isRepairableReason;
exports.isValidChoice = isValidChoice;
exports.effectOf = effectOf;
exports.assertChoice = assertChoice;
exports.STATE_LABEL = STATE_LABEL;
exports.NEEDS_DECISION_STATES = NEEDS_DECISION_STATES;
exports.STATE_RANK = STATE_RANK;
exports.EFFECT_VALUES = EFFECT_VALUES;
exports.CASE_FAMILIES = CASE_FAMILIES;
exports.familiesOf = familiesOf;
      },
      "./interfaces/client/conflict-options.js": (exports, module, __req) => {
const { caseLabel, caseCode, isDeleteReason, isRepairableReason, optionsFor: optionsForReason, DECISIONS } = __req("./domain/cases.js");
/**
 * 客户端对"冲突情形"的唯一入口 —— **不再拥有自己的分类学**。
 *
 * 历史教训：这里曾经自己存了一份 `REASON_LABEL` / `DELETE_REASONS` / `DELETE_OPTIONS`，
 * 与宿主端的 `holdReasonText` 各写各的。结果 11 个原因里只有 4 个文案一致、
 * 1 个客户端根本没有（界面直接显示英文 `unreadable`）、还有 2 个原因两边都没有文案。
 *
 * 现在文案、选项、删除类判定、可修复判定全部来自 `src/domain/cases.js` ——
 * 客户端与宿主端**打包的是同一个文件**，物理上不可能再漂。
 */

/** 待裁决原因的界面文案（来自登记表；未知原因原样显示，绝不吞掉信息） */
const reasonLabel = caseLabel;

/** 情形代号，显示在卡片副标题上：用户报障时念这一串就能直达登记表 */
const reasonCode = caseCode;

/** 「一键全部设为」按钮上的统称（与卡片上的选项文案同源） */
const BULK_LABEL = DECISIONS;

/** 某个冲突可选的裁决（`{ value, label, effect }`，与宿主端校验用的是同一份） */
function optionsFor(conflict) {
  return optionsForReason(conflict.reason);
}


exports.reasonLabel = reasonLabel;
exports.reasonCode = reasonCode;
exports.BULK_LABEL = BULK_LABEL;
exports.optionsFor = optionsFor;
exports.isDeleteReason = isDeleteReason;
exports.isRepairableReason = isRepairableReason;
      },
      "./interfaces/client/state/panel-state.js": (exports, module, __req) => {
const { optionsFor, BULK_LABEL } = __req("./interfaces/client/conflict-options.js");
const { ARCHIVE_FILTERS } = __req("./domain/outcomes.js");
/**
 * 面板状态的**纯逻辑**（不 import react，可直接单测：tests/client/panel-state.test.mjs）。
 *
 * 这里只做两件事：
 *   1) 一个纯 reducer —— 状态是普通对象，变更走 panelSet(key, value)，
 *      value 可以是函数（等价于 React 的函数式 setState）；
 *   2) 派生数据的纯选择器 —— 过滤会话、目标工作区、条目过滤、计数、
 *      「一键全部设为」的选项计数。
 *
 * 组件层（state/panel.js）只负责把这两样接到 React 上。
 */

/** 面板的全部状态字段与初值（showSidebar 由调用方从本机偏好注入） */
function createInitialPanelState({ showSidebar = true } = {}) {
  return {
    status: null,
    sessions: [],
    workspaces: [],
    direction: 'push',
    scope: 'all',
    selected: [],
    includeWorkspace: false,
    showSidebar,
    query: '',
    entries: [],
    running: false,
    runSummary: null,
    /** 最近一次 git 传输进度快照（来自 run summary，不写日志） */
    transfer: null,
    pending: [],
    decisions: {},
    preview: null,
    cfMsg: '',
    repair: null,
    busyMsg: '',
    units: [],
    unitsTotal: 0,
    unitsReason: '',
    unitsReasonLabel: '',
    unitsError: '',
    unitFilter: 'todo',
    ignore: { sessions: [], workspaces: [], workspaceFiles: {} },
    wsIgnore: null,
    cfgForm: null,
    cfgMsg: '',
    showCfg: false,
    // 默认不显示 AI 派生的子代理会话（与 DSH 侧边栏的行为一致）
    showSubagents: false,
    // 已归档会话的显隐，三选一；默认「隐藏已归档」与 DSH 侧边栏一致
    archiveFilter: 'hide',
  };
}

/** 动作：设置一个字段（value 可以是 (prev) => next） */
function panelSet(key, value) {
  return { type: 'set', key, value };
}

function panelReducer(state, action) {
  if (!action || action.type !== 'set') return state;
  const { key, value } = action;
  if (!Object.prototype.hasOwnProperty.call(state, key)) {
    // 字段名写错就说出来：静默忽略会变成「界面不更新」这种最难查的 bug。
    throw new Error(`panelReducer: 未知字段 ${String(key)}`);
  }
  const next = typeof value === 'function' ? value(state[key]) : value;
  if (Object.is(next, state[key])) return state;
  return { ...state, [key]: next };
}

/* ================= 选择器（纯函数） ================= */

/** 归档三选一的选项：值与文案都取自登记表，客户端不自己起名 */
function selectArchiveOptions() {
  return Object.entries(ARCHIVE_FILTERS).map(([value, spec]) => ({ value, label: spec.label }));
}

/** 按归档筛选规则判断一个会话是否可见 */
function keepByArchive(session, filter) {
  if (filter === 'only') return Boolean(session.archived);
  if (filter === 'all') return true;
  return !session.archived; // hide（默认）
}

/**
 * 会话搜索：标题 / 目录 / id。
 * 三个条件是**正交**的：归档筛选 → 子代理开关 → 搜索词；顺序不影响结果，
 * 但只在这一处组合 —— "哪些会话能出现在选择窗口里"只能有一个答案。
 */
function selectFilteredSessions(state) {
  const filter = state.archiveFilter || 'hide';
  // 只看服务端下发的 isSubagent / archived，不在客户端比较枚举字符串
  let visible = state.sessions.filter((s) => keepByArchive(s, filter));
  if (!state.showSubagents) visible = visible.filter((s) => !s.isSubagent);
  const q = state.query.trim().toLowerCase();
  if (!q) return visible;
  return visible.filter((s) => (s.title || '').toLowerCase().includes(q)
    || (s.cwd || '').toLowerCase().includes(q)
    || (s.id || '').toLowerCase().includes(q));
}

/** 子代理会话总数（开关上的计数用；不受搜索与归档筛选影响） */
function countSubagents(sessions) {
  return sessions.filter((s) => s.isSubagent).length;
}

/** 已归档会话总数（说明用；不受搜索与子代理开关影响） */
function countArchived(sessions) {
  return sessions.filter((s) => s.archived).length;
}

/** 会话 → 工作区显示名（没有归属就是「未分组」） */
function workspaceName(workspaces, id) {
  const w = workspaces.find((x) => x.id === id);
  return w ? w.title : (id ? id.slice(0, 8) : '未分组');
}

/** 本次操作涉及的工作区：全部会话 → 全部；单个会话 → 所选会话归属的工作区 */
function selectTargetWorkspaces(state) {
  if (state.scope === 'all') return state.workspaces;
  const owner = new Map(state.sessions.map((s) => [s.id, s.workspaceId]));
  const wanted = new Set(state.selected.map((id) => owner.get(id)).filter(Boolean));
  return state.workspaces.filter((w) => wanted.has(w.id));
}

/** 条目状态表的过滤：默认只看「与远端不同」的（A1 已同步不显示） */
function selectFilteredUnits(state) {
  return state.unitFilter === 'all' ? state.units : state.units.filter((u) => u.state !== 'A1');
}

function selectCounts(state) {
  const decisionCount = state.units.filter((u) => u.needsDecision).length;
  const diffCount = state.units.filter((u) => u.state !== 'A1' && u.state !== 'IGNORED').length;
  const conflictCount = state.pending.reduce((a, p) => a + p.conflicts.length, 0);
  const chosenCount = state.pending.reduce((a, p) => a + p.conflicts.filter((c) => state.decisions[c.id]).length, 0);
  return { decisionCount, diffCount, conflictCount, chosenCount };
}

/**
 * 「一键全部设为 X」：只统计真正支持该选项的冲突（删除类只支持 delete/keep，
 * 内容类只支持 local/remote/both），所以按钮上的数字就是准确的影响面。
 */
function selectBulkChoices(state) {
  const counts = new Map();
  for (const p of state.pending) {
    for (const c of p.conflicts) {
      for (const o of optionsFor(c)) counts.set(o.value, (counts.get(o.value) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, n]) => n > 0)
    .map(([value, n]) => ({ value, n, label: BULK_LABEL[value] || value }));
}

/** 上次操作的 result（可能为空） */
function selectRunResult(state) {
  return (state.runSummary && state.runSummary.result) || null;
}

/** 过程日志标题后缀 */
function selectProgressLabel(state) {
  return `过程${state.running ? '（进行中）' : state.entries.length ? '' : '（未执行）'}`;
}

exports.createInitialPanelState = createInitialPanelState;
exports.panelSet = panelSet;
exports.panelReducer = panelReducer;
exports.selectArchiveOptions = selectArchiveOptions;
exports.selectFilteredSessions = selectFilteredSessions;
exports.countSubagents = countSubagents;
exports.countArchived = countArchived;
exports.workspaceName = workspaceName;
exports.selectTargetWorkspaces = selectTargetWorkspaces;
exports.selectFilteredUnits = selectFilteredUnits;
exports.selectCounts = selectCounts;
exports.selectBulkChoices = selectBulkChoices;
exports.selectRunResult = selectRunResult;
exports.selectProgressLabel = selectProgressLabel;
      },
      "./interfaces/client/state/panel.js": (exports, module, __req) => {
const { useState, useMemo, useCallback } = __req("./interfaces/client/react.js");
const { createInitialPanelState, panelReducer, panelSet } = __req("./interfaces/client/state/panel-state.js");
const { sidebarPref } = __req("./interfaces/client/store.js");
/**
 * 面板状态 → React 的适配层。
 *
 * 原来 SyncPanel 里挂着 28 个 useState；现在收敛成「一个状态对象 + 一个纯 reducer」，
 * 组件只拿到 { state, set }。
 *
 * 为什么不用 useReducer：客户端要能在宿主的 React 之外跑测试（tests/client 的最小
 * React 替身只实现了 useState / useRef / useMemo / useCallback / useEffect），
 * useReducer 不在其中。纯逻辑本身在 panel-state.js，可以完全脱离 react 单测。
 */

function usePanelState() {
  const [state, setState] = useState(() => createInitialPanelState({ showSidebar: sidebarPref.value }));
  const set = useCallback((key, value) => {
    setState((prev) => panelReducer(prev, panelSet(key, value)));
  }, []);
  return useMemo(() => ({ state, set }), [state, set]);
}

exports.usePanelState = usePanelState;
      },
      "./interfaces/client/state/panel-actions.js": (exports, module, __req) => {
const { useRef, useCallback, useEffect } = __req("./interfaces/client/react.js");
const { jget, jpost } = __req("./interfaces/client/api.js");
const { sidebarPref } = __req("./interfaces/client/store.js");
const { optionsFor, BULK_LABEL } = __req("./interfaces/client/conflict-options.js");
/**
 * 面板的全部副作用与异步动作（推送/取回/轮询/裁决/忽略/配置/修复）。
 *
 * 从 SyncPanel 的渲染体里整块搬出来，让 SyncPanel 只剩「组合」。
 * 这里不持有界面文案结构，只维护状态与请求 —— 状态放在 state/panel-state.js 的纯 reducer 里。
 *
 * 三个轮询节奏（与原 bundle 一致，改动前先看 tests/client 里对 status 请求次数的断言）：
 *   - 挂载时全量 refreshStatus + refreshUnits，之后空闲每 5s 一次轻量 ping；
 *   - running 变化时补一次 refreshUnits + refreshStatus；
 *   - 运行中每 500ms 增量拉 progress（sinceRef 游标）。
 */

function usePanelActions({ state, set }) {
  const sinceRef = useRef(0);
  const pendingSeenRef = useRef(-1);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await jget('status');
      set('status', s);
      if (s && Array.isArray(s.sessions)) set('sessions', s.sessions);
      if (s && Array.isArray(s.workspaces)) set('workspaces', s.workspaces);
      const pend = Array.isArray(s.pending) ? s.pending : [];
      set('pending', pend);
      pendingSeenRef.current = pend.reduce((a, x) => a + (x.conflicts ? x.conflicts.length : 0), 0);
      if (s && typeof s.showSidebarButton === 'boolean') { set('showSidebar', s.showSidebarButton); sidebarPref.set(s.showSidebarButton); }
      if (s && s.current && typeof s.current.running === 'boolean') set('running', s.current.running);
      if (s && s.lastRun && !s.lastRun.running) set('runSummary', s.lastRun);
      return s;
    } catch (err) {
      set('status', { ok: false, error: String((err && err.message) || err) });
      return null;
    }
  }, [set]);

  const refreshUnits = useCallback(async () => {
    try {
      const r = await jget('units');
      if (!r || r.ok === false) { set('unitsError', (r && r.error) || '读取条目状态失败'); return; }
      if (!Array.isArray(r.units)) {
        // 形状不对就说出来 —— 静默当成空表会显示成「暂无可比较数据」，
        // 让人以为没有差异，而实际是接口返回坏了。
        set('unitsError', `条目状态返回了意外的格式（units 是 ${typeof r.units}，不是数组）`);
        return;
      }
      set('unitsError', '');
      set('units', r.units);
      set('unitsTotal', typeof r.total === 'number' ? r.total : r.units.length);
      set('unitsReason', r.reason || '');
      set('unitsReasonLabel', r.reasonLabel || '');
      if (r.ignore) set('ignore', r.ignore);
    } catch (e) { set('unitsError', '读取条目状态失败：' + (e?.message || e)); }
  }, [set]);

  const saveIgnore = useCallback(async (patch) => {
    const r = await jpost('ignore', patch);
    if (r && r.ok) { set('ignore', r.ignore); refreshUnits(); }
    else set('busyMsg', '忽略设置保存失败：' + ((r && r.error) || '未知错误'));
    return r;
  }, [refreshUnits, set]);

  const toggleIgnoreSession = useCallback(async (id) => {
    const cur = Array.isArray(state.ignore.sessions) ? state.ignore.sessions : [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : cur.concat([id]);
    await saveIgnore({ sessions: next });
  }, [state.ignore, saveIgnore]);

  const toggleIgnoreWorkspace = useCallback(async (id) => {
    const cur = Array.isArray(state.ignore.workspaces) ? state.ignore.workspaces : [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : cur.concat([id]);
    await saveIgnore({ workspaces: next });
  }, [state.ignore, saveIgnore]);

  const forceUnit = useCallback(async (u, mode) => {
    set('busyMsg', '');
    const r = await jpost('force', { path: u.path, mode });
    if (r && r.ok) {
      set('busyMsg', mode === 'pull'
        ? `已以远端版本覆盖本机：${u.title || u.path}`
        : `已将本机版本交付至远端：${u.title || u.path}`);
    } else {
      set('busyMsg', '强制覆盖失败：' + ((r && r.error) || '未知错误'));
    }
    refreshStatus();
    refreshUnits();
  }, [refreshStatus, refreshUnits, set]);

  /** 「更改路径」：本机专属设置（写 storages/workspace-local-paths.json），不随仓库同步 */
  const changeWorkspacePath = useCallback((w) => {
    const next = window.prompt(`把工作区「${w.title || w.id}」在本机的目录改成：\n（留空表示恢复默认）`, w.path || '');
    if (next === null) return;
    jpost('workspace/path', { workspaceId: w.id, path: next }).then((r) => {
      set('busyMsg', r && r.ok ? '' : '更新路径失败：' + ((r && r.error) || '未知错误'));
      refreshStatus();
    });
  }, [refreshStatus, set]);

  const openWsIgnore = useCallback(async (ws) => {
    const r = await jget('workspace/ignore?workspaceId=' + encodeURIComponent(ws.id));
    if (!r || r.ok === false) { set('busyMsg', '读取忽略文件失败：' + ((r && r.error) || '未知错误')); return; }
    set('wsIgnore', { workspaceId: ws.id, title: r.title || ws.title, path: r.path, exists: r.exists, content: r.content || '', msg: '' });
  }, [set]);

  const createWsIgnore = useCallback(async (ws) => {
    const r = await jpost('workspace/ignore', { workspaceId: ws.id, create: true });
    if (!r || r.ok === false) { set('busyMsg', '创建忽略文件失败：' + ((r && r.error) || '未知错误')); return; }
    set('wsIgnore', { workspaceId: ws.id, title: ws.title || ws.id, path: r.path, exists: true, content: r.content || '', msg: '已创建，编辑并保存后生效。' });
  }, [set]);

  const saveWsIgnore = useCallback(async () => {
    if (!state.wsIgnore) return;
    const r = await jpost('workspace/ignore', { workspaceId: state.wsIgnore.workspaceId, content: state.wsIgnore.content });
    if (!r || r.ok === false) { set('wsIgnore', { ...state.wsIgnore, msg: '保存失败：' + ((r && r.error) || '未知错误') }); return; }
    set('wsIgnore', { ...state.wsIgnore, path: r.path, exists: true, msg: '已保存，下次同步该工作区时生效。' });
  }, [state.wsIgnore, set]);

  const alignNow = useCallback(async () => {
    set('busyMsg', '');
    const r = await jpost('align', {});
    if (r && r.ok) {
      set('busyMsg', r.outcome === 'upToDate'
        ? (r.ahead ? `本机已包含远端全部内容（领先 ${r.ahead} 个提交，均为本机此前交付的记录）。` : '本机与远端一致。')
        : '已快进至远端。');
    } else {
      set('busyMsg', '重新对齐失败：' + ((r && r.error) || '未知错误'));
    }
    refreshStatus();
    refreshUnits();
  }, [refreshStatus, refreshUnits, set]);

  /** 轻量心跳：只问「有没有在跑 / 上次结果 / 有几个待裁决」，不碰 git、不扫会话 */
  const refreshLight = useCallback(async () => {
    try {
      const s = await jget('ping');
      if (!s || s.ok === false) return;
      set('running', Boolean(s.running));
      if (s.lastRun && !s.lastRun.running) set('runSummary', s.lastRun);
      if (typeof s.showSidebarButton === 'boolean') { set('showSidebar', s.showSidebarButton); sidebarPref.set(s.showSidebarButton); }
      if (typeof s.pendingCount === 'number') {
        if (s.pendingCount !== pendingSeenRef.current) {
          pendingSeenRef.current = s.pendingCount;
          if (s.pendingCount > 0) refreshStatus();
        }
      }
    } catch { /* 下一轮再试 */ }
  }, [refreshStatus, set]);

  const pullProgress = useCallback(async () => {
    try {
      const r = await jget('progress?since=' + sinceRef.current);
      if (!r || r.ok === false) return;
      if (r.entries && r.entries.length) {
        sinceRef.current = r.next;
        set('entries', (prev) => prev.concat(r.entries));
      }
      if (typeof r.running === 'boolean') set('running', r.running);
      if (r.summary) {
        set('runSummary', r.summary);
        // 传输进度（git --progress 解析出来的快照）跟着 summary 一起走
        set('transfer', r.summary.transfer || null);
      }
    } catch { /* 轮询失败下一轮再试 */ }
  }, [set]);

  const startRun = useCallback(async (dir) => {
    set('busyMsg', '');
    set('runSummary', null);
    set('entries', []);
    set('transfer', null);
    sinceRef.current = 0;
    if (state.scope === 'session' && !state.selected.length) {
      set('busyMsg', '请先选择会话，或将范围改为「全部会话」。');
      return;
    }
    const r = await jpost('run', {
      direction: dir,
      scope: state.scope,
      sessionIds: state.scope === 'session' ? state.selected : [],
      includeWorkspace: state.includeWorkspace,
      reason: 'web',
    });
    if (!r || r.ok === false) { set('busyMsg', (r && r.error) || '无法开始同步。'); return; }
    set('running', true);
    set('entries', [{ n: 0, t: Date.now(), level: 'step', text: `开始：${dir === 'push' ? '推送' : '取回'}（${state.scope === 'all' ? '全部会话' : '所选会话'}）` }]);
  }, [state.scope, state.selected, state.includeWorkspace, set]);

  const saveConfig = useCallback(async () => {
    set('cfgMsg', '');
    const r = await jpost('config', {
      remote: state.cfgForm.remote,
      branch: state.cfgForm.branch,
      proxy: state.cfgForm.proxy,
      autoRepo: state.cfgForm.autoRepo,
      repoName: state.cfgForm.repoName,
      workspaceBase: state.cfgForm.workspaceBase || '',
      showSidebarButton: state.showSidebar,
    });
    if (r && r.ok) { set('cfgMsg', '已保存到 ' + r.configPath); sidebarPref.set(state.showSidebar); refreshStatus(); }
    else set('cfgMsg', '保存失败：' + ((r && r.error) || '未知错误'));
  }, [state.cfgForm, state.showSidebar, refreshStatus, set]);

  const toggleSidebar = useCallback(async (next) => {
    set('showSidebar', next);
    sidebarPref.set(next);
    const r = await jpost('config', { showSidebarButton: next });
    if (!r || r.ok === false) {
      set('busyMsg', '侧栏按钮设置保存失败：' + ((r && r.error) || '未知错误'));
      sidebarPref.set(!next);
      set('showSidebar', !next);
    }
  }, [set]);

  const openPreview = useCallback(async (conflict) => {
    const owner = state.pending.find((p) => p.conflicts.some((c) => c.id === conflict.id));
    if (!owner) return;
    const r = await jpost('pending/preview', { pendingId: owner.id, conflictId: conflict.id });
    set('preview', { id: conflict.id, data: r });
  }, [state.pending, set]);

  const openRepair = useCallback(async (conflict) => {
    set('cfMsg', '');
    const r = await jget('session/repair?path=' + encodeURIComponent(conflict.path));
    if (!r || r.ok === false) {
      set('repair', { rel: conflict.path, title: conflict.title || conflict.path, preview: null, msg: '无法预览：' + ((r && r.error) || '未知错误') });
      return;
    }
    if (r.alreadyValid) {
      set('repair', { rel: conflict.path, title: conflict.title || conflict.path, preview: null, msg: '该会话日志本身合法，无需修复。' });
      return;
    }
    set('repair', { rel: conflict.path, title: conflict.title || conflict.path, preview: r, msg: '' });
  }, [set]);

  /** 一键把支持某个选项的所有冲突都设成它（会覆盖已选的；只影响支持该选项的冲突） */
  const applyBulk = useCallback((value) => {
    const next = { ...state.decisions };
    let n = 0;
    let untouched = 0;
    for (const p of state.pending) {
      for (const c of p.conflicts) {
        if (!optionsFor(c).some((o) => o.value === value)) {
          // 不支持这个选项的（例如删除类只能选「删除/保留」）保持原样，
          // 但如果它已经有选择，必须说出来 —— 否则用户会奇怪总数为什么对不上。
          if (next[c.id]) untouched += 1;
          continue;
        }
        next[c.id] = value;
        n += 1;
      }
    }
    set('decisions', next);
    const label = BULK_LABEL[value] || value;
    set('cfMsg', untouched
      ? `已把 ${n} 项设为「${label}」；另有 ${untouched} 项不支持这个选项（例如删除类只能选「删除/保留」），它们的原有选择保持不变。请点击「应用所选」提交。`
      : `已把 ${n} 项设为「${label}」，请点击「应用所选 ${n} 项」提交。`);
  }, [state.decisions, state.pending, set]);

  const applyRepair = useCallback(async () => {
    if (!state.repair?.preview) return;
    set('repair', { ...state.repair, busy: true, msg: '' });
    const r = await jpost('session/repair', { path: state.repair.rel, confirm: true });
    if (!r || r.ok === false) {
      set('repair', { ...state.repair, busy: false, msg: '修复失败：' + ((r && r.error) || '未知错误') });
      return;
    }
    set('repair', {
      ...state.repair,
      busy: false,
      preview: null,
      msg: `已修复：保留 ${r.keptRows} 行，丢弃 ${r.droppedRows} 行。原件备份在 ${r.backup}`,
    });
    refreshStatus();
    refreshUnits();
  }, [state.repair, refreshStatus, refreshUnits, set]);

  /**
   * 提交裁决。
   *
   * 行为取舍（保持原样）：按待裁决记录**逐个** POST，没有批量端点；中途失败时
   * 前面的记录已经生效、后面的没有提交。所以失败提示必须如实报出「已应用 N 项」，
   * 否则用户会误以为整体失败而重复提交。
   */
  const applyDecisions = useCallback(async () => {
    set('cfMsg', '');
    const chosen = state.pending.flatMap((p) => p.conflicts.filter((c) => state.decisions[c.id]));
    if (!chosen.length) {
      set('cfMsg', '请先选择处理方式，或使用下方「全部设为…」批量选择。');
      return;
    }
    let applied = 0;
    let remaining = 0;
    for (const p of state.pending) {
      const ds = p.conflicts.filter((c) => state.decisions[c.id]).map((c) => ({ id: c.id, choice: state.decisions[c.id] }));
      if (!ds.length) continue;
      const r = await jpost('pending/resolve', { pendingId: p.id, decisions: ds });
      if (!r || r.ok === false) {
        set('cfMsg', (applied
          ? `已应用 ${applied} 项；后续提交失败：${(r && r.error) || '未知错误'}`
          : `裁决失败：${(r && r.error) || '未知错误'}`)
          + '（未提交的选择仍保留，可再次提交）');
        refreshStatus();
        refreshUnits();
        return;
      }
      applied += ds.length;
      remaining += Number(r.remaining) || 0;
    }
    set('decisions', {});
    set('preview', null);
    set('cfMsg', remaining
      ? `已应用 ${applied} 项，剩余 ${remaining} 项待裁决。`
      : `已应用 ${applied} 项，全部处理完毕。`);
    refreshStatus();
    refreshUnits();
  }, [state.pending, state.decisions, refreshStatus, refreshUnits, set]);

  const discardPending = useCallback(async () => {
    for (const p of state.pending) await jpost('pending/discard', { pendingId: p.id });
    set('decisions', {});
    set('preview', null);
    set('cfMsg', '已放弃本次待裁决记录（本机文件未改动）。');
    refreshStatus();
    refreshUnits();
  }, [state.pending, refreshStatus, refreshUnits, set]);

  /* ================= 轮询 / 初始化 ================= */

  // 打开时拉一次全量；空闲只走轻量心跳（运行中由 progress 轮询驱动）
  useEffect(() => {
    refreshStatus();
    refreshUnits();
    const id = setInterval(() => { if (!state.running) refreshLight(); }, 5000);
    return () => clearInterval(id);
  }, [refreshStatus, refreshLight, refreshUnits, state.running]);

  // 每次同步结束、以及初次挂载后，重算逐单元状态
  useEffect(() => {
    if (!state.running) { refreshUnits(); refreshStatus(); }
  }, [state.running, refreshUnits, refreshStatus]);

  // 运行中增量拉过程日志
  useEffect(() => {
    if (!state.running) return undefined;
    pullProgress();
    const id = setInterval(pullProgress, 500);
    return () => clearInterval(id);
  }, [state.running, pullProgress]);

  // 连接设置表单：拿到 status 之后填一次草稿
  useEffect(() => {
    if (state.cfgForm || !state.status) return;
    set('cfgForm', {
      remote: state.status.remote || '',
      branch: state.status.branch || 'main',
      proxy: state.status.proxy || '',
      autoRepo: state.status.autoRepo !== false,
      repoName: state.status.repoName || 'dsh-sync',
      workspaceBase: state.status.workspaceBase || '',
    });
  }, [state.status, state.cfgForm, set]);

  return {
    refreshStatus,
    refreshUnits,
    saveIgnore,
    toggleIgnoreSession,
    toggleIgnoreWorkspace,
    forceUnit,
    changeWorkspacePath,
    openWsIgnore,
    createWsIgnore,
    saveWsIgnore,
    alignNow,
    startRun,
    saveConfig,
    toggleSidebar,
    openPreview,
    openRepair,
    applyBulk,
    applyRepair,
    applyDecisions,
    discardPending,
  };
}

exports.usePanelActions = usePanelActions;
      },
      "./interfaces/client/components/Checkbox.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
/**
 * 复选框（对齐宿主 primitives/Checkbox：<label> 包住控件，标签文本即定位锚点）。
 */

function Checkbox({ checked, onChange, disabled, children }) {
      return h('label', { className: 'dcs-check' },
        h('input', { type: 'checkbox', checked: Boolean(checked), disabled: Boolean(disabled), onChange: (ev) => onChange(ev.target.checked) }),
        h('span', null, children));
    }

exports.Checkbox = Checkbox;
      },
      "./interfaces/client/components/ConfigForm.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { Checkbox } = __req("./interfaces/client/components/Checkbox.js");
/**
 * 连接设置表单（仓库地址 / 分支 / 自动建仓仓库名 / Git 代理 / 工作区统一目录 / autoRepo）。
 *
 * 受控组件：草稿存在面板状态里（cfgForm），这里只回写。
 * 只暴露界面能看到、且宿主 /api/config 接受的字段 —— 客户端从不发送
 * repoOwner / commitMessage / workspaceBranchPrefix / workspaceExtraIgnore。
 */

function ConfigForm({ cfgForm, cfgMsg, setCfgForm, onSave }) {
  return h('div', { style: { marginTop: 12 } },
    h('div', { className: 'dcs-sec' },
      h('div', { className: 'dcs-lab' }, '仓库地址'),
      h('input', { className: 'dcs-in', value: cfgForm.remote, placeholder: 'https://github.com/你的账号/dsh-sync', onChange: (ev) => setCfgForm({ ...cfgForm, remote: ev.target.value }) })),
    h('div', { className: 'dcs-grid', style: { marginTop: 8 } },
      h('div', { className: 'dcs-sec' },
        h('div', { className: 'dcs-lab' }, '分支'),
        h('input', { className: 'dcs-in', value: cfgForm.branch, onChange: (ev) => setCfgForm({ ...cfgForm, branch: ev.target.value }) })),
      h('div', { className: 'dcs-sec' },
        h('div', { className: 'dcs-lab' }, '自动建仓的仓库名'),
        h('input', { className: 'dcs-in', value: cfgForm.repoName, onChange: (ev) => setCfgForm({ ...cfgForm, repoName: ev.target.value }) }))),
    h('div', { className: 'dcs-sec', style: { marginTop: 8 } },
      h('div', { className: 'dcs-lab' }, 'Git 代理（可选）'),
      h('input', { className: 'dcs-in', value: cfgForm.proxy, placeholder: 'http://127.0.0.1:7890', onChange: (ev) => setCfgForm({ ...cfgForm, proxy: ev.target.value }) })),
    h('div', { className: 'dcs-sec', style: { marginTop: 8 } },
      h('div', { className: 'dcs-lab' }, '工作区统一目录（可选）'),
      h('input', { className: 'dcs-in', value: cfgForm.workspaceBase || '', placeholder: '留空则按登记表路径；必要时按本机主目录改写', onChange: (ev) => setCfgForm({ ...cfgForm, workspaceBase: ev.target.value }) })),
    h('div', { style: { marginTop: 10 } },
      h(Checkbox, { checked: cfgForm.autoRepo, onChange: (v) => setCfgForm({ ...cfgForm, autoRepo: v }) }, '远端为空时允许 gh 自动创建或复用私有仓库')),
    h('div', { className: 'dcs-row', style: { marginTop: 12 } },
      h('button', { className: 'dcs-btn dcs-btn-primary', type: 'button', onClick: onSave }, '保存连接设置')),
    cfgMsg ? h('div', { className: cfgMsg.startsWith('已保存') ? 'dcs-ok' : 'dcs-err', style: { marginTop: 8 } }, cfgMsg) : null);
}

exports.ConfigForm = ConfigForm;
      },
      "./interfaces/client/components/StatusCard.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { ConfigForm } = __req("./interfaces/client/components/ConfigForm.js");
/**
 * 状态卡：远端 / 分支 / 本地仓库 / 数据量 / 环境 / 与远端 / 单元统计，
 * 以及「连接设置 / 刷新状态 / 重新对齐」三个操作。
 * 连接设置是就地展开的 ConfigForm（草稿态由面板持有，这里只做受控渲染）。
 */

/**
 * 「与远端」那一行。
 *
 * 这里原来无条件写「本机只会落后、不会分叉」——那是设计的不变量，不是观察结果。
 * 一旦不变量被破坏（例如远端一个空合并提交 + 本机一个孤立快照），这句话就是错的，
 * 用户还会照它去点「重新对齐」，然后必然失败。所以按实际情况说。
 */
function relationText(repo) {
  const ahead = (repo && repo.ahead) || 0;
  const behind = (repo && repo.behind) || 0;
  if (ahead > 0 && behind > 0) {
    return `领先 ${ahead} / 落后 ${behind}；⚠ 两边已分叉（各有独有提交），`
      + '「重新对齐」无法处理，请用「开始取回」合并';
  }
  if (ahead > 0) return `领先 ${ahead} / 落后 ${behind}；本机已包含远端全部内容`;
  return `领先 ${ahead} / 落后 ${behind}；本机只会落后、不会分叉，落后项包含本机此前交付的提交`;
}

function StatusCard({
  status, repo, workspaces, diffCount, decisionCount,
  showCfg, onToggleCfg, onRefresh, onAlign, running,
  cfgForm, cfgMsg, setCfgForm, onSaveConfig,
}) {
  return h('div', { className: 'dcs-card' },
    h('dl', { className: 'dcs-kv' },
      h('dt', null, '远端'), h('dd', { title: (status && status.remote) || '' }, (status && status.remote) || '（未配置，首次推送时自动创建私有仓库）'),
      h('dt', null, '分支'), h('dd', null, (status && status.branch) || 'main'),
      h('dt', null, '本机'), h('dd', null, repo && repo.exists
        ? `${repo.head || '（无提交）'}${repo.remoteHead ? ` · 领先 ${repo.ahead} / 落后 ${repo.behind}` : ''} · 未提交 ${repo.dirty} 项`
        : '本机仓库尚未初始化'),
      h('dt', null, '数据'), h('dd', null, `本机会话 ${(status && status.localSessionCount) || 0} · 远端会话 ${(status && status.remoteSessionCount) || 0} · 工作区 ${workspaces.length}`),
      h('dt', null, '环境'), h('dd', null, `${status && status.gitMissing ? '找不到 git' : 'git 正常'} · ${status && status.ghAvailable ? 'gh 已登录' : 'gh 不可用（跳过自动建仓与私有性校验）'}`),
      h('dt', null, '与远端'), h('dd', null, relationText(repo)),
      h('dt', null, '单元'), h('dd', null, diffCount ? `${diffCount} 个条目与远端不同，其中 ${decisionCount} 个待裁决` : '所有条目均与远端一致')),
    h('div', { className: 'dcs-row', style: { marginTop: 10 } },
      h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', onClick: onToggleCfg }, showCfg ? '收起' : '连接设置'),
      h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', onClick: onRefresh }, '刷新状态'),
      h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', disabled: running, title: '仅执行快进，不产生合并提交', onClick: onAlign }, '重新对齐（快进）')),
    showCfg && cfgForm ? h(ConfigForm, { cfgForm, cfgMsg, setCfgForm, onSave: onSaveConfig }) : null);
}

exports.StatusCard = StatusCard;
      },
      "./interfaces/client/components/Segmented.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
/**
 * 分段控件（对齐宿主 primitives/SegmentedControl 的令牌与尺寸）。
 */

function Segmented({ value, onChange, options, disabled }) {
      const found = options.findIndex((o) => o.value === value);
      const index = Math.max(0, found);
      return h('div', {
        className: 'dcs-seg',
        role: 'tablist',
        style: { '--dcs-n': options.length, '--dcs-i': index },
      },
      // 没选中任何一项时（例如冲突刚出现、还没裁决）不画指示块，
      // 否则看起来像默认已经选了第一项。
      found >= 0 ? h('div', { className: 'dcs-seg-ind', 'aria-hidden': true }) : null,
      options.map((o) => h('button', {
        key: o.value,
        type: 'button',
        role: 'tab',
        'aria-selected': value === o.value ? 'true' : 'false',
        'data-on': value === o.value ? '1' : '0',
        disabled: Boolean(disabled),
        onClick: () => onChange(o.value),
      }, o.label)));
    }

exports.Segmented = Segmented;
      },
      "./interfaces/client/format.js": (exports, module, __req) => {
/**
 * 纯格式化工具（不依赖 react，可直接单测）。
 */

/** 时间戳 → `YYYY-MM-DD HH:mm`；空值给空串 */
function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 字节数 → 人类可读；0 给 `0 B` */
function fmtSize(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return (i ? v.toFixed(1) : String(Math.round(v))) + ' ' + u[i];
}

exports.fmtTime = fmtTime;
exports.fmtSize = fmtSize;
      },
      "./interfaces/client/components/SessionList.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { fmtTime, fmtSize } = __req("./interfaces/client/format.js");
const { Checkbox } = __req("./interfaces/client/components/Checkbox.js");
const { Segmented } = __req("./interfaces/client/components/Segmented.js");
/**
 * 会话搜索 + 单选列表（范围选「单个会话」时才渲染）。
 * 每行显示标题、工作区 / 时间 / 体积，以及相对远端的状态胶囊。
 *
 * 子代理会话（AI 派生的子对话）**默认不显示**：本机 17 个，标题是任务提示词，
 * 混在主会话里会把真正的选择项淹没。开关打开后照常可选、可搜索。
 * 判定由宿主端下发（`isSubagent`），这里不比较 `origin` 枚举。
 */

function SessionList({
  sessions, query, setQuery, selected, setSelected, wsName,
  showSubagents, setShowSubagents, subagentCount,
  archiveFilter, setArchiveFilter, archiveOptions, archivedCount,
}) {
  return h('div', { className: 'dcs-sec', style: { marginTop: 4 } },
    h('input', {
      className: 'dcs-in',
      placeholder: '搜索标题 / 目录 / ID',
      value: query,
      onChange: (ev) => setQuery(ev.target.value),
    }),
    // 归档三选一：选项与文案都来自宿主端登记表（与 DSH 侧边栏逐项对应）
    h('div', { style: { marginTop: 6 } }, h(Segmented, {
      value: archiveFilter,
      onChange: setArchiveFilter,
      options: archiveOptions,
    })),
    archivedCount
      ? h('div', { className: 'dcs-note', style: { marginTop: 2 } }, `本机已归档 ${archivedCount} 个会话`)
      : null,
    subagentCount
      ? h('div', { style: { marginTop: 6 } }, h(Checkbox, {
        checked: showSubagents,
        onChange: setShowSubagents,
        children: `含 ${subagentCount} 个子代理会话`,
      }))
      : null,
    h('div', { className: 'dcs-list' },
      sessions.length === 0
        ? h('div', { className: 'dcs-item', 'data-static': '1' }, h('span', { className: 'dcs-note' }, '无匹配会话'))
        : sessions.map((s) => {
          const on = selected.includes(s.id);
          return h('label', { key: s.id, className: 'dcs-item', 'data-on': on ? '1' : '0' },
            h('input', { type: 'radio', name: 'dcs-session', checked: on, onChange: () => setSelected([s.id]) }),
            h('div', { className: 'dcs-txt' },
              h('div', { className: 'dcs-t1' }, s.title || '(无标题会话)'),
              h('div', { className: 'dcs-t2' },
                `${wsName(s.workspaceId)} · ${fmtTime(s.mtime)} · ${fmtSize(s.size)}`
                + (s.isSubagent ? ' · 子代理会话' : '')
                + (s.archived ? ' · 已归档' : ''))),
            h('span', { className: 'dcs-pill is-' + s.state }, s.stateLabel || s.state));
        })));
}

exports.SessionList = SessionList;
      },
      "./interfaces/client/components/RunControls.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { Segmented } = __req("./interfaces/client/components/Segmented.js");
const { SessionList } = __req("./interfaces/client/components/SessionList.js");
const { workspaceName } = __req("./interfaces/client/state/panel-state.js");
/**
 * 操作 + 范围：推送 / 取回的选择，全部会话 / 单个会话的范围，以及会话搜索列表。
 */

function RunControls({
  direction, setDirection, running,
  scope, setScope, selected, setSelected,
  query, setQuery, sessions, workspaces,
  showSubagents, setShowSubagents, subagentCount,
  archiveFilter, setArchiveFilter, archiveOptions, archivedCount,
}) {
  const wsName = (id) => workspaceName(workspaces, id);
  return h('div', null,
    h('div', { className: 'dcs-sec' },
      h('div', { className: 'dcs-lab' }, '操作'),
      h(Segmented, {
        value: direction,
        disabled: running,
        onChange: setDirection,
        options: [
          { value: 'push', label: '推送（本机 → 远端）' },
          { value: 'pull', label: '取回（远端 → 本机）' },
        ],
      }),
      h('div', { className: 'dcs-note' },
        direction === 'push'
          ? '将本机改动提交并上传至 GitHub 私有仓库。'
          : '将远端内容取回本机；双方均已修改且无法自动合并的条目需人工裁决。')),

    h('div', { className: 'dcs-sec' },
      h('div', { className: 'dcs-lab' }, '范围'),
      h(Segmented, {
        value: scope,
        disabled: running,
        onChange: (v) => { setScope(v); if (v === 'all') setSelected([]); },
        options: [
          { value: 'all', label: '全部会话' },
          { value: 'session', label: '单个会话' },
        ],
      }),
      scope === 'session'
        ? h(SessionList, {
          sessions, query, setQuery, selected, setSelected, wsName,
          showSubagents, setShowSubagents, subagentCount,
          archiveFilter, setArchiveFilter, archiveOptions, archivedCount,
        })
        : null));
}

exports.RunControls = RunControls;
      },
      "./interfaces/client/components/UnitTable.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { Segmented } = __req("./interfaces/client/components/Segmented.js");
/**
 * 逐单元状态表：每个会话 / 文件相对远端的差异，行内可忽略、可强制覆盖。
 *
 * 空态区分三种情况，别把它们混成一句话：
 *   - unitsError：接口坏了（形状不对 / 请求失败）—— 必须显式报错；
 *   - unitsReason：宿主端给的状态码；unitsReasonLabel 是它的人话版本（不再在客户端映射）；
 *   - 其余：确实都一致。
 * （tests/client/render.test.mjs 对这里的源码有契约断言。）
 */

function UnitTable({
  units, allUnits, unitsReason, unitsReasonLabel, unitsError,
  unitFilter, setUnitFilter, running, onToggleIgnore, onForce,
}) {
  return h('div', { className: 'dcs-sec' },
    h('div', { className: 'dcs-row' },
      h('div', { className: 'dcs-lab' }, '条目状态'),
      h('div', { className: 'dcs-spread' }),
      h(Segmented, {
        value: unitFilter,
        onChange: setUnitFilter,
        options: [
          { value: 'todo', label: '未同步' },
          { value: 'all', label: '全部' },
        ],
      })),
    units.length === 0
      ? h('div', { className: unitsError ? 'dcs-err' : 'dcs-note' },
        unitsError
          ? unitsError
          : allUnits.length
            ? '所有条目均与远端一致。'
            // 文案由宿主端下发（REPO_STATES 的 label），客户端不再自己维护映射；
            // 缺字段时退回原文，绝不把状态吞掉。
            : unitsReasonLabel || unitsReason || '所有条目均与远端一致。')
      : h('div', { className: 'dcs-list', style: { maxHeight: 220 } },
        units.map((u) => h('div', { key: u.path, className: 'dcs-item', 'data-static': '1' },
          h('div', { className: 'dcs-txt' },
            h('div', { className: 'dcs-t1' }, u.title || u.path.split('/').pop()),
            h('div', { className: 'dcs-t2', title: u.path }, `${u.stateLabel} · ${u.path}`)),
          u.sessionId ? h('button', {
            className: 'dcs-btn dcs-btn-outline',
            type: 'button',
            disabled: running,
            title: u.muted ? '取消忽略，重新纳入同步' : '忽略：不同步，远端保持不变',
            onClick: () => onToggleIgnore(u.sessionId),
          }, u.muted ? '取消忽略' : '忽略') : null,
          h('button', {
            className: 'dcs-btn dcs-btn-outline',
            type: 'button',
            disabled: running || u.state === 'A1',
            title: '无条件以远端版本覆盖本机',
            onClick: () => onForce(u, 'pull'),
          }, '用远端覆盖'),
          h('button', {
            className: 'dcs-btn dcs-btn-outline',
            type: 'button',
            disabled: running || u.state === 'A1',
            title: '无条件以本机版本覆盖远端',
            onClick: () => onForce(u, 'push'),
          }, '用本机覆盖'),
          h('span', { className: 'dcs-pill' + (u.needsDecision ? ' is-differs' : '') }, u.stateLabel)))),
    h('div', { className: 'dcs-note' },
      '被忽略的会话不参与同步，其落后状态不影响其他条目交付。'
      + '「用远端覆盖 / 用本机覆盖」跳过合并判断，无条件采用所选一侧。'));
}

exports.UnitTable = UnitTable;
      },
      "./interfaces/client/components/WorkspaceList.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { Checkbox } = __req("./interfaces/client/components/Checkbox.js");
/**
 * 工作区列表：本机路径与来源说明、忽略规则入口、忽略开关、改本机路径。
 * 「改路径」是显式询问（window.prompt）+ 立即写本机覆盖，逻辑在面板动作层。
 */

/** 路径来源 → 界面说法 */
function pathSourceLabel(pathSource) {
  if (pathSource === 'override') return ' · 本机指定';
  if (pathSource === 'remapped') return ' · 按本机主目录改写';
  if (pathSource === 'base') return ' · 统一目录';
  return '';
}

function WorkspaceList({
  includeWorkspace, setIncludeWorkspace, targetWorkspaces, running, ignore,
  onOpenIgnore, onToggleIgnoreWorkspace, onChangePath,
}) {
  return h('div', { className: 'dcs-sec' },
    h(Checkbox, { checked: includeWorkspace, disabled: running, onChange: setIncludeWorkspace }, '同时同步工作区里的项目文件'),
    h('div', { className: 'dcs-note' },
      includeWorkspace
        ? `涉及 ${targetWorkspaces.length} 个工作区（node_modules、.git 等已排除）`
        : '仅同步会话与设置。'),
    includeWorkspace && targetWorkspaces.length ? h('div', { className: 'dcs-list', style: { maxHeight: 180 } },
      targetWorkspaces.map((w) => h('div', { key: w.id, className: 'dcs-item', 'data-static': '1' },
        h('div', { className: 'dcs-txt' },
          h('div', { className: 'dcs-t1' }, w.title || w.id),
          h('div', { className: 'dcs-t2', title: w.path || '' },
            (w.path || '(无路径)')
            + pathSourceLabel(w.pathSource)
            + (w.exists ? '' : ' · 本机不存在，取回时创建'))),
        h('button', {
          className: 'dcs-btn dcs-btn-outline',
          type: 'button',
          disabled: running,
          title: '编辑工作区根目录下的 .dsh-chat-sync-ignore（本机专属，不参与同步）',
          onClick: () => onOpenIgnore(w),
        }, '忽略规则'),
        h('button', {
          className: 'dcs-btn dcs-btn-outline',
          type: 'button',
          disabled: running,
          title: (ignore.workspaces || []).includes(w.id) ? '取消忽略此工作区' : '忽略此工作区（不参与同步）',
          onClick: () => onToggleIgnoreWorkspace(w.id),
        }, (ignore.workspaces || []).includes(w.id) ? '取消忽略' : '忽略'),
        h('button', {
          className: 'dcs-btn dcs-btn-outline',
          type: 'button',
          disabled: running,
          onClick: () => onChangePath(w),
        }, '更改路径')))) : null);
}

exports.WorkspaceList = WorkspaceList;
      },
      "./interfaces/client/components/WorkspaceIgnoreEditor.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
/**
 * 工作区忽略规则编辑器：直接编辑工作区根目录下的 .dsh-chat-sync-ignore。
 * 该文件是本机专属设置，不参与同步；规则同时作用于推送与取回。
 */

function WorkspaceIgnoreEditor({ wsIgnore, setWsIgnore, running, onSave, onCreate, onReload, onClose }) {
  return h('div', { className: 'dcs-card' },
    h('div', { className: 'dcs-row' },
      h('div', { className: 'dcs-lab' }, `「${wsIgnore.title}」的忽略规则`),
      h('div', { className: 'dcs-spread' }),
      h('button', { className: 'dcs-btn dcs-btn-ghost', type: 'button', onClick: onClose }, '关闭')),
    h('div', { className: 'dcs-note', style: { marginTop: 4 } },
      wsIgnore.exists ? `文件：${wsIgnore.path}（每行一条，gitignore 语法；本机专属，不参与同步）` : `文件不存在：${wsIgnore.path}`),
    wsIgnore.exists
      ? h('textarea', {
        className: 'dcs-in',
        style: { height: 150, padding: 8, marginTop: 8, fontFamily: 'ui-monospace,Menlo,Consolas,monospace', fontSize: 11.5, lineHeight: 1.6, resize: 'vertical' },
        value: wsIgnore.content,
        spellCheck: false,
        onChange: (ev) => setWsIgnore({ ...wsIgnore, content: ev.target.value }),
      })
      : h('div', { className: 'dcs-note', style: { marginTop: 8 } }, '点击「创建忽略文件」将在工作区根目录生成带说明的模板，之后可自行编辑。'),
    h('div', { className: 'dcs-row', style: { marginTop: 8 } },
      wsIgnore.exists
        ? h('button', { className: 'dcs-btn dcs-btn-primary', type: 'button', disabled: running, onClick: onSave }, '保存忽略规则')
        : h('button', { className: 'dcs-btn dcs-btn-primary', type: 'button', disabled: running, onClick: () => onCreate({ id: wsIgnore.workspaceId, title: wsIgnore.title }) }, '创建忽略文件'),
      h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', disabled: running, onClick: () => onReload({ id: wsIgnore.workspaceId, title: wsIgnore.title }) }, '重新读取')),
    wsIgnore.msg ? h('div', { className: wsIgnore.msg.startsWith('已') ? 'dcs-ok' : 'dcs-err', style: { marginTop: 6 } }, wsIgnore.msg) : null);
}

exports.WorkspaceIgnoreEditor = WorkspaceIgnoreEditor;
      },
      "./interfaces/client/components/LogView.js": (exports, module, __req) => {
const { h, useRef, useEffect } = __req("./interfaces/client/react.js");
/**
 * 过程日志：条目变化时自动滚到底部。
 */

function LogView({ entries }) {
      const ref = useRef(null);
      useEffect(() => {
        const el = ref.current;
        if (el) el.scrollTop = el.scrollHeight;
      }, [entries.length]);
      if (!entries.length) return h('div', { className: 'dcs-log' }, '暂无记录');
      return h('div', { className: 'dcs-log', ref },
        entries.map((en) => h('div', { key: en.n, className: 'l-' + en.level },
          h('span', { className: 't' }, new Date(en.t).toLocaleTimeString()),
          en.text)));
    }

exports.LogView = LogView;
      },
      "./domain/transfer-progress.js": (exports, module, __req) => {
/**
 * git `--progress` 输出 → 结构化传输进度（纯函数）。
 *
 * 为什么要有它：`logTransfer` 原来把所有 1%–99% 的进度行都丢掉，只留 100% 行，
 * 于是传输慢的几十分钟里过程日志一个字都不变 —— 用户只能盲等，分不清
 * 「在传」和「卡死」。这里把 git 的输出解析成可展示的结构，**不写日志**
 * （每 1% 一行会把日志淹掉），由 run 摘要把快照带给前端。
 *
 * git 的进度行形状（stderr，`\r` 刷新）：
 *   Receiving objects:  87% (126/144), 42.5 MiB | 50.0 KiB/s
 *   Resolving deltas:   35% (51/144)
 *   Unpacking objects:  60% (86/144)
 *   Writing objects:   100% (144/144), 42.5 MiB | 50.0 KiB/s, done.
 *   remote: Counting objects: 100% (144/144), done.
 */

/** 已知的进度阶段名（其余带百分比的段——如服务端自定义——仍按阶段名接收）。 */
const PHASES = new Set([
  'Enumerating objects',
  'Counting objects',
  'Compressing objects',
  'Receiving objects',
  'Resolving deltas',
  'Unpacking objects',
  'Writing objects',
]);

const UNIT = { B: 1, KiB: 1024, MiB: 1048576, GiB: 1073741824, KB: 1000, MB: 1000000, GB: 1000000000 };

/**
 * `42.5 MiB` / `50.0 KiB` → 字节数（只认解析得到的，认不出给 null）。
 * @param {string|null} text
 * @returns {number|null}
 */
function parseSize(text) {
  if (!text) return null;
  const m = /^\s*([\d.]+)\s*([KMG]i?B|B)\s*$/i.exec(String(text));
  if (!m) return null;
  const n = Number(m[1]);
  const unit = UNIT[m[2]] ?? UNIT[m[2].toLowerCase()] ?? null;
  if (!Number.isFinite(n) || unit === null) return null;
  return Math.round(n * unit);
}

/**
 * 解析一行 git 进度。不是进度行（或无法识别）返回 null。
 *
 * @param {string} line
 * @returns {{phase:string, percent:number, done:number, total:number,
 *            bytes:number|null, bytesText:string|null, speed:string|null, remote:boolean}|null}
 */
function parseTransferLine(line) {
  const text = String(line || '').trim();
  if (!text) return null;

  const remote = /^remote:\s*/i.test(text);
  const body = text.replace(/^remote:\s*/i, '');

  const m = /^([A-Za-z]+(?: [A-Za-z]+)*):\s*(\d+)%\s*\((\d+)\/(\d+)\)\s*(?:,\s*(.*))?$/.exec(body);
  if (!m) return null;
  const phase = m[1];
  if (!PHASES.has(phase)) return null;

  const percent = Number(m[2]);
  const done = Number(m[3]);
  const total = Number(m[4]);
  if (![percent, done, total].every(Number.isFinite)) return null;

  // 尾部：`42.5 MiB | 50.0 KiB/s` 或 `42.5 MiB | 50.0 KiB/s, done.` 或 `done.`
  const rest = (m[5] || '').replace(/,?\s*done\.?$/i, '').trim();
  const [sizeText = null, speedText = null] = rest ? rest.split('|').map((s) => s.trim()) : [];

  return {
    phase,
    percent,
    done,
    total,
    bytes: parseSize(sizeText),
    bytesText: sizeText,
    speed: speedText || null,
    remote,
  };
}

/**
 * 把「已过多少秒 + 百分比」换成一句人话的预计剩余。
 * 只在有百分比且 > 0 时给估计；否则返回 null（前端就不显示）。
 * @param {{percent?:number}|null} transfer
 * @param {number} elapsedMs
 * @returns {string|null}
 */
function estimateRemaining(transfer, elapsedMs) {
  const pct = transfer?.percent;
  if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) return null;
  const spent = Math.max(0, Number(elapsedMs) || 0);
  if (!spent) return null;
  const remaining = Math.round((spent * (100 - pct)) / pct / 1000);
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  if (remaining < 60) return `约 ${remaining} 秒`;
  return `约 ${Math.ceil(remaining / 60)} 分钟`;
}

exports.parseSize = parseSize;
exports.parseTransferLine = parseTransferLine;
exports.estimateRemaining = estimateRemaining;
      },
      "./interfaces/client/components/TransferBar.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { estimateRemaining } = __req("./domain/transfer-progress.js");
/**
 * 传输进度条：把 git `--progress` 的快照画出来。
 *
 * 过程日志刻意只留 100% 行（1% 一行会淹掉日志），所以慢传输时日志长时间不动。
 * 这里补上「在动」的证据：阶段、百分比、字节、速率、预计剩余；
 * 超过阈值没有任何进度更新时改为心跳文案 —— 避免用户把「在传」当「卡死」，
 * 也避免像上次那样盲等 20 分钟、反复重试反而让传输从头开始。
 */

/** 超过这么久没有任何新进度/日志，就认为进入「等待远端」状态。 */
const SILENT_MS = 10000;

function TransferBar({ transfer, running, lastAt, startedAt }) {
  if (!running) return null;
  const now = Date.now();
  const progressAt = transfer && typeof transfer.at === 'number' ? transfer.at : 0;
  const lastActivity = Math.max(progressAt, typeof lastAt === 'number' ? lastAt : 0);
  const silentMs = lastActivity ? now - lastActivity : 0;
  const started = typeof startedAt === 'number' && startedAt > 0 ? startedAt : 0;

  if (transfer) {
    const pct = Math.max(0, Math.min(100, Number(transfer.percent) || 0));
    const detail = [];
    if (transfer.total) detail.push(`${transfer.done ?? 0}/${transfer.total}`);
    if (transfer.bytesText) detail.push(transfer.bytesText);
    if (transfer.speed) detail.push(transfer.speed);
    const remaining = started ? estimateRemaining(transfer, now - started) : null;
    if (remaining) detail.push(`预计 ${remaining}`);
    return h('div', { className: 'dcs-transfer' },
      h('div', { className: 'dcs-transfer-row' },
        h('span', { className: 'dcs-transfer-phase' }, `${transfer.phase} ${pct}%`),
        h('span', { className: 'dcs-transfer-detail' }, detail.join(' · '))),
      h('div', { className: 'dcs-transfer-track' },
        h('div', { className: 'dcs-transfer-fill', style: { width: pct + '%' } })),
      silentMs > SILENT_MS
        ? h('div', { className: 'dcs-transfer-idle' }, `已 ${Math.round(silentMs / 1000)} 秒没有新进度…`)
        : null);
  }

  if (silentMs > SILENT_MS) {
    return h('div', { className: 'dcs-transfer dcs-transfer-wait' },
      `仍在等待远端响应（已 ${Math.round(silentMs / 1000)} 秒）…`);
  }
  return null;
}

exports.TransferBar = TransferBar;
      },
      "./interfaces/client/components/RunResultCard.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { outcomeLabel, errorLabel, tallyOutcomes } = __req("./domain/outcomes.js");
/**
 * 上次操作的结果卡（方向 / 范围 / 耗时、失败的工作区、写入与合并计数、新会话提醒）。
 */

function RunResultCard({ runSummary, res }) {
  if (!runSummary) return null;
  // 唯一统计处：与宿主端 summarize / operationOk 用的是同一个函数
  // 返回形状见 domain/outcomes.js 的 Tally
  /** @type {object} */
  const tally = tallyOutcomes((res && res.workspaces) || []);
  return h('div', { className: 'dcs-card' },
    h('div', { className: 'dcs-lab' },
      `上次操作：${runSummary.direction === 'push' ? '推送' : runSummary.direction === 'pull' ? '取回' : runSummary.direction} · ${runSummary.scope === 'all' ? '全部会话' : runSummary.scope === 'session' ? '单个会话' : runSummary.scope} · ${Math.round((runSummary.durationMs || 0) / 1000)}s`),
    h('div', { className: runSummary.error ? 'dcs-err' : 'dcs-ok', style: { marginTop: 4 } }, runSummary.error || '成功'),
    // 工作区结果走与宿主端同一张表（domain/outcomes.js）：
    // 以前这里直接显示 w.error，于是界面上会出现「项目A：no-path」这种英文代号。
    res && tally.error
      ? h('div', { style: { marginTop: 6 } },
        h('div', { className: 'dcs-lab' }, '失败的工作区'),
        tally.failed.map((w) => h('div', { key: w.id, className: 'dcs-err', style: { marginTop: 2 } },
          `${w.title || w.id}：${String(errorLabel(w.error)).split('\n')[0]}`)))
      : null,
    res && (tally.byOutcome.held || tally.byOutcome.ignored || tally.byOutcome.skipped)
      ? h('div', { className: 'dcs-note', style: { marginTop: 4 } },
        [
          tally.byOutcome.held ? `${tally.byOutcome.held} 个工作区有冲突待裁决` : '',
          tally.byOutcome.ignored ? `${tally.byOutcome.ignored} 个已忽略` : '',
          tally.byOutcome.skipped ? `${tally.byOutcome.skipped} 个已跳过（${outcomeLabel('skipped')}）` : '',
        ].filter(Boolean).join(' · '))
      : null,
    res && res.applied && res.applied.length
      ? h('div', { className: 'dcs-note', style: { marginTop: 4 } }, `写入 ${res.applied.length} 个文件；自动合并 ${(res.merged || []).length} 个`)
      : null,
    res && res.pushed && res.pushed.length
      ? h('div', { className: 'dcs-note', style: { marginTop: 4 } }, '已推送至远端。')
      : null,
    res && (res.applied || []).some((x) => x.added)
      ? h('div', { className: 'dcs-warn', style: { marginTop: 4 } }, '本次取回包含新会话，需刷新 DSH 后才会出现在侧栏（必要时重启）。')
      : null);
}

exports.RunResultCard = RunResultCard;
      },
      "./interfaces/client/components/ConflictCard.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { Segmented } = __req("./interfaces/client/components/Segmented.js");
const { reasonLabel, reasonCode, isDeleteReason, isRepairableReason, optionsFor } = __req("./interfaces/client/conflict-options.js");
const { fmtSize } = __req("./interfaces/client/format.js");
/**
 * 单个待裁决冲突卡：两侧内容对比、损坏日志的截断修复、裁决选项。
 */

function ConflictCard({ conflict, decisions, onDecide, onPreview, preview, repair, onRepair, onRepairApply }) {
      const choice = decisions[conflict.id];
      const p = preview && preview.id === conflict.id ? preview.data : null;
      const reason = reasonLabel(conflict.reason);
      const code = reasonCode(conflict.reason);
      // 日志损坏不能用「保留本机 / 采用远端」解决 —— 两个版本都可能打不开。
      // 唯一安全的修法是截断到最后一个合法前缀（不触碰 seq 编号，引用不会错位）。
      // 「可修复」这个判定也来自登记表，不在这里再写一份原因清单
      const broken = isRepairableReason(conflict.reason);
      const mine = repair && repair.rel === conflict.path ? repair : null;
      const fmtTime = (t) => (typeof t === 'number' ? new Date(t).toLocaleString() : '—');
      const options = optionsFor(conflict);
      return h('div', { className: 'dcs-cf' },
        h('div', { className: 'dcs-cf-h', title: conflict.path }, conflict.title || conflict.path),
        h('div', { className: 'dcs-t2' },
          `${conflict.repo === 'main' ? '主数据' : '工作区'}${code ? ` · ${code}` : ''} · ${reason} · ${conflict.path}`),
        isDeleteReason(conflict.reason) ? h('div', { className: 'dcs-note' }, '删除类裁决的两种选项分别为「删除」与「保持现状」，建议先查看两侧内容。') : null,
        broken ? h('div', { className: 'dcs-note' }, '日志已损坏（seq 不连续或重复），DSH 将拒绝加载整个会话。唯一安全的修复方式为截断至最后一个合法前缀：保留部分必然完好，代价为对话将在某处提前结束。') : null,
        broken ? h('div', { className: 'dcs-row', style: { marginTop: 8 } },
          h('button', { className: 'dcs-btn dcs-btn-primary', type: 'button', disabled: !!mine?.busy, onClick: () => onRepair(conflict) },
            mine?.preview ? '重新预览' : '预览修复')) : null,
        mine?.preview ? h('div', { className: 'dcs-note', style: { marginTop: 6 } },
          `共 ${mine.preview.totalRows} 行：保留 ${mine.preview.keepRows} 行，丢弃 ${mine.preview.dropRows} 行（第 ${mine.preview.firstProblem.line} 行 ${mine.preview.firstProblem.reason}：期望 seq ${mine.preview.firstProblem.expected}，实际 ${mine.preview.firstProblem.got}）`,
          h('br'),
          `丢弃的时间范围：${fmtTime(mine.preview.droppedFrom)} ~ ${fmtTime(mine.preview.droppedTo)}；类型：${(mine.preview.droppedTypes || []).join('、') || '(未知)'}`,
          h('br'),
          '执行前将原件备份至 <DSH_HOME>/.chat-sync/session-backup/，可随时手工恢复。') : null,
        mine?.preview ? h('div', { className: 'dcs-row', style: { marginTop: 6 } },
          h('button', { className: 'dcs-btn dcs-btn-danger', type: 'button', disabled: !!mine.busy, onClick: onRepairApply },
            mine.busy ? '正在截断…' : `确认截断（丢弃 ${mine.preview.dropRows} 行）`)) : null,
        mine?.msg ? h('div', { className: mine.msg.startsWith('已修复') || mine.msg.includes('本身合法') ? 'dcs-ok' : 'dcs-err', style: { marginTop: 6 } }, mine.msg) : null,
        h('div', { className: 'dcs-row', style: { marginTop: 8 } },
          h(Segmented, {
            value: choice || '',
            onChange: (v) => onDecide(conflict.id, v),
            options,
          }),
          h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', onClick: () => onPreview(conflict) },
            p ? '刷新对比' : '查看两侧内容'),
          choice ? h('span', { className: 'dcs-ok' }, '已选') : h('span', { className: 'dcs-note' }, '未选')),
        p && p.ok !== false && p.kind === 'session' ? h('div', { className: 'dcs-grid', style: { marginTop: 8 } },
          h('div', null,
            h('div', { className: 'dcs-lab' }, `本机（${p.local?.events ?? 0} 条事件）`),
            h('div', { className: 'dcs-pre' }, (p.local?.messages || []).slice(-4).map((m) => `${m.role === 'user' ? '你' : '助手'}：${m.text}`).join('\n\n') || p.local?.reason || '(空)')),
          h('div', null,
            h('div', { className: 'dcs-lab' }, `远端（${p.remote?.events ?? 0} 条事件）`),
            h('div', { className: 'dcs-pre' }, (p.remote?.messages || []).slice(-4).map((m) => `${m.role === 'user' ? '你' : '助手'}：${m.text}`).join('\n\n') || p.remote?.reason || '(空)'))) : null,
        p && p.ok !== false && p.kind === 'text' ? h('div', { className: 'dcs-grid', style: { marginTop: 8 } },
          h('div', null,
            h('div', { className: 'dcs-lab' }, '本机'),
            h('div', { className: 'dcs-pre' }, p.local ? (p.local.binary ? `(二进制 ${fmtSize(p.local.bytes)})` : p.local.text) : '（本机无此文件）')),
          h('div', null,
            h('div', { className: 'dcs-lab' }, '远端'),
            h('div', { className: 'dcs-pre' }, p.remote ? (p.remote.binary ? `(二进制 ${fmtSize(p.remote.bytes)})` : p.remote.text) : '（未留存远端版本）'))) : null,
        p && p.ok === false ? h('div', { className: 'dcs-err', style: { marginTop: 6 } }, String(p.error)) : null);
    }

exports.ConflictCard = ConflictCard;
      },
      "./interfaces/client/components/ConflictPanel.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { ConflictCard } = __req("./interfaces/client/components/ConflictCard.js");
/**
 * 冲突裁决区：逐项 ConflictCard + 「一键全部设为」+ 应用 / 放弃。
 *
 * 就地反馈（cfMsg）刻意留在这个区块里 —— 它必须出现在用户正在看的地方，
 * 而不是面板顶部的 busyMsg。
 */

function ConflictPanel({
  pending, decisions, setDecisions, preview, repair,
  running, cfMsg, conflictCount, chosenCount, bulkChoices,
  onPreview, onRepair, onRepairApply, onApplyBulk, onApply, onDiscard,
}) {
  if (!conflictCount) return null;
  return h('div', { className: 'dcs-card' },
    h('div', { className: 'dcs-row' },
      h('div', { className: 'dcs-lab' }, `待裁决冲突（${conflictCount} 项）`),
      h('div', { className: 'dcs-spread' }),
      h('span', { className: chosenCount ? 'dcs-pill is-differs' : 'dcs-pill' }, `已选 ${chosenCount} / ${conflictCount}`)),
    h('div', { className: 'dcs-note', style: { marginBottom: 10 } },
      '以下条目双方均已修改，自动合并会丢失内容，故暂停于此。本机文件未改动。可分批裁决。'),
    pending.flatMap((p) => p.conflicts.map((c) => h(ConflictCard, {
      key: c.id,
      conflict: c,
      decisions,
      onDecide: (id, v) => setDecisions((prev) => ({ ...prev, [id]: v })),
      onPreview,
      preview,
      repair,
      onRepair,
      onRepairApply,
    }))),
    // 一键全选单独一行：选项最多 5 个，挤在主动作旁边会把「应用」埋掉
    bulkChoices.length ? h('div', { className: 'dcs-row', style: { marginTop: 12 } },
      h('span', { className: 'dcs-note' }, '一键全部设为：'),
      bulkChoices.map((o) => h('button', {
        key: o.value,
        className: 'dcs-btn dcs-btn-outline',
        type: 'button',
        disabled: running,
        title: `把支持这一选项的 ${o.n} 项一次全设为「${o.label}」（会覆盖已选的）`,
        onClick: () => onApplyBulk(o.value),
      }, `${o.label}（${o.n}）`))) : null,
    h('div', { className: 'dcs-row', style: { marginTop: 8 } },
      h('button', {
        className: 'dcs-btn dcs-btn-primary',
        type: 'button',
        disabled: running || !chosenCount,
        onClick: onApply,
      }, chosenCount ? `应用所选 ${chosenCount} 项` : '应用所选项目'),
      h('button', { className: 'dcs-btn dcs-btn-danger', type: 'button', disabled: running, onClick: onDiscard }, '放弃本次裁决记录')),
    cfMsg ? h('div', { className: cfMsg.startsWith('已应用') || cfMsg.startsWith('已把') ? 'dcs-ok' : 'dcs-err', style: { marginTop: 8 } }, cfMsg) : null,
    h('div', { className: 'dcs-note', style: { marginTop: 8 } },
      '「两版均保留」：会话将远端版本导入为新会话（不覆盖本机原会话），其他文件另存为 <文件名>.remote-<时间>。'));
}

exports.ConflictPanel = ConflictPanel;
      },
      "./interfaces/client/components/ErrorBoundary.js": (exports, module, __req) => {
const { Component, h } = __req("./interfaces/client/react.js");
const { reportClientError } = __req("./interfaces/client/api.js");
/**
 * 渲染错误边界 —— 一个组件崩了，不许把整块面板拖下水。
 *
 * 事故背景：`RunResultCard` 里一个字段名写错（`tally.res.error`），渲染时抛
 * TypeError。插件没有错误边界，异常冒到宿主，React 卸载整棵子树 ——
 * 用户看到的是**设置页整块空白**，刷新几秒后重现，只有重启后端才恢复
 * （重启清掉了内存里的 `lastRun`，那个组件不再渲染）。查了很久才定位到一行笔误。
 *
 * 现在的策略：**按区块包边界**，而不是包住整页。
 *   - 崩一个区块 → 只有那一块显示失败提示，其余功能照常可用；
 *   - 降级提示必须带**区域名、组件名、异常信息**，否则用户报"空白"时还是无从查起；
 *   - 同时把异常上报到宿主日志（`/client-error`），下次直接看日志就有堆栈。
 *
 * 为什么不包整页：整页包住虽然也能避免白屏，但用户会以为"插件坏了"；
 * 分区包住时，他看到的是"上次结果这块显示失败"，其他按钮照样能点。
 */

class ErrorBoundary extends Component {
  /**
   * @param {{area: string, children?: any}} props `area` 是给人看的区域名
   */
  constructor(props) {
    super(props);
    this.state = { error: null, count: 0 };
  }

  /** React 静态方法：渲染期抛错时用它算出降级状态 */
  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    // 上报失败不能反过来把面板搞崩，所以吞掉自身的异常
    try {
      reportClientError({
        area: String(this.props.area || '未知区域'),
        message: String((error && error.message) || error),
        stack: String((error && error.stack) || ''),
        componentStack: String((info && info.componentStack) || ''),
      });
    } catch { /* 上报是尽力而为 */ }
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const area = String(this.props.area || '未知区域');
    return h('div', { className: 'dcs-card', 'data-error-area': area },
      h('div', { className: 'dcs-lab' }, `「${area}」显示失败`),
      h('div', { className: 'dcs-err', style: { marginTop: 4 } },
        String((error && error.message) || error)),
      h('div', { className: 'dcs-note', style: { marginTop: 4 } },
        '此区域已单独停用，其他功能不受影响。异常已记入宿主日志。'),
      h('button', {
        className: 'dcs-btn dcs-btn-outline',
        type: 'button',
        style: { marginTop: 6 },
        onClick: () => this.setState((s) => ({ error: null, count: s.count + 1 })),
      }, '重试此区域'));
  }
}

exports.ErrorBoundary = ErrorBoundary;
      },
      "./interfaces/client/components/Bounded.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { ErrorBoundary } = __req("./interfaces/client/components/ErrorBoundary.js");
/**
 * 分区包装 —— 让「出错边界 + 区域名」只写一处。
 *
 * 用法：`h(Bounded, { area: '条目状态' }, h(UnitTable, {...}))`
 * 为什么不让每个组件自己包：区域名属于**面板布局**的知识，不是组件的职责；
 * 放在装配处，一眼就能看出"这个面板分了哪些可独立失败的区域"。
 */

/**
 * @param {{area: string, children?: any}} props
 */
function Bounded({ area, children }) {
  return h(ErrorBoundary, { area }, children);
}

exports.Bounded = Bounded;
      },
      "./interfaces/client/components/SyncPanel.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { overlay } = __req("./interfaces/client/store.js");
const { CSS } = __req("./interfaces/client/styles.js");
const { usePanelState } = __req("./interfaces/client/state/panel.js");
const { usePanelActions } = __req("./interfaces/client/state/panel-actions.js");
const { selectFilteredSessions, selectTargetWorkspaces, selectFilteredUnits, selectCounts, selectBulkChoices, selectRunResult, selectProgressLabel, countSubagents, countArchived, selectArchiveOptions } = __req("./interfaces/client/state/panel-state.js");
const { StatusCard } = __req("./interfaces/client/components/StatusCard.js");
const { RunControls } = __req("./interfaces/client/components/RunControls.js");
const { UnitTable } = __req("./interfaces/client/components/UnitTable.js");
const { WorkspaceList } = __req("./interfaces/client/components/WorkspaceList.js");
const { WorkspaceIgnoreEditor } = __req("./interfaces/client/components/WorkspaceIgnoreEditor.js");
const { Checkbox } = __req("./interfaces/client/components/Checkbox.js");
const { LogView } = __req("./interfaces/client/components/LogView.js");
const { TransferBar } = __req("./interfaces/client/components/TransferBar.js");
const { RunResultCard } = __req("./interfaces/client/components/RunResultCard.js");
const { ConflictPanel } = __req("./interfaces/client/components/ConflictPanel.js");
const { Bounded } = __req("./interfaces/client/components/Bounded.js");
/**
 * 主面板：只做**组合**。
 *
 * 拆分前这里是 700 行（28 个 useState + 全部异步动作 + 全部渲染块）。
 * 现在它只负责：
 *   - 从 state/panel.js 取收敛后的状态；
 *   - 从 state/panel-actions.js 取动作；
 *   - 从 state/panel-state.js 的选择器取派生数据；
 *   - 把各区块交给 components/ 下的子组件渲染（顺序与拆分前一致）。
 * 两个入口（settings.section 的整页、shell.overlay 的浮层）共用这一个组件，
 * 差别只有 variant 决定的根类名与页头的「关闭」按钮。
 */

function SyncPanel({ variant, t }) {
  const panel = usePanelState();
  const state = panel.state;
  const set = panel.set;
  const actions = usePanelActions({ state, set });

  const filtered = selectFilteredSessions(state);
  const targetWorkspaces = selectTargetWorkspaces(state);
  const filteredUnits = selectFilteredUnits(state);
  const { decisionCount, diffCount, conflictCount, chosenCount } = selectCounts(state);
  const bulkChoices = selectBulkChoices(state);
  const res = selectRunResult(state);
  const repo = state.status && state.status.repo;

  return h('div', { className: variant === 'overlay' ? 'dcs-root dcs-overlay' : 'dcs-root' },
    h('style', null, CSS),

    // —— 页头 ——
    h('div', { className: 'dcs-head' },
      h('div', { className: 'dcs-h' }, t('title')),
      variant === 'overlay'
        ? h('button', { className: 'dcs-btn dcs-btn-ghost', type: 'button', onClick: () => overlay.set(false) }, '关闭')
        : null),

    // —— 状态卡（含就地展开的连接设置） ——
    h(Bounded, { area: '连接状态' }, h(StatusCard, {
      status: state.status,
      repo,
      workspaces: state.workspaces,
      diffCount,
      decisionCount,
      showCfg: state.showCfg,
      onToggleCfg: () => set('showCfg', (v) => !v),
      onRefresh: actions.refreshStatus,
      onAlign: actions.alignNow,
      running: state.running,
      cfgForm: state.cfgForm,
      cfgMsg: state.cfgMsg,
      setCfgForm: (v) => set('cfgForm', v),
      onSaveConfig: actions.saveConfig,
    })),

    // —— 操作 + 范围 ——
    h(Bounded, { area: '操作与范围' }, h(RunControls, {
      direction: state.direction,
      setDirection: (v) => set('direction', v),
      running: state.running,
      scope: state.scope,
      setScope: (v) => set('scope', v),
      selected: state.selected,
      setSelected: (v) => set('selected', v),
      query: state.query,
      setQuery: (v) => set('query', v),
      sessions: filtered,
      workspaces: state.workspaces,
      showSubagents: state.showSubagents,
      // 关掉开关时清掉已选的子代理：否则界面上看不到它，却会被同步出去
      setShowSubagents: (v) => {
        set('showSubagents', v);
        if (!v) {
          set('selected', (prev) => prev.filter((id) => {
            const hit = state.sessions.find((x) => x.id === id);
            return !hit?.isSubagent;
          }));
        }
      },
      subagentCount: countSubagents(state.sessions),
      archiveFilter: state.archiveFilter,
      setArchiveFilter: (v) => set('archiveFilter', v),
      archiveOptions: selectArchiveOptions(),
      archivedCount: countArchived(state.sessions),
    })),

    // —— 逐单元状态 ——
    h(Bounded, { area: '条目状态' }, h(UnitTable, {
      units: filteredUnits,
      allUnits: state.units,
      unitsReason: state.unitsReason,
      unitsReasonLabel: state.unitsReasonLabel,
      unitsError: state.unitsError,
      unitFilter: state.unitFilter,
      setUnitFilter: (v) => set('unitFilter', v),
      running: state.running,
      onToggleIgnore: actions.toggleIgnoreSession,
      onForce: actions.forceUnit,
    })),

    // —— 工作区 ——
    h(Bounded, { area: '工作区' }, h(WorkspaceList, {
      includeWorkspace: state.includeWorkspace,
      setIncludeWorkspace: (v) => set('includeWorkspace', v),
      targetWorkspaces,
      running: state.running,
      ignore: state.ignore,
      onOpenIgnore: actions.openWsIgnore,
      onToggleIgnoreWorkspace: actions.toggleIgnoreWorkspace,
      onChangePath: actions.changeWorkspacePath,
    })),

    // —— 工作区忽略规则编辑器 ——
    state.wsIgnore ? h(WorkspaceIgnoreEditor, {
      wsIgnore: state.wsIgnore,
      setWsIgnore: (v) => set('wsIgnore', v),
      running: state.running,
      onSave: actions.saveWsIgnore,
      onCreate: actions.createWsIgnore,
      onReload: actions.openWsIgnore,
      onClose: () => set('wsIgnore', null),
    }) : null,

    // —— 侧栏按钮开关 ——
    h('div', { className: 'dcs-sec' },
      h(Checkbox, { checked: state.showSidebar, disabled: state.running, onChange: actions.toggleSidebar }, '在侧栏左下角显示同步按钮'),
      h('div', { className: 'dcs-note' }, '关闭后仅保留「设置 → 会话同步」入口。')),

    // —— 开始 ——
    h('div', { className: 'dcs-row' },
      h('button', {
        className: 'dcs-btn dcs-btn-primary dcs-btn-md',
        type: 'button',
        disabled: state.running,
        onClick: () => actions.startRun(state.direction),
      }, state.running ? '同步中…' : (state.direction === 'push' ? '开始推送' : '开始取回')),
      state.running ? h('span', { className: 'dcs-spin' }) : null,
      state.runSummary && !state.running
        ? h('span', { className: state.runSummary.error ? 'dcs-err' : 'dcs-ok' }, state.runSummary.error ? ('未完成：' + state.runSummary.error) : '完成')
        : null),
    state.busyMsg ? h('div', { className: 'dcs-err' }, state.busyMsg) : null,

    // —— 过程 ——
    h(Bounded, { area: '过程日志' },
      h('div', { className: 'dcs-sec' },
        h('div', { className: 'dcs-lab' }, selectProgressLabel(state)),
        // 传输进度：日志只留 100% 行，慢传输时它是「还在动」的唯一证据
        h(TransferBar, {
          transfer: state.transfer,
          running: state.running,
          lastAt: state.runSummary && state.runSummary.last ? state.runSummary.last.t : 0,
          startedAt: state.runSummary ? state.runSummary.startedAt : 0,
        }),
        h(LogView, { entries: state.entries }))),

    // —— 上次结果 ——
    // 上次结果：这次事故就是这块崩的。分区隔离后，即使它再崩，
    // 上面所有区块照常可用，用户只看到「『上次结果』显示失败」。
    state.runSummary && !state.running
      ? h(Bounded, { area: '上次结果' }, h(RunResultCard, { runSummary: state.runSummary, res }))
      : null,

    // —— 冲突裁决 ——
    h(Bounded, { area: '冲突裁决' }, h(ConflictPanel, {
      pending: state.pending,
      decisions: state.decisions,
      setDecisions: (v) => set('decisions', v),
      preview: state.preview,
      repair: state.repair,
      running: state.running,
      cfMsg: state.cfMsg,
      conflictCount,
      chosenCount,
      bulkChoices,
      onPreview: actions.openPreview,
      onRepair: actions.openRepair,
      onRepairApply: actions.applyRepair,
      onApplyBulk: actions.applyBulk,
      onApply: actions.applyDecisions,
      onDiscard: actions.discardPending,
    })),

    state.status && !state.status.remote && !(repo && repo.remoteHead)
      ? h('div', { className: 'dcs-note' }, '尚未配置远端仓库。点击「开始推送」将通过 gh 自动创建或复用私有仓库。')
      : null);
}

exports.SyncPanel = SyncPanel;
      },
      "./interfaces/client/entry.js": (exports, module, __req) => {
const { h } = __req("./interfaces/client/react.js");
const { jget } = __req("./interfaces/client/api.js");
const { overlay, sidebarPref, useStore } = __req("./interfaces/client/store.js");
const { SidebarButton } = __req("./interfaces/client/components/SidebarButton.js");
const { SyncPanel } = __req("./interfaces/client/components/SyncPanel.js");
/**
 * 浏览器端入口（打包入口）。
 *
 * 导出 `client` —— 它就是宿主工厂的返回值 `{ name, inject, apply }`：
 * 打包产物（根目录 client.js，见 scripts/client-shell.mjs）长这样：
 *
 *   window.__ModuleLoader__.load({
 *     id: '@charara97/dsh-session-sync',
 *     factory: (require) => { ...模块表 + __req...; return __req('./entry.js').client; },
 *   });
 *
 * 所以 `id`（bundle 名，包名）与 `name`（模块名 dsh-chat-sync）是两个不同的字符串，
 * 顺序 / id / order / name 全部照旧 —— 界面契约一个字节都不能变。
 *
 * 三个槽位：
 *   sidebar.footer.action  侧栏左下角按钮（order 30，带 label）
 *   shell.overlay          浮层宿主（order 200）
 *   settings.section       设置页整页（order 410，带 label）
 */

/** locale 命名空间。注意：locale/*.json 是插件市场的静态词典，与此处无关 */
const NS = 'dsh-chat-sync';

const DICT = {
  zh: { title: '会话同步', openPanel: '打开会话同步面板', running: '同步中…' },
  en: { title: 'Chat Sync', openPanel: 'Open the chat sync panel', running: 'Syncing…' },
};

/** 浮层宿主：只有打开时才挂载面板（同一套 SyncPanel 的浮层形态） */
function OverlayHost(props) {
  const open = useStore(overlay);
  if (!open) return null;
  return h(SyncPanel, { variant: 'overlay', t: props.t });
}

/** 设置页：同一套 SyncPanel 的整页形态 */
function SettingsSection(props) {
  return h(SyncPanel, { variant: 'page', t: props.t });
}

const client = {
  name: 'dsh-chat-sync',
  inject: ['slots', 'locale'],
  apply(ctx) {
    let t = (k) => k;
    try {
      const off1 = ctx.locale.register(NS, 'zh', DICT.zh);
      const off2 = ctx.locale.register(NS, 'en', DICT.en);
      t = ctx.locale.bind(NS);
      ctx.effect(() => () => { try { off1(); } catch { /* ignore */ } try { off2(); } catch { /* ignore */ } });
    } catch { /* 词典注册失败就退回 key 本身 */ }

    // 先问一次宿主：侧栏按钮要不要显示（默认显示）
    jget('ping').then((s) => {
      if (s && typeof s.showSidebarButton === 'boolean') sidebarPref.set(s.showSidebarButton);
    }).catch(() => {});

    ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
      name: 'sidebar.footer.action',
      id: 'dsh-chat-sync-button',
      order: 30,
      label: () => t('title'),
    }, (props) => h(SidebarButton, { ...props, t })));

    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: 'dsh-chat-sync-overlay',
      order: 200,
    }, (props) => h(OverlayHost, { ...props, t })));

    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: 'dsh-chat-sync-section',
      order: 410,
      label: () => t('title'),
    }, (props) => h(SettingsSection, { ...props, t })));
  },
};

exports.client = client;
      },
    };

    // —— 内部 require：只解析本 bundle 内的相对路径 ——
    const __cache = Object.create(null);
    function __req(id) {
      const def = __modules[id];
      if (!def) {
        throw new Error('dsh-chat-sync: 无法解析模块 ' + JSON.stringify(id)
          + '（内部 require 只解析本 bundle 内的相对路径；裸模块名必须交给宿主 require）');
      }
      let hit = __cache[id];
      if (!hit) {
        hit = __cache[id] = { exports: {} };
        def(hit.exports, hit, __req);
      }
      return hit.exports;
    }

    return __req("./interfaces/client/entry.js").client;
  },
});
