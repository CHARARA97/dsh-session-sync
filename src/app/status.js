/**
 * 只读状态视图：逐单元状态表（界面「条目状态」）与总体 status()。
 *
 * 这两个用例都**只读**：它们不写文件、不改 git，只回答"现在是什么样"。
 * 因此它们没有任何"恢复/回滚"负担 —— 出错就报错，绝不动磁盘。
 *
 * 规范来源：旧 `lib/engine.js` 的 `unitStates()`（2735–2775）与 `status()`（2864–2940）。
 * 迁移时修掉的一处真实 bug 写在 `unitStates()` 的注释里。
 *
 * 依赖：只 import domain / ports / shared / 同层 app —— 不碰 adapters、不直接 IO。
 */
import path from 'node:path';
import { ok } from '../ports/git-port.js';
import { STATE_LABEL, STATE_RANK, NEEDS_DECISION_STATES } from '../domain/classify.js';
import { resolveWorkspacePath } from '../domain/paths.js';
import { isSessionLogRel, sessionIdOfPath, sessionCacheIdOf } from '../shared/dsh-layout.js';
import { readSnapshot } from './snapshot.js';
import { remoteTree, localBlobShas } from './git.js';
import { pendingPathSet, pathIsMuted, decisionMap } from './prefs.js';
import { REPO_STATES, SESSION_STATES, SESSION_ORIGINS, labelOf } from '../domain/outcomes.js';
import { originOf, isSubagent } from '../domain/session-origin.js';

const MAIN_REPO = 'main';

/**
 * 注入的运行状态可能是"已经算好的 summary"，也可能是一个 Run 对象。
 * 两种都给过（旧实现传的是 `this.lastRun` 再现场 `.summary()`），这里统一收口，
 * 让调用方两种写法都不会把一个 Run 实例漏进 JSON。
 */
function asSummary(value) {
  if (!value) return null;
  if (typeof value.summary === 'function') return value.summary();
  return value;
}

/**
 * @param {{git:import('../ports/git-port.js').GitPort,
 *          fs:import('../ports/fs-port.js').FsPort,
 *          stores:import('../ports/stores-port.js').StoresPort,
 *          host:import('../ports/host-port.js').HostPort,
 *          home:string, userHome:string,
 *          getRunState?:() => {running:boolean, lastRun:object|null, current:object|null}}} deps
 *   `home`     —— DSH HOME（主仓库根目录）；
 *   `userHome` —— 本机主目录，只用于工作区路径的主目录前缀重映射；
 *   `getRunState` —— 注入"有没有在跑 / 上次结果 / 当前结果"（status 不持有运行状态）。
 */
