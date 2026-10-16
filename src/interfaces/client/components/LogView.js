/**
 * 过程日志：条目变化时自动滚到底部。
 */
import { h, useRef, useEffect } from '../react.js';

export function LogView({ entries }) {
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
