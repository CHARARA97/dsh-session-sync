# 工程架构

> 逻辑规格见 [design-sync-model.md](design-sync-model.md)，实战笔记见 [HANDOFF.md](HANDOFF.md)。
> 本文只讲**代码怎么放、依赖往哪走、每个模块负责什么**。

## 0. 一句话

**纯 domain 核判定，app 用例编排，adapters 干脏活，interfaces 只是门面。**
所有"该怎么做"的决策是纯函数；所有 IO 在适配器里；push、pull、裁决共用同一份计划。

## 1. 分层与依赖方向

```
interfaces ──► app ──► domain          domain 只依赖自己（零 IO、零 node: 内置模块）
     │           │
     │           ▼
     │        ports  ◄── adapters
     └──► composition ──► 全部（唯一允许"什么都知道"的地方）
```

规则（由 [tests/unit/dependency-rules.test.mjs](../tests/unit/dependency-rules.test.mjs) 断言）：

1. `src/domain/**` 不得 import `src/adapters/**`、`src/app/**`、`src/interfaces/**`，
   也不得 import 任何 `node:` 内置模块或第三方包。**纯函数、纯数据。**
2. `src/app/**` 只 import `src/domain/**`、`src/ports/**`、`src/shared/**`。
   不得 import `src/adapters/**`（适配器由 composition 注入）。
3. `src/adapters/**` 只 import `src/ports/**`（实现它）与 `src/shared/**`。
4. `src/interfaces/**` 只 import `src/app/**`、`src/ports/**`、`src/shared/**`
   （由 composition 把已装配的用例交给它）。
5. 只有 `src/composition/**` 可以 import 适配器并完成装配。

## 2. 目录（实际结构）

