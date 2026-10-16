/**
 * 会话搜索 + 单选列表（范围选「单个会话」时才渲染）。
 * 每行显示标题、工作区 / 时间 / 体积，以及相对远端的状态胶囊。
 */
import { h } from '../react.js';
import { STATE_LABEL } from '../conflict-options.js';
import { fmtTime, fmtSize } from '../format.js';

export function SessionList({ sessions, query, setQuery, selected, setSelected, wsName }) {
  return h('div', { className: 'dcs-sec', style: { marginTop: 4 } },
    h('input', {
      className: 'dcs-in',
      placeholder: '搜索标题 / 目录 / ID',
      value: query,
      onChange: (ev) => setQuery(ev.target.value),
    }),
    h('div', { className: 'dcs-list' },
      sessions.length === 0
        ? h('div', { className: 'dcs-item', 'data-static': '1' }, h('span', { className: 'dcs-note' }, '无匹配会话'))
        : sessions.map((s) => {
          const on = selected.includes(s.id);
          return h('label', { key: s.id, className: 'dcs-item', 'data-on': on ? '1' : '0' },
            h('input', { type: 'radio', name: 'dcs-session', checked: on, onChange: () => setSelected([s.id]) }),
            h('div', { className: 'dcs-txt' },
              h('div', { className: 'dcs-t1' }, s.title || '(无标题会话)'),
              h('div', { className: 'dcs-t2' }, `${wsName(s.workspaceId)} · ${fmtTime(s.mtime)} · ${fmtSize(s.size)}`)),
            h('span', { className: 'dcs-pill is-' + s.state }, STATE_LABEL[s.state] || s.state));
        })));
}
