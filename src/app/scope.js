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
 * all → 整个仓库；session → 选中会话的目录 + 投影缓存 + 工作区登记表。
 */
export function resolveMainPaths({ scope, sessionIds }, { sessions, home, exists, projCachePath }) {
  if (scope === 'all') return { mode: 'all', paths: [], sessionIds: [] };

  const ids = Array.isArray(sessionIds) ? sessionIds.filter(Boolean) : [];
  if (!ids.length) throw new Error('请选择至少一个会话，或改为「全部会话」。');

  const picked = sessions.filter((s) => ids.includes(s.id));
  const paths = new Set();
  const found = new Set();
  for (const s of picked) {
    found.add(s.id);
    paths.add(s.relDir);
    const pc = projCachePath(s.id);
    if (pc && exists(pc)) paths.add(normRel(path.relative(home, pc)));
  }
  paths.add('storages/workspace.json');

  const missing = ids.filter((id) => !found.has(id));
  return { mode: 'session', paths: [...paths], sessionIds: [...found], missing };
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
