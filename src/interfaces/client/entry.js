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
import { h } from './react.js';
import { jget } from './api.js';
import { overlay, sidebarPref, useStore } from './store.js';
import { SidebarButton } from './components/SidebarButton.js';
import { SyncPanel } from './components/SyncPanel.js';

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

export const client = {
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
