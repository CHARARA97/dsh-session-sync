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
import { Component, h } from '../react.js';
import { reportClientError } from '../api.js';

export class ErrorBoundary extends Component {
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
