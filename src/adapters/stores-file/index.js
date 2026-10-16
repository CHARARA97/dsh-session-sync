/**
 * StoresPort 的文件实现。
 *
 * 这一层把「哪些状态是本机专属、哪些随仓库走」钉死在一个地方：
 *   - chat-sync.json（<HOME>/chat-sync.json）           **随仓库同步**
 *   - dsh-sync.json（旧插件）                            **只读继承**，永不写回
 *   - .chat-sync/ 下的一切（ignore / pending / backup / gitlinks）  **永不入交付树**
 * 因为 A 机器的忽略或裁决若跟着同步，会静默改变 B 机器的行为。
 *
 * 修掉的旧毛病：`newPendingStore` 无条件建目录，没产生冲突时留下一堆空目录垃圾。
 * 现在 createPending 只是内存对象，**第一次写文件时**才建目录。
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DEFAULT_CONFIG, LEGACY_CONFIG_KEYS } from '../../shared/defaults.js';
import { ts } from '../../shared/format.js';

/**
 * @param {{home:string, fs:import('../../ports/fs-port.js').FsPort,
 *          overrides?:object, log?:(level:string,msg:string)=>void}} deps
 */
export function createStoresPort({ home, fs, overrides = {}, log = () => {} }) {
  if (!home) throw new Error('stores-file 需要 home');
  if (!fs) throw new Error('stores-file 需要 FsPort');

  const readJson = (abs) => {
    const text = fs.readText(abs);
    if (text === null) return null;
    try {
      const j = JSON.parse(text);
      return j && typeof j === 'object' ? j : null;
    } catch { return null; }
  };

  const writeJson = (abs, value) => {
    fs.mkdirp(path.dirname(abs));
    fs.write(abs, JSON.stringify(value, null, 2) + '\n');
  };

  const port = {
    home,

    /* ---------- 连接设置（随仓库同步） ---------- */

    configPath() { return path.join(home, 'chat-sync.json'); },

    legacyConfigPath() { return path.join(home, 'dsh-sync.json'); },

    /**
     * 优先级：默认值 < 旧插件 dsh-sync.json 的连接字段 < chat-sync.json < 插件加载参数。
     * 读旧文件只是为了让已有的 remote/代理等设置平滑延续，**绝不写回旧文件**。
     */
    loadConfig() {
      const cfg = { ...DEFAULT_CONFIG };
      if (DEFAULT_CONFIG.inheritLegacyConfig) {
        const legacy = readJson(port.legacyConfigPath());
        if (legacy) {
          for (const k of LEGACY_CONFIG_KEYS) {
            if (legacy[k] !== undefined) cfg[k] = legacy[k];
          }
        }
      }
      const own = readJson(port.configPath());
      if (own) Object.assign(cfg, own);
      Object.assign(cfg, overrides || {});
      return cfg;
    },

    writeConfig(patch) {
      const next = { ...(readJson(port.configPath()) || {}), ...patch };
      writeJson(port.configPath(), next);
      return next;
    },

    /* ---------- 本机专属偏好（永不随仓库走） ---------- */

    ignoreConfigPath() { return path.join(home, '.chat-sync', 'ignore.json'); },

    loadIgnore() {
      const j = readJson(port.ignoreConfigPath());
      return {
        sessions: Array.isArray(j?.sessions) ? j.sessions.slice() : [],
        workspaces: Array.isArray(j?.workspaces) ? j.workspaces.slice() : [],
        workspaceFiles: (j && typeof j.workspaceFiles === 'object' && j.workspaceFiles) ? j.workspaceFiles : {},
        decisions: (j && typeof j.decisions === 'object' && j.decisions) ? j.decisions : {},
      };
    },

    writeIgnore(patch) {
      const next = { ...port.loadIgnore(), ...patch };
      writeJson(port.ignoreConfigPath(), next);
      return next;
    },

    /* ---------- 临时目录 ---------- */

    tmpDir() {
      const d = path.join(home, '.chat-sync', 'tmp');
      fs.mkdirp(d);
      return d;
    },

    pendingRoot() { return path.join(home, '.chat-sync', 'pending'); },

    /* ---------- 待裁决记录 ---------- */

    /** 只在内存里创建；**不建目录**（没冲突就不该留下垃圾）。 */
    createPending() {
      const id = `${ts()}-${randomUUID().slice(0, 8)}`;
      return { id, dir: path.join(port.pendingRoot(), id), conflicts: [], _n: 0 };
    },

    addPendingFile(store, relPath, data) {
      const abs = path.join(store.dir, relPath);
      fs.mkdirp(path.dirname(abs));
      fs.write(abs, data);
      return relPath.replace(/\\/g, '/');
    },

    /** 没有冲突就什么都不落盘；返回写出的 manifest（或 null）。 */
    savePending(store) {
      if (!store.conflicts.length) return null;
      const manifest = { ...store, id: store.id, createdAt: Date.now() };
      delete manifest.dir;
      delete manifest._n; // 只是本轮的内存计数器，不该进磁盘
      writeJson(path.join(store.dir, 'manifest.json'), manifest);
      return manifest;
    },

    listPending() {
      const root = port.pendingRoot();
      const out = [];
      for (const name of fs.readdir(root)) {
        const dir = path.join(root, name);
        const j = readJson(path.join(dir, 'manifest.json'));
        if (!j) continue;
        out.push({ ...j, id: name, dir });
      }
      out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return out;
    },

    clearPending(id) {
      const root = port.pendingRoot();
      const dir = path.join(root, String(id));
      // 防越界：只允许删 pendingRoot 下面的一层目录
      if (path.dirname(dir) !== root) return;
      // 旧实现是全静默：删不掉（权限、已被别处清掉）不该让整个同步失败
      try { fs.rmdirRecursive(dir); } catch { /* ignore */ }
    },

    clearPendingForPath(repo, relPath) {
      let changed = false;
      for (const p of port.listPending()) {
        const rest = p.conflicts.filter((c) => !(c.repo === repo && c.path === relPath));
        if (rest.length === p.conflicts.length) continue;
        changed = true;
        if (!rest.length) { port.clearPending(p.id); continue; }
        const manifest = { ...p, conflicts: rest, id: p.id };
        delete manifest.dir;
        writeJson(path.join(p.dir, 'manifest.json'), manifest);
      }
      return changed;
    },

    /** 修复会话日志时留原件的地方（本机专属，不参与同步） */
    backupDir(stamp = ts()) {
      const d = path.join(home, '.chat-sync', 'session-backup', stamp);
      fs.mkdirp(d);
      return d;
    },

    /* ---------- 工作区本机路径覆盖 ---------- */

    workspacePathOverrides() {
      const j = readJson(path.join(home, 'storages', 'workspace-local-paths.json'));
      const o = j && typeof j.overrides === 'object' && j.overrides ? j.overrides : {};
      return o;
    },

    setWorkspacePathOverride(id, p) {
      const file = path.join(home, 'storages', 'workspace-local-paths.json');
      const j = readJson(file) || {};
      if (!j.overrides || typeof j.overrides !== 'object') j.overrides = {};
      if (p) j.overrides[id] = String(p);
      else delete j.overrides[id];
      writeJson(file, j);
      return p || null;
    },

    /* ---------- 已发现的嵌套 git 仓库（提交必失败，只能记住并排除） ---------- */

    gitlinkStatePath() { return path.join(home, '.chat-sync', 'workspace-gitlinks.json'); },

    knownGitlinks(wsId) {
      const j = readJson(port.gitlinkStatePath());
      return j && Array.isArray(j[wsId]) ? j[wsId].map(String) : [];
    },

    rememberGitlinks(wsId, list) {
      if (!list?.length) return;
      const file = port.gitlinkStatePath();
      const j = readJson(file) || {};
      const merged = [...new Set([...(Array.isArray(j[wsId]) ? j[wsId] : []), ...list.map(String)])].sort();
      j[wsId] = merged;
      writeJson(file, j);
      log('info', `已记住工作区 ${wsId} 的 ${merged.length} 个嵌套 git 仓库（不随本工作区同步）。`);
    },
  };

  return port;
}