```
index.js
client.js
package.json
cordis.patch.yml
src/
   ├─ adapters/
   │  ├─ fs-node/
   │  │  └─ index.js
   │  ├─ git-cli/
   │  │  └─ index.js
   │  ├─ host-dsh/
   │  │  └─ index.js
   │  ├─ process/
   │  │  └─ exec.js
   │  ├─ reporter/
   │  │  └─ index.js
   │  ├─ stores-file/
   │  │  └─ index.js
   │  └─ zstd-node/
   │     └─ index.js
   ├─ app/
   │  ├─ conflicts/
   │  │  ├─ delivery-side.js
   │  │  ├─ force.js
   │  │  ├─ index.js
   │  │  ├─ pull-side.js
   │  │  ├─ resolve.js
   │  │  └─ store.js
   │  ├─ delivery/
   │  │  ├─ commit.js
   │  │  └─ deliver.js
   │  ├─ workspaces/
   │  │  ├─ ignore-file.js
   │  │  ├─ index.js
   │  │  ├─ mirror.js
   │  │  ├─ pull.js
   │  │  └─ push.js
   │  ├─ align.js
   │  ├─ git.js
   │  ├─ log-transfer.js
   │  ├─ prefs.js
   │  ├─ pull.js
   │  ├─ push.js
   │  ├─ repo-setup.js
   │  ├─ run-manager.js
   │  ├─ scope.js
   │  ├─ session-repair.js
   │  ├─ snapshot.js
   │  ├─ status.js
   │  └─ text-merge.js
   ├─ composition/
   │  └─ create-engine.js
   ├─ domain/
   │  ├─ classify.js
   │  ├─ decisions.js
   │  ├─ ignore.js
   │  ├─ merge-policy.js
   │  ├─ paths.js
   │  ├─ plan.js
   │  ├─ session-guard.js
   │  ├─ session-log.js
   │  └─ unit.js
   ├─ interfaces/
   │  ├─ agent/
   │  │  └─ tool.js
   │  ├─ client/
   │  │  ├─ components/
   │  │  │  ├─ Checkbox.js
   │  │  │  ├─ ConfigForm.js
   │  │  │  ├─ ConflictCard.js
   │  │  │  ├─ ConflictPanel.js
   │  │  │  ├─ LogView.js
   │  │  │  ├─ RunControls.js
   │  │  │  ├─ RunResultCard.js
   │  │  │  ├─ Segmented.js
   │  │  │  ├─ SessionList.js
   │  │  │  ├─ SidebarButton.js
   │  │  │  ├─ StatusCard.js
   │  │  │  ├─ SyncIcon.js
   │  │  │  ├─ SyncPanel.js
   │  │  │  ├─ UnitTable.js
   │  │  │  ├─ WorkspaceIgnoreEditor.js
   │  │  │  └─ WorkspaceList.js
   │  │  ├─ state/
   │  │  │  ├─ panel-actions.js
   │  │  │  ├─ panel-state.js
   │  │  │  └─ panel.js
   │  │  ├─ api.js
   │  │  ├─ conflict-options.js
   │  │  ├─ entry.js
   │  │  ├─ format.js
   │  │  ├─ react.js
   │  │  ├─ store.js
   │  │  └─ styles.js
   │  ├─ http/
   │  │  ├─ preview.js
   │  │  ├─ respond.js
   │  │  └─ routes.js
   │  └─ run-args.js
   ├─ ports/
   │  ├─ fs-port.js
   │  ├─ git-port.js
   │  ├─ host-port.js
   │  ├─ reporter-port.js
   │  ├─ stores-port.js
   │  └─ zstd-port.js
   └─ shared/
      ├─ defaults.js
      ├─ dsh-layout.js
      ├─ format.js
      ├─ git-errors.js
      ├─ paths.js
      └─ summarize.js
scripts/
   ├─ build-client.mjs
   ├─ bundle-client.mjs
   └─ client-shell.mjs
tests/
   ├─ client/
   │  ├─ panel-state.test.mjs
   │  └─ render.test.mjs
   ├─ contract/
   │  └─ http-shape.test.mjs
   ├─ helpers/
   │  └─ harness.mjs
   ├─ integration/
   │  ├─ delivery.test.mjs
   │  └─ engine.test.mjs
   └─ unit/
      ├─ adapters.test.mjs
      ├─ dependency-rules.test.mjs
      ├─ domain.test.mjs
      ├─ exports.test.mjs
      ├─ plan.test.mjs
      ├─ ports.test.mjs
      ├─ resolve.test.mjs
      ├─ session-guard.test.mjs
      ├─ session-log.test.mjs
      ├─ status.test.mjs
      ├─ structure.test.mjs
      └─ workspaces.test.mjs
docs/
   ├─ HANDOFF.md
   ├─ architecture.md
   └─ design-sync-model.md
locale/
   ├─ en.json
   └─ zh.json
```

每个模块开头都有一句「为什么存在」；不要往这棵树里加没有职责说明的文件。

## 3. domain：唯一的判定处

| 模块 | 职责 | 关键导出 |
| --- | --- | --- |
| `cases.js` | **情形登记表**：冲突情形（`CC-01`…`CC-13`）、裁决选项与语义效果、其它情形族的目录 | `CONFLICT_CASES`、`assertChoice`、`effectOf`、`familiesOf` |
| `outcomes.js` | **运行结果登记表**：工作区结果的 8 种 `outcome`（`WS-01`…`WS-08`，带 ok/skip/warn/error 分级）、失败原因的 4 种代号（`WE-01`…`WE-04`）、统一统计 | `WORKSPACE_OUTCOMES`、`tallyOutcomes`、`operationOk`、`errorLabel` |
| `classify.js` | 规格表 A：`(B, L, R)` → `A1..A13`；状态文案与排序权重 | `classifyState`、`STATE_LABEL`、`NEEDS_DECISION_STATES`、`STATE_RANK` |
| `unit.js` | 单元类型判定、二进制判据、停手原因文案 | `unitKindOf`、`looksBinary`、`holdReasonText`、`HOLD_REASONS`、`DELETE_REASONS`、`isSessionLogPath` |
| `session-log.js` | 表头 / 解码 / seq 校验 / 严格后缀合并 / 换 id | `decodeSessionLog`、`validateSessionLog`、`inspectSessionLog`、`mergeSessionLog`、`rewriteSessionId`、`encodeSessionText` |
| `session-guard.js` | **「只增不减」不变量**：写前分类、超集校验、快进前预检、写后复核、截断修复 | `classifySessionWrite`、`isSuperset`、`shrinksLocal`、`verifyAfterWrite`、`previewRepair`、`applyRepair` |
| `merge-policy.js` | 规格表 B/C：单元状态 → 动作（`ours`/`delete`/`merge`/`cache-ours`/`keep-remote`/`passthrough`/`protect`/`protect-hold`） | `ACTION`、`deliveryAction`、`retrievalAction` |
| `plan.js` | **唯一策略**：快照 → 计划（push / pull 共用）；内容层合并 | `buildPlan`、`planDelivery`、`planRetrieval`、`mergeUnitContent` |
| `ignore.js` | 忽略规则的**合并顺序** + 「这个路径在本机被静音了吗」 | `mergeIgnoreRules`、`isMutedPath` |
| `decisions.js` | 已记住的裁决意味着什么（`delete` / `keep` / 还要问） | `decisionKey`、`isDeleteReason`、`decisionState` |
| `paths.js` | 工作区在本机的路径解析优先级；再导出 slug 与主目录重映射 | `resolveWorkspacePath` |

