/**
 * git 读取原语（app 层的公共小工具）。
 */
import { ok } from '../ports/git-port.js';

export { ok };

/** 取一个 blob 的内容（二进制安全）；失败返回 null */
export async function readBlob(git, sha) {
  if (!sha) return null;
  const r = await git(['cat-file', 'blob', sha], { binary: true, timeoutMs: 120000 });
  return ok(r) ? r.out : null;
}

/** 该路径在某个 ref 上是否存在 */
export async function existsAt(git, ref, relPath) {
  const r = await git(['cat-file', '-e', `${ref}:${relPath}`]);
  return ok(r);
}
