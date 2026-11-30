/**
 * 「范围」的真实含义。
 *
 * scope 只决定**哪些改动被提交进本端历史**（推送前的那一步 git add / git commit）。
 * 一旦提交，下一次推送就会交付它们 —— 与本次 scope 无关。
 * 这是必须的：交付提交的父提交包含本机 HEAD，如果交付树故意排除某个已提交的改动，
 * 本机后续快进到该交付提交时，那个改动会被**回退**掉。
 */
import path from 'node:path';
import { normRel } from '../shared/paths.js';

/**
 * 把范围翻译成一串主仓库相对路径。
 * all → 整个仓库；session → 选中会话的目录 + 投影缓存 + 工作区登记表 + 附件对象。
 *
 * 附件对象必须一起搬：会话日志里的图片/文件 block 只存内容寻址的 `attachmentId`，
 * 真实字节在 `attachments/v1/{objects,file-objects}` 下。少搬它们，换机后 DSH 每次
 * 构造请求都要读历史里的图片 → `AttachmentError(ATTACHMENT_NOT_FOUND)`，而该错误会被
 * 上层包装成 `TRANSPORT`，用户看到的是"传输失败"、重试永远失败。
 *
 * `attachmentPathsOf` 由调用方注入（domain 不读盘）：返回 `{ paths, missing }`，
 * 其中 `missing` 是本机已经不存在的附件 sha256 —— 这些必须**显式报告**，
 * 否则用户会以为推送成功、到新机才发现会话打不开。
 */
export function resolveMainPaths({ scope, sessionIds }, { sessions, home, exists, projCachePath, attachmentPathsOf }) {
  if (scope === 'all') return { mode: 'all', paths: [], sessionIds: [], attachments: { total: 0, missing: [] } };

  const ids = Array.isArray(sessionIds) ? sessionIds.filter(Boolean) : [];
  if (!ids.length) throw new Error('请选择至少一个会话，或改为「全部会话」。');

  const picked = sessions.filter((s) => ids.includes(s.id));
  const paths = new Set();
  const found = new Set();
  const missingAttachments = [];
  let attachmentTotal = 0;
  for (const s of picked) {
    found.add(s.id);
    paths.add(s.relDir);
    const pc = projCachePath(s.id);
    if (pc && exists(pc)) paths.add(normRel(path.relative(home, pc)));

    const att = attachmentPathsOf ? attachmentPathsOf(s) : null;
    if (att) {
      for (const rel of att.paths || []) paths.add(rel);
      for (const sha of att.missing || []) missingAttachments.push(sha);
      attachmentTotal += (att.paths || []).length + (att.missing || []).length;
    }
  }
  paths.add('storages/workspace.json');

  const missing = ids.filter((id) => !found.has(id));
  return {
    mode: 'session',
    paths: [...paths],
    sessionIds: [...found],
    missing,
    attachments: { total: attachmentTotal, missing: missingAttachments },
  };
}

/** 提交信息里那句"范围" */
export function describeScope(opts, scope) {
  if (opts.scope === 'all') return '全部会话';
  const n = scope?.sessionIds?.length ?? (opts.sessionIds || []).length;
  return `${n} 个会话`;
}

/**
 * 选中会话 → 需要同步的工作区；未选会话则全部工作区。
 * 无归属会话时返回空表 —— 不能因为"选了会话"就把所有工作区都同步一遍。
 */
export function workspaceTargets(opts, workspaces, ownerOf) {
  if (opts.includeWorkspaceAll || opts.scope === 'all') return workspaces;
  if (Array.isArray(opts.workspaceIds) && opts.workspaceIds.length) {
    return workspaces.filter((w) => opts.workspaceIds.includes(w.id));
  }
  const ids = Array.isArray(opts.sessionIds) ? opts.sessionIds : [];
  const wanted = new Set(ids.map((s) => ownerOf(s)).filter(Boolean));
  if (!wanted.size) return [];
  return workspaces.filter((w) => wanted.has(w.id));
}