> `ignore.js` **故意不实现 gitignore 匹配**：真正生效的是 git 读影子仓库的 `info/exclude`，
> 在 domain 里再写一遍只会与 git 的语义悄悄分叉（这里曾经有一段半正确的匹配器，
> 没有任何生产代码在用，已删除）。

**纯度的含义**：`plan.js` 拿到的是一个已经读好的 `RepoSnapshot`（含三棵树、文件状态、忽略集、
待裁决集、已记裁决），返回一个 `SyncPlan`。它不知道 git 怎么调、文件在哪、远端叫什么。

## 4. 核心数据形状

```js
RepoSnapshot = {
  repo: 'main' | 'ws:<workspaceId>',
  branch, base, localHead, remoteHead,
  treeB, treeL, treeR,          // Map<path, {sha, mode}>
  ignore:   Set<path>,          // 本机忽略（含未裁决保护）
  pending:  Set<path>,          // 已有未裁决冲突
  decisions: Map<'repo:path', 'delete'|'keep'>,   // 已记住的删除类裁决
}

Unit = { path, kind, state, base, ours, theirs }   // kind ∈ session-log|cache|text|binary

SyncPlan = {
  units:        Unit[],
  overlays:     [{ unit, content, mode }],   // 要写进交付树 / 工作树的版本（content=null 表示删除）
  holds:        [{ unit, reason }],          // 停手等裁决
  protects:     [path],                      // 合并后必须恢复本机版本
  contentMerges:[{ unit, content }],         // A4：纯追加拼接结果
  caches:       [path],                      // 派生缓存取本机（唯一自动裁决例外）
  passthrough:  [path],                      // 交给 git 自己处理
}
```

三个方向都消费同一个计划：

- **push**：`overlays` → 临时 `GIT_INDEX_FILE` → `write-tree` → `commit-tree -p <remoteHead> -p <localHead>`；
- **pull**：先 merge，再 `contentMerges` 写回、`caches`/`protects` 恢复、`holds` 留档登记；
- **裁决**：把选择注入 `snapshot.decisions`，**重跑 `buildPlan`**，再按方向执行。

## 5. ports

| 端口 | 谁实现 | 用途 |
| --- | --- | --- |
| `git-port` | `adapters/git-cli` | 所有 git/gh 调用、临时索引、错误翻译 |
| `fs-port` | `adapters/fs-node` | 读/写/原子写/列目录/stat |
| `zstd-port` | `adapters/zstd-node` | zstd 分帧与编解码 |
| `stores-port` | `adapters/stores-file` | `chat-sync.json`、`.chat-sync/ignore.json`、`pending/<id>/`、备份目录 |
| `host-port` | `adapters/host-dsh` | DSH 磁盘布局：`sessions/`、`storages/workspace.json`、`session_projcache/`、`workspace-repos/` |
| `reporter-port` | `adapters/reporter`（由重构前的 progress 模块迁移） | 过程日志与单次运行状态 |

