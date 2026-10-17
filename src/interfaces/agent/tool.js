/**
 * agent 工具 `chat_sync`。
 *
 * 与界面**走同一套 app 用例**，没有第二套逻辑 —— 唯一的差别是输出是给人读的文本。
 * scope 的默认值也来自同一个 normalizeRunArgs（修掉了旧版 HTTP 默认 'session'、
 * 工具默认 'all' 的分裂）。
 */
import path from 'node:path';
import { summarize } from '../../app/summarize.js';
import { normalizeRunArgs } from '../run-args.js';
import { MESSAGES } from '../../shared/messages.js';

const TOOL_NAME = 'chat_sync';

const TOOL_DESCRIPTION = [
  '在 GitHub 私有仓库与 DSH 会话 / 工作区文件之间手动同步。',
  'action=push 为推送（本机 → 远端），action=pull 为取回（远端 → 本机）。',
  'scope=all 处理全部会话，scope=session 仅处理 sessionIds 中的会话；',
  'includeWorkspace=true 时同时同步工作区项目文件。',
  '双方均已修改且无法自动合并的条目不会自动选边：操作暂停并返回待裁决冲突；',
  '用 action=conflicts 查看，用 action=resolve 逐项选择 local / remote / both（删除类为 delete / keep）。',
].join('');

const TOOL_PARAMETERS = {
  action: {
    type: 'string',
    enum: ['status', 'units', 'push', 'pull', 'conflicts', 'resolve', 'preview', 'ignore', 'align', 'force', 'repair'],
    description: 'status 查看状态；units 列出各条目相对远端的差异；push/pull 执行同步；'
      + 'conflicts 列出待裁决冲突；resolve 提交裁决；preview 查看某项冲突的两侧内容；'
      + 'ignore 在本机忽略或取消忽略；align 重新对齐（快进）；force 以指定一侧强制覆盖；'
      + 'repair 修复损坏的会话日志（截断到最后一个合法前缀，先备份、需二次确认）。',
  },
  scope: { type: 'string', enum: ['all', 'session'], description: 'push/pull 的范围，默认 all。' },
  sessionIds: { type: 'array', items: { type: 'string' }, description: 'scope=session 时处理的会话 ID。' },
  includeWorkspace: { type: 'boolean', description: '是否同时同步工作区项目文件。' },
  pendingId: { type: 'string', description: 'action=resolve / preview 的待裁决记录 ID。' },
  conflictId: { type: 'string', description: 'action=preview 的冲突项 ID。' },
  ignore: {
    type: 'object',
    description: 'action=ignore 的本机忽略设置：{ sessions?: string[], workspaces?: string[], workspaceFiles?: { [工作区ID]: string[] } }。省略的字段保持不变。',
  },
  path: { type: 'string', description: 'action=repair 时的会话日志路径（相对 <DSH_HOME>）。' },
  confirm: { type: 'boolean', description: 'action=repair：第一次调用只返回预览；确认要真的截断时带 confirm=true 再调一次。' },
  force: {
    type: 'object',
    description: 'action=force 时：{ path: string, mode: "pull" | "push" }。pull 以远端覆盖本机，push 以本机覆盖远端。',
  },
  decisions: {
    type: 'array',
    description: 'action=resolve 的裁决列表。choice=local（保留本机）/ remote（采用远端）/ both（两边都留）；'
      + '删除类冲突用 delete / keep，具体含义随原因而异。',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        choice: { type: 'string', enum: ['local', 'remote', 'both', 'delete', 'keep'] },
      },
    },
  },
};

/**
 * @param {{services:object, home:string}} deps
 * @returns {{name:string, description:string, parameters:object, output:object,
 *            execute:(args:object)=>Promise<string>}}
 */
