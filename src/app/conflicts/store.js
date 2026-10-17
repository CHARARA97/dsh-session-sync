/**
 * 冲突暂存 —— 「远端版本单独落盘，本机文件一个字节都不动」。
 *
 * 为什么单独一层：登记冲突需要同时用到 git（取远端 blob）、fs（写留档）、
 * stores（待裁决目录）与 host（会话标题），而**裁决**只需要读这些记录。
 * 把"登记"与"决定"分开之后，裁决那一侧就不必再持有 git 写权限的细节。
 *
 * 同一个 `id = repo:path` 在一轮里只登记一次：会话预合并与 git 合并可能先后
 * 发现同一件事，两条一模一样的冲突只会让人困惑。
 *
 * 外加三个只服务于「两版均保留 / 采用远端」的落盘辅助
 * （`copyPendingFile` / `duplicateSessionToDisk` / `registerSessionInWorkspace`）——
 * 它们读写的就是这份留档与 DSH 的 sessions 目录，放在这里才不会让裁决侧
 * 各自再实现一份"复制成新会话"。
 */
import path from 'node:path';
import { normRel } from '../../shared/paths.js';
import {
  SESSION_LOG_RE, isSessionLogRel, sessionIdOfPath, sessionSlugFromCwd,
} from '../../shared/dsh-layout.js';
import { decodeSessionLog, rewriteSessionId } from '../../domain/session-log.js';
import { readBlob, ok } from '../git.js';
import { caseCode } from '../../domain/cases.js';

/**
 * @param {{git:object, fs:object, stores:object, host:object, home:string,
 *          zstd:object, recordRepairHint?:Function|null}} deps
 */