端口是 `ports/*.js` 里的 JSDoc typedef + 一个返回该形状的工厂约定，不是类。

## 6. 不变量归属

| 不变量 | 所有者 |
| --- | --- |
| 会话日志只增不减 | `domain/session-guard.js`（唯一实现；app 层只调用） |
| push 不碰本机工作树 / HEAD / 真实 index | `app/delivery/commit.js`（只用临时索引）+ 该文件的单测 |
| 交付提交双父 | `app/delivery/commit.js` |
| main 立即可信、本机只落后 | `domain/plan.js` + `app/pull.js`（快进前预检） |
| 删除不自动传播 | `domain/merge-policy.js`（A9/A11/A12/A13 → hold） |
| 忽略是本机专属 | `adapters/stores-file`（写 `<HOME>/.chat-sync/ignore.json`，永不入交付树） |

## 7. 不可变更面（改了就与已有远端数据/宿主装配不兼容）

1. 磁盘布局与分支命名：`main`、`ws/<id>`、`.chat-sync/`、`workspace-repos/<id>.git`、`sessions/<slug>/<id>/session*.jsonl[.zstd]`。
2. Cordis 契约：`index.js` 的 `export { name, inject, apply }`、`cordis.patch.yml`、`package.json` 的 `dsh.bundle` / `dsh.client` / `exports`。
3. HTTP 路径与载荷形状：`/chat-sync/api/*` 与客户端共享，属对外契约。
4. 规格表 A/B/C 的语义（13 种状态与对应行为）。
5. 零构建可加载性：profile 用 `link:` 指源码，服务端不得引入需要编译的步骤。
   客户端允许用 esbuild 从 `src/interfaces/client/**` 打成 `client.js`（宿主按单个浏览器文件加载）。

## 8. 测试分层

| 层 | 位置 | 依赖 | 验证什么 |
| --- | --- | --- | --- |
| 单测 | `tests/unit/` | 无 | domain 纯函数、依赖方向、端口契约 |
| 契约 | `tests/contract/` | 无 | HTTP 载荷形状、入口导出 |
| 集成 | `tests/integration/` | 真实临时 git + 裸仓库 | 双机 push/pull、工作区、忽略、裁决、防护回归 |
| 渲染 | `tests/client/` | 假 React + 假 fetch | 槽位注册、交互发出的请求、文案与 class |
| 对拍 | `scripts/parity-*.mjs` | 真实 `~/.dsh` + 旧引擎 | 新旧引擎在**真实数据**上的只读判定逐字段一致；用真实会话日志造出 A2/A3/A4/A6/A7/A9 六种状态再比一次 |

对拍脚本不属于 `npm test`：它们依赖你机器上的真实 `~/.dsh` 与迁移前的旧目录，
不具备可移植性。但**重构/大改之后应当手动跑一次** `npm run parity` ——
单测与集成测试用的都是自造夹具，只有真实数据能回答"判定有没有变"。

## 9. 从旧树切过来（操作步骤）

重构在**旁边的新目录**里完成，旧目录 `dsh-chat-sync` 一个字节都没动，随时可以回退。
切换的实质只有一件事：让 profile 的 `link:` 指向新目录。

```sh
NEW=/home/CHARARA97/Documents/deepseek-harness/default-workspace/dsh-session-sync
OLD=/home/CHARARA97/Documents/deepseek-harness/default-workspace/dsh-chat-sync
```

**顺序不能乱**（否则会报 `bundle-in-use`），在 DSH 里用插件管理器：

1. `plugin_manager set_bundle` → target `@charara97/dsh-session-sync`、`enabled=false`
2. `plugin_manager remove_bundle` → `@charara97/dsh-session-sync`
3. 确认 profile 里**没有第二条**同包名或旧名 `@local/dsh-chat-sync` 的依赖
4. `plugin_manager install_bundle` → target 传**新目录的绝对路径**（`$NEW`）
5. **重启 DSH**（宿主模块有 ESM 缓存，刷页面不够）

**换机器/首次安装**也一样：clone 新仓库 → `install_bundle` 传绝对路径 → 重启。

### 切换后怎么确认跑的是新树

