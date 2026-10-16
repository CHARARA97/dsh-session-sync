/**
 * 状态卡：远端 / 分支 / 本地仓库 / 数据量 / 环境 / 与远端 / 单元统计，
 * 以及「连接设置 / 刷新状态 / 重新对齐」三个操作。
 * 连接设置是就地展开的 ConfigForm（草稿态由面板持有，这里只做受控渲染）。
 */
import { h } from '../react.js';
import { ConfigForm } from './ConfigForm.js';

export function StatusCard({
  status, repo, workspaces, diffCount, decisionCount,
  showCfg, onToggleCfg, onRefresh, onAlign, running,
  cfgForm, cfgMsg, setCfgForm, onSaveConfig,
}) {
  return h('div', { className: 'dcs-card' },
    h('dl', { className: 'dcs-kv' },
      h('dt', null, '远端'), h('dd', { title: (status && status.remote) || '' }, (status && status.remote) || '（未配置，首次推送时自动创建私有仓库）'),
      h('dt', null, '分支'), h('dd', null, (status && status.branch) || 'main'),
      h('dt', null, '本地'), h('dd', null, repo && repo.exists
        ? `${repo.head || '（无提交）'}${repo.remoteHead ? ` · 领先 ${repo.ahead} / 落后 ${repo.behind}` : ''} · 未提交 ${repo.dirty} 项`
        : '本地仓库尚未初始化'),
      h('dt', null, '数据'), h('dd', null, `本机会话 ${(status && status.localSessionCount) || 0} · 远端会话 ${(status && status.remoteSessionCount) || 0} · 工作区 ${workspaces.length}`),
      h('dt', null, '环境'), h('dd', null, `${status && status.gitMissing ? '找不到 git' : 'git 正常'} · ${status && status.ghAvailable ? 'gh 已登录' : 'gh 不可用（跳过自动建仓与私有性校验）'}`),
      h('dt', null, '与远端'), h('dd', null, `领先 ${(repo && repo.ahead) || 0} / 落后 ${(repo && repo.behind) || 0}；本机只会落后、不会分叉，落后项包含本机此前交付的提交`),
      h('dt', null, '单元'), h('dd', null, diffCount ? `${diffCount} 个条目与远端不同，其中 ${decisionCount} 个待裁决` : '所有条目均与远端一致')),
    h('div', { className: 'dcs-row', style: { marginTop: 10 } },
      h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', onClick: onToggleCfg }, showCfg ? '收起' : '连接设置'),
      h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', onClick: onRefresh }, '刷新状态'),
      h('button', { className: 'dcs-btn dcs-btn-outline', type: 'button', disabled: running, title: '仅执行快进，不产生合并提交', onClick: onAlign }, '重新对齐（快进）')),
    showCfg && cfgForm ? h(ConfigForm, { cfgForm, cfgMsg, setCfgForm, onSave: onSaveConfig }) : null);
}