export function createChatSyncTool({ services, home }) {
  async function execute(args = {}) {
    const action = args.action || 'status';

    if (action === 'status') {
      const s = await services.status();
      return [
        `本地仓库：${s.repo?.exists ? '已初始化' : '未初始化'}；HEAD ${s.repo?.head || '（无）'}；未提交 ${s.repo?.dirty ?? 0} 项`,
        `远端：${s.remote || '（未配置）'}（分支 ${s.branch}）`,
        s.repo?.remoteHead
          ? `相对远端：领先 ${s.repo.ahead} 个提交，落后 ${s.repo.behind} 个提交`
          : '尚未取到远端分支（请先执行一次推送）',
        `会话：本机 ${s.localSessionCount ?? 0}，远端 ${s.remoteSessionCount ?? 0}；工作区 ${s.workspaces?.length ?? 0}`,
        `待裁决冲突：${s.pending?.length ? s.pending.reduce((a, p) => a + p.conflicts.length, 0) + ' 项' : '无'}`,
        s.lastRun ? `上次操作：${s.lastRun.direction}${s.lastRun.running ? '（进行中）' : ''} ${s.lastRun.error || summarize(s.lastRun.result)}` : '尚未执行过同步',
      ].join('\n');
    }

    if (action === 'units') {
      const r = await services.unitStates();
      if (!r.ok) return r.reason === 'no-remote' ? '远端尚无基线，请先执行一次推送。' : '本机无提交。';
      if (!r.units.length) return '所有条目均与远端一致。';
      return r.units.slice(0, 80)
        .map((u) => `${u.stateLabel}\t${u.title || u.path}${u.sessionId ? '\t' + u.sessionId : ''}`)
        .join('\n') + (r.total > 80 ? `\n…共 ${r.total} 项` : '');
    }

    if (action === 'align') {
      const r = await services.alignToRemote();
      if (!r.ok) return `重新对齐失败：${r.error}`;
      if (r.outcome === 'upToDate') {
        return r.ahead
          ? `本机已包含远端全部内容（领先 ${r.ahead} 个提交，均为本机此前交付的记录）。`
          : '本机与远端一致。';
      }
      return '已快进至远端。';
    }

    if (action === 'ignore') {
      const patch = {};
      if (args.ignore && Array.isArray(args.ignore.sessions)) patch.sessions = args.ignore.sessions.map(String);
      if (args.ignore && Array.isArray(args.ignore.workspaces)) patch.workspaces = args.ignore.workspaces.map(String);
      if (args.ignore && args.ignore.workspaceFiles && typeof args.ignore.workspaceFiles === 'object') {
        const wf = {};
        for (const [k, v] of Object.entries(args.ignore.workspaceFiles)) wf[String(k)] = Array.isArray(v) ? v.map(String) : [];
        patch.workspaceFiles = wf;
      }
      if (!Object.keys(patch).length) return `当前本机忽略设置：${JSON.stringify(services.ignoreConfig())}`;
      const saved = services.writeIgnoreConfig(patch);
      return `已更新本机忽略设置：${JSON.stringify({ sessions: saved.sessions, workspaces: saved.workspaces, workspaceFiles: saved.workspaceFiles })}`;
    }

    if (action === 'repair') {
      if (!args.path) return '需要 path：会话日志相对 <DSH_HOME> 的路径。';
      const p = await services.previewSessionRepair(String(args.path));
      if (!p.ok) return `无法修复：${p.error}`;
      if (p.alreadyValid) return '这份会话日志本来就是合法的，不需要修复。';
      const fp = p.firstProblem || {};
      if (args.confirm !== true) {
        return [
          `预览（未改动）：共 ${p.totalRows} 行；可保留 ${p.keepRows} 行，将丢弃 ${p.dropRows} 行。`,
          `第一处问题：第 ${fp.line} 行 ${fp.reason}（期望 seq ${fp.expected}，实际 ${fp.got}）。`,
          `丢弃的内容类型：${(p.droppedTypes || []).join('、') || '(未知)'}。`,
          '截断是唯一安全的修法（不触碰 seq 编号，因此不会让事件引用错位），代价是对话会在某处提前结束。',
          '确认要执行时带 confirm=true 再调用一次。',
        ].join('\n');
      }
      const r = await services.repairSessionLog(String(args.path));
      return r.ok
        ? `已修复：保留 ${r.keptRows} 行，丢弃 ${r.droppedRows} 行；原件备份在 ${r.backup}`
        : `修复失败：${r.error}`;
    }

    if (action === 'force') {
      if (!args.force || !args.force.path || !args.force.mode) return '需要 force: { path, mode }。';
      const r = await services.forceUnit(String(args.force.path), String(args.force.mode));
      return r.ok
        ? `${args.force.mode === 'pull' ? '已用远端版本覆盖本机' : '已用本机版本覆盖远端'}：${args.force.path}`
        : `强制覆盖失败：${r.error}`;
    }

    if (action === 'conflicts') {
      const list = services.listPending();
      if (!list.length) return '当前无待裁决冲突。';
      return list.map((p) => [
        `待裁决记录 ${p.id}（${p.conflicts.length} 项）`,
        ...p.conflicts.map((c) => `  - [${c.id}] ${c.repo === 'main' ? '主数据' : c.repo} ${c.path}${c.title ? `（${c.title}）` : ''} 原因：${c.reason}`),
      ].join('\n')).join('\n');
    }

    if (action === 'preview') {
      if (!args.pendingId || !args.conflictId) return '需要 pendingId 与 conflictId。';
      const pending = services.listPending().find((p) => p.id === args.pendingId);
      const c = pending?.conflicts.find((x) => x.id === args.conflictId);
      if (!c) return MESSAGES.CONFLICT_NOT_FOUND;
      return [
        `冲突：${c.path}（${c.reason}）`,
        `本机版本：${c.repo === 'main' ? path.join(home, c.path) : c.path}`,
        `远端版本：${c.theirsCopy ? path.join(pending.dir, c.theirsCopy) : '（未留存）'}`,
        '用 action=resolve 选择 local（保留本机）/ remote（采用远端）/ both（两边都留）。',
      ].join('\n');
    }

    if (action === 'resolve') {
      if (!args.pendingId) return '需要 pendingId。';
      const decisions = Array.isArray(args.decisions) ? args.decisions : [];
      if (!decisions.length) return '需要 decisions：[{id, choice}]。';
      const r = await services.resolveConflicts({ pendingId: args.pendingId, decisions });
      return r.ok
        ? `裁决已应用（剩余 ${r.remaining ?? 0} 项待裁决）：${JSON.stringify(r.detail)}`
        : `裁决失败：${r.error}`;
    }

    // push / pull
    const runArgs = normalizeRunArgs(
      { direction: action === 'pull' ? 'pull' : 'push', scope: args.scope, sessionIds: args.sessionIds, includeWorkspace: args.includeWorkspace },
      'agent-tool',
    );
    const r = await services.execute(runArgs);
    const run = services.lastRun;
    const lines = (run?.progress.all() || []).map((e) => `${e.level === 'error' ? '✗' : e.level === 'warn' ? '!' : '·'} ${e.text}`);
    return `结果：${r.ok ? '成功' : '未完成'}\n${summarize(r.result)}\n\n过程（最后 60 行）：\n${lines.slice(-60).join('\n')}`;
  }

  return {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: TOOL_PARAMETERS,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    execute,
  };
}
