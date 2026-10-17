/**
 * 操作 + 范围：推送 / 取回的选择，全部会话 / 单个会话的范围，以及会话搜索列表。
 */
import { h } from '../react.js';
import { Segmented } from './Segmented.js';
import { SessionList } from './SessionList.js';
import { workspaceName } from '../state/panel-state.js';

export function RunControls({
  direction, setDirection, running,
  scope, setScope, selected, setSelected,
  query, setQuery, sessions, workspaces,
  showSubagents, setShowSubagents, subagentCount,
  archiveFilter, setArchiveFilter, archiveOptions, archivedCount,
}) {
  const wsName = (id) => workspaceName(workspaces, id);
  return h('div', null,
    h('div', { className: 'dcs-sec' },
      h('div', { className: 'dcs-lab' }, '操作'),
      h(Segmented, {
        value: direction,
        disabled: running,
        onChange: setDirection,
        options: [
          { value: 'push', label: '推送（本机 → 远端）' },
          { value: 'pull', label: '取回（远端 → 本机）' },
        ],
      }),
      h('div', { className: 'dcs-note' },
        direction === 'push'
          ? '将本机改动提交并上传至 GitHub 私有仓库。'
          : '将远端内容取回本机；双方均已修改且无法自动合并的条目需人工裁决。')),

    h('div', { className: 'dcs-sec' },
      h('div', { className: 'dcs-lab' }, '范围'),
      h(Segmented, {
        value: scope,
        disabled: running,
        onChange: (v) => { setScope(v); if (v === 'all') setSelected([]); },
        options: [
          { value: 'all', label: '全部会话' },
          { value: 'session', label: '单个会话' },
        ],
      }),
      scope === 'session'
        ? h(SessionList, {
          sessions, query, setQuery, selected, setSelected, wsName,
          showSubagents, setShowSubagents, subagentCount,
          archiveFilter, setArchiveFilter, archiveOptions, archivedCount,
        })
        : null));
}
