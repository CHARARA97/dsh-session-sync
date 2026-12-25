/**
 * 主面板：只做**组合**。
 *
 * 拆分前这里是 700 行（28 个 useState + 全部异步动作 + 全部渲染块）。
 * 现在它只负责：
 *   - 从 state/panel.js 取收敛后的状态；
 *   - 从 state/panel-actions.js 取动作；
 *   - 从 state/panel-state.js 的选择器取派生数据；
 *   - 把各区块交给 components/ 下的子组件渲染（顺序与拆分前一致）。
 * 两个入口（settings.section 的整页、shell.overlay 的浮层）共用这一个组件，
 * 差别只有 variant 决定的根类名与页头的「关闭」按钮。
 */
import { h } from '../react.js';
import { overlay } from '../store.js';
import { CSS } from '../styles.js';
import { usePanelState } from '../state/panel.js';
import { usePanelActions } from '../state/panel-actions.js';
import {
  selectFilteredSessions,
  selectTargetWorkspaces,
  selectFilteredUnits,
  selectCounts,
  selectBulkChoices,
  selectRunResult,
  selectProgressLabel,
  countSubagents,
  countArchived,
  selectArchiveOptions,
} from '../state/panel-state.js';
import { StatusCard } from './StatusCard.js';
import { RunControls } from './RunControls.js';
import { UnitTable } from './UnitTable.js';
import { WorkspaceList } from './WorkspaceList.js';
import { WorkspaceIgnoreEditor } from './WorkspaceIgnoreEditor.js';
import { Checkbox } from './Checkbox.js';
import { LogView } from './LogView.js';
import { TransferBar } from './TransferBar.js';
import { RunResultCard } from './RunResultCard.js';
import { ConflictPanel } from './ConflictPanel.js';
import { Bounded } from './Bounded.js';

