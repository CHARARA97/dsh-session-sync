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
import React from 'react';

/** createElement 的短别名（原 bundle 里叫 e） */
export function h(type, props, ...children) {
  return React.createElement(type, props, ...children);
}

export function useState(...args) { return React.useState(...args); }
export function useRef(...args) { return React.useRef(...args); }
export function useMemo(...args) { return React.useMemo(...args); }
export function useCallback(...args) { return React.useCallback(...args); }
export function useEffect(...args) { return React.useEffect(...args); }

/**
 * Component 基类 —— 只给错误边界用。
 *
 * React 的错误边界必须是类组件（`getDerivedStateFromError` / `componentDidCatch`
 * 没有 hooks 等价物）。除这一点之外，整个客户端仍只用函数组件。
 */
export const Component = React.Component;