export function createStatus({ git, fs, stores, host, home, userHome, getRunState = () => ({}) }) {
  const g = (args, opts) => git.run(args, opts);

  /** 主仓库的远端分支 ref */
  const refOf = (cfg) => `refs/remotes/origin/${cfg.branch}`;

  /**
   * 「本机决定这个路径不参与同步」的统一判定：未裁决冲突 ∪ 被忽略的会话。
   * 与 push / pull 侧共用 `sync-prefs` 的同一份判定 —— 界面看到的状态必须与实际
   * 行为一致，不能界面说"会同步"而引擎把它静音了。
   */
  function ignorePredicate(pendingSet) {
    return (p) => pathIsMuted(stores, p, MAIN_REPO, pendingSet);
  }

  /**
   * 逐单元状态表（界面用）：哪些会话仅本机改了 / 仅远端改了 / 两边都改 / 已忽略。
   *
   * **`units` 必须是真数组。** 旧实现把 `classifyUnits()` 的整个返回值
   * （`{ok, base, units, ...}`）直接塞进 HTTP 响应的 `units` 字段，客户端
   * `Array.isArray(units)` 判定失败 → 「条目状态」表永远是空的，还显示成
   * 「暂无可比较数据」，看着像"没有差异"。这里只返回数组本身，形状错误在路由层
   * 不可能再发生（路由只需要 `{...result}` 即可）。
   *
   * @param {number} limit 最多返回多少条（总条数仍在 `total` 里）
   * @returns {Promise<{ok:boolean, unrelated:boolean, base:string|null,
   *                    units:object[], total:number, reason?:string, error?:string}>}
   */
  async function unitStates(limit = 600) {
    const cfg = stores.loadConfig();
    const pendingSet = pendingPathSet(stores, MAIN_REPO);

    let snap;
    try {
      snap = await readSnapshot({
        git: g,
        ref: refOf(cfg),
        repo: MAIN_REPO,
        ignore: ignorePredicate(pendingSet),
        // 分类不消费 decisions；传进去只是为了与交付侧共用同一份快照契约。
        decisions: decisionMap(stores),
        onNote: () => {},
      });
    } catch (e) {
      return { ok: false, unrelated: false, units: [], total: 0, error: String(e?.message || e) };
    }

    if (!snap.ok) {
      return { ok: false, unrelated: false, units: [], total: 0, error: snap.error || '读取快照失败' };
    }
    // 文案随载荷下发：客户端不再自己维护一份「no-remote → 中文」的映射
    if (snap.noRemote) {
      return { ok: false, unrelated: false, units: [], total: 0, reason: 'no-remote', reasonLabel: labelOf(REPO_STATES, 'no-remote') };
    }
    if (snap.noLocal) {
      return { ok: false, unrelated: false, units: [], total: 0, reason: 'no-local', reasonLabel: labelOf(REPO_STATES, 'no-local') };
    }

    const units = [];
    for (const u of snap.snapshot.units) {
      const sid = isSessionLogRel(u.path) ? sessionIdOfPath(u.path) : sessionCacheIdOf(u.path);
      units.push({
        path: u.path,
        state: u.state,
        stateLabel: STATE_LABEL[u.state] || u.state,
        kind: u.kind,
        sessionId: sid || null,
        title: sid ? (host.readSessionTitle(sid) || '') : '',
        muted: u.state === 'IGNORED',
        pending: pendingSet.has(u.path),
        needsDecision: NEEDS_DECISION_STATES.includes(u.state),
      });
    }
    // 越需要人关注越靠前；同一权重按路径稳定排序。
    units.sort((a, b) => (STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9)
      || a.path.localeCompare(b.path));

    return {
      ok: true,
      unrelated: snap.unrelated === true,
      base: snap.base,
      units: units.slice(0, limit),
      total: units.length,
    };
  }

  /**
   * 总体状态：界面状态卡、`/api/ping`、agent 工具的 `status` 共用。
   *
   * 字段名与旧 `status()` **一字不差**（界面与测试都按这些名字取值）。
   * `repo` / `sessions` / `workspaces` 在扫描抛错时可能不完整 —— 错误写进 `scanError`，
   * 而不是把整个响应变成失败（状态页要能打开并告诉用户哪里坏了）。
   */
  async function status() {
    const cfg = stores.loadConfig();
    const runState = getRunState() || {};
    const out = {
      home,
      configPath: stores.configPath(),
      remote: cfg.remote || '',
      branch: cfg.branch,
      proxy: cfg.proxy || '',
      autoRepo: cfg.autoRepo !== false,
      repoName: cfg.repoName,
      workspaceBase: cfg.workspaceBase || '',
      showSidebarButton: cfg.showSidebarButton !== false,
      gitMissing: git.gitMissing(),
      ghAvailable: await git.ghAvailable(),
      running: Boolean(runState.running),
      lastRun: asSummary(runState.lastRun),
      current: asSummary(runState.current),
      pending: stores.listPending().map((p) => ({
        id: p.id,
        createdAt: p.createdAt,
        count: p.conflicts.length,
        conflicts: p.conflicts,
      })),
      repo: null,
      sessions: null,
      workspaces: [],
    };

    try {
      const ref = refOf(cfg);
      const repoExists = fs.exists(path.join(home, '.git'));
      out.repo = { exists: repoExists, head: null, remoteHead: null, ahead: 0, behind: 0, dirty: 0, initialized: repoExists };

      if (repoExists) {
        const head = await g(['rev-parse', '--short', 'HEAD']);
        out.repo.head = ok(head) ? String(head.out).trim() : null;

        const st = await g(['status', '--porcelain']);
        out.repo.dirty = ok(st) ? String(st.out).split('\n').filter(Boolean).length : 0;

        const remoteHead = await g(['rev-parse', '--short', ref]);
        out.repo.remoteHead = ok(remoteHead) ? String(remoteHead.out).trim() : null;

        if (out.repo.head && out.repo.remoteHead) {
          // --left-right：左边是远端独有（behind），右边是本机独有（ahead）
          const counts = await g(['rev-list', '--left-right', '--count', `${ref}...HEAD`]);
          if (ok(counts)) {
            const [behind, ahead] = String(counts.out).trim().split(/\s+/).map((x) => Number(x) || 0);
            out.repo.behind = behind;
            out.repo.ahead = ahead;
          }
        }
      }

      const local = host.localSessions();
      const owner = host.sessionToWorkspace();
      // 内容 sha 由 git 算，磁盘存在性由 fs 端口注入（app 不直接读盘）
      const shas = await localBlobShas(g, home, local.map((s) => s.relLog), (p) => fs.exists(p));
      const remoteFiles = out.repo.remoteHead ? (await remoteTree(g, cfg.branch)).files : new Map();

      // 归档集合只在会话列表这一处用到；解析失败时为空集（多显示，不误藏）
      const archivedIds = host.archivedSessionIds();

      out.sessions = local.map((s) => {
        const sha = shas.get(s.relLog) || null;
        const remoteSha = remoteFiles.get(s.relLog) || null;
        let state = 'local-only';
        if (remoteSha && sha && remoteSha === sha) state = 'same';
        else if (remoteSha && sha) state = 'differs';
        else if (remoteSha) state = 'remote-only';
        const origin = originOf(s);
        return {
          id: s.id,
          title: s.title || '',
          cwd: s.cwd,
          slug: s.slug,
          workspaceId: s.workspaceId || owner.get(s.id) || null,
          size: s.size,
          mtime: s.mtime,
          relLog: s.relLog,
          state,
          // 文案随载荷下发，客户端只渲染（以前这里只有 state，中文写在客户端）
          stateLabel: labelOf(SESSION_STATES, state),
          // 会话来源：判据在 domain/session-origin.js，文案在这里翻译一次，
          // 客户端只按 isSubagent 过滤，不再比较枚举字符串
          origin,
          originLabel: labelOf(SESSION_ORIGINS, origin),
          isSubagent: isSubagent(s),
          parentSession: s.parentSession || null,
          // 已归档：集合成员关系，不需要判据函数
          archived: archivedIds.has(s.id),
        };
      });

      // 子代理会话的工作区归属继承父会话：DSH 的工作区记录只登记父会话 id，
      // 子代理自己的 id 不在其中（本机实测 0/17），不补就会全部显示「未分组」。
      {
        const byId = new Map(out.sessions.map((x) => [x.id, x]));
        for (const x of out.sessions) {
          if (!x.isSubagent || x.workspaceId || !x.parentSession) continue;
          x.workspaceId = byId.get(x.parentSession)?.workspaceId || null;
        }
      }
      out.localSessionCount = local.length;
      out.remoteSessionCount = [...remoteFiles.keys()].filter((p) => isSessionLogRel(p)).length;

      const overrides = stores.workspacePathOverrides();
      out.workspaces = host.workspaceRecords().map((w) => {
        const resolved = resolveWorkspacePath(w, {
          override: overrides[w.id] ?? null,
          workspaceBase: cfg.workspaceBase || null,
          home: userHome,
          exists: (abs) => fs.exists(abs),
        });
        return {
          id: w.id,
          title: w.title,
          path: resolved.path,
          recordedPath: w.path,
          pathSource: resolved.source,
          exists: Boolean(resolved.path) && fs.exists(resolved.path),
          sessionCount: w.sessionIds.length,
        };
      });
    } catch (e) {
      // 扫描失败不该让状态页打不开：字段留在上面，原因单独说
      out.scanError = String(e?.message || e);
    }

    return out;
  }

  return { unitStates, status };
}
