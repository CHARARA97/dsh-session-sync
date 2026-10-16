/**
 * 连接设置表单（仓库地址 / 分支 / 自动建仓仓库名 / Git 代理 / 工作区统一目录 / autoRepo）。
 *
 * 受控组件：草稿存在面板状态里（cfgForm），这里只回写。
 * 只暴露界面能看到、且宿主 /api/config 接受的字段 —— 客户端从不发送
 * repoOwner / commitMessage / workspaceBranchPrefix / workspaceExtraIgnore。
 */
import { h } from '../react.js';
import { Checkbox } from './Checkbox.js';

export function ConfigForm({ cfgForm, cfgMsg, setCfgForm, onSave }) {
  return h('div', { style: { marginTop: 12 } },
    h('div', { className: 'dcs-sec' },
      h('div', { className: 'dcs-lab' }, '仓库地址'),
      h('input', { className: 'dcs-in', value: cfgForm.remote, placeholder: 'https://github.com/你的账号/dsh-sync', onChange: (ev) => setCfgForm({ ...cfgForm, remote: ev.target.value }) })),
    h('div', { className: 'dcs-grid', style: { marginTop: 8 } },
      h('div', { className: 'dcs-sec' },
        h('div', { className: 'dcs-lab' }, '分支'),
        h('input', { className: 'dcs-in', value: cfgForm.branch, onChange: (ev) => setCfgForm({ ...cfgForm, branch: ev.target.value }) })),
      h('div', { className: 'dcs-sec' },
        h('div', { className: 'dcs-lab' }, '自动建仓的仓库名'),
        h('input', { className: 'dcs-in', value: cfgForm.repoName, onChange: (ev) => setCfgForm({ ...cfgForm, repoName: ev.target.value }) }))),
    h('div', { className: 'dcs-sec', style: { marginTop: 8 } },
      h('div', { className: 'dcs-lab' }, 'Git 代理（可选）'),
      h('input', { className: 'dcs-in', value: cfgForm.proxy, placeholder: 'http://127.0.0.1:7890', onChange: (ev) => setCfgForm({ ...cfgForm, proxy: ev.target.value }) })),
    h('div', { className: 'dcs-sec', style: { marginTop: 8 } },
      h('div', { className: 'dcs-lab' }, '工作区统一目录（可选）'),
      h('input', { className: 'dcs-in', value: cfgForm.workspaceBase || '', placeholder: '留空则按登记表路径；必要时按本机主目录改写', onChange: (ev) => setCfgForm({ ...cfgForm, workspaceBase: ev.target.value }) })),
    h('div', { style: { marginTop: 10 } },
      h(Checkbox, { checked: cfgForm.autoRepo, onChange: (v) => setCfgForm({ ...cfgForm, autoRepo: v }) }, '远端为空时允许 gh 自动创建或复用私有仓库')),
    h('div', { className: 'dcs-row', style: { marginTop: 12 } },
      h('button', { className: 'dcs-btn dcs-btn-primary', type: 'button', onClick: onSave }, '保存连接设置')),
    cfgMsg ? h('div', { className: cfgMsg.startsWith('已保存') ? 'dcs-ok' : 'dcs-err', style: { marginTop: 8 } }, cfgMsg) : null);
}
