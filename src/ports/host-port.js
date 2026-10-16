/**
 * HostPort —— DSH 自身的磁盘布局（只读为主，外加两处必要的可写动作）。
 *
 * 实现：[src/adapters/host-dsh/index.js](../adapters/host-dsh/index.js)。
 * 把"DSH 长什么样"集中在一处：会话日志的排布、工作区登记表、投影缓存、影子仓库位置。
 * 这样 domain 只处理形状，不必知道 `sessions/<slug>/<id>/session.v4.jsonl.zstd` 这套规则。
 *
 * 关键事实（实现必须照做）：
 *  - 会话目录名不一定带 `session-` 前缀，**表头行里的 id 才是权威**；
 *  - 一个会话目录里可能同时有 `session.jsonl.zstd` 与 `session.v4.jsonl.zstd`，取版本最高者；
 *  - 工作区登记表是 `storages/workspace.json` 的 `tables.workspaces[id] = { path, title, sessionIds }`，
 *    它**随仓库同步**（所以另一台机器能自动认出工作区）。
 *
 * @typedef {{id:string, slug:string, dirName:string, relDir:string, relLog:string,
 *            absLog:string, size:number, mtime:number, cwd:string, headerOk:boolean}} LocalSession
 * @typedef {{id:string, path:string, title:string, sessionIds:string[]}} WorkspaceRecord
 *
 * @typedef {object} HostPort
 * @property {(headerCache?:Map<string,object>) => LocalSession[]} listSessions
 * @property {(id:string) => string} readSessionTitle
 * @property {(id:string) => string} projCachePath
 * @property {() => WorkspaceRecord[]} workspaceRecords
 * @property {() => Map<string,string>} sessionToWorkspace      sessionId → workspaceId
 * @property {(wsId:string) => string} workspaceGitDir          <HOME>/workspace-repos/<id>.git
 */

/** 端口必须实现的方法名；由 tests/unit/ports.test.mjs 断言。 */
export const HOST_PORT_METHODS = [
  'listSessions', 'readSessionTitle', 'projCachePath',
  'workspaceRecords', 'sessionToWorkspace', 'workspaceGitDir',
];

export {};