export function createConflictStore({
  git, fs, stores, host, home, zstd, recordRepairHint = null,
}) {
  if (!git) throw new Error('conflict-store 需要 GitPort');
  if (!fs) throw new Error('conflict-store 需要 FsPort');
  if (!stores) throw new Error('conflict-store 需要 StoresPort');

  /** 会话日志 → 带上标题与 id；其余 → 普通文件 */
  function describeConflictPath(rel) {
    if (isSessionLogRel(rel)) {
      const id = sessionIdOfPath(rel);
      return { kind: 'session-log', sessionId: id, title: (id && host?.readSessionTitle?.(id)) || '' };
    }
    return { kind: 'file', sessionId: null, title: null };
  }

  function hintRepair(conflict) {
    if (conflict.reason !== 'corrupt-session-log' && conflict.reason !== 'unreadable') return;
    try {
      recordRepairHint?.({
        repo: conflict.repo,
        path: conflict.path,
        reason: conflict.reason,
        sessionId: conflict.sessionId || undefined,
      });
    } catch { /* 提示失败不影响登记 */ }
  }

  /**
   * 登记一个冲突：**远端版本单独落盘，本机文件一个字节都不动**。
   *
   * 同一个 `id = repo:path` 在一轮里只登记一次（会话预合并与 git 合并可能先后
   * 发现同一件事，两条一模一样的冲突只会让人困惑）。
   *
   * `theirsRef` 的三种形态：
   *   - `null`            → 远端删除了这个路径，没有内容可留档（`theirsDeleted: true`）
   *   - Buffer / string   → 内联内容，直接落盘
   *   - `{ sha }`         → 从对象库取（`git show <sha>`，二进制安全）
   *
   * @returns {Promise<object>} conflict 记录（去重时返回已存在的那一条）
   */
  async function recordConflict(store, rec) {
    if (!store.conflicts) store.conflicts = [];
    const id = `${rec.repo}:${normRel(rec.relPath)}`;
    const already = store.conflicts.find((c) => c.id === id);
    if (already) return already;

    store._n = Number(store._n) || 0;
    const n = ++store._n;
    const ref = rec.theirsRef;

    let theirsCopy = null;
    let storedRef = null;
    if (ref === null || ref === undefined) {
      // 远端删除：没有内容可留档
      storedRef = null;
    } else if (Buffer.isBuffer(ref) || typeof ref === 'string') {
      storedRef = '(inline)';
      theirsCopy = stores.addPendingFile(store, `files/${n}-theirs`, ref);
    } else if (typeof ref?.sha === 'string') {
      storedRef = ref.sha;
      const r = await git.run(['show', ref.sha], { binary: true, timeoutMs: 120000 });
      if (ok(r) && r.out) theirsCopy = stores.addPendingFile(store, `files/${n}-theirs`, r.out);
    }

    const conflict = {
      id,
      // 稳定代号：用户报障时念「CC-13」就能直达 src/domain/cases.js 里那一条。
      // 没有登记的情形会是 null —— 这本身就是个信号，守卫测试会拦。
      code: caseCode(rec.reason),
      repo: rec.repo,
      side: rec.side || 'pull',
      path: normRel(rec.relPath),
      kind: rec.kind || 'file',
      reason: rec.reason || 'text-overlap',
      baseRef: rec.baseRef || null,
      theirsRef: storedRef,
      localRef: rec.localRef || null,
      theirsCopy: theirsCopy || null,
      theirsDeleted: ref === null || ref === undefined,
      state: rec.state ?? null,
      sessionId: rec.sessionId ?? null,
      title: rec.title ?? null,
      workspaceLabel: rec.workspaceLabel ?? null,
      detail: rec.detail ?? null,
    };
    store.conflicts.push(conflict);
    hintRepair(conflict);
    return conflict;
  }

  /**
   * 把 plan.holds 逐条登记成待裁决项。
   * @param {object} progress
   * @param {object} store stores.createPending()
   * @param {object} plan domain 计划（holds: [{unit, reason, detail}]）
   * @param {object} ctx { repo, git?, label?, side? }
   */
  async function recordHeldUnits(progress, store, plan, ctx = {}) {
    const holds = plan?.holds || [];
    if (!holds.length) return [];
    const repo = ctx.repo || 'main';
    const gitFn = ctx.git || gf;
    const out = [];
    for (const h of holds) {
      const unit = h.unit || h;
      const meta = describeConflictPath(unit.path);
      // 远端那一版要留档：读得到就内联落盘，读不到就交给 git show 兜底
      let theirsRef = null;
      if (unit.theirs?.sha) {
        const buf = await readBlob(gitFn, unit.theirs.sha);
        theirsRef = buf || { sha: unit.theirs.sha };
      }
      out.push(await recordConflict(store, {
        repo,
        side: ctx.side || 'delivery',
        relPath: unit.path,
        kind: unit.kind === 'session-log' ? 'session-log' : 'file',
        reason: h.reason,
        theirsRef,
        sessionId: meta.sessionId,
        title: meta.title,
        state: unit.state ?? null,
        workspaceLabel: ctx.label || ctx.workspaceLabel || null,
        detail: h.detail || null,
      }));
    }
    return out;
  }

  /* ================= 落盘辅助（一律走 FsPort） ================= */

  /** 留档的远端版本 → 目标位置。FsPort 没有 copyFile，读+写等价且更可控。 */
  function copyPendingFile(pending, relCopy, destAbs) {
    const buf = fs.read(path.join(pending.dir, relCopy));
    if (!buf) return false;
    fs.mkdirp(path.dirname(destAbs));
    fs.write(destAbs, buf);
    return true;
  }

  /**
   * 把一份会话日志复制成新会话（新 id）。
   * 只改表头 id，其余事件逐字节保留 —— `seq`/`turn`/`step` 是格式自身的关系。
   * @returns {string|null} 新日志的绝对路径
   */
  function duplicateSessionToDisk(buf, newId, baseName) {
    const decoded = decodeSessionLog(buf, zstd);
    if (!decoded) return null;
    const payload = rewriteSessionId(buf, newId, zstd);
    if (!payload) return null;
    const name = baseName && SESSION_LOG_RE.test(baseName) ? baseName : 'session.v4.jsonl.zstd';
    const slug = sessionSlugFromCwd(decoded.header?.cwd || '');
    const dir = path.join(home, 'sessions', slug, newId);
    fs.mkdirp(dir);
    const target = path.join(dir, name);
    // 会话日志的唯一写入通道（原子写）
    fs.writeAtomic(target, payload);
    // 投影缓存可再生产，但复制一份能让新会话立刻带上标题；里面出现的旧 id 一并替换。
    try {
      const oldId = decoded.header?.id;
      const text = oldId ? fs.readText(host.projCachePath(oldId)) : null;
      if (text && oldId) {
        const dest = host.projCachePath(newId);
        fs.mkdirp(path.dirname(dest));
        fs.write(dest, text.split(oldId).join(newId));
      }
    } catch { /* 缓存复制失败不影响会话本体 */ }
    return target;
  }

  /** 「两版均保留」产生的新会话要登记到原会话所属工作区，避免它显示成未分组 */
  function registerSessionInWorkspace(oldSessionId, newSessionIdValue) {
    const file = path.join(home, 'storages', 'workspace.json');
    const text = fs.readText(file);
    if (!text) return false;
    let j;
    try { j = JSON.parse(text); } catch { return false; }
    const workspaces = j?.tables?.workspaces;
    if (!workspaces || typeof workspaces !== 'object') return false;
    for (const w of Object.values(workspaces)) {
      if (!w || !Array.isArray(w.sessionIds)) continue;
      if (!w.sessionIds.includes(oldSessionId)) continue;
      if (w.sessionIds.includes(newSessionIdValue)) return true;
      w.sessionIds.splice(w.sessionIds.indexOf(oldSessionId) + 1, 0, newSessionIdValue);
      fs.write(file, JSON.stringify(j, null, 2));
      return true;
    }
    return false;
  }

  return {
    describeConflictPath,
    recordConflict,
    recordHeldUnits,
    copyPendingFile,
    duplicateSessionToDisk,
    registerSessionInWorkspace,
  };
}
