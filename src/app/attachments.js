/**
 * 会话日志的附件齐全性检查（app 层，允许读盘）。
 *
 * 为什么单独成模块：推送要知道"哪些附件对象要一起搬、哪些本机根本没有"，
 * 取回要知道"远端带回来的会话里有没有仍然读不到的附件"。两处用的是同一套
 * 解析与存在性判定，写两遍迟早会漂移。
 *
 * 附件缺失的后果值得重复一遍：DSH 每次构造请求都要读历史里的图片，
 * 读不到就抛 `AttachmentError(ATTACHMENT_NOT_FOUND)`，而该错误被上层统一
 * 包装成 `LlmError("...transport failed", "TRANSPORT")` —— 用户看到的是
 * "传输失败"，与真实原因毫无关系，排查成本极高。所以任何"带不过去"的情况
 * 都必须在同步阶段显式说出来。
 */
import path from 'node:path';
import { attachmentRefsFromLog, attachmentRelCandidates } from '../domain/session-attachments.js';

/** 会话日志的相对文件名候选（压缩 / 未压缩）。 */
const LOG_SUFFIXES = ['session.v4.jsonl.zstd', 'session.v4.jsonl'];

/**
 * 读一份会话日志的文本。读不到或解不开一律返回 null —— 调用方据此跳过，
 * 绝不因为一份坏日志让整次同步失败。
 * @returns {string|null}
 */
function readSessionLogText(home, relDir, fs, zstd) {
  let buf = null;
  for (const suffix of LOG_SUFFIXES) {
    buf = fs.read(path.join(home, relDir, suffix));
    if (buf) break;
  }
  if (!buf) return null;
  try {
    return zstd && zstd.isZstd(buf) ? (zstd.decode(buf)?.toString('utf8') ?? null) : buf.toString('utf8');
  } catch {
    return null;
  }
}

/**
 * 一次会话引用了哪些附件对象，其中哪些本机没有。
 * @returns {{paths:string[], missing:string[], refs:number}}
 */
export function collectAttachments(home, session, fs, zstd) {
  const empty = { paths: [], missing: [], refs: 0 };
  const text = readSessionLogText(home, session.relDir, fs, zstd);
  if (!text) return empty;

  const refs = attachmentRefsFromLog(text);
  const out = { paths: [], missing: [], refs: refs.size };
  for (const [sha256, kind] of refs) {
    const hit = attachmentRelCandidates(sha256, kind).find((rel) => fs.exists(path.join(home, rel)));
    if (hit) out.paths.push(hit);
    else out.missing.push(sha256);
  }
  return out;
}

/**
 * 一批会话目录里，仍然读不到的附件对象（去重、保序）。
 *
 * 取回方向用它做收尾核对：合并完远端改动后，凡是远端带回来但附件没跟着
 * 到位的会话，都必须在这里露出来。
 *
 * @param {string} home
 * @param {Iterable<string>} relDirs 会话目录（相对 home）
 * @param {object} fs
 * @param {object} zstd
 * @returns {{sessions:number, missing:string[], bySession:Map<string,string[]>}}
 */
export function attachmentsMissingFor(home, relDirs, fs, zstd) {
  const missing = [];
  const seen = new Set();
  const bySession = new Map();
  const visited = new Set();
  let sessions = 0;
  for (const relDir of relDirs) {
    // 同一个会话可能被多个单元引用（日志 + 缓存落在同一目录），只算一次
    if (visited.has(relDir)) continue;
    visited.add(relDir);
    const got = collectAttachments(home, { relDir }, fs, zstd);
    if (!got.refs) continue;
    sessions += 1;
    if (!got.missing.length) continue;
    bySession.set(relDir, got.missing);
    for (const sha of got.missing) {
      if (seen.has(sha)) continue;
      seen.add(sha);
      missing.push(sha);
    }
  }
  return { sessions, missing, bySession };
}