```sh
readlink -f ~/.dsh/profiles/web/node_modules/@charara97/dsh-session-sync
# 期望：/…/default-workspace/dsh-session-sync

curl -s http://127.0.0.1:3080/chat-sync/api/ping | grep -o '"build":"[^"]*"'
# build 现在是「src/ 下所有源文件里最新的 mtime」，改完源码重启就会变

curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:3080/chat-sync/api/session/repair?path=x'
# 期望 200（老一代是 404）
```

### 回退

把 `link:` 指回 `$OLD` 并重启即可 —— 两边的**磁盘布局、分支命名、HTTP 契约完全一致**，
可以共用同一个数据仓库，来回切换不会损坏数据。

### 还没有在真机验证的部分

1. **esbuild 分支**：本机没有网络，装不上 esbuild，所以 `scripts/build-client.mjs` 走的是
   内置的零依赖打包器（产物已验证可加载）。装了 esbuild 之后请跑一次 `npm test` 复核。
2. **界面外观**：客户端测试用的是自写的最小 React 替身，能挡住"渲染抛错导致槽位空白"，
   但**不能验证外观**。切过去之后请在真界面里看一眼。

## 10. 新代码该放哪里（决策表）

先问一个问题：**这段代码要不要碰 IO（磁盘 / 进程 / 网络）？**

| 你想做的事 | 放哪里 | 判据 |
| --- | --- | --- |
| 新增一种「单元状态」的判定 | `domain/classify.js` | 纯函数，输入三个 sha，输出状态码 |
| 改变某个状态在两个方向上的行为 | `domain/merge-policy.js` | **只有这一处**允许写「状态 → 动作」 |
| 新增一种「内容能不能自动合并」的规则 | `domain/plan.js` 的 `mergeUnitContent` | 只处理 Buffer，读取通过注入的 `readBlob` |
| 新增一个「只增不减」的检查 | `domain/session-guard.js` | 不变量只在这里实现，别在 app 层再写一份 |
| 新增一个纯计算（路径、slug、忽略语义、裁决记忆） | `domain/*.js` 或 `shared/*.js` | domain 放业务判定，shared 放通用工具 |
| 要给 git / fs / zstd / 磁盘布局换一种实现（例如换 libgit2、加内存实现） | `adapters/<端口名>/index.js` | 先改 `ports/<名>-port.js` 的契约 |
| 新增一步业务流程（例：导出为 tar） | `app/` 下新的用例文件 | 只 import domain / ports / shared / 同层 app |
| 给现有流程加一步 | 改对应的 `app/*.js` | 若这段逻辑 push 与 pull 都要用，抽成 `app/` 里的独立小模块（像 `delivery/`） |
| 新增一个工作区相关能力 | `app/workspaces/` | 影子仓库、忽略文件、推送、取回各自的文件 |
| 新增冲突处理方式 | `app/conflicts/` | 暂存 / 分派 / 取回侧 / 推送侧 / 强制覆盖各自的文件 |
| 新增 HTTP 接口 | `interfaces/http/routes.js` | 只做解析 + 调用用例 + 塑形，判定不写在这里 |
| 新增 agent 工具动作 | `interfaces/agent/tool.js` | 与界面共用同一套用例 |
| 新增界面组件 | `src/interfaces/client/components/` | 纯展示；状态与动作放 `state/` |
| 新增界面状态逻辑 | `src/interfaces/client/state/panel-state.js` | 纯 reducer，可脱离 React 单测 |
| 改客户端的 HTTP 载荷理解 | `src/interfaces/client/api.js` 或 `conflict-options.js` | 契约集中在这些文件，别散在组件里 |

**三个不要**：

1. **不要在 app 层再写一份判定**。判定只属于 domain；app 只做「读、调、写、报」。
2. **不要为了图快在 adapters 里塞业务**。适配器只翻译 IO，不认识「A4」「只增不减」这些概念。
3. **不要让接口层直接 import 适配器**。装配只发生在 `composition/`，其余一律通过端口注入 ——
   这条由 `tests/unit/dependency-rules.test.mjs` 强制，越界会直接测试失败。

