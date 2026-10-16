/**
 * DSH 磁盘布局的**形状**知识（纯函数）。
 *
 * 这里只回答"这个名字是不是会话日志""由 cwd 推出的目录名是什么"这类问题，
 * 不碰文件系统 —— 真正读盘的事在 adapters/host-dsh 里。
 * 放在 shared 而不是 domain，是因为它同时被 domain 与 adapters 使用。
 */
import { normRel } from './paths.js';

/** 会话日志文件名：session.jsonl / session.v4.jsonl / 各自 .zstd */
export const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/i;

/**
 * 会话日志文件的优先级：版本号大的优先，未压缩优先
 * （与 DSH 自身的扫描顺序一致）。
 */
export function sessionLogRank(name) {
  const m = SESSION_LOG_RE.exec(name);
  if (!m) return -1;
  const ver = m[1] ? Number(m[1]) : 0;
  const zstd = /\.zstd$/i.test(name) ? 0 : 1;
  return ver * 10 + zstd;
}

/**
 * 由会话 cwd 推导它所在的 sessions 子目录名。
 * 规则（观察所得）：去掉前导 `/`，`/` → `-`，其余非 [A-Za-z0-9-] 字符写成
 * `~` + 大写 UTF-16 码元十六进制，整体用 `--` 包裹。
 * 例：/home/me/实验报告 → --home-me-~5B9E~9A8C~62A5~544A--
 */
export function sessionSlugFromCwd(cwd) {
  const s = String(cwd ?? '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  let out = '';
  for (const ch of s) {
    if (/[A-Za-z0-9-]/.test(ch)) out += ch;
    else if (ch === '/') out += '-';
    else {
      const code = ch.codePointAt(0);
      out += '~' + code.toString(16).toUpperCase().padStart(4, '0');
    }
  }
  return '--' + out + '--';
}

/** 会话投影缓存（标题 / cwd 的可再生缓存，也是跨机还原归属关系的线索） */
export function projCacheRel(id) {
  return `storages/session_projcache/sessions/${String(id)}.json`;
}

/** 是不是会话日志（含目录前缀判断） */
export function isSessionLogRel(rel) {
  const p = normRel(rel);
  const base = p.split('/').pop() || '';
  return SESSION_LOG_RE.test(base) && /^sessions\//.test(p);
}

/** storages/session_projcache/sessions/<id>.json → <id> */
export function sessionCacheIdOf(rel) {
  const m = /^storages\/session_projcache\/sessions\/(.+)\.json$/i.exec(normRel(rel));
  return m ? m[1] : null;
}

/** sessions/<slug>/<id>/... → <id> */
export function sessionIdOfPath(rel) {
  const m = /^sessions\/[^/]+\/([^/]+)\//.exec(normRel(rel));
  return m ? m[1] : null;
}

/**
 * DSH 自己会重建的派生数据。规格里唯一的"自动裁决例外"：
 * 两边都改时直接取本机，避免给每个可自动合并的会话都多加一条无意义的裁决项。
 */
export function isRegenerableCache(rel) {
  return normRel(rel).startsWith('storages/session_projcache/');
}

/** `session-1a2b3c4d-...` → `1a2b3c4d`（界面上短 id） */
export function shortId(id) {
  const s = String(id || '');
  const m = /([0-9a-f]{8})-[0-9a-f]{4}/i.exec(s);
  return m ? m[1] : s.slice(0, 12);
}
