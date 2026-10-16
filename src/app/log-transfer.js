/**
 * 把 git 的 `--progress` 输出翻译成过程日志。
 *
 * 进度条每 1% 就写一行会把日志淹掉，所以只留完成态与汇总行。
 * 从旧 engine.js 的 logTransfer 逐行迁移。
 */

const INTERESTING = /^(remote:|Receiving objects|Resolving deltas|Writing objects|Compressing objects|Enumerating objects|Counting objects|Total |POST |Pushing|From |To )/i;

export function logTransfer(log, prefix, chunk) {
  const text = String(chunk || '');
  for (const line of text.split(/[\r\n]+/)) {
    const t = line.trim();
    if (!t) continue;
    if (!INTERESTING.test(t)) continue;
    const pct = /(\d+)%/.exec(t);
    if (pct && Number(pct[1]) < 100) continue;
    if (/\bdone\.?$/i.test(t) && pct && Number(pct[1]) < 100) continue;
    if (log.last()?.text === `${prefix}: ${t}`) continue;
    log.info(prefix, t);
  }
}
