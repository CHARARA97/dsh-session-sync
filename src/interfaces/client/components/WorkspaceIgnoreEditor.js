/**
 * 工作区忽略规则编辑器：直接编辑工作区根目录下的 .dsh-chat-sync-ignore。
 * 该文件是本机专属设置，不参与同步；规则同时作用于推送与取回。
 */
import { h } from '../react.js';

export function WorkspaceIgnoreEditor({ wsIgnore, setWsIgnore, running, onSave, onCreate, onReload, onClose }) {
  return h('div', { className: 'dcs-card' },
    h('div', { className: 'dcs-row' },
      h('div', { className: 'dcs-lab' }, `「${wsIgnore.title}」的忽略规则`),
      h('div', { className: 'dcs-spread' }),
      h('button', { className: 'dcs-btn dcs-btn-ghost', type: 'button', onClick: onClose }, '关闭')),
    h('div', { className: 'dcs-note', style: { marginTop: 4 } },
      wsIgnore.exists ? `文件：${wsIgnore.path}（每行一条，gitignore 语法；本机专属，不参与同步）` : `文件不存在：${wsIgnore.path}`),
    wsIgnore.exists
      ? h('textarea', {
        className: 'dcs-in',
        style: { height: 150, padding: 8, marginTop: 8, fontFamily: 'ui-monospace,Menlo,Consolas,monospace', fontSize: 11.5, lineHeight: 1.6, resize: 'vertical' },
        value: wsIgnore.content,
        spellCheck: false,
        onChange: (ev) => setWsIgnore({ ...wsIgnore, content: ev.target.value }),
      })
      : h('div', { className: 'dcs-note', style: { marginTop: 8 } }, '点击「创建忽略文件」将在工作区根目录生成带说明的模板，之后可自行编辑。'),
    h('div', { className: 'dcs-row', style: { marginTop: 8 } },
      wsIgnore.exists
        ? h('button', { className: 'dcs-btn dcs-btn-primary', type: 'button', disabled: running, onClick: onSave }, '保存忽略规则')
        : h('button', { className: 'dcs-btn dcs-btn-primary', type: 'button', disabled: running, onClick: () => onCreate({ id: wsIgnore.workspaceId, title: wsIgnore.title }) }, '创建忽略文件'),
      h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', disabled: running, onClick: () => onReload({ id: wsIgnore.workspaceId, title: wsIgnore.title }) }, '重新读取')),
    wsIgnore.msg ? h('div', { className: wsIgnore.msg.startsWith('已') ? 'dcs-ok' : 'dcs-err', style: { marginTop: 6 } }, wsIgnore.msg) : null);
}
