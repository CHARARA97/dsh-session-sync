/**
 * git 读取原语（app 层唯一的只读 git 工具集）。
 *
 * 为什么存在：`push` / `pull` / `status` / 裁决 都要问同样几个只读问题
 * ——「这个 blob 是什么」「这个路径在某个 ref 上存在吗」「远端树长什么样」
 * 「本机这几个文件的内容 sha 是什么」。收在一处，`ok` 也只有一份判定。
 *
 * 由原来的 `git-read.js` 与 `git-queries.js` 合并而来（两个文件都只被 app 内部
 * 当作工具用，拆成两个反而要来回找）。本模块不写任何东西、不碰工作树。
 */
import path from 'node:path';
import { normRel } from '../shared/paths.js';
import { ok } from '../ports/git-port.js';
export { ok };

/** 取一个 blob 的内容（二进制安全）；失败返回 null */
export async function readBlob(git, sha) {
  if (!sha) return null;
  const r = await git(['cat-file', 'blob', sha], { binary: true, timeoutMs: 120000 });
  return ok(r) ? r.out : null;
}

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
