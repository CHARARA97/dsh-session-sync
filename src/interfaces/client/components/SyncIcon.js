/**
 * 侧栏按钮 / 浮层标题用的同步图标。
 */
import { h } from '../react.js';

export function SyncIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 15, height: 15, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('path', { d: 'M4.5 2.5v11M2 5l2.5-2.5L7 5' }),
      h('path', { d: 'M11.5 13.5v-11M9 11l2.5 2.5L14 11' }));
    }
