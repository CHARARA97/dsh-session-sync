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
import { useState, useMemo, useCallback } from '../react.js';
import { createInitialPanelState, panelReducer, panelSet } from './panel-state.js';
import { sidebarPref } from '../store.js';

export function usePanelState() {
  const [state, setState] = useState(() => createInitialPanelState({ showSidebar: sidebarPref.value }));
  const set = useCallback((key, value) => {
    setState((prev) => panelReducer(prev, panelSet(key, value)));
  }, []);
  return useMemo(() => ({ state, set }), [state, set]);
}
