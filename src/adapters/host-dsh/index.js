/**
 * HostPort 的实现：DSH 自身的磁盘布局。
 *
 * 把"DSH 长什么样"集中在这里 —— 会话日志怎么排布、工作区登记表在哪、
 * 投影缓存叫什么。domain 只处理形状，不必知道
 * `sessions/<slug>/<id>/session.v4.jsonl.zstd` 这套规则。
 *
 * 关键事实（照抄旧实现）：
 *  - 会话目录名不一定带 `session-` 前缀，**表头行里的 id 才是权威**；
 *  - 一个会话目录里可能同时有 `session.jsonl.zstd` 与 `session.v4.jsonl.zstd`，取版本最高者；
 *  - 工作区登记表 `storages/workspace.json` 的 `tables.workspaces[id]`，
 *    它**随仓库同步**，所以另一台机器能自动认出工作区；
 *  - `.dsh` 自己（home 本身）不算工作区，不能被当项目同步。
 */
import path from 'node:path';
import { SESSION_LOG_RE, sessionLogRank, projCacheRel } from '../../shared/dsh-layout.js';

/**
 * @param {{home:string, fs:import('../../ports/fs-port.js').FsPort,
 *          zstd:import('../../ports/zstd-port.js').ZstdPort}} deps
 */
export function createHostPort({ home, fs, zstd }) {
  if (!home) throw new Error('host-dsh 需要 home');
  if (!fs) throw new Error('host-dsh 需要 FsPort');

  /** 只读文件开头，解出会话日志的表头行；失败返回 null */
  function readHeader(abs) {
    if (!zstd?.readFirstFrame) return null;
    const frame = zstd.readFirstFrame(abs);
    if (!frame) return null;
    const nl = frame.indexOf(0x0a);
    const line = nl >= 0 ? frame.subarray(0, nl) : frame;
    try {
      const j = JSON.parse(line.toString('utf8'));
      return j && j.type === 'session' ? j : null;
    } catch { return null; }
  }

  const port = {
    home,

    /**
     * 扫描本机会话日志。
     * @param {Map<string, object|null>} [headerCache] 跨次调用复用（键含 size+mtime，改过就失效）
     */
    listSessions(headerCache = new Map()) {
      const root = path.join(home, 'sessions');
      const out = [];
      for (const slug of fs.readdir(root)) {
        const slugDir = path.join(root, slug);
        for (const dirName of fs.readdir(slugDir)) {
          const dir = path.join(slugDir, dirName);
          const files = fs.readdir(dir).filter((f) => SESSION_LOG_RE.test(f));
          if (!files.length) continue;
          // 一个会话目录里可能同时存在两种日志：取版本最高的
          files.sort((a, b) => sessionLogRank(b) - sessionLogRank(a));
          const name = files[0];
          const absLog = path.join(dir, name);
          const st = fs.stat(absLog);
          if (!st) continue;

          const key = absLog + '|' + st.size + '|' + st.mtimeMs;
          let header = headerCache.get(key);
          if (header === undefined) {
            header = readHeader(absLog);
            headerCache.set(key, header);
            if (headerCache.size > 2000) headerCache.clear();
          }

          const relDir = path.relative(home, dir).replace(/\\/g, '/');
          const relLog = path.relative(home, absLog).replace(/\\/g, '/');
          const id = (header && typeof header.id === 'string' && header.id)
            || (/^session-/.test(dirName) ? dirName : '')
            || dirName;
          out.push({
            id,
            slug,
            dirName,
            relDir,
            relLog,
            absLog,
            size: st.size,
            mtime: st.mtimeMs,
            cwd: header && typeof header.cwd === 'string' ? header.cwd : '',
            headerOk: Boolean(header),
            // 会话来源的原始字段：适配器只搬运，判定与文案由 app 层负责
            //（`origin` 只有 'subagent' 一个取值；`parentSession` 是 fork 血统）
            origin: header && typeof header.origin === 'string' ? header.origin : '',
            delegationDepth: header && Number.isInteger(header.delegationDepth) ? header.delegationDepth : 0,
            parentSession: header && typeof header.parentSession === 'string' ? header.parentSession : '',
          });
        }
      }
      return out;
    },

    /** 本机会话（带标题、归属工作区），按 mtime 倒序 —— 界面与范围解析都用这一份 */
    localSessions(headerCache = new Map()) {
      const list = port.listSessions(headerCache);
      const owner = port.sessionToWorkspace();
      for (const s of list) {
        s.title = port.readSessionTitle(s.id);
        s.workspaceId = owner.get(s.id) || null;
      }
      list.sort((a, b) => b.mtime - a.mtime);
      return list;
    },

    /** 会话投影缓存里的标题（可再生缓存，缺失/损坏都只是"没有标题"） */
    readSessionTitle(id) {
      const text = fs.readText(path.join(home, projCacheRel(id)));
      if (text === null) return '';
      try {
        const val = JSON.parse(text)?.record?.rows?.title?.val;
        if (typeof val === 'string' && val.trim()) return val.trim();
      } catch { /* 缓存缺失/损坏都只是没有标题 */ }
      return '';
    },

    projCachePath(id) { return path.join(home, projCacheRel(id)); },

    /**
     * 已归档的会话 id 集合。
     * 数据源是 `storages/workspace.json` 的 `global.archivedSessionIds`（全局集合）。
     * 归档**不删日志**，所以这些会话仍是同步单元，只是宿主侧边栏默认不显示。
     * 解析失败一律当作"没有归档"——宁可多显示，不可把会话藏起来。
     */
    archivedSessionIds() {
      const text = fs.readText(path.join(home, 'storages', 'workspace.json'));
      if (text === null) return new Set();
      try {
        const list = JSON.parse(text)?.global?.archivedSessionIds;
        return new Set(Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);
      } catch { return new Set(); }
    },

    /** 工作区登记表（storages/workspace.json） */
    workspaceRecords() {
      const text = fs.readText(path.join(home, 'storages', 'workspace.json'));
      let tables = {};
      try {
        tables = JSON.parse(text)?.tables?.workspaces ?? {};
      } catch { tables = {}; }
      const homeNorm = path.resolve(home);
      const out = [];
      for (const [id, w] of Object.entries(tables)) {
        if (!w || typeof w.path !== 'string' || !w.path) continue;
        if (path.resolve(w.path) === homeNorm) continue; // .dsh 自己不做工作区同步
        out.push({
          id,
          path: w.path,
          title: typeof w.title === 'string' && w.title ? w.title : path.basename(w.path) || id,
          sessionIds: Array.isArray(w.sessionIds) ? w.sessionIds.slice() : [],
        });
      }
      out.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
      return out;
    },

    /** sessionId → workspaceId */
    sessionToWorkspace() {
      const map = new Map();
      for (const w of port.workspaceRecords()) {
        for (const sid of w.sessionIds) map.set(sid, w.id);
      }
      return map;
    },

    /** 工作区影子仓库（独立 git 目录，core.worktree 指向真实项目目录） */
    workspaceGitDir(wsId) { return path.join(home, 'workspace-repos', String(wsId) + '.git'); },
  };

  return port;
}
