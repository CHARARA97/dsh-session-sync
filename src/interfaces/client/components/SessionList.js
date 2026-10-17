/**
 * 会话搜索 + 单选列表（范围选「单个会话」时才渲染）。
 * 每行显示标题、工作区 / 时间 / 体积，以及相对远端的状态胶囊。
 *
 * 子代理会话（AI 派生的子对话）**默认不显示**：本机 17 个，标题是任务提示词，
 * 混在主会话里会把真正的选择项淹没。开关打开后照常可选、可搜索。
 * 判定由宿主端下发（`isSubagent`），这里不比较 `origin` 枚举。
 */
import { h } from '../react.js';
import { fmtTime, fmtSize } from '../format.js';
import { Checkbox } from './Checkbox.js';
import { Segmented } from './Segmented.js';

export function SessionList({
  sessions, query, setQuery, selected, setSelected, wsName,
  showSubagents, setShowSubagents, subagentCount,
  archiveFilter, setArchiveFilter, archiveOptions, archivedCount,
}) {
  return h('div', { className: 'dcs-sec', style: { marginTop: 4 } },
    h('input', {
      className: 'dcs-in',
      placeholder: '搜索标题 / 目录 / ID',
      value: query,
      onChange: (ev) => setQuery(ev.target.value),
    }),
    // 归档三选一：选项与文案都来自宿主端登记表（与 DSH 侧边栏逐项对应）
    h('div', { style: { marginTop: 6 } }, h(Segmented, {
      value: archiveFilter,
      onChange: setArchiveFilter,
      options: archiveOptions,
    })),
    archivedCount
      ? h('div', { className: 'dcs-note', style: { marginTop: 2 } }, `本机已归档 ${archivedCount} 个会话`)
      : null,
    subagentCount
      ? h('div', { style: { marginTop: 6 } }, h(Checkbox, {
        checked: showSubagents,
        onChange: setShowSubagents,
        children: `含 ${subagentCount} 个子代理会话`,
      }))
      : null,
    h('div', { className: 'dcs-list' },
      sessions.length === 0
        ? h('div', { className: 'dcs-item', 'data-static': '1' }, h('span', { className: 'dcs-note' }, '无匹配会话'))
        : sessions.map((s) => {
          const on = selected.includes(s.id);
          return h('label', { key: s.id, className: 'dcs-item', 'data-on': on ? '1' : '0' },
            h('input', { type: 'radio', name: 'dcs-session', checked: on, onChange: () => setSelected([s.id]) }),
            h('div', { className: 'dcs-txt' },
              h('div', { className: 'dcs-t1' }, s.title || '(无标题会话)'),
              h('div', { className: 'dcs-t2' },
                `${wsName(s.workspaceId)} · ${fmtTime(s.mtime)} · ${fmtSize(s.size)}`
                + (s.isSubagent ? ' · 子代理会话' : '')
                + (s.archived ? ' · 已归档' : ''))),
            h('span', { className: 'dcs-pill is-' + s.state }, s.stateLabel || s.state));
        })));
}
