/**
 * 工作区列表：本机路径与来源说明、忽略规则入口、忽略开关、改本机路径。
 * 「改路径」是显式询问（window.prompt）+ 立即写本机覆盖，逻辑在面板动作层。
 */
import { h } from '../react.js';
import { Checkbox } from './Checkbox.js';

/** 路径来源 → 界面说法 */
function pathSourceLabel(pathSource) {
  if (pathSource === 'override') return ' · 本机指定';
  if (pathSource === 'remapped') return ' · 按本机主目录改写';
  if (pathSource === 'base') return ' · 统一目录';
  return '';
}

export function WorkspaceList({
  includeWorkspace, setIncludeWorkspace, targetWorkspaces, running, ignore,
  onOpenIgnore, onToggleIgnoreWorkspace, onChangePath,
}) {
  return h('div', { className: 'dcs-sec' },
    h(Checkbox, { checked: includeWorkspace, disabled: running, onChange: setIncludeWorkspace }, '同时同步工作区里的项目文件'),
    h('div', { className: 'dcs-note' },
      includeWorkspace
        ? `涉及 ${targetWorkspaces.length} 个工作区（node_modules、.git 等已排除）`
        : '仅同步会话与设置。'),
    includeWorkspace && targetWorkspaces.length ? h('div', { className: 'dcs-list', style: { maxHeight: 180 } },
      targetWorkspaces.map((w) => h('div', { key: w.id, className: 'dcs-item', 'data-static': '1' },
        h('div', { className: 'dcs-txt' },
          h('div', { className: 'dcs-t1' }, w.title || w.id),
          h('div', { className: 'dcs-t2', title: w.path || '' },
            (w.path || '(无路径)')
            + pathSourceLabel(w.pathSource)
            + (w.exists ? '' : ' · 本机不存在，取回时创建'))),
        h('button', {
          className: 'dcs-btn dcs-btn-outline',
          type: 'button',
          disabled: running,
          title: '编辑工作区根目录下的 .dsh-chat-sync-ignore（本机专属，不参与同步）',
          onClick: () => onOpenIgnore(w),
        }, '忽略规则'),
        h('button', {
          className: 'dcs-btn dcs-btn-outline',
          type: 'button',
          disabled: running,
          title: (ignore.workspaces || []).includes(w.id) ? '取消忽略此工作区' : '忽略此工作区（不参与同步）',
          onClick: () => onToggleIgnoreWorkspace(w.id),
        }, (ignore.workspaces || []).includes(w.id) ? '取消忽略' : '忽略'),
        h('button', {
          className: 'dcs-btn dcs-btn-outline',
          type: 'button',
          disabled: running,
          onClick: () => onChangePath(w),
        }, '更改路径')))) : null);
}