## 11. 命名与规模约定

| 约定 | 内容 | 由谁强制 |
| --- | --- | --- |
| 文件名 | 全小写，单词用 `-` 连接（`repo-setup.js`、`text-merge.js`） | `tests/unit/structure.test.mjs` |
| 单文件规模 | 不超过 400 行 | 同上 |
| 目录用途 | 每个目录只放同一层的代码；`app/` 下的子目录按**用例**分，不按技术分 | 同上 + 评审 |
| 工厂命名 | `createXxx({ 依赖... })` 返回普通对象；不用 class、不用 DI 容器 | 评审 |
| 文件头 | 每个文件开头一段注释说明「为什么存在」，不是「这里有什么」 | 评审 |
| 端口完整性 | 每个端口必须有对应的完整性断言（方法名从 `ports/` 的 `*_PORT_METHODS` 读，不手抄） | `tests/unit/adapters.test.mjs` |

**为什么把「400 行」写死**：这次重构的起点就是一个 3117 行的类，
而把同一套策略抄了四份的代价是两次真实的数据事故。
行数上限不是审美，是为了让「新加一个分支」这种事没法再悄悄散到四个地方。

## 12. 追溯：从现象到唯一处置点

**第一步永远是拿到一个 key**（情形代号 / 状态码 / 结果码），然后 `grep`：

| 你看到的现象 | 拿到的 key | grep 之后落到 |
| --- | --- | --- |
| 结果摘要里"3 个工作区有冲突待裁决" | `WS-07` | `domain/outcomes.js` 的结果表 → 两侧 `push.js` / `pull.js` 各自的 `outcome` 赋值 |
| 工作区失败提示"本机没有可用的目录" | `WE-01` 或中文文案 | `WORKSPACE_ERROR_KINDS` → 产生处 `workspaces/push.js` 的 `error: 'no-path'` |
| 提示"已有同步任务进行中" | 搜 `MESSAGES.BUSY` | `shared/messages.js` 一处定义，11 个调用点引用 |
| 摘要里工作区统计不对 | — | `app/summarize.js` 的 `tallyOutcomes`（唯一统计处） |
| 「条目状态」表说"远端还没有可用的分支" | `RS-01` | `domain/outcomes.js` 的 `REPO_STATES` → 宿主端随 `/units` 下发 `reasonLabel` |
| 会话列表上的"仅远端 / 与本机不同" | `SS-0x` | `SESSION_STATES` → 宿主端随 `sessions[].stateLabel` 下发 |
| 修复预览里"第 7 行 seq 跳号" | `VP-03` | `VALIDATION_PROBLEMS` → `ConflictCard` 渲染宿主端给的文案 |
| 裁决失败提示里的中文 | `RE-0x` | `RESOLVE_ERRORS` → `app/conflicts/issues.js` 的 `pushIssue` 调用点 |
| 对齐结果 / 强制覆盖方向 | `AL-0x` / `FM-0x` | `ALIGN_OUTCOMES` / `FORCE_MODES` |
| 会话列表里"子代理会话"为什么不显示 | `OR-02` | `SESSION_ORIGINS` → `domain/session-origin.js` 的 `originOf()`（唯一判据）→ `panel-state.js` 的 `selectFilteredSessions()`（唯一过滤点） |
| 会话列表里"已归档会话"为什么不显示 | `AR-01` | `ARCHIVE_FILTERS` → `workspace.json` 的 `global.archivedSessionIds`（数据唯一来源）→ `status().sessions[].archived` → `selectFilteredSessions()` |
| 冲突卡片上说"远端已删除，本机已修改" | 卡片副标题里的 `CC-13` | `src/domain/cases.js` 里那一条 → `options` / `effect` → 两侧唯一实现 |
| 过程日志里"…停手等裁决（divergent-session-history）" | `CC-01` | 同上 |
| 日志里"本机日志被改回更旧的版本" | `shorter`（`verifyAfterWrite`） | `domain/session-guard.js` 的 `verifyAfterWrite` |
| 界面"条目状态"显示某个状态 | `A1..A13` / `IGNORED` | `domain/classify.js` 的 `classifyState` |
| 取回时提示"远端尚无可用分支 / 本机无提交" | `no-remote` / `no-local` | `CASE_FAMILIES.repoState` → `app/snapshot.js` 的 `readSnapshot` |
| 一次操作的结果摘要不对 | `pushed` / `pulled` / `upToDate` / … | `shared/summarize.js` |
| 不确定某个 export 还有没有人用 | — | `node tests/unit/exports.test.mjs` |

