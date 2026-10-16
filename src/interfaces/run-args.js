/**
 * 运行参数归一化 —— **唯一**的 scope 默认值定义。
 *
 * 修掉的旧毛病：HTTP 路由的 scope 默认是 'session'（[旧 index.js:409]），
 * 而 agent 工具默认是 'all'（[旧 index.js:678]），工具描述里还写着"默认 all"。
 * 同一个 API 有两个默认语义，早晚出错。现在两处都走这里。
 */

/** @returns {{direction:'push'|'pull', scope:'all'|'session', sessionIds:string[],
 *             includeWorkspace:boolean, workspaceIds:string[], reason:string}} */
export function normalizeRunArgs(body = {}, defaultReason = 'web') {
  return {
    direction: body.direction === 'pull' ? 'pull' : 'push',
    // 默认 all：与 agent 工具原本的文档一致；scope=session 且不给 id 时
    // 引擎会明确报错「请选择至少一个会话」，不会静默什么都不做。
    scope: body.scope === 'session' ? 'session' : 'all',
    sessionIds: Array.isArray(body.sessionIds) ? body.sessionIds.map(String) : [],
    includeWorkspace: body.includeWorkspace === true,
    workspaceIds: Array.isArray(body.workspaceIds) ? body.workspaceIds.map(String) : [],
    reason: typeof body.reason === 'string' ? body.reason : defaultReason,
  };
}
