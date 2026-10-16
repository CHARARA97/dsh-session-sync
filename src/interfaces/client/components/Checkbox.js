/**
 * 复选框（对齐宿主 primitives/Checkbox：<label> 包住控件，标签文本即定位锚点）。
 */
import { h } from '../react.js';

export function Checkbox({ checked, onChange, disabled, children }) {
      return h('label', { className: 'dcs-check' },
        h('input', { type: 'checkbox', checked: Boolean(checked), disabled: Boolean(disabled), onChange: (ev) => onChange(ev.target.checked) }),
        h('span', null, children));
    }
