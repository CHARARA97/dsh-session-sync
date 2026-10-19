/**
 * 分区包装 —— 让「出错边界 + 区域名」只写一处。
 *
 * 用法：`h(Bounded, { area: '条目状态' }, h(UnitTable, {...}))`
 * 为什么不让每个组件自己包：区域名属于**面板布局**的知识，不是组件的职责；
 * 放在装配处，一眼就能看出"这个面板分了哪些可独立失败的区域"。
 */
import { h } from '../react.js';
import { ErrorBoundary } from './ErrorBoundary.js';

/**
 * @param {{area: string, children?: any}} props
 */
export function Bounded({ area, children }) {
  return h(ErrorBoundary, { area }, children);
}
