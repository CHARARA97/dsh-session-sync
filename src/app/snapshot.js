/**
 * 读快照 —— **唯一**把 git 世界翻译成 domain 能吃的形状的地方。
 *
 * 输出的 RepoSnapshot 是纯数据：
 *   { repo, base, localHead, remoteHead, treeB/treeL/treeR, units, decisions, forced }
 * 之后 plan.js 只跟它打交道，push / pull / 裁决 都从这里出发。
 *
 * 一个刻意的修正：旧实现在「无共同历史」时把 base 置为 null，随后仍然拿 null 去
 * 调 `git diff`，spawn 抛错被吞掉、返回空表 —— 于是**所有单元都消失了**，
 * 全靠后面 `git merge` 的未合并集合兜底。这里改成显式按两棵树求并集，
 * 让 A6/A7/A8 真正参与判定（这正是 design-sync-model.md 第 7 节写的意图）。
 */
import { classifyState } from '../domain/classify.js';
import { unitKindOf } from '../domain/unit.js';
import { normRel } from '../shared/paths.js';

export function ok(r) { return Boolean(r) && r.code === 0; }

/** 一次 ls-tree 拿到整个 ref 的 path → {sha, mode}，避免逐文件起 git 进程 */
export async function treeIndex(git, ref) {
  const map = new Map();
  const r = await git(['ls-tree', '-r', '-z', ref], { timeoutMs: 300000 });
  if (!ok(r)) return map;
  for (const rec of String(r.out).split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const meta = rec.slice(0, tab).split(' ');
    map.set(normRel(rec.slice(tab + 1)), { sha: meta[2], mode: meta[0] });
  }
  return map;
}

/** from 与 to 之间改动的路径 → 状态字母（A/M/D/T） */
export async function changedPaths(git, from, to) {
  const out = new Map();
  if (!from || !to) return out;
  const r = await git(['diff', '--name-status', '--no-renames', '-z', from, to], { timeoutMs: 300000 });
  if (!ok(r)) return out;
  const parts = String(r.out).split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const st = parts[i];
    const p = parts[i + 1];
    if (!st || !p) continue;
    out.set(normRel(p), st[0]);
  }
  return out;
}

/**
 * @param {{git:(args:string[],opts?:object)=>Promise<object>, ref:string, repo:string,
 *          ignore?:(path:string)=>boolean, decisions?:Map<string,object>,
 *          forced?:Map<string,string>, onNote?:(level:string,text:string)=>void}} deps
 * @returns {Promise<{ok:true, noRemote?:boolean, noLocal?:boolean, unrelated?:boolean,
 *                    base?:string, localHead?:string, remoteHead?:string, snapshot?:object}
 *           | {ok:false, error:string}>}
 */
export async function readSnapshot({
  git, ref, repo, ignore = () => false, decisions = new Map(), forced = new Map(), onNote = () => {},
}) {
  const remoteHeadRes = await git(['rev-parse', '--verify', ref]);
  if (!ok(remoteHeadRes)) return { ok: true, noRemote: true };
  const remoteHead = remoteHeadRes.out.trim();

  const localHeadRes = await git(['rev-parse', '--verify', 'HEAD']);
  if (!ok(localHeadRes)) return { ok: true, noRemote: false, noLocal: true, remoteHead };
  const localHead = localHeadRes.out.trim();

  // 没有共同祖先时**不能假装知道谁改了什么**：三方比较不成立。
  // base 置空 → "两边都有且内容不同"落到 A8，由内容层尝试合并，合不了再交给人裁决。
  const mb = await git(['merge-base', localHead, remoteHead]);
  const unrelated = !ok(mb);
  const base = unrelated ? null : mb.out.trim();
  if (unrelated) onNote('info', '本机与远端无共同历史，按「双方各自新增」逐条处理。');

  const [treeB, treeL, treeR] = await Promise.all([
    unrelated ? Promise.resolve(new Map()) : treeIndex(git, base),
    treeIndex(git, localHead),
    treeIndex(git, remoteHead),
  ]);

  let paths;
  if (unrelated) {
    // 没有 base：出现的路径非"本机独有"即"双方都有"，删除无从谈起
    paths = [...new Set([...treeL.keys(), ...treeR.keys()])];
  } else {
    const [mine, theirs] = await Promise.all([
      changedPaths(git, base, localHead),
      changedPaths(git, base, remoteHead),
    ]);
    paths = [...new Set([...mine.keys(), ...theirs.keys()])];
  }
  paths.sort();

  const units = [];
  for (const p of paths) {
    if (ignore(p)) {
      units.push({ path: p, state: 'IGNORED' });
      continue;
    }
    const b = treeB.get(p) || null;
    const l = treeL.get(p) || null;
    const r = treeR.get(p) || null;
    units.push({ path: p, state: classifyState(b, l, r), base: b, ours: l, theirs: r, kind: unitKindOf(p) });
  }

  return {
    ok: true,
    unrelated,
    base,
    localHead,
    remoteHead,
    snapshot: { repo, base, localHead, remoteHead, treeB, treeL, treeR, units, decisions, forced },
  };
}
