/**
 * 只读的 git 查询（多处在用，抽成一处）。
 */
import path from 'node:path';
import { normRel } from '../shared/paths.js';
import { treeIndex } from './snapshot.js';
import { ok } from '../ports/git-port.js';

/** 远端分支上的文件树：relPath → blob sha */
export async function remoteTree(git, branch) {
  const ref = `refs/remotes/origin/${branch}`;
  const head = await git(['rev-parse', '--verify', ref]);
  if (!ok(head)) return { exists: false, head: null, files: new Map() };
  const files = new Map();
  const r = await git(['ls-tree', '-r', '-z', ref], { timeoutMs: 300000 });
  if (ok(r)) {
    for (const rec of String(r.out).split('\0')) {
      if (!rec) continue;
      const tab = rec.indexOf('\t');
      if (tab < 0) continue;
      const meta = rec.slice(0, tab).split(' ');
      files.set(normRel(rec.slice(tab + 1)), meta[2]);
    }
  }
  return { exists: true, head: String(head.out).trim(), files };
}

/** 远端分支的 path → {sha, mode}（与 treeIndex 同形） */
export function remoteTreeIndex(git, branch) {
  return treeIndex(git, `refs/remotes/origin/${branch}`);
}

/**
 * 本机文件的内容 sha —— 与 remoteTree 的 sha 可直接比较。
 * `exists` 由调用方注入（app 不直接读盘）。
 */
export async function localBlobShas(git, root, relPaths, exists) {
  const out = new Map();
  const list = relPaths.filter((p) => p && exists(path.join(root, p)));
  if (!list.length) return out;
  // git hash-object 支持一次传多个文件，输出与输入同序
  const CHUNK = 200;
  for (let i = 0; i < list.length; i += CHUNK) {
    const slice = list.slice(i, i + CHUNK);
    const r = await git(['hash-object', '--', ...slice], { timeoutMs: 60000 });
    if (!ok(r)) continue;
    const shas = String(r.out).trim().split('\n');
    slice.forEach((p, idx) => { if (shas[idx]) out.set(p, shas[idx].trim()); });
  }
  return out;
}
