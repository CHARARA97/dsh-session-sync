/**
 * 取回侧的裁决物化：在 MERGE_HEAD 的基础上按选择逐项落地。
 *
 * 为什么单独一层：这是唯一需要「重新走一次合并、让 git 重新产生冲突」的地方，
 * 与推送侧（重跑交付计划）是完全不同的机制。合在一起读的人会以为两边对称，
 * 其实一边是 git 工作树操作、一边是对象层交付。
 *
 * `snapshotLocal` 也放在这里：它只在"取回前的本机快照"这一个场景被调用，
 * 是这条路径的私有前置步骤。
 */
import path from 'node:path';
import { normRel } from '../../shared/paths.js';
import { ts, clip } from '../../shared/format.js';
import { decisionKey } from '../../domain/decisions.js';
import { DELETE_REASONS } from '../../domain/unit.js';
import { EFFECTS, effectOf, caseCode } from '../../domain/cases.js';
import { ok } from '../git.js';
import { pushIssue } from './issues.js';

/**
 * @param {{git:object, fs:object, home:string,
 *          repoSetup:object, branchOf:Function, newSessionId:Function,
 *          conflictStore:object, prefs:object}} deps
 */
export function createPullSide({
  git, fs, home, repoSetup, branchOf, newSessionId, conflictStore, prefs,
}) {
  const { copyPendingFile, duplicateSessionToDisk, registerSessionInWorkspace } = conflictStore;
  const { setUnitDecision } = prefs;

  /** 取回前的本机快照（只提交，不推送）—— 实现只有一处：repo-setup.js 的 snapshotLocalState */
  async function snapshotLocal(log, gitFn, cfg, kindLabel) {
    if (!repoSetup?.snapshotLocalState) throw new Error('createResolver 需要注入 repoSetup');
    return repoSetup.snapshotLocalState(log, cfg, { gitFor: gitFn, kindLabel });
  }

  /**
   * 取回侧（main → 本机）的裁决物化：在 MERGE_HEAD 的基础上按选择逐项落地。
   * 重新走一次合并，让 git 重新产生这些冲突，然后 `--ours` / `--theirs` / 复制留档，
   * 最后清理未合并项并提交 —— 绝不把冲突标记提交进去。
   */
  /**
   * 「两版均保留」的落地。
   *
   * 以前这里是 46 行、缩进错位的嵌套 if/else（内层 if 比外层缩进还浅），
   * 读起来像两个独立分支。会话日志与普通文件的共同点只有「保留本机版本」，
   * 之后的动作毫无交集，所以拆成两条早退路径。
   */
  async function applyBoth({ log, gitFn, c, pending, workdir, mergeStarted, result, kindLabel, label, rel }) {
    async function keepLocal() {
      if (!mergeStarted) return;
      await gitFn(['checkout', '--ours', '--', rel]);
      await gitFn(['add', '--', rel]);
    }

    if (c.kind === 'session-log' && c.sessionId) {
      await keepLocal();
      const imported = await importRemoteSession({ log, gitFn, c, pending });
      if (!imported) {
        pushIssue(result, 'import-session-failed', { path: rel });
        log.error('resolve', `${rel}: 无法导入远端会话，「两版均保留」失败。`);
        return;
      }
      log.info('resolve', `${kindLabel} 会话 ${label}：本机版本保留，远端版本已导入为新会话 ${imported.id}。`);
      result.both.push({ id: c.id, newSessionId: imported.id, newPath: imported.rel });
      return;
    }

    await keepLocal();
    // 没有留档远端版本就没法"另存一份"—— 明确报错，绝不让 path.join(null) 抛出来
    if (!c.theirsCopy) {
      pushIssue(result, 'no-theirs-copy', { path: rel, detail: '请改用其他裁决' });
      log.error('resolve', `${rel}：没有留存远端版本，「两版均保留」不可用。`);
      return;
    }
    const copyRel = rel + `.remote-${ts()}`;
    copyPendingFile(pending, c.theirsCopy, path.join(workdir, copyRel));
    await gitFn(['add', '-f', '--', copyRel]);
    log.info('resolve', `${kindLabel} ${rel}：本机版本保留，远端版本另存为 ${copyRel}。`);
    result.both.push({ id: c.id, newPath: copyRel });
  }

  /**
   * 把远端版本另存为一个新会话。
   * 失败返回 null —— 原因可能是读不到留档、写盘失败或 `git add` 失败，
   * 所以只在这里记一条真实原因，界面上那句概括交给调用方。
   * @returns {Promise<{id:string, rel:string}|null>}
   */
  async function importRemoteSession({ log, gitFn, c, pending }) {
    try {
      const theirsBuf = c.theirsCopy ? fs.read(path.join(pending.dir, c.theirsCopy)) : null;
      if (!theirsBuf) return null;
      const newId = newSessionId();
      const newPath = duplicateSessionToDisk(theirsBuf, newId, path.basename(c.path));
      if (!newPath) return null;
      const newRel = normRel(path.relative(home, newPath));
      await gitFn(['add', '-f', '--', newRel]);
      registerSessionInWorkspace(c.sessionId, newId);
      return { id: newId, rel: newRel };
    } catch (e) {
      log.warn('resolve', `${c.path}: 导入远端会话时出错：${String(e?.message || e)}`);
      return null;
    }
  }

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

        const effect = effectOf(c.reason, choice);
        const isDelete = DELETE_REASONS.includes(String(c.reason));

        // 删除类的决定必须记住：删除只在推送侧被真正交付，
        // 不记的话这里只是把路径从索引里摘掉，远端始终没收到删除，下次还会重问。
        if (isDelete) setUnitDecision(decisionKey(repo, rel), choice === 'delete' ? 'delete' : 'keep');

        if (effect === EFFECTS.KEEP_LOCAL) {
          if (mergeStarted) { await gitFn(['checkout', '--ours', '--', rel]); await gitFn(['add', '--', rel]); }
          log.info('resolve', `${kindLabel} ${rel}${c.title ? ` ${label}` : ''}：保留本机版本。`);
          result.resolved.push({ id: c.id, choice });
          continue;
        }

        if (effect === EFFECTS.TAKE_REMOTE) {
          if (mergeStarted) { await gitFn(['checkout', '--theirs', '--', rel]); await gitFn(['add', '--', rel]); }
          else if (c.theirsCopy) copyPendingFile(pending, c.theirsCopy, path.join(workdir, rel));
          log.info('resolve', `${kindLabel} ${rel}${c.title ? ` ${label}` : ''}：采用远端版本。`);
          result.resolved.push({ id: c.id, choice });
          continue;
        }

        // 删除在取回侧只做两件事：不再跟踪它 / 记下决定。
        // 真正的"把删除交付到远端"发生在下一次推送（见 delivery-side 的 PUSH_DELETE）。
        if (effect === EFFECTS.PUSH_DELETE || effect === EFFECTS.ACCEPT_DELETE) {
          await gitFn(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', rel]);
          log.info('resolve', `${kindLabel} ${rel}：已按裁决不再跟踪它，删除将在下次推送时交付给远端。`);
          result.resolved.push({ id: c.id, choice });
          continue;
        }

        if (effect === EFFECTS.KEEP_AS_IS) {
          // 双方都保持现状：不 checkout、不 rm —— 旧实现会在这里对"远端已不存在"的路径
          // 执行 `checkout <ref> -- <path>` 并静默失败，看着像做了什么其实什么都没做。
          log.info('resolve', `${kindLabel} ${rel}：双方保持现状。`);
          result.resolved.push({ id: c.id, choice });
          continue;
        }

        if (effect === EFFECTS.BOTH) {
          await applyBoth({ log, gitFn, c, pending, workdir, mergeStarted, result, kindLabel, label, rel });
          result.resolved.push({ id: c.id, choice });
          continue;
        }

        // 走到这里说明登记表与实现不同步（入口校验已经挡掉非法组合）
        pushIssue(result, 'no-side-impl', { path: rel, detail: `${caseCode(c.reason)} / ${choice}` });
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
            pushIssue(result, 'commit-failed', { detail: String(err) });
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
          if (!ok(cm)) pushIssue(result, 'commit-failed', { detail: clip(cm.err || cm.out) });
          else log.done('resolve', `${kindLabel} 已提交裁决结果。`);
        }
      }
    } catch (e) {
      pushIssue(result, 'resolve-failed', { detail: String(e?.message || e) });
      try { if (fs.exists(mergeHeadPath)) await gitFn(['merge', '--abort']); } catch { /* ignore */ }
    }
  }

  return { resolveInRepo, snapshotLocal };
}
