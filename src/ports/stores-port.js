/**
 * StoresPort —— 插件自己的持久化状态。
 *
 * 实现：[src/adapters/stores-file/index.js](../adapters/stores-file/index.js)。
 *
 * 这一层把"哪些状态是**本机专属**、哪些随仓库走"钉死在一个地方：
 *  - `chat-sync.json`（`<HOME>/chat-sync.json`）**随仓库同步**；
 *  - `dsh-sync.json`（旧插件）**只读继承**，永不写回；
 *  - `.chat-sync/` 下的一切（ignore / pending / session-backup / gitlinks）**永不入交付树**；
 *     因为 A 机器的忽略或裁决若跟着同步，会静默改变 B 机器的行为。
 *
 * @typedef {{id:string, dir:string, conflicts:object[], _n:number}} PendingStore
 * @typedef {{sessions:string[], workspaces:string[],
 *            workspaceFiles:Record<string,string[]>,
 *            decisions:Record<string,{choice:string,at:number}>}} IgnoreConfig
 *
 * @typedef {object} StoresPort
 * @property {string} home
 * @property {() => string} configPath            <HOME>/chat-sync.json
 * @property {() => string} legacyConfigPath      <HOME>/dsh-sync.json（只读）
 * @property {() => object} loadConfig            默认值 < 旧文件连接字段 < chat-sync.json < 插件参数
 * @property {(patch:object) => object} writeConfig
 * @property {() => string} ignoreConfigPath      <HOME>/.chat-sync/ignore.json
 * @property {() => IgnoreConfig} loadIgnore
 * @property {(patch:object) => IgnoreConfig} writeIgnore
 * @property {() => string} tmpDir                <HOME>/.chat-sync/tmp（三路合并的临时文件）
 * @property {() => string} pendingRoot           <HOME>/.chat-sync/pending
 * @property {() => PendingStore} createPending   只在**真有冲突**时落盘（不产生空目录垃圾）
 * @property {(store:PendingStore, fileName:string, data:Buffer|string) => string} addPendingFile
 *   把冲突的远端版本单独落盘，返回相对 store.dir 的 posix 路径。
 *   目录按需创建 —— 没有冲突就不会留下空目录。
 * @property {(store:PendingStore) => object} savePending      写 manifest.json（无冲突则不落盘）
 * @property {() => Array<object>} listPending                 按 createdAt 降序，含 dir
 * @property {(id:string) => void} clearPending
 * @property {(repo:string, relPath:string) => boolean} clearPendingForPath
 * @property {(stamp?:string) => string} backupDir             <HOME>/.chat-sync/session-backup/<时间戳>
 * @property {() => Record<string,string>} workspacePathOverrides
 * @property {(id:string, p:string|null) => string|null} setWorkspacePathOverride
 * @property {(wsId:string) => string[]} knownGitlinks
 * @property {(wsId:string, list:string[]) => void} rememberGitlinks
 */

/** 端口必须实现的方法名；由 tests/unit/ports.test.mjs 断言。 */
export const STORES_PORT_METHODS = [
  'configPath', 'legacyConfigPath', 'loadConfig', 'writeConfig',
  'ignoreConfigPath', 'loadIgnore', 'writeIgnore',
  'tmpDir', 'pendingRoot', 'createPending', 'addPendingFile', 'savePending', 'listPending',
  'clearPending', 'clearPendingForPath',
  'backupDir', 'workspacePathOverrides', 'setWorkspacePathOverride',
  'knownGitlinks', 'rememberGitlinks',
];

export {};