export function SyncPanel({ variant, t }) {
  const panel = usePanelState();
  const state = panel.state;
  const set = panel.set;
  const actions = usePanelActions({ state, set });

  const filtered = selectFilteredSessions(state);
  const targetWorkspaces = selectTargetWorkspaces(state);
  const filteredUnits = selectFilteredUnits(state);
  const { decisionCount, diffCount, conflictCount, chosenCount } = selectCounts(state);
  const bulkChoices = selectBulkChoices(state);
  const res = selectRunResult(state);
  const repo = state.status && state.status.repo;

  return h('div', { className: variant === 'overlay' ? 'dcs-root dcs-overlay' : 'dcs-root' },
    h('style', null, CSS),

    // —— 页头 ——
    h('div', { className: 'dcs-head' },
      h('div', { className: 'dcs-h' }, t('title')),
      variant === 'overlay'
        ? h('button', { className: 'dcs-btn dcs-btn-ghost', type: 'button', onClick: () => overlay.set(false) }, '关闭')
        : null),

    // —— 状态卡（含就地展开的连接设置） ——
    h(Bounded, { area: '连接状态' }, h(StatusCard, {
      status: state.status,
      repo,
      workspaces: state.workspaces,
      diffCount,
      decisionCount,
      showCfg: state.showCfg,
      onToggleCfg: () => set('showCfg', (v) => !v),
      onRefresh: actions.refreshStatus,
      onAlign: actions.alignNow,
      running: state.running,
      cfgForm: state.cfgForm,
      cfgMsg: state.cfgMsg,
      setCfgForm: (v) => set('cfgForm', v),
      onSaveConfig: actions.saveConfig,
    })),

    // —— 操作 + 范围 ——
    h(Bounded, { area: '操作与范围' }, h(RunControls, {
      direction: state.direction,
      setDirection: (v) => set('direction', v),
      running: state.running,
      scope: state.scope,
      setScope: (v) => set('scope', v),
      selected: state.selected,
      setSelected: (v) => set('selected', v),
      query: state.query,
      setQuery: (v) => set('query', v),
      sessions: filtered,
      workspaces: state.workspaces,
      showSubagents: state.showSubagents,
      // 关掉开关时清掉已选的子代理：否则界面上看不到它，却会被同步出去
      setShowSubagents: (v) => {
        set('showSubagents', v);
        if (!v) {
          set('selected', (prev) => prev.filter((id) => {
            const hit = state.sessions.find((x) => x.id === id);
            return !hit?.isSubagent;
          }));
        }
      },
      subagentCount: countSubagents(state.sessions),
      archiveFilter: state.archiveFilter,
      setArchiveFilter: (v) => set('archiveFilter', v),
      archiveOptions: selectArchiveOptions(),
      archivedCount: countArchived(state.sessions),
    })),

    // —— 逐单元状态 ——
    h(Bounded, { area: '条目状态' }, h(UnitTable, {
      units: filteredUnits,
      allUnits: state.units,
      unitsReason: state.unitsReason,
      unitsReasonLabel: state.unitsReasonLabel,
      unitsError: state.unitsError,
      unitFilter: state.unitFilter,
      setUnitFilter: (v) => set('unitFilter', v),
      running: state.running,
      onToggleIgnore: actions.toggleIgnoreSession,
      onForce: actions.forceUnit,
    })),

    // —— 工作区 ——
    h(Bounded, { area: '工作区' }, h(WorkspaceList, {
      includeWorkspace: state.includeWorkspace,
      setIncludeWorkspace: (v) => set('includeWorkspace', v),
      targetWorkspaces,
      running: state.running,
      ignore: state.ignore,
      onOpenIgnore: actions.openWsIgnore,
      onToggleIgnoreWorkspace: actions.toggleIgnoreWorkspace,
      onChangePath: actions.changeWorkspacePath,
    })),

    // —— 工作区忽略规则编辑器 ——
    state.wsIgnore ? h(WorkspaceIgnoreEditor, {
      wsIgnore: state.wsIgnore,
      setWsIgnore: (v) => set('wsIgnore', v),
      running: state.running,
      onSave: actions.saveWsIgnore,
      onCreate: actions.createWsIgnore,
      onReload: actions.openWsIgnore,
      onClose: () => set('wsIgnore', null),
    }) : null,

    // —— 侧栏按钮开关 ——
    h('div', { className: 'dcs-sec' },
      h(Checkbox, { checked: state.showSidebar, disabled: state.running, onChange: actions.toggleSidebar }, '在侧栏左下角显示同步按钮'),
      h('div', { className: 'dcs-note' }, '关闭后仅保留「设置 → 会话同步」入口。')),

    // —— 开始 ——
    h('div', { className: 'dcs-row' },
      h('button', {
        className: 'dcs-btn dcs-btn-primary dcs-btn-md',
        type: 'button',
        disabled: state.running,
        onClick: () => actions.startRun(state.direction),
      }, state.running ? '同步中…' : (state.direction === 'push' ? '开始推送' : '开始取回')),
      state.running ? h('span', { className: 'dcs-spin' }) : null,
      state.runSummary && !state.running
        ? h('span', { className: state.runSummary.error ? 'dcs-err' : 'dcs-ok' }, state.runSummary.error ? ('未完成：' + state.runSummary.error) : '完成')
        : null),
    state.busyMsg ? h('div', { className: 'dcs-err' }, state.busyMsg) : null,

    // —— 过程 ——
    h(Bounded, { area: '过程日志' },
      h('div', { className: 'dcs-sec' },
        h('div', { className: 'dcs-lab' }, selectProgressLabel(state)),
        // 传输进度：日志只留 100% 行，慢传输时它是「还在动」的唯一证据
        h(TransferBar, {
          transfer: state.transfer,
          running: state.running,
          lastAt: state.runSummary && state.runSummary.last ? state.runSummary.last.t : 0,
          startedAt: state.runSummary ? state.runSummary.startedAt : 0,
        }),
        h(LogView, { entries: state.entries }))),

    // —— 上次结果 ——
    // 上次结果：这次事故就是这块崩的。分区隔离后，即使它再崩，
    // 上面所有区块照常可用，用户只看到「『上次结果』显示失败」。
    state.runSummary && !state.running
      ? h(Bounded, { area: '上次结果' }, h(RunResultCard, { runSummary: state.runSummary, res }))
      : null,

    // —— 冲突裁决 ——
    h(Bounded, { area: '冲突裁决' }, h(ConflictPanel, {
      pending: state.pending,
      decisions: state.decisions,
      setDecisions: (v) => set('decisions', v),
      preview: state.preview,
      repair: state.repair,
      running: state.running,
      cfMsg: state.cfMsg,
      conflictCount,
      chosenCount,
      bulkChoices,
      onPreview: actions.openPreview,
      onRepair: actions.openRepair,
      onRepairApply: actions.applyRepair,
      onApplyBulk: actions.applyBulk,
      onApply: actions.applyDecisions,
      onDiscard: actions.discardPending,
    })),

    state.status && !state.status.remote && !(repo && repo.remoteHead)
      ? h('div', { className: 'dcs-note' }, '尚未配置远端仓库。点击「开始推送」将通过 gh 自动创建或复用私有仓库。')
      : null);
}
