/**
 * 冲突暂存与裁决（app 层）。
 *
 * 这一层只做两件事：
 *  1. **暂存**：把 domain 计划里 `holds` 的远端版本单独落盘（`recordConflict` /
 *     `recordHeldUnits`），本机文件一个字节都不动；
 *  2. **裁决**：把用户的选择翻译成「重跑同一个计划」的输入 ——
 *     `decisions`（Map<`repo:path`, {choice}>，删除类的记忆）与
 *     `forced`（Map<path, 'ours'|'delete'>，本轮显式选择），
 *     然后交给 `deliverer` 重新构造交付提交并推送。
 *
 * **不变量：判定表只有 `domain/merge-policy.js` 一份。** 这里绝不手写
 * "A9 该删除 / A11 该保留"这类规则；选择只是往计划里喂输入。
 * 同理，交付提交与推送一律复用 `deliverer`，这里不再写第二份。
 *
 * 本层不直接 IO：读盘/写盘走 FsPort，git 走 GitPort。
 *
 * 规范来源：旧实现 `dsh-chat-sync/lib/engine.js` 的 617–708（暂存）、
 * 1453–1475（登记 holds）、1214–1250（静音与裁决记忆）、2354–2423（分派）、
 * 2423–2594（取回侧物化）、2594–2616（登记新会话）、2616–2735（推送侧）、
 * 2775–2833（强制覆盖）。
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normRel } from '../shared/paths.js';
import { ts, clip } from '../shared/format.js';
import {
  SESSION_LOG_RE, isSessionLogRel, sessionIdOfPath, sessionSlugFromCwd,
} from '../shared/dsh-layout.js';
import { decisionKey } from '../domain/decisions.js';
import { resolveWorkspacePath as domainResolveWorkspacePath } from '../domain/paths.js';
import { DELETE_REASONS } from '../domain/unit.js';
import { decodeSessionLog, rewriteSessionId } from '../domain/session-log.js';
import {
  pendingPathSet as prefsPendingPathSet,
  pathIsMuted as prefsPathIsMuted,
  unitDecision as prefsUnitDecision,
  setUnitDecision as prefsSetUnitDecision,
  decisionMap as prefsDecisionMap,
} from './sync-prefs.js';
import { readBlob, ok } from './git-read.js';

/** 与 reporter-port 同形的最小日志。只在调用方没注入 reporter 时兜底。 */
function createFallbackLog() {
  const entries = [];
  let next = 1;
  const push = (level, stage, text, extra) => {
    const entry = { n: next++, t: Date.now(), level, stage, text: String(text) };
    if (extra && typeof extra === 'object') entry.extra = extra;
    entries.push(entry);
    return entry;
  };
  return {
    get next() { return next; },
    push,
    info: (s, t, x) => push('info', s, t, x),
    step: (s, t, x) => push('step', s, t, x),
    warn: (s, t, x) => push('warn', s, t, x),
    error: (s, t, x) => push('error', s, t, x),
    done: (s, t, x) => push('done', s, t, x),
    since: (n) => entries.filter((e) => e.n > (Number(n) || 0)),
    last: () => entries[entries.length - 1] || null,
    all: () => entries.slice(),
  };
}

/**
 * @param {{git:object, fs:object, stores:object, host:object, home:string, userHome?:string,
 *          zstd:object, deliverer:object, cfgProvider?:Function|object,
 *          recordRepairHint?:Function|null,
 *          reporter?:object|null}} deps
 *   `reporter`/`recordRepairHint` 是可选注入：前者给过程日志（缺省用最小兜底实现），
 *   后者在登记到「会话日志已损坏」类冲突时被调用一次（用于提示「预览修复」）。
 */
