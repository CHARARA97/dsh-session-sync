/**
 * 面板的全部副作用与异步动作（推送/取回/轮询/裁决/忽略/配置/修复）。
 *
 * 从 SyncPanel 的渲染体里整块搬出来，让 SyncPanel 只剩「组合」。
 * 这里不持有界面文案结构，只维护状态与请求 —— 状态放在 state/panel-state.js 的纯 reducer 里。
 *
 * 三个轮询节奏（与原 bundle 一致，改动前先看 tests/client 里对 status 请求次数的断言）：
 *   - 挂载时全量 refreshStatus + refreshUnits，之后空闲每 5s 一次轻量 ping；
 *   - running 变化时补一次 refreshUnits + refreshStatus；
 *   - 运行中每 500ms 增量拉 progress（sinceRef 游标）。
 */
import { useRef, useCallback, useEffect } from '../react.js';
import { jget, jpost } from '../api.js';
import { sidebarPref } from '../store.js';
import { optionsFor, BULK_LABEL } from '../conflict-options.js';

export function usePanelActions({ state, set }) {
  const sinceRef = useRef(0);
  const pendingSeenRef = useRef(-1);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await jget('status');
      set('status', s);
      if (s && Array.isArray(s.sessions)) set('sessions', s.sessions);
      if (s && Array.isArray(s.workspaces)) set('workspaces', s.workspaces);
      const pend = Array.isArray(s.pending) ? s.pending : [];
      set('pending', pend);
      pendingSeenRef.current = pend.reduce((a, x) => a + (x.conflicts ? x.conflicts.length : 0), 0);
      if (s && typeof s.showSidebarButton === 'boolean') { set('showSidebar', s.showSidebarButton); sidebarPref.set(s.showSidebarButton); }
      if (s && s.current && typeof s.current.running === 'boolean') set('running', s.current.running);
      if (s && s.lastRun && !s.lastRun.running) set('runSummary', s.lastRun);
      return s;
    } catch (err) {
      set('status', { ok: false, error: String((err && err.message) || err) });
      return null;
    }
  }, [set]);

  const refreshUnits = useCallback(async () => {
    try {
      const r = await jget('units');
      if (!r || r.ok === false) { set('unitsError', (r && r.error) || '读取条目状态失败'); return; }
      if (!Array.isArray(r.units)) {
        // 形状不对就说出来 —— 静默当成空表会显示成「暂无可比较数据」，
        // 让人以为没有差异，而实际是接口返回坏了。
        set('unitsError', `条目状态返回了意外的格式（units 是 ${typeof r.units}，不是数组）`);
        return;
      }
      set('unitsError', '');
      set('units', r.units);
      set('unitsTotal', typeof r.total === 'number' ? r.total : r.units.length);
      set('unitsReason', r.reason || '');
      set('unitsReasonLabel', r.reasonLabel || '');
      if (r.ignore) set('ignore', r.ignore);
    } catch (e) { set('unitsError', '读取条目状态失败：' + (e?.message || e)); }
  }, [set]);

  const saveIgnore = useCallback(async (patch) => {
    const r = await jpost('ignore', patch);
    if (r && r.ok) { set('ignore', r.ignore); refreshUnits(); }
    else set('busyMsg', '忽略设置保存失败：' + ((r && r.error) || '未知错误'));
    return r;
  }, [refreshUnits, set]);

  const toggleIgnoreSession = useCallback(async (id) => {
    const cur = Array.isArray(state.ignore.sessions) ? state.ignore.sessions : [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : cur.concat([id]);
    await saveIgnore({ sessions: next });
  }, [state.ignore, saveIgnore]);

  const toggleIgnoreWorkspace = useCallback(async (id) => {
    const cur = Array.isArray(state.ignore.workspaces) ? state.ignore.workspaces : [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : cur.concat([id]);
    await saveIgnore({ workspaces: next });
  }, [state.ignore, saveIgnore]);

  const forceUnit = useCallback(async (u, mode) => {
    set('busyMsg', '');
    const r = await jpost('force', { path: u.path, mode });
    if (r && r.ok) {
      set('busyMsg', mode === 'pull'
        ? `已以远端版本覆盖本机：${u.title || u.path}`
        : `已将本机版本交付至远端：${u.title || u.path}`);
    } else {
      set('busyMsg', '强制覆盖失败：' + ((r && r.error) || '未知错误'));
    }
    refreshStatus();
    refreshUnits();
  }, [refreshStatus, refreshUnits, set]);

  /** 「更改路径」：本机专属设置（写 storages/workspace-local-paths.json），不随仓库同步 */
  const changeWorkspacePath = useCallback((w) => {
    const next = window.prompt(`把工作区「${w.title || w.id}」在本机的目录改成：\n（留空表示恢复默认）`, w.path || '');
    if (next === null) return;
    jpost('workspace/path', { workspaceId: w.id, path: next }).then((r) => {
      set('busyMsg', r && r.ok ? '' : '更新路径失败：' + ((r && r.error) || '未知错误'));
      refreshStatus();
    });
  }, [refreshStatus, set]);

  const openWsIgnore = useCallback(async (ws) => {
    const r = await jget('workspace/ignore?workspaceId=' + encodeURIComponent(ws.id));
    if (!r || r.ok === false) { set('busyMsg', '读取忽略文件失败：' + ((r && r.error) || '未知错误')); return; }
    set('wsIgnore', { workspaceId: ws.id, title: r.title || ws.title, path: r.path, exists: r.exists, content: r.content || '', msg: '' });
  }, [set]);

  const createWsIgnore = useCallback(async (ws) => {
    const r = await jpost('workspace/ignore', { workspaceId: ws.id, create: true });
    if (!r || r.ok === false) { set('busyMsg', '创建忽略文件失败：' + ((r && r.error) || '未知错误')); return; }
    set('wsIgnore', { workspaceId: ws.id, title: ws.title || ws.id, path: r.path, exists: true, content: r.content || '', msg: '已创建，编辑并保存后生效。' });
  }, [set]);

  const saveWsIgnore = useCallback(async () => {
    if (!state.wsIgnore) return;
    const r = await jpost('workspace/ignore', { workspaceId: state.wsIgnore.workspaceId, content: state.wsIgnore.content });
    if (!r || r.ok === false) { set('wsIgnore', { ...state.wsIgnore, msg: '保存失败：' + ((r && r.error) || '未知错误') }); return; }
    set('wsIgnore', { ...state.wsIgnore, path: r.path, exists: true, msg: '已保存，下次同步该工作区时生效。' });
  }, [state.wsIgnore, set]);

  const alignNow = useCallback(async () => {
    set('busyMsg', '');
    const r = await jpost('align', {});
    if (r && r.ok) {
      set('busyMsg', r.outcome === 'upToDate'
        ? (r.ahead ? `本机已包含远端全部内容（领先 ${r.ahead} 个提交，均为本机此前交付的记录）。` : '本机与远端一致。')
        : '已快进至远端。');
    } else {
      set('busyMsg', '重新对齐失败：' + ((r && r.error) || '未知错误'));
    }
    refreshStatus();
    refreshUnits();
  }, [refreshStatus, refreshUnits, set]);

  /** 轻量心跳：只问「有没有在跑 / 上次结果 / 有几个待裁决」，不碰 git、不扫会话 */
  const refreshLight = useCallback(async () => {
    try {
      const s = await jget('ping');
      if (!s || s.ok === false) return;
      set('running', Boolean(s.running));
      if (s.lastRun && !s.lastRun.running) set('runSummary', s.lastRun);
      if (typeof s.showSidebarButton === 'boolean') { set('showSidebar', s.showSidebarButton); sidebarPref.set(s.showSidebarButton); }
      if (typeof s.pendingCount === 'number') {
        if (s.pendingCount !== pendingSeenRef.current) {
          pendingSeenRef.current = s.pendingCount;
          if (s.pendingCount > 0) refreshStatus();
        }
      }
    } catch { /* 下一轮再试 */ }
  }, [refreshStatus, set]);

  const pullProgress = useCallback(async () => {
    try {
      const r = await jget('progress?since=' + sinceRef.current);
      if (!r || r.ok === false) return;
      if (r.entries && r.entries.length) {
        sinceRef.current = r.next;
        set('entries', (prev) => prev.concat(r.entries));
      }
      if (typeof r.running === 'boolean') set('running', r.running);
      if (r.summary) {
        set('runSummary', r.summary);
        // 传输进度（git --progress 解析出来的快照）跟着 summary 一起走
        set('transfer', r.summary.transfer || null);
      }
    } catch { /* 轮询失败下一轮再试 */ }
  }, [set]);

  const startRun = useCallback(async (dir) => {
    set('busyMsg', '');
    set('runSummary', null);
    set('entries', []);
    set('transfer', null);
    sinceRef.current = 0;
    if (state.scope === 'session' && !state.selected.length) {
      set('busyMsg', '请先选择会话，或将范围改为「全部会话」。');
      return;
    }
    const r = await jpost('run', {
      direction: dir,
      scope: state.scope,
      sessionIds: state.scope === 'session' ? state.selected : [],
      includeWorkspace: state.includeWorkspace,
      reason: 'web',
    });
    if (!r || r.ok === false) { set('busyMsg', (r && r.error) || '无法开始同步。'); return; }
    set('running', true);
    set('entries', [{ n: 0, t: Date.now(), level: 'step', text: `开始：${dir === 'push' ? '推送' : '取回'}（${state.scope === 'all' ? '全部会话' : '所选会话'}）` }]);
  }, [state.scope, state.selected, state.includeWorkspace, set]);

  const saveConfig = useCallback(async () => {
    set('cfgMsg', '');
    const r = await jpost('config', {
      remote: state.cfgForm.remote,
      branch: state.cfgForm.branch,
      proxy: state.cfgForm.proxy,
      autoRepo: state.cfgForm.autoRepo,
      repoName: state.cfgForm.repoName,
      workspaceBase: state.cfgForm.workspaceBase || '',
      showSidebarButton: state.showSidebar,
    });
    if (r && r.ok) { set('cfgMsg', '已保存到 ' + r.configPath); sidebarPref.set(state.showSidebar); refreshStatus(); }
    else set('cfgMsg', '保存失败：' + ((r && r.error) || '未知错误'));
  }, [state.cfgForm, state.showSidebar, refreshStatus, set]);

  const toggleSidebar = useCallback(async (next) => {
    set('showSidebar', next);
    sidebarPref.set(next);
    const r = await jpost('config', { showSidebarButton: next });
    if (!r || r.ok === false) {
      set('busyMsg', '侧栏按钮设置保存失败：' + ((r && r.error) || '未知错误'));
      sidebarPref.set(!next);
      set('showSidebar', !next);
    }
  }, [set]);

  const openPreview = useCallback(async (conflict) => {
    const owner = state.pending.find((p) => p.conflicts.some((c) => c.id === conflict.id));
    if (!owner) return;
    const r = await jpost('pending/preview', { pendingId: owner.id, conflictId: conflict.id });
    set('preview', { id: conflict.id, data: r });
  }, [state.pending, set]);

  const openRepair = useCallback(async (conflict) => {
    set('cfMsg', '');
    const r = await jget('session/repair?path=' + encodeURIComponent(conflict.path));
    if (!r || r.ok === false) {
      set('repair', { rel: conflict.path, title: conflict.title || conflict.path, preview: null, msg: '无法预览：' + ((r && r.error) || '未知错误') });
      return;
    }
    if (r.alreadyValid) {
      set('repair', { rel: conflict.path, title: conflict.title || conflict.path, preview: null, msg: '该会话日志本身合法，无需修复。' });
      return;
    }
    set('repair', { rel: conflict.path, title: conflict.title || conflict.path, preview: r, msg: '' });
  }, [set]);

  /** 一键把支持某个选项的所有冲突都设成它（会覆盖已选的；只影响支持该选项的冲突） */
  const applyBulk = useCallback((value) => {
    const next = { ...state.decisions };
    let n = 0;
    let untouched = 0;
    for (const p of state.pending) {
      for (const c of p.conflicts) {
        if (!optionsFor(c).some((o) => o.value === value)) {
          // 不支持这个选项的（例如删除类只能选「删除/保留」）保持原样，
          // 但如果它已经有选择，必须说出来 —— 否则用户会奇怪总数为什么对不上。
          if (next[c.id]) untouched += 1;
          continue;
        }
        next[c.id] = value;
        n += 1;
      }
    }
    set('decisions', next);
    const label = BULK_LABEL[value] || value;
    set('cfMsg', untouched
      ? `已把 ${n} 项设为「${label}」；另有 ${untouched} 项不支持这个选项（例如删除类只能选「删除/保留」），它们的原有选择保持不变。请点击「应用所选」提交。`
      : `已把 ${n} 项设为「${label}」，请点击「应用所选 ${n} 项」提交。`);
  }, [state.decisions, state.pending, set]);

  const applyRepair = useCallback(async () => {
    if (!state.repair?.preview) return;
    set('repair', { ...state.repair, busy: true, msg: '' });
    const r = await jpost('session/repair', { path: state.repair.rel, confirm: true });
    if (!r || r.ok === false) {
      set('repair', { ...state.repair, busy: false, msg: '修复失败：' + ((r && r.error) || '未知错误') });
      return;
    }
    set('repair', {
      ...state.repair,
      busy: false,
      preview: null,
      msg: `已修复：保留 ${r.keptRows} 行，丢弃 ${r.droppedRows} 行。原件备份在 ${r.backup}`,
    });
    refreshStatus();
    refreshUnits();
  }, [state.repair, refreshStatus, refreshUnits, set]);

  /**
   * 提交裁决。
   *
   * 行为取舍（保持原样）：按待裁决记录**逐个** POST，没有批量端点；中途失败时
   * 前面的记录已经生效、后面的没有提交。所以失败提示必须如实报出「已应用 N 项」，
   * 否则用户会误以为整体失败而重复提交。
   */
  const applyDecisions = useCallback(async () => {
    set('cfMsg', '');
    const chosen = state.pending.flatMap((p) => p.conflicts.filter((c) => state.decisions[c.id]));
    if (!chosen.length) {
      set('cfMsg', '请先选择处理方式，或使用下方「全部设为…」批量选择。');
      return;
    }
    let applied = 0;
    let remaining = 0;
    for (const p of state.pending) {
      const ds = p.conflicts.filter((c) => state.decisions[c.id]).map((c) => ({ id: c.id, choice: state.decisions[c.id] }));
      if (!ds.length) continue;
      const r = await jpost('pending/resolve', { pendingId: p.id, decisions: ds });
      if (!r || r.ok === false) {
        set('cfMsg', (applied
          ? `已应用 ${applied} 项；后续提交失败：${(r && r.error) || '未知错误'}`
          : `裁决失败：${(r && r.error) || '未知错误'}`)
          + '（未提交的选择仍保留，可再次提交）');
        refreshStatus();
        refreshUnits();
        return;
      }
      applied += ds.length;
      remaining += Number(r.remaining) || 0;
    }
    set('decisions', {});
    set('preview', null);
    set('cfMsg', remaining
      ? `已应用 ${applied} 项，剩余 ${remaining} 项待裁决。`
      : `已应用 ${applied} 项，全部处理完毕。`);
    refreshStatus();
    refreshUnits();
  }, [state.pending, state.decisions, refreshStatus, refreshUnits, set]);

  const discardPending = useCallback(async () => {
    for (const p of state.pending) await jpost('pending/discard', { pendingId: p.id });
    set('decisions', {});
    set('preview', null);
    set('cfMsg', '已放弃本次待裁决记录（本机文件未改动）。');
    refreshStatus();
    refreshUnits();
  }, [state.pending, refreshStatus, refreshUnits, set]);

  /* ================= 轮询 / 初始化 ================= */

  // 打开时拉一次全量；空闲只走轻量心跳（运行中由 progress 轮询驱动）
  useEffect(() => {
    refreshStatus();
    refreshUnits();
    const id = setInterval(() => { if (!state.running) refreshLight(); }, 5000);
    return () => clearInterval(id);
  }, [refreshStatus, refreshLight, refreshUnits, state.running]);

  // 每次同步结束、以及初次挂载后，重算逐单元状态
  useEffect(() => {
    if (!state.running) { refreshUnits(); refreshStatus(); }
  }, [state.running, refreshUnits, refreshStatus]);

  // 运行中增量拉过程日志
  useEffect(() => {
    if (!state.running) return undefined;
    pullProgress();
    const id = setInterval(pullProgress, 500);
    return () => clearInterval(id);
  }, [state.running, pullProgress]);

  // 连接设置表单：拿到 status 之后填一次草稿
  useEffect(() => {
    if (state.cfgForm || !state.status) return;
    set('cfgForm', {
      remote: state.status.remote || '',
      branch: state.status.branch || 'main',
      proxy: state.status.proxy || '',
      autoRepo: state.status.autoRepo !== false,
      repoName: state.status.repoName || 'dsh-sync',
      workspaceBase: state.status.workspaceBase || '',
    });
  }, [state.status, state.cfgForm, set]);

  return {
    refreshStatus,
    refreshUnits,
    saveIgnore,
    toggleIgnoreSession,
    toggleIgnoreWorkspace,
    forceUnit,
    changeWorkspacePath,
    openWsIgnore,
    createWsIgnore,
    saveWsIgnore,
    alignNow,
    startRun,
    saveConfig,
    toggleSidebar,
    openPreview,
    openRepair,
    applyBulk,
    applyRepair,
    applyDecisions,
    discardPending,
  };
}
