/**
 * 跨槽位共享状态。
 *
 * 侧栏按钮（sidebar.footer.action）和浮层（shell.overlay）/设置页（settings.section）
 * 是三个独立注册的槽位，彼此拿不到对方的 props，所以「浮层开没开」「侧栏按钮要不要显示」
 * 只能放在模块级的小 store 里 —— 这也是全客户端唯一的共享状态。
 */
import { useState, useEffect } from './react.js';

export function makeStore(initial) {
  const s = {
    value: initial,
    listeners: new Set(),
    set(v) { s.value = v; for (const fn of s.listeners) { try { fn(v); } catch { /* ignore */ } } },
    subscribe(fn) { s.listeners.add(fn); return () => s.listeners.delete(fn); },
  };
  return s;
}

/** 浮层是否打开 */
export const overlay = makeStore(false);

/** 侧栏左下角是否显示同步按钮（由 chat-sync.json 的 showSidebarButton 同步过来） */
export const sidebarPref = makeStore(true);

export function useStore(store) {
  const [v, setV] = useState(store.value);
  useEffect(() => store.subscribe(setV), [store]);
  return v;
}