export function createResolver({
  git, fs, stores, host, home, userHome, zstd, deliverer, repoSetup,
  cfgProvider, recordRepairHint = null, reporter = null, workspaceSync = null,
}) {
  if (!git) throw new Error('resolve 需要 GitPort');
  if (!fs) throw new Error('resolve 需要 FsPort');
  if (!stores) throw new Error('resolve 需要 StoresPort');

  /** ctx.git / buildDeliveryCommit 需要的是裸函数，不是端口对象 */
  const gf = (args, opts) => git.run(args, opts);
  const resolveWsPath = domainResolveWorkspacePath;
  const newLog = () => (reporter && typeof reporter.createLog === 'function'
    ? reporter.createLog()
    : createFallbackLog());
  const currentCfg = () => {
    if (typeof cfgProvider === 'function') return cfgProvider() || {};
    if (cfgProvider && typeof cfgProvider === 'object') return cfgProvider;
    return stores.loadConfig();
  };
  const branchOf = (repo, cfg) => {
    const r = String(repo || 'main');
    if (r.startsWith('ws:')) return `${cfg.workspaceBranchPrefix || 'ws'}/${r.slice(3)}`;
    return cfg.branch || 'main';
  };
  const newSessionId = () => 'session-' + randomUUID();

  /* ================= 静音与裁决记忆（薄转发，单一实现在 sync-prefs.js） ================= */

  const pendingPathSet = (repo) => prefsPendingPathSet(stores, repo);
  const pathIsMuted = (rel, repo, pendingSet = null) => prefsPathIsMuted(stores, rel, repo, pendingSet);
  const unitDecision = (key) => prefsUnitDecision(stores, key);
  const setUnitDecision = (key, choice) => prefsSetUnitDecision(stores, key, choice);

  /* ================= fetch（裁决前必须先把远端读新） ================= */

  /** 裁决前必须先把远端读新。实现只有一处：repo-setup.js 的 fetchMain。 */
  async function fetchRemote(log) {
    if (!repoSetup?.fetchMain) throw new Error('createResolver 需要注入 repoSetup');
    return repoSetup.fetchMain(log, currentCfg());
  }

  /* ================= 冲突暂存 ================= */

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

  /** 「两边都留」产生的新会话要登记到原会话所属工作区，避免它显示成未分组 */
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

  /** 取回前的本机快照（只提交，不推送）—— 实现只有一处：repo-setup.js 的 snapshotLocalState */
  async function snapshotLocal(log, gitFn, cfg, kindLabel) {
    if (!repoSetup?.snapshotLocalState) throw new Error('createResolver 需要注入 repoSetup');
    return repoSetup.snapshotLocalState(log, cfg, { gitFor: gitFn, kindLabel });
  }

  /* ================= 裁决分派 ================= */

  /**
   * 应用用户对冲突的裁决。
   *
   * 允许**部分裁决**：只处理这次选了处理方式的那几项，其余（以及尚未接线的工作区项）
   * 原样写回 manifest，全部处理完才清掉记录。
   *
   * @param {{pendingId:string, decisions:Array<{id:string, choice:string}>}} input
   * @returns {Promise<{ok:boolean, detail:{resolved:Array,both:Array,errors:Array},
   *                    remaining:number, log:Array, error?:string, needsChoice?:boolean}>}
   */
  async function resolveConflicts({ pendingId, decisions } = {}) {
    const pending = stores.listPending().find((p) => p.id === pendingId);
    if (!pending) return { ok: false, error: '未找到该待裁决记录（可能已处理或清理）。' };

    const choiceMap = new Map((decisions || []).map((d) => [d.id, d.choice]));
    const all = pending.conflicts || [];
    const decided = all.filter((c) => choiceMap.has(c.id));
    const remaining = all.filter((c) => !choiceMap.has(c.id));
    if (!decided.length) {
      return { ok: false, needsChoice: true, error: '还没有选择任何一项的处理方式。' };
    }

    const log = newLog();
    const cfg = currentCfg();
    const result = { resolved: [], both: [], errors: [] };

    // 更早版本记录的待裁决没有 side 字段。delete-local 只可能在推送侧产生，
    // 据此补上 —— 否则它会被当成取回侧冲突，送进不支持删除裁决的代码里。
    const sideOf = (c) => c.side || (c.reason === 'delete-local' ? 'delivery' : 'pull');
    const deliveryConflicts = decided.filter((c) => c.repo === 'main' && sideOf(c) === 'delivery');
    const mainConflicts = decided.filter((c) => c.repo === 'main' && sideOf(c) !== 'delivery');
    const wsConflicts = decided.filter((c) => c.repo !== 'main');

    try {
      if (deliveryConflicts.length) {
        await resolveDeliveryUnits(log, cfg, deliveryConflicts, choiceMap, result);
      }
      if (mainConflicts.length) {
        await resolveInRepo(log, cfg, pending, mainConflicts, choiceMap, result, {
          repo: 'main', kindLabel: '主数据', label: '主数据',
        });
      }

      // 工作区侧：按 repo（ws:<id>）分组，各自在自己的影子仓库里落地
      const deferred = [...remaining];
      const ws = typeof workspaceSync === 'function' ? workspaceSync() : workspaceSync;
      const byRepo = new Map();
      for (const c of wsConflicts) {
        if (!byRepo.has(c.repo)) byRepo.set(c.repo, []);
        byRepo.get(c.repo).push(c);
      }
      for (const [repo, list] of byRepo) {
        const wsId = repo.slice(3);
        const record = host.workspaceRecords().find((w) => w.id === wsId);
        if (!record) {
          result.errors.push(`${repo}: 工作区已不在登记表中，无法处理。`);
          deferred.push(...list);
          continue;
        }
        // 必须走和同步时同一套路径解析：登记表里的路径可能是另一台电脑的绝对路径
        const real = resolveWsPath(record, {
          override: stores.workspacePathOverrides()[wsId],
          workspaceBase: cfg.workspaceBase,
          home: userHome,
          exists: fs.exists,
        }).path;
        if (!real) {
          result.errors.push(`${repo}: 工作区无可用路径。`);
          deferred.push(...list);
          continue;
        }
        if (!ws?.ensureMirror) {
          result.errors.push(`${repo}: workspaceSync 未接入，本项未处理，仍留在待裁决记录里。`);
          deferred.push(...list);
          continue;
        }
        const mirror = await ws.ensureMirror(record, real, cfg);
        if (!mirror.ok) {
          result.errors.push(`${repo}: ${mirror.error}`);
          deferred.push(...list);
          continue;
        }
        const label = `工作区「${record.title || real}」`;
        await resolveInRepo(log, cfg, pending, list, choiceMap, result, {
          repo,
          gitdir: mirror.gitdir,
          worktree: real,
          kindLabel: label,
          label,
        });
      }

      if (deferred.length) {
        stores.savePending({
          id: pending.id,
          dir: pending.dir,
          conflicts: deferred,
          createdAt: pending.createdAt,
        });
        log.done('end', `已按裁决处理 ${decided.length - wsConflicts.length} 项，剩余 ${deferred.length} 项待裁决。`);
      } else {
        stores.clearPending(pending.id);
        log.done('end', `已按裁决处理 ${decided.length} 项冲突，全部完成。`);
      }

      if (result.errors.length) {
        return { ok: false, error: result.errors.join('；'), detail: result, remaining: deferred.length, log: log.all() };
      }
      return { ok: true, detail: result, remaining: deferred.length, log: log.all() };
    } catch (e) {
      return { ok: false, error: String(e?.message || e), detail: result, log: log.all() };
    }
  }

  /**
   * 推送侧（交付）待裁决的收尾。
   * 选择被翻译成两种动作，再交给 deliverer 重跑计划：
   *   - 本端优先（local / delete）→ 记进 `forced`，重新构造交付提交并推送
   *   - 采用远端（remote / both）→ 把 main 的版本落到本机（both 时另存为新会话/副本）
   */
  async function resolveDeliveryUnits(log, cfg, conflicts, choiceMap, result) {
    const branch = cfg.branch || 'main';
    const ref = `refs/remotes/origin/${branch}`;

    const fetched = await fetchRemote(log);
    if (!fetched.ok) log.warn('resolve', `读取远端失败：${fetched.error}`);

    const forced = new Map();      // path → 'ours' | 'delete'
    const takeRemote = [];
    const remember = new Map();    // 'repo:path' → 'delete' | 'keep'

    for (const c of conflicts) {
      const choice = choiceMap.get(c.id);
      const isDelete = DELETE_REASONS.includes(String(c.reason));
      const key = decisionKey(c.repo, c.path);

      if (isDelete) {
        // 删除类：同一个选项在不同状态下的含义不同，必须按 reason 精确执行
        remember.set(key, choice);
        // 远端可能早就没有这个文件了（别的机器先删过，或这条记录已经过期）。
        // 那时再"交付删除"无事可做，会让整次裁决以"无可交付内容"失败。
        const goneFromRemote = async () => !ok(await git.run(['cat-file', '-e', `${ref}:${c.path}`]));

        if (c.reason === 'delete-local') {          // 本机删了、main 没动
          if (choice === 'delete') {
            if (await goneFromRemote()) log.info('resolve', `${c.path}：远端已经没有它了，无需再交付删除。`);
            else { forced.set(c.path, 'delete'); log.info('resolve', `${c.path}：将删除同步至远端。`); }
          } else log.info('resolve', `${c.path}：远端保持原样，本机继续不含该文件。`);
        } else if (c.reason === 'delete-modify') {  // 本机删了、main 又改了
          if (choice === 'delete') {
            if (await goneFromRemote()) log.info('resolve', `${c.path}：远端已经没有它了，无需再交付删除。`);
            else { forced.set(c.path, 'delete'); log.info('resolve', `${c.path}：保留删除，并同步至远端。`); }
          } else { takeRemote.push({ c, both: false }); log.info('resolve', `${c.path}：采用远端版本。`); }
        } else if (c.reason === 'modify-delete') {  // main 删了、本机又改了
          if (choice === 'keep') { forced.set(c.path, 'ours'); log.info('resolve', `${c.path}：保留本机版本并推送至远端。`); }
          else { takeRemote.push({ c, both: false }); log.info('resolve', `${c.path}：接受删除，本机同时删除。`); }
        } else {                                   // remote-deleted：main 删了、本机没动
          if (choice === 'delete') { takeRemote.push({ c, both: false }); log.info('resolve', `${c.path}：本机同时删除。`); }
          else log.info('resolve', `${c.path}：本机保留，远端保持已删除。`);
        }
        continue;
      }

      if (choice === 'local') {
        // 「保留本机」= 把本机这一版交付给 main，**不是删除**
        forced.set(c.path, 'ours');
        log.info('resolve', `${c.path}：按裁决将本机版本交付至远端。`);
        continue;
      }
      if (choice === 'remote') {
        takeRemote.push({ c, both: false });
        log.info('resolve', `${c.path}：采用远端版本覆盖本机。`);
        continue;
      }
      if (choice === 'both') {
        forced.set(c.path, 'ours');
        takeRemote.push({ c, both: true });
        log.info('resolve', `${c.path}：本机版本交付至远端，同时将远端版本保留到本机。`);
        continue;
      }
      // keep / 未知选择：什么都不做（main 保持原样，本机保持原样）
    }

    // 采用远端：落到本机工作树
    for (const { c, both } of takeRemote) {
      const exists = ok(await git.run(['cat-file', '-e', `${ref}:${c.path}`]));
      if (both && c.kind === 'session-log' && c.sessionId && exists) {
        const shaRes = await git.run(['rev-parse', `${ref}:${c.path}`]);
        const blob = ok(shaRes) ? await readBlob(gf, String(shaRes.out).trim()) : null;
        const newId = newSessionId();
        const newPath = blob ? duplicateSessionToDisk(blob, newId, path.basename(c.path)) : null;
        if (newPath) {
          const newRel = normRel(path.relative(home, newPath));
          await git.run(['add', '-f', '--', newRel]);
          registerSessionInWorkspace(c.sessionId, newId);
          result.both.push({ id: c.id, newSessionId: newId, newPath: newRel });
          log.info('resolve', `远端那一支已导入为新会话 ${newId}。`);
        } else {
          result.errors.push(`${c.path}: 无法将远端会话导入为新会话（日志无法解析）。`);
          log.error('resolve', `${c.path}: 无法导入远端会话，「两边都留」失败。`);
        }
        continue;
      }
      if (exists) {
        await git.run(['checkout', ref, '--', c.path]);
        log.info('resolve', `已把远端的 ${c.path} 写入本机。`);
      } else {
        fs.unlink(path.join(home, c.path));
        await git.run(['rm', '--cached', '--quiet', '--ignore-unmatch', '--', c.path]);
        log.info('resolve', `远端已删除 ${c.path}，本机也删除。`);
      }
      result.resolved.push({ id: c.id, choice: choiceMap.get(c.id) });
    }

    // 本机侧的结果要先落成一个提交：交付提交的父提交是本机 HEAD，
    // 不提交的话本机改动不会出现在"相对 base 的差异"里。
    const st = await git.run(['status', '--porcelain']);
    if (ok(st) && String(st.out).trim()) {
      const cm = await git.run(['commit', '-m', `${cfg.commitMessage}: 按裁决应用取回结果 (${ts()})`], { timeoutMs: 600000 });
      if (ok(cm)) log.done('resolve', '本机侧的裁决结果已提交。');
      else log.warn('resolve', `提交失败：${clip(cm.err || cm.out)}`);
    }

    // 删除类的决定要**记下来**，否则每次推送都会重问同一个删除
    for (const [k, v] of remember) setUnitDecision(k, v);

    // 本端优先的那些：重新构造交付提交并推送
    if (forced.size) {
      if (!deliverer) {
        result.errors.push('没有可用的交付器（deliverer），无法把「本机优先」的裁决交付到远端。');
        return;
      }
      log.step('resolve', '将「本机优先」的条目重新交付至远端');
      const ctx = {
        repo: 'main',
        git: gf,
        ref,
        branch,
        kindLabel: '主数据',
        label: '主数据',
        // 显式选择优先于一切 —— 但仍在待裁决记录里的路径会命中 pathIsMuted，
        // 所以必须先让 forced 里的条目豁免（否则"交付删除"当场被自己静音）。
        forced,
        decisions: prefsDecisionMap(stores),
        ignore: (p) => pathIsMuted(p, 'main') && !forced.has(p),
        worktree: home,
        commitMessage: cfg.commitMessage,
      };
      const build = await deliverer.deliverWithRetry(log, ctx, () => fetchRemote(log));
      if (!build.ok) { result.errors.push(build.error || '重新交付失败'); return; }
      if (build.delivered?.length) result.resolved.push({ delivered: build.delivered });
      const stillHeld = (build.plan?.holds || []).length;
      if (stillHeld) result.errors.push(`还有 ${stillHeld} 项在重新交付时仍无法自动处理`);
    }
  }

  /**
   * 取回侧（main → 本机）的裁决物化：在 MERGE_HEAD 的基础上按选择逐项落地。
   * 重新走一次合并，让 git 重新产生这些冲突，然后 `--ours` / `--theirs` / 复制留档，
   * 最后清理未合并项并提交 —— 绝不把冲突标记提交进去。
   */
  async function resolveInRepo(log, cfg, pending, conflicts, choiceMap, result, ctx) {
    const { repo = 'main', gitdir = null, worktree = null, kindLabel = '主数据' } = ctx;
    const gitFn = (args, opts = {}) => (gitdir ? git.inRepo(gitdir, worktree, args, opts) : git.run(args, opts));
    const workdir = worktree || home;
    const ref = `origin/${branchOf(repo, cfg)}`;
    const mergeHeadPath = path.join(gitdir || path.join(home, '.git'), 'MERGE_HEAD');

    await snapshotLocal(log, gitFn, cfg, kindLabel);

    const localHead = await gitFn(['rev-parse', '--verify', 'HEAD']);
    const remoteHead = await gitFn(['rev-parse', '--verify', ref]);
    // 「合并进行中」的唯一判据是 MERGE_HEAD 存在。`git merge` 返回 0 也可能是
    // "Already up to date."，那种情况下不能按合并收尾去 commit。
    let mergeStarted = false;
    if (ok(remoteHead) && (!ok(localHead) || String(localHead.out).trim() !== String(remoteHead.out).trim())) {
      const mg = await gitFn(['merge', '--no-commit', '--no-ff', ref], { timeoutMs: 900000 });
      mergeStarted = fs.exists(mergeHeadPath);
      if (!mergeStarted && !ok(mg)) {
        await gitFn(['merge', '--no-commit', '--no-ff', '--allow-unrelated-histories', ref], { timeoutMs: 900000 });
        mergeStarted = fs.exists(mergeHeadPath);
      }
    }
    if (!mergeStarted) log.info('resolve', `${kindLabel} 本机历史已包含远端改动，无需额外的合并提交。`);

    try {
      for (const c of conflicts) {
        const choice = choiceMap.get(c.id);
        const rel = c.path;
        const label = c.title ? `「${c.title}」` : rel;

        if (choice === 'local') {
          if (mergeStarted) { await gitFn(['checkout', '--ours', '--', rel]); await gitFn(['add', '--', rel]); }
          log.info('resolve', `${kindLabel} ${rel}${c.title ? ` ${label}` : ''}：保留本机版本。`);
          result.resolved.push({ id: c.id, choice });
          continue;
        }

        if (choice === 'remote') {
          if (mergeStarted) { await gitFn(['checkout', '--theirs', '--', rel]); await gitFn(['add', '--', rel]); }
          else if (c.theirsCopy) copyPendingFile(pending, c.theirsCopy, path.join(workdir, rel));
          log.info('resolve', `${kindLabel} ${rel}${c.title ? ` ${label}` : ''}：采用远端版本。`);
          result.resolved.push({ id: c.id, choice });
          continue;
        }

        // 删除类裁决。必须把决定记下来：删除只会在**推送侧**被真正交付，
        // 不记的话这里只是把路径从索引里摘掉，远端始终没收到删除，下次还会重问。
        if (choice === 'delete' || choice === 'keep') {
          if (!DELETE_REASONS.includes(String(c.reason))) {
            result.errors.push(`${rel}: 这个冲突不支持「${choice === 'delete' ? '删除' : '保留'}」这种裁决。`);
            log.error('resolve', `${rel}：${c.reason} 不支持删除类裁决。`);
            continue;
          }
          setUnitDecision(decisionKey(repo, rel), choice);
          if (choice === 'delete') {
            // 不再跟踪它（本机文件留在磁盘上，只是不进版本库）
            await gitFn(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', rel]);
            log.info('resolve', `${kindLabel} ${rel}：已按裁决不再跟踪它，删除将在下次推送时交付给远端。`);
          } else {
            // 撤销本机的删除：把远端那一份放回来
            await gitFn(['checkout', ref, '--', rel]);
            await gitFn(['add', '--', rel]);
            log.info('resolve', `${kindLabel} ${rel}：按裁决保留它，本机的删除已撤销。`);
          }
          result.resolved.push({ id: c.id, choice });
          continue;
        }

        // both：两边都留
        if (c.kind === 'session-log' && c.sessionId) {
          if (mergeStarted) { await gitFn(['checkout', '--ours', '--', rel]); await gitFn(['add', '--', rel]); }
          let newId = null;
          let newRel = null;
          try {
            const theirsBuf = c.theirsCopy ? fs.read(path.join(pending.dir, c.theirsCopy)) : null;
            if (theirsBuf) {
              newId = newSessionId();
              const newPath = duplicateSessionToDisk(theirsBuf, newId, path.basename(rel));
              if (newPath) {
                newRel = normRel(path.relative(home, newPath));
                await gitFn(['add', '-f', '--', newRel]);
                registerSessionInWorkspace(c.sessionId, newId);
              }
            }
          } catch { newRel = null; }
          if (newRel) {
            log.info('resolve', `${kindLabel} 会话 ${label}：本机版本保留，远端版本已导入为新会话 ${newId}。`);
            result.both.push({ id: c.id, newSessionId: newId, newPath: newRel });
          } else {
            result.errors.push(`${rel}: 无法将远端会话导入为新会话（日志无法解析）。`);
            log.error('resolve', `${rel}: 无法导入远端会话，「两边都留」失败。`);
          }
        } else {
          if (mergeStarted) { await gitFn(['checkout', '--ours', '--', rel]); await gitFn(['add', '--', rel]); }
          // 没有留档远端版本就没法"另存一份"—— 明确报错，绝不让 path.join(null) 抛出来
          if (!c.theirsCopy) {
            result.errors.push(`${rel}: 这条冲突没有留存远端版本，无法「两边都留」，请改用其他裁决。`);
            log.error('resolve', `${rel}：没有留存远端版本，「两边都留」不可用。`);
            continue;
          }
          const copyRel = rel + `.remote-${ts()}`;
          copyPendingFile(pending, c.theirsCopy, path.join(workdir, copyRel));
          await gitFn(['add', '-f', '--', copyRel]);
          log.info('resolve', `${kindLabel} ${rel}：本机版本保留，远端版本另存为 ${copyRel}。`);
          result.both.push({ id: c.id, newPath: copyRel });
        }
        result.resolved.push({ id: c.id, choice });
      }

      // 兜底：这次没裁决、以及 git 报出的没预判到的冲突，一律恢复本机版本。
      // 这样合并不但能收尾，这些单元也仍然"待裁决"—— 下次点「应用」继续处理。
      const leftU = await gitFn(['diff', '--name-only', '--diff-filter=U']);
      const unmerged = ok(leftU) ? String(leftU.out).split('\n').map((x) => x.trim()).filter(Boolean) : [];
      for (const p of unmerged) {
        const exists = await gitFn(['cat-file', '-e', `HEAD:${p}`]);
        if (ok(exists)) { await gitFn(['checkout', 'HEAD', '--', p]); await gitFn(['add', '--', p]); }
        else { await gitFn(['rm', '--cached', '--quiet', '--ignore-unmatch', '--', p]); }
      }

      if (mergeStarted) {
        const staged = await gitFn(['status', '--porcelain']);
        if (!ok(staged) || !String(staged.out).trim()) {
          log.info('resolve', `${kindLabel} 合并没有产生需要提交的改动。`);
        } else {
          // 合并是我们用 --no-commit 接手的，必须显式给提交信息
          const cm = await gitFn(['commit', '-m', `${cfg.commitMessage}: 合并远端改动并按裁决处理冲突 (${ts()})`], { timeoutMs: 600000 });
          if (!ok(cm)) {
            const err = `提交合并结果失败：${clip(cm.err || cm.out)}`;
            result.errors.push(err);
            log.error('resolve', err);
            return;
          }
          log.done('resolve', `${kindLabel} 合并结果已提交。`);
        }
      } else {
        await gitFn(['add', '-A']);
        const st = await gitFn(['status', '--porcelain']);
        if (ok(st) && String(st.out).trim()) {
          const cm = await gitFn(['commit', '-m', `${cfg.commitMessage}: 按裁决应用取回结果 (${ts()})`]);
          if (!ok(cm)) result.errors.push(`提交失败：${clip(cm.err || cm.out)}`);
          else log.done('resolve', `${kindLabel} 已提交裁决结果。`);
        }
      }
    } catch (e) {
      result.errors.push(String(e?.message || e));
      try { if (fs.exists(mergeHeadPath)) await gitFn(['merge', '--abort']); } catch { /* ignore */ }
    }
  }

  /* ================= 显式强制覆盖单个单元 ================= */

  /**
   * 显式强制覆盖单个单元。
   *   mode='pull' → 无条件用 main 的版本覆盖本机这一份（不看本机改动）
   *   mode='push' → 无条件把本机这一份交付给 main（不看 main 的改动）
   *
   * 「强制覆盖」本身就是一种显式裁决：先把这个路径从待裁决记录里摘掉。
   */
  async function forceUnit(relPath, mode) {
    const p = normRel(relPath);
    if (!p) return { ok: false, error: '缺少路径。' };
    if (mode !== 'pull' && mode !== 'push') return { ok: false, error: 'mode 只能是 pull 或 push。' };

    const cleared = stores.clearPendingForPath('main', p);
    const cfg = currentCfg();
    const branch = cfg.branch || 'main';
    const ref = `refs/remotes/origin/${branch}`;
    const log = newLog();

    const fetched = await fetchRemote(log);
    if (!fetched.ok) return { ok: false, error: fetched.error, log: log.all() };

    if (mode === 'pull') {
      const exists = await git.run(['cat-file', '-e', `${ref}:${p}`]);
      if (ok(exists)) {
        const co = await git.run(['checkout', ref, '--', p]);
        if (!ok(co)) return { ok: false, error: `采用远端失败：${clip(co.err || co.code)}`, log: log.all() };
      } else {
        fs.unlink(path.join(home, p));
        await git.run(['rm', '--cached', '--quiet', '--ignore-unmatch', '--', p]);
      }
      await git.run(['add', '-A', '--', p]);
      const st = await git.run(['status', '--porcelain', '--', p]);
      if (ok(st) && String(st.out).trim()) {
        await git.run(['commit', '-m', `${cfg.commitMessage}: 强制采用远端版本 ${p} (${ts()})`, '--', p], { timeoutMs: 300000 });
      }
      log.done('force', `${p}：已用远端版本覆盖本机。`);
      return { ok: true, mode, path: p, clearedPending: cleared, log: log.all() };
    }

    // 强制交付前先把这一份的本机改动提交进本端历史 —— 否则它不会出现在
    // 「本机相对 base 的改动」里，交付树也就无从叠加。
    await git.run(['add', '-A', '--', p]);
    const st0 = await git.run(['status', '--porcelain', '--', p]);
    if (ok(st0) && String(st0.out).trim()) {
      await git.run(['commit', '-m', `${cfg.commitMessage}: 强制交付前的本机快照 ${p} (${ts()})`, '--', p], { timeoutMs: 300000 });
    }

    if (!deliverer) return { ok: false, error: '没有可用的交付器（deliverer），无法强制交付。', log: log.all() };

    const store = stores.createPending();
    const forced = new Map([[p, 'ours']]);
    const ctx = {
      repo: 'main',
      git: gf,
      ref,
      branch,
      kindLabel: '主数据',
      label: '主数据',
      forced,
      decisions: prefsDecisionMap(stores),
      ignore: (x) => pathIsMuted(x, 'main') && !forced.has(x),
      worktree: home,
      commitMessage: cfg.commitMessage,
    };
    const build = await deliverer.deliverWithRetry(log, ctx, () => fetchRemote(log));
    if (!build.ok) return { ok: false, error: build.error || '交付失败', log: log.all() };
    if (build.plan) await recordHeldUnits(log, store, build.plan, { repo: 'main', git: gf, label: '主数据' });
    if (!build.delivered?.length) return { ok: false, error: '无可交付内容（本机可能与远端一致）。', log: log.all() };
    log.done('force', `${p}：已用本机版本覆盖远端。`);
    return { ok: true, mode, path: p, delivered: build.delivered, clearedPending: cleared, log: log.all() };
  }

  return {
    // 静音 / 记忆：全部转发到 sync-prefs.js（单一实现）
    pendingPathSet,
    pathIsMuted,
    unitDecision,
    setUnitDecision,
    decisionMap: () => prefsDecisionMap(stores),
    // 暂存
    describeConflictPath,
    recordConflict,
    recordHeldUnits,
    // 裁决
    resolveConflicts,
    forceUnit,
  };
}
