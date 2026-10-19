/**
 * HTTP 路由表 —— 界面用的接口，前缀 `/chat-sync/api/`。
 *
 * 这一层只做三件事：解析请求、调用 app 用例、把结果按约定形状吐回去。
 * 没有业务判定（判定在 domain / app）。
 *
 * 修掉的旧毛病：`pending/preview` 曾经直接用登记表里的 `w.path` 定位本机文件，
 * 而其它入口都走 `resolveWorkspacePath`（本机覆盖 → workspaceBase → 记录路径 → 主目录重映射）。
 * 用户改过工作区路径后，冲突预览会读错文件。现在统一走 resolveWorkspacePath。
 */
import fs from 'node:fs';
import path from 'node:path';
import { json, readJsonBody, guard } from './respond.js';
import { sessionPreview, textPreview } from './preview.js';
import { normalizeRunArgs } from '../run-args.js';
import { isSessionLogRel } from '../../shared/dsh-layout.js';
import { MESSAGES } from '../../shared/messages.js';

/**
 * @param {{webServer:object, services:object, home:string, build:string,
 *          zstd:object, prefix?:string, log?:Function}} deps
 * @returns {Array<Function>} disposers
 */
export function registerHttpRoutes({ webServer, services, home, build, zstd, prefix = '/chat-sync/api/', log = () => {} }) {
  const disposers = [];
  const route = (p, handler) => disposers.push(webServer.register({ kind: 'exact', path: prefix + p, handler }));

  /* ================= 状态 ================= */

  route('status', (req, res) => guard(res, async () => {
    const s = await services.status();
    s.ok = true;
    s.build = build;
    json(res, 200, s);
  }));

  /**
   * 轻量心跳：只回答「有没有在跑 / 上次结果 / 有几个待裁决」。
   * 不碰 git、不扫会话 —— 侧栏按钮和面板的空闲轮询用它，避免每几秒起一堆 git 子进程。
   */
  route('ping', (req, res) => guard(res, async () => {
    const cfg = services.loadConfig();
    json(res, 200, {
      ok: true,
      running: services.busy,
      lastRun: services.lastRun ? services.lastRun.summary() : null,
      current: services.currentRun && services.currentRun.running ? services.currentRun.summary() : null,
      pendingCount: services.listPending().reduce((a, p) => a + p.conflicts.length, 0),
      remote: cfg.remote || '',
      showSidebarButton: cfg.showSidebarButton !== false,
      build,
    });
  }));

  /**
   * 客户端异常上报。前端抛异常时宿主日志里原本一行都没有，
   * 用户只能看到"面板空白"，只能靠猜时间线定位。
   * 现在错误边界会把区域名、消息、组件栈送到这里，写进宿主日志。
   */
  route('client-error', (req, res) => guard(res, async () => {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    const body = await readJsonBody(req);
    const area = String(body?.area || '未知区域');
    const message = String(body?.message || '').split('\n')[0].slice(0, 300);
    log('error', `[客户端渲染错误] 区域「${area}」：${message}`);
    const stack = String(body?.stack || '').split('\n').slice(0, 6).join('\n    ');
    if (stack) log('error', `  堆栈：\n    ${stack}`);
    const componentStack = String(body?.componentStack || '').split('\n').slice(0, 6).join('\n    ');
    if (componentStack) log('error', `  组件栈：\n    ${componentStack}`);
    json(res, 200, { ok: true });
  }));

  /* ================= 配置 ================= */

  route('config', (req, res) => guard(res, async () => {
    if (req.method === 'GET') {
      const c = services.loadConfig();
      json(res, 200, {
        ok: true,
        config: {
          remote: c.remote || '',
          branch: c.branch,
          proxy: c.proxy || '',
          autoRepo: c.autoRepo !== false,
          repoName: c.repoName,
          repoOwner: c.repoOwner || '',
          commitMessage: c.commitMessage,
          workspaceBranchPrefix: c.workspaceBranchPrefix,
          workspaceBase: c.workspaceBase || '',
          showSidebarButton: c.showSidebarButton !== false,
          workspaceExtraIgnore: c.workspaceExtraIgnore || [],
        },
        configPath: services.configPath(),
      });
      return;
    }
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);

    const body = await readJsonBody(req);
    const patch = {};
    if (body.remote !== undefined) {
      const v = String(body.remote || '').trim();
      if (v && !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)[\w.-]+\/[\w.-]+\/?$/.test(v)) {
        throw new Error('请填写 GitHub 仓库地址（HTTPS 或 SSH），且不要包含访问令牌。');
      }
      patch.remote = v.replace(/\.git$/, '');
    }
    if (body.branch !== undefined) {
      const v = String(body.branch || '').trim();
      if (!v) throw new Error('分支名不可为空。');
      const check = await services.git(['check-ref-format', '--branch', v], { timeoutMs: 20000 });
      if (!services.ok(check)) throw new Error('分支名不合法，例如 main。');
      patch.branch = v;
    }
    if (body.proxy !== undefined) patch.proxy = String(body.proxy || '').trim();
    if (body.autoRepo !== undefined) patch.autoRepo = body.autoRepo !== false;
    if (body.repoName !== undefined) {
      const v = String(body.repoName || '').trim();
      if (!/^[\w.-]+$/.test(v)) throw new Error('仓库名仅可包含字母、数字、点、下划线、连字符。');
      patch.repoName = v;
    }
    if (body.repoOwner !== undefined) patch.repoOwner = String(body.repoOwner || '').trim();
    if (body.commitMessage !== undefined) patch.commitMessage = String(body.commitMessage || 'dsh-chat-sync').trim() || 'dsh-chat-sync';
    if (body.showSidebarButton !== undefined) {
      if (typeof body.showSidebarButton !== 'boolean') throw new Error('侧栏按钮开关须为布尔值。');
      patch.showSidebarButton = body.showSidebarButton;
    }
    if (body.workspaceBase !== undefined) {
      const v = String(body.workspaceBase || '').trim();
      if (v && !path.isAbsolute(v)) throw new Error('工作区统一目录须为绝对路径，或留空。');
      patch.workspaceBase = v;
    }
    const saved = services.writeConfig(patch);
    json(res, 200, { ok: true, config: saved, configPath: services.configPath() });
  }));

  /* ================= 列表 ================= */

  route('sessions', (req, res) => guard(res, async () => {
    const s = await services.status();
    json(res, 200, { ok: true, sessions: s.sessions || [], workspaces: s.workspaces || [], repo: s.repo });
  }));

  /* ================= 工作区本机路径（「换位置」是本机专属设置） ================= */

  route('workspace/path', (req, res) => guard(res, async () => {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);
    const body = await readJsonBody(req);
    const id = String(body.workspaceId || '').trim();
    if (!id) throw new Error(MESSAGES.MISSING_WORKSPACE_ID);
    const raw = String(body.path || '').trim();
    if (raw) {
      if (!path.isAbsolute(raw)) throw new Error('请填写绝对路径。');
      const abs = path.resolve(raw);
      fs.mkdirSync(abs, { recursive: true });
      services.setWorkspacePathOverride(id, abs);
      json(res, 200, { ok: true, workspaceId: id, path: abs });
    } else {
      services.setWorkspacePathOverride(id, null);
      const ws = services.workspaceRecords().find((w) => w.id === id);
      json(res, 200, {
        ok: true,
        workspaceId: id,
        path: ws ? services.resolveWorkspacePath(ws, services.loadConfig()).path : null,
        cleared: true,
      });
    }
  }));

  /* ================= 本机同步偏好：忽略清单 ================= */

  route('ignore', (req, res) => guard(res, async () => {
    if (req.method === 'GET') {
      json(res, 200, { ok: true, ignore: services.ignoreConfig(), path: services.ignoreConfigPath() });
      return;
    }
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);

    const body = await readJsonBody(req);
    const patch = {};
    const listOf = (v, what) => {
      if (!Array.isArray(v)) throw new Error(`${what} 须为数组。`);
      return v.map(String);
    };
    if (body.sessions !== undefined) patch.sessions = listOf(body.sessions, '忽略的会话');
    if (body.workspaces !== undefined) patch.workspaces = listOf(body.workspaces, '忽略的工作区');
    if (body.workspaceFiles !== undefined) {
      if (!body.workspaceFiles || typeof body.workspaceFiles !== 'object') throw new Error('workspaceFiles 须为对象。');
      const out = {};
      for (const [k, v] of Object.entries(body.workspaceFiles)) out[String(k)] = listOf(v, '工作区忽略规则');
      patch.workspaceFiles = out;
    }
    if (body.clearDecisions === true) patch.decisions = {};
    json(res, 200, { ok: true, ignore: services.writeIgnoreConfig(patch), path: services.ignoreConfigPath() });
  }));

  /* ================= 逐单元状态（界面用） ================= */

  route('units', (req, res) => guard(res, async () => {
    // 必须摊平：unitStates() 返回 {ok, units:[], total, ...}，
    // 直接塞进 units 字段会让客户端拿到一个对象 —— Array.isArray 判定失败，
    // 于是「条目状态」永远是空的。真实的形状断言由 tests/contract 盯着。
    const r = await services.unitStates();
    json(res, 200, { ...r, units: Array.isArray(r.units) ? r.units : [], ignore: services.ignoreConfig() });
  }));

  /* ================= 重新对齐（纯快进，永远安全） ================= */

  route('align', (req, res) => guard(res, async () => {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);
    json(res, 200, await services.alignToRemote());
  }));

  /* ================= 工作区忽略规则文件 ================= */

  const workspaceByRequest = (id) => services.workspaceRecords().find((w) => w.id === String(id));

  route('workspace/ignore', (req, res) => guard(res, async () => {
    if (req.method === 'GET') {
      const url = new URL(req.url || '/', 'http://localhost');
      const ws = workspaceByRequest(url.searchParams.get('workspaceId'));
      if (!ws) throw new Error(MESSAGES.WORKSPACE_NOT_FOUND);
      const realPath = services.resolveWorkspacePath(ws, services.loadConfig()).path;
      if (!realPath) throw new Error(MESSAGES.WORKSPACE_NO_PATH);
      const p = services.workspaceIgnoreFilePath(realPath);
      json(res, 200, {
        ok: true,
        workspaceId: ws.id,
        title: ws.title,
        path: p,
        exists: fs.existsSync(p),
        content: services.readWorkspaceIgnoreFile(realPath),
      });
      return;
    }
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);

    const body = await readJsonBody(req);
    const ws = workspaceByRequest(body.workspaceId);
    if (!ws) throw new Error(MESSAGES.WORKSPACE_NOT_FOUND);
    const realPath = services.resolveWorkspacePath(ws, services.loadConfig()).path;
    if (!realPath) throw new Error(MESSAGES.WORKSPACE_NO_PATH);
    if (body.create === true) {
      const p = services.ensureWorkspaceIgnoreFile(realPath, services.loadConfig());
      json(res, 200, { ok: true, path: p, content: services.readWorkspaceIgnoreFile(realPath) });
      return;
    }
    if (typeof body.content !== 'string') throw new Error('需要 content（文件全文）。');
    const p = services.writeWorkspaceIgnoreFile(realPath, body.content);
    json(res, 200, { ok: true, path: p, content: services.readWorkspaceIgnoreFile(realPath) });
  }));

  /* ================= 损坏会话日志的修复 ================= */

  route('session/repair', (req, res) => guard(res, async () => {
    if (req.method === 'GET') {
      const url = new URL(req.url || '/', 'http://localhost');
      json(res, 200, await services.previewSessionRepair(url.searchParams.get('path') || ''));
      return;
    }
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);

    const body = await readJsonBody(req);
    const p = String(body.path || '').trim();
    if (!p) throw new Error(MESSAGES.MISSING_PATH);
    if (body.confirm !== true) {
      const preview = await services.previewSessionRepair(p);
      json(res, 200, { ...preview, needConfirm: preview.ok && !preview.alreadyValid });
      return;
    }
    json(res, 200, await services.repairSessionLog(p));
  }));

  /* ================= 显式强制覆盖单个单元 ================= */

  route('force', (req, res) => guard(res, async () => {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);
    const body = await readJsonBody(req);
    const p = String(body.path || '').trim();
    const mode = String(body.mode || '').trim();
    if (!p) throw new Error(MESSAGES.MISSING_PATH);
    if (mode !== 'pull' && mode !== 'push') throw new Error(MESSAGES.FORCE_MODE);
    json(res, 200, await services.forceUnit(p, mode));
  }));

  /* ================= 执行 push / pull ================= */

  route('run', (req, res) => guard(res, async () => {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    const args = normalizeRunArgs(await readJsonBody(req), 'web');
    json(res, 200, services.start(args));
  }));

  route('progress', (req, res) => guard(res, async () => {
    const url = new URL(req.url || '/', 'http://localhost');
    const since = Number(url.searchParams.get('since') || 0) || 0;
    const wantAll = url.searchParams.get('all') === '1';
    const run = services.currentRun || services.lastRun;
    if (!run) { json(res, 200, { ok: true, entries: [], running: false, summary: null }); return; }
    json(res, 200, {
      ok: true,
      entries: wantAll ? run.progress.all() : run.progress.since(since),
      next: run.progress.next - 1,
      running: run.running,
      summary: run.summary(),
    });
  }));

  /* ================= 冲突裁决 ================= */

  route('pending', (req, res) => guard(res, async () => {
    const list = services.listPending();
    json(res, 200, {
      ok: true,
      pending: list.map((p) => ({ id: p.id, createdAt: p.createdAt, conflicts: p.conflicts })),
    });
  }));

  route('pending/preview', (req, res) => guard(res, async () => {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    const body = await readJsonBody(req);
    const pending = services.listPending().find((p) => p.id === body.pendingId);
    if (!pending) throw new Error(MESSAGES.PENDING_NOT_FOUND);
    const c = pending.conflicts.find((x) => x.id === body.conflictId);
    if (!c) throw new Error(MESSAGES.CONFLICT_NOT_FOUND);

    const localAbs = resolveConflictPath(services, c);
    const theirsAbs = c.theirsCopy ? path.join(pending.dir, c.theirsCopy) : null;
    const localBuf = localAbs && fs.existsSync(localAbs) ? fs.readFileSync(localAbs) : null;
    const theirsBuf = theirsAbs && fs.existsSync(theirsAbs) ? fs.readFileSync(theirsAbs) : null;

    if (isSessionLogRel(c.path)) {
      json(res, 200, {
        ok: true,
        kind: 'session',
        sessionId: c.sessionId || null,
        local: localBuf ? sessionPreview(localBuf, zstd) : { ok: false, reason: MESSAGES.NO_SUCH_FILE },
        remote: c.theirsDeleted
          ? { ok: false, reason: '远端已删除该会话' }
          : (theirsBuf ? sessionPreview(theirsBuf, zstd) : { ok: false, reason: '未留存远端版本' }),
      });
      return;
    }
    json(res, 200, {
      ok: true,
      kind: 'text',
      local: localBuf ? textPreview(localBuf) : null,
      remote: theirsBuf ? textPreview(theirsBuf) : null,
    });
  }));

  route('pending/resolve', (req, res) => guard(res, async () => {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);
    const body = await readJsonBody(req);
    if (!body.pendingId) throw new Error(MESSAGES.MISSING_PENDING_ID);
    const decisions = Array.isArray(body.decisions) ? body.decisions : [];
    for (const d of decisions) {
      if (!d || typeof d.id !== 'string') throw new Error('裁决项须包含 id。');
      if (!['local', 'remote', 'both', 'delete', 'keep'].includes(d.choice)) throw new Error(`未知的裁决：${d.choice}`);
    }
    json(res, 200, await services.resolveConflicts({ pendingId: String(body.pendingId), decisions }));
  }));

  route('pending/discard', (req, res) => guard(res, async () => {
    if (req.method !== 'POST') { json(res, 405, { ok: false, error: MESSAGES.METHOD_NOT_ALLOWED }); return; }
    if (services.busy) throw new Error(MESSAGES.BUSY);
    const body = await readJsonBody(req);
    if (!body.pendingId) throw new Error(MESSAGES.MISSING_PENDING_ID);
    services.clearPending(String(body.pendingId));
    json(res, 200, { ok: true });
  }));

  /**
   * 冲突项对应的**本机**绝对路径。
   * 工作区条目必须走 resolveWorkspacePath（本机覆盖 / workspaceBase / 主目录重映射），
   * 不能用登记表里的原始路径 —— 旧实现在这里读错过文件。
   */
  const resolveConflictPath = (c) => {
    if (c.repo === 'main') return path.join(home, c.path);
    const ws = services.workspaceRecords().find((w) => `ws:${w.id}` === c.repo);
    if (!ws) return null;
    const real = services.resolveWorkspacePath(ws, services.loadConfig()).path;
    return real ? path.join(real, c.path) : null;
  };

  return disposers;
}
