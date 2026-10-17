/**
 * 裁决分派 —— 把用户的选择按「哪一侧、哪个仓库」分给对应的落地实现。
 *
 * 为什么单独一层：分派本身有两条容易写错的规则
 *   1. **允许部分裁决**：没选的项原样写回 manifest，全部处理完才清记录；
 *   2. 更早版本记录的待裁决没有 `side` 字段，`delete-local` 只可能在推送侧产生，
 *      要据此补上，否则它会被当成取回侧冲突、送进不支持删除裁决的代码里。
 * 这两条与"怎么落地"无关，所以单独放，落地交给 pull-side / delivery-side。
 *
 * 工作区侧也在这里分派：按 `ws:<id>` 分组，各自在自己的影子仓库里落地。
 */
import { resolveWorkspacePath as domainResolveWorkspacePath } from '../../domain/paths.js';
import { assertChoice, caseCode, defaultSide } from '../../domain/cases.js';
import { pushIssue, formatIssues } from './issues.js';
import { MESSAGES } from '../../shared/messages.js';

/**
 * @param {{stores:object, host:object, fs:object, userHome:string|null,
 *          workspaceSync:Function|object|null, resolveWsPath?:Function,
 *          newLog:Function, currentCfg:Function,
 *          resolveInRepo:Function, resolveDeliveryUnits:Function}} deps
 */
export function createResolveDispatch({
  stores, host, fs, userHome, workspaceSync,
  resolveWsPath = domainResolveWorkspacePath,
  newLog, currentCfg, resolveInRepo, resolveDeliveryUnits,
}) {
  /**
   * 应用用户对冲突的裁决。
   *
   * 允许**部分裁决**：只处理这次选了处理方式的那几项，其余（以及尚未接线的工作区项）
   * 原样写回 manifest，全部处理完才清掉记录。
   *
   * @param {{pendingId:string, decisions:Array<{id:string, choice:string}>}} input
   * @returns {Promise<{ok:boolean, detail:{resolved:Array,both:Array,errors:Array},
   *                    remaining:number, log:Array, error?:string, outcome?:string}>}
   */
  async function resolveConflicts({ pendingId, decisions } = {}) {
    const pending = stores.listPending().find((p) => p.id === pendingId);
    if (!pending) return { ok: false, error: MESSAGES.PENDING_NOT_FOUND };

    const choiceMap = new Map((decisions || []).map((d) => [d.id, d.choice]));
    const all = pending.conflicts || [];
    const decided = all.filter((c) => choiceMap.has(c.id));
    const remaining = all.filter((c) => !choiceMap.has(c.id));
    if (!decided.length) {
      return { ok: false, outcome: 'needs-choice', error: MESSAGES.NO_CHOICE };
    }

    // ── 边界校验：在**动任何文件之前**把非法的 (情形, 裁决) 组合挡掉 ──
    //
    // 这一步以前不存在，代价是一个真实的数据丢失：推送侧对删除类情形用 `else` 兜底，
    // 于是「远端已删除、本机已修改」收到 `local`（本意是保留本机）时走成了
    // 「接受删除」，把本机文件删掉；而取回侧对同一输入却是"保留本机"。
    // 现在组合是否合法只由登记表决定，两侧不再各自解释。
    const invalid = [];
    for (const c of decided) {
      const choice = choiceMap.get(c.id);
      if (!caseCode(c.reason)) {
        // 用结构化的问题条目：带 RE-xx 代号与路径，便于从界面文字直达产生点
        pushIssue({ errors: invalid }, 'unknown-case', { path: c.path, detail: `情形「${c.reason}」` });
        continue;
      }
      try {
        assertChoice(c.reason, choice);
      } catch (e) {
        pushIssue({ errors: invalid }, 'invalid-choice', { path: c.path, detail: String(e?.message || e) });
      }
    }
    if (invalid.length) {
      // 一项都不处理 —— 部分执行会让"到底哪些生效了"变得无法解释
      return {
        ok: false,
        error: `裁决未执行（没有改动任何文件）：\n${formatIssues(invalid, '\n')}`,
        detail: { resolved: [], both: [], errors: invalid },
        remaining: all.length,
        log: [],
      };
    }

    const log = newLog();
    const cfg = currentCfg();
    const result = { resolved: [], both: [], errors: [] };

    // 更早版本记录的待裁决没有 side 字段。delete-local 只可能在推送侧产生，
    // 据此补上 —— 否则它会被当成取回侧冲突，送进不支持删除裁决的代码里。
    const sideOf = (c) => c.side || defaultSide(c.reason);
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
          pushIssue(result, 'workspace-missing', { path: repo });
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
          pushIssue(result, 'workspace-no-path', { path: repo });
          deferred.push(...list);
          continue;
        }
        if (!ws?.ensureMirror) {
          pushIssue(result, 'workspace-sync-missing', { path: repo });
          deferred.push(...list);
          continue;
        }
        const mirror = await ws.ensureMirror(record, real, cfg);
        if (!mirror.ok) {
          pushIssue(result, 'workspace-mirror-failed', { path: repo, detail: String(mirror.error) });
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
        return { ok: false, error: formatIssues(result.errors), detail: result, remaining: deferred.length, log: log.all() };
      }
      return { ok: true, detail: result, remaining: deferred.length, log: log.all() };
    } catch (e) {
      return { ok: false, error: String(e?.message || e), detail: result, log: log.all() };
    }
  }

  return { resolveConflicts };
}
