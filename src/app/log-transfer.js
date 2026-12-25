/**
 * 把 git 的 `--progress` 输出翻译成过程日志，并把**未完成的进度**更新到
 * `log.transfer`（结构化快照），供界面显示。
 *
 * 进度条每 1% 就写一行会把日志淹掉，所以日志仍只留完成态与汇总行；
 * 但 `log.transfer` 每次都会更新 —— 这正是「传了几分钟一个字没变」的解药：
 * 日志不动，进度条在动，用户能看出是在传而不是卡死。
 * 从旧 engine.js 的 logTransfer 逐行迁移。
 */
import { parseTransferLine } from '../domain/transfer-progress.js';

const INTERESTING = /^(remote:|Receiving objects|Resolving deltas|Writing objects|Compressing objects|Enumerating objects|Counting objects|Total |POST |Pushing|From |To )/i;

export function logTransfer(log, prefix, chunk) {
  const text = String(chunk || '');
  for (const line of text.split(/[\r\n]+/)) {
    const t = line.trim();
    if (!t) continue;

    // 先记录进度（不写日志）：`\r` 刷新的每一帧都要更新快照，否则进度条只会在
    // 100% 时跳一下。
    const progress = parseTransferLine(t);
    if (progress) {
      log.transfer = { ...progress, prefix, at: Date.now() };
    }

    if (!INTERESTING.test(t)) continue;
    const pct = /(\d+)%/.exec(t);
    if (pct && Number(pct[1]) < 100) continue;
    if (/\bdone\.?$/i.test(t) && pct && Number(pct[1]) < 100) continue;
    if (log.last()?.text === `${prefix}: ${t}`) continue;
    log.info(prefix, t);
  }
}
