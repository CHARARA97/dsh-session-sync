/**
 * 普通文本文件的三路合并（用 git 自己的 merge-file）。
 *
 * 这正是旧插件「非本质冲突也不合并」的反面：非重叠改动能自动合上，
 * 只有真正重叠的部分才会停下来等裁决。
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * @param {{git:(args:string[],opts?:object)=>Promise<object>, fs:object, tmpDir:string}} deps
 * @returns {{merge:(rel:string, base:string, ours:string, theirs:string) => Promise<
 *   {ok:true,text:string}|{ok:false,reason:string,marked?:string}>}}
 */
export function createThreeWayMerge({ git, fs, tmpDir }) {
  async function merge(rel, baseText, oursText, theirsText) {
    const tag = randomUUID().slice(0, 8);
    const fBase = path.join(tmpDir, `${tag}.base`);
    const fOurs = path.join(tmpDir, `${tag}.ours`);
    const fTheirs = path.join(tmpDir, `${tag}.theirs`);
    try {
      fs.write(fBase, baseText ?? '');
      fs.write(fOurs, oursText ?? '');
      fs.write(fTheirs, theirsText ?? '');
      // --diff3 让冲突块同时给出三方内容；-p 输出到 stdout
      const r = await git(['merge-file', '-p', '--diff3', fOurs, fBase, fTheirs], { timeoutMs: 60000 });
      const text = String(r.out);
      if (r.code === 0) {
        // 合完必须是合法 JSON，否则等于把文件写坏
        if (/\.json$/i.test(rel)) {
          try { JSON.parse(text); } catch { return { ok: false, reason: 'json-invalid-after-merge' }; }
        }
        return { ok: true, text };
      }
      if (r.code > 0) return { ok: false, reason: 'text-overlap', marked: text };
      return { ok: false, reason: 'merge-file-failed' };
    } finally {
      for (const f of [fBase, fOurs, fTheirs]) {
        try { fs.unlink(f); } catch { /* ignore */ }
      }
    }
  }

  return { merge };
}
