/**
 * 分段控件（对齐宿主 primitives/SegmentedControl 的令牌与尺寸）。
 */
import { h } from '../react.js';

export function Segmented({ value, onChange, options, disabled }) {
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