**为什么这样能定位到"唯一"处置点**：

```
现象 ──► CC-13 ──► cases.js: options=[delete→accept-delete, keep→keep-local]
                        │
                        ├─► 推送侧：app/conflicts/delivery-side.js 里 effect === ACCEPT_DELETE / KEEP_LOCAL
                        └─► 取回侧：app/conflicts/pull-side.js   里同名 effect
```

两侧**不再按 reason 写分支**，而是按 `effect` 分派。所以"某个情形该怎么处理"只有一处定义（登记表），
两侧各自只有"某个 effect 怎么落地"这一份实现。新加一种情形时：
改 `cases.js` 一条 → 若引入了新 effect 才需要动两侧 → 守卫测试会立刻告诉你缺了什么。

**三道防线**（都在 `tests/unit/cases.test.mjs`）：

1. 代码里出现的每个 `reason:` 字面量都必须属于某个已登记的情形族；
2. 冲突产生处给出的原因必须是 `CONFLICT_CASES` 的键（否则界面显示英文代号、入口无法校验）；
3. 每条登记都必须有 `CC-xx` / 界面文案 / 日志文案 / 选项 / 效果，且 `(情形, 裁决)` 只有一种解释。

**入口校验**：`resolveConflicts` 在动任何文件之前调用 `assertChoice(reason, choice)`，
非法组合整批拒绝并带上 `CC-xx`。这一次校验封死了一条真实的数据丢失路径：
以前推送侧对删除类情形用 `else` 兜底，`modify-delete` 收到 `local` 会走成"接受删除"，
把本机文件删掉（取回侧对同一输入却是"保留本机"）。回归测试见
`tests/unit/resolve.test.mjs` 的「删除类情形收到「保留本机」时整批拒绝，且一个文件都不动」——
该测试在修复前失败、修复后通过。

## 13. 两处补充归一（第二轮）

第一轮把「冲突情形」收敛了，但还有两处松散结构，第二轮一并处理：

### 13.1 工作区结果：布尔字段 → 登记表驱动的 `outcome`

以前每个工作区用例各拼一套字段：`pushed: true` / `pulled: 'ff'` /
`upToDate: true` / `skipped: 'no-remote'` / `ignored: true` / `empty: true` / `error: '…'`。
`pulled` 有时是布尔、有时是"用哪种方式取回的"字符串；`summarize()` 只认得其中两个，
所以**"3 个工作区有冲突待裁决"这种话根本说不出来**；失败原因还把 `no-path` /
`merge` 这种裸 token 直接拼给用户看。

现在统一成：

```js
{ id, title, path, outcome: 'pushed'|'pulled'|'upToDate'|'empty'|'ignored'|'skipped'|'held'|'error',
  mode?: 'ff'|'merge'|'reset', reason?: 'no-remote', error?, applied?, held?, nested? }
```

- 每种 `outcome` 有永久代号（`WS-01`…）与级别（ok / skip / warn / error）；
- `tallyOutcomes()` 是**唯一**统计处，`summarize()` 与 `operationOk()` 都用它；
- 「这次算不算成功」也只有一处：`operationOk(result)`（主数据 + 工作区一起看），
  以前是 `!result.error`，于是**取回时工作区失败仍会被报成成功**；
- 失败原因 `no-path` / `mkdir` / `conflict` / `merge` 有中文说法（`WE-01`…），
  自由文本（完整报错）原样透传。

### 13.2 横切文案：重复 11 次的句子只剩一处

`'已有同步任务进行中，请稍后重试。'` 与 `'method not allowed'` 各写了 **11 遍**，
另有 5 条写了 2–3 遍，`mode` 还有两种说法并存。现在统一在 `shared/messages.js`：

| 键 | 原来几处 |
| --- | --- |
| `BUSY` | 11 |
| `METHOD_NOT_ALLOWED` | 11 |
| `NO_SUCH_FILE` | 3 |
| `GIT_MISSING` / `WORKSPACE_NOT_FOUND` / `MISSING_PATH` / `WORKSPACE_NO_PATH` | 各 2 |
| `FORCE_MODE` | 2 种不同说法 → 1 句 |

**边界（刻意不搬）**：一次性、带上下文插值的说明（"工作区「x」的忽略规则写入失败（原因）"）
留在出事的地方 —— 搬进登记表只会把上下文和代码拆开。日志里的过程叙事也不搬。

守卫：`tests/unit/messages.test.mjs` 断言每条登记文案在 src 里**只出现一次**。

## 14. 第三轮：把剩下的 5 处差距闭合

第一轮管冲突情形，第二轮管工作区结果与横切文案。第二轮结束时还剩 5 处不一致，
这一轮逐条收掉：

| # | 差距 | 现在 |
| --- | --- | --- |
| 1 | 客户端自己映射 `no-remote` / `no-local` 与会话状态文案 | 宿主端随载荷下发 `reasonLabel` 与 `stateLabel`，客户端只渲染（`UnitTable` / `SessionList` 不再有映射；`conflict-options` 的 `STATE_LABEL` 删除） |
| 2 | 只有冲突情形与工作区结果有 code + 中文，其它 7 族是裸字符串 | **17 个族、73 条**全部是 `{ 值: { code, label } }`；代号跨族全局唯一（`RS/SS/VP/SW/MO/WV/UK/WP/CM/SL/FM/AL/RV/RE/SR…`） |
| 3 | 守卫只覆盖 `reason:` 与 `outcome:` | 新增：`mode:` 字面量必须属于某族、`pushIssue` 代号必须登记、客户端不得硬编码服务端状态中文、族内条目必须带 code/label、代号全局唯一 |
| 4 | `align` / `force` / `resolve` 的结果状态是临时布尔 | `outcome: 'upToDate'\|'aligned'`（AL）、`FORCE_MODES`（FM）校验、`outcome: 'needs-choice'`（RV） |
| 5 | `resolveConflicts` 的 `errors` 是自由文本 | `[{ code, reason, path, message }]`（`RE-01`…`RE-14`），`result.error` 由 `formatIssues` 渲染 |
| 6 | 校验类文案还散着（缺 pendingId / 未找到待裁决记录 / 一项没选…） | 进 `MESSAGES`，并把「未找到该待裁决记录」的**两个变体统一成一条**；现在 16 条文案，每条全 src 只出现一次 |

### 现在的追溯链路（完整）

```
界面上一句话 ──► 码（CC-xx / WS-xx / WE-xx / RE-xx / RS-xx / SS-xx / VP-xx / AL-xx）
                     │
                     ▼
        src/domain/cases.js（冲突） 或 src/domain/outcomes.js（状态与结果）
                     │  唯一一条登记：code / label / level / options / effect
                     ▼
        产生它的那一处（grep 这个码，通常 1 处）
                     │
                     ▼
        消费它的那一处（服务端下发 label，客户端只渲染）
```

**判断"某段代码是不是又抄了一份分类学"**只有一条命令：

```sh
node tests/unit/cases.test.mjs && node tests/unit/outcomes.test.mjs && node tests/unit/messages.test.mjs
```

### 仍然有意保留的边界

- **一次性、带上下文插值的说明**（"工作区「x」的忽略规则写入失败（原因）"）留在出事的地方。
  搬进登记表会把上下文和代码拆开，反而更难读。
- **网关类诊断**（认证失败 / 网络不可达 / 非私有仓库）在 `shared/git-errors.js` 与
  `repo-setup.js` 各一处，带具体原因，未进 `MESSAGES` —— 它们是"这一句解释发生了什么"，
  不是"一个状态码"。
- **`A5` / `A10`** 保留标签但注明不可达：这是分类器的既有语义，不是漏登记。
