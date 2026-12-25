# 变更记录

## 未发布

### 新增

- **传输进度显示**。`logTransfer` 原来把所有 1%–99% 的进度行都丢掉（只留 100% 行），
  于是慢传输时过程日志长时间一个字不变，用户只能盲等、还容易误以为卡死而反复重试
  （每次重试都会让 git 从头开始）。现在：
  - `src/domain/transfer-progress.js`：解析 git `--progress` 输出成结构化快照
    （阶段 / 百分比 / done-total / 字节 / 速率 / 预计剩余）；
  - 快照挂在 `ProgressLog.transfer` 上，随 `RunState.summary()` 返回（不写日志，
    避免 1% 一行淹没日志）；
  - 前端新增 `TransferBar`：过程面板上方显示进度条 + 阶段 + 字节 + 速率 + 预计剩余；
    超过 10 秒没有新进度时改为「仍在等待远端响应（已 N 秒）」心跳提示。

### 修复

- **会话级同步不含附件对象，换机后带图会话彻底无法继续**。会话日志里的图片 /
  文件 block 只存内容寻址的 `attachmentId`，真实字节在
  `attachments/v1/{objects,file-objects}/<sha 前两位>/<sha>`。范围=会话时只搬
  会话目录、投影缓存、`workspace.json`，附件根本没动。到新机后 DSH 每次构造请求
  都要读历史里的图片 → `AttachmentError(ATTACHMENT_NOT_FOUND)` → 被
  `dsh-llm-deepseek` 的兜底 `catch` 包装成 `LlmError("...transport failed",
  "TRANSPORT")`：界面只有"传输失败"、重试 4 次全败，与真实原因毫无关系。
  现在 session 范围会解析会话历史里引用的附件，把本机存在的对象一起提交。
- **`storages/workspace.json` 冲突按「两边都留」处理，等于丢弃远端登记**。
  这份文件是"哪个会话属于哪个工作区"的唯一事实来源，而 DSH 没有把已存在会话
  挂回工作区的入口。文本冲突按「保留本机 + 远端另存 `.remote-<时间>`」处理时，
  远端那份登记永久丢失：会话在新机落到「未分组」且界面无从补救。
  现在这类文件按语义三方合并（集合取"改动侧生效"语义），不再需要人裁决；
  无共同历史时不猜（仍交裁决，避免把互不相关的机器混在一起）。
- **附件带不过去时全程静默**。推送照常显示成功，直到新机发消息才暴露。
  现在 push 的 `result.missingAttachments` 与过程日志会明确指出缺了哪些附件；
  pull 收尾会核对本次涉及会话的附件齐全性并同样报告。

### 新增

- `domain/session-attachments.js`：从会话日志提取附件引用并映射存储路径。
- `domain/registry-merge.js`：`workspace.json` 的三方结构化合并。
- `app/attachments.js`：push/pull 共用的附件齐全性检查。

## 1.3.2

### 修复

- **未登记的情形会给出无法选用的选项**。`optionsFor()` 原先对未登记情形兜底退回
  内容类选项（本机 / 远端 / 两版都保留），界面因此给出按钮，而 `assertChoice()`
  会拒绝该选择 —— 用户点了才发现选不了。现在返回空数组，两端约定一致。
- **未实现的分支被静默当成正常路径**。`plan.js` 两个方向的 `switch` 都用 `default`
  与正常分支合并，任何未实现的 action 会被当成「保持远端」或「交给 git」。现在
  `default` 单独成支并记一条 `warn`，异常不再无声。
- **本机、远端都已删除的路径**（B 有、L 与 R 都无）不再走被首行短路掩盖的
  「A10」分支 —— 它排在首行的 `same(l, r)` 之后，永不执行。删除该死分支，
  A10 的编号与文案保留（语义上仍归 A1「已同步」）。

### 变更

- 拆开 `pull-side.js` 中 `BOTH` 分支那个 46 行、缩进错位的嵌套 `if/else`
  （内层比外层还浅 2 格，是唯一非早退式的 effect 分支），改为
  `applyBoth` + `importRemoteSession` 两个函数，主循环恢复统一形状：
  每个 effect 一段早退。
- 重复的返回字面量 `{ id, title, path, outcome }`（push 里 10 处、pull 里 14 处）
  收敛为 `done(outcome, extra)`，`outcome` 的取值集中在调用点上。
- `delivery-side.js` 的四合一条件
  `both && kind === 'session-log' && sessionId && exists` 提取为
  `importAsNewSession`，一眼可见其含义是「会话版的两版均保留」。
- **情形登记表完整化**：新增 `docs/enumeration.md`。十五种本质情形到十一个
  状态的映射、状态与结果族、横切文案、裁决问题，逐条由代码实际跑出并登记，
  不是凭记忆列举。

### 测试

- `outcomes` 守卫的扫描规则原先只认 `outcome` 字面量；改成 `done()` 调用后
  它会静默失效（只找到 2 种结果）。现在同时扫两种写法，并用负向断言排除
  `progress.done()` 这类属性调用；正则放宽到允许连字符，否则 `bogus-outcome`
  这类未登记值会被漏掉。（已用注入未登记值验证守卫确实报错。）

### 修复（工作区推送）

- **工作区推送出现大量「本机已删除」假冲突**。影子仓库的 `info/exclude` 会排除
  嵌套 git 仓库与依赖目录（设计如此），但工作区侧的 `ignore` 判定被写死成
  `() => false`，这些路径仍然进入三方比较：local 树里没有它们（git 根本没 add），
  远端树里却有历史内容 → 判成 A9「本机已删除」。真实数据上一次性冒出 155 项。
  用户选择「同步删除到远端」也无效：该情形下代码会先查远端是否还有这个文件，
  而冲突本身就是因为"远端有、本机没有"才产生的，逻辑自相矛盾。

  修复：新增 `makeExcludeIgnore()`，用**一次** `git ls-files --others --ignored
  --exclude-standard --directory` 批量问清被排除的路径，之后同步查 Set
  （`readSnapshot` 的 `ignore(p)` 是同步调用，不能逐个 spawn git）。
  判定交给 git 自己，与 `domain/ignore.js` 已写明的原则一致：匹配只有一份实现。

  验证：真实 `~/.dsh` 上冲突 155 → 0，`push` 由 `ok:false` 变为 `ok:true`，
  `default-workspace` 由 155 项 `delete-local` 变为 `upToDate`。

- 回归用例：目录变成嵌套 git 仓库后被排除，远端历史内容不得变成
  「本机已删除」冲突。**注意构造要点**：必须先让远端有过这些文件，
  再把它们从影子仓库索引里移除（`git rm --cached`）——`info/exclude`
  不影响已跟踪文件，少了这一步测试会假绿。

### 发布物

- **去掉自引用的依赖**。`package.json` 里曾有一条
  `"@charara97/dsh-session-sync": "1.2.1"`，指向自己的旧版本。代码里没有任何
  对该包的 import，打包内容里也不含 `node_modules`，但装新版本的人会平白多下载
  一份 1.2.1，还容易分不清运行时加载的是哪一份。随之删除 `pnpm-workspace.yaml`、
  `pnpm-lock.yaml` 与只为它存在的 `node_modules` 符号链接。
- **`docs/HANDOFF.md` 不再发布**。它原本随 `files` 里的整个 `docs/` 一起上传，
  属于内部交接记录。现在 `files` 逐条列出要发布的文档
  （`architecture.md` / `design-sync-model.md` / `enumeration.md` / `RELEASE.md`）。
- **补齐 `scripts/check-runtime.mjs`**。`pretest` 第一步就调用它，此前却没进
  `files`，装包的人跑 `npm test` 会找不到文件。


## 1.3.1

### 修复

- **设置页整块空白**。结果卡把 `tallyOutcomes()` 的返回值当成了 `{ res: … }`，
  实际字段是 `error`；一渲染就抛 `TypeError`。由于没有错误边界，异常冒到宿主，
  整棵子树被卸载 —— 现象是同步之后插件页变空白、刷新后显示几秒又空白、
  只有重启后端才恢复（重启清掉了内存里的上次结果，那个组件不再渲染）。

### 加固（防止同类问题再次变成空白页）

- **按区块的错误边界**：`SyncPanel` 的 7 个区域各自包裹独立边界。某一块渲染失败时
  只有该区域降级为「『区域名』显示失败 + 异常信息 + 重试按钮」，其余功能照常可用。
- **客户端异常上报**：新增 `POST /chat-sync/api/client-error`，错误边界把区域名、
  消息、堆栈与组件栈写入宿主日志。此前前端崩溃在 `~/.dsh/logs` 里一行都没有，
  只能靠猜时间线定位。
- **渲染测试补真**：假 `ping` 响应过去不带 `lastRun`，导致结果卡那条渲染分支
  从未被执行（假绿）。现在补上，并新增「结果卡在各种 result 形状下都不得抛异常」
  「错误边界隔离性」「边界已接线」「`/client-error` 契约」四条。
- **领域契约测试**：`tests/unit/client-domain-contract.test.mjs` 钉住
  `tallyOutcomes()` 的返回字段集合与类型，防止客户端再访问不存在的字段。
- 测试替身补齐 `Component` 基类与类组件渲染（宿主 React 有，替身此前没有）。

## 1.2.0

架构与治理重写。**行为保持一致**：在真实 `~/.dsh`（49 个会话 / 7 个工作区）上，
新旧引擎的 `status` / `unitStates` / `localSessions` / 工作区路径解析逐字段相同；
另用真实会话日志造出六种单元状态再对拍一次。

### 变更

- 分层：`domain` / `ports` / `adapters` / `app` / `interfaces` / `composition`。
  依赖方向由测试强制（domain 与 ports 不依赖 Node 内置模块，app 不直接 IO，
  只有 composition 可以 import 适配器）。
- 同步引擎从单个 3117 行的类拆成按用例组织的模块；`resolve` 与 `workspaces`
  两个 800 行文件各拆成 5–6 个职责单一的文件。
- **情形登记表**：冲突情形 13 条（`CC-01`…`CC-13`）、状态与结果 17 族 73 条、
  横切文案 16 条、裁决问题 14 条（`RE-01`…`RE-14`）。每条都有稳定代号与中文文案；
  文案由服务端随载荷下发，客户端只渲染、不再自行映射。
- 客户端拆成 26 个模块，`SyncPanel` 由 695 行降到 180 行；纯逻辑可脱离 React 单测。
- **会话选择支持隐藏子代理**：「单个会话」范围默认不列出 AI 派生的子代理会话
  （与 DSH 侧边栏行为一致），开关打开后照常可选；子代理的工作区归属改为继承
  父会话（DSH 的工作区记录只登记父会话 id）。
- **会话选择支持筛选已归档**：三选一「隐藏已归档（默认）/ 全部对话 / 仅显示已归档」，
  与 DSH 侧边栏的视图选项逐项对应；已归档行置灰并标注。归档状态取自
  `storages/workspace.json` 的 `global.archivedSessionIds`，它随主数据同步，
  所以归档是**共享状态**，"是否显示"才是本机偏好。
- 构建：`scripts/build-client.mjs` 优先使用 esbuild，离线时回退到内置的零依赖打包器。
- 新增守卫测试：依赖方向、单文件 400 行上限、公开面（每个导出都要有消费者）、
  情形完整性（新情形不得绕过登记表）、端口契约。

### 修复

- **数据丢失**：推送侧对删除类情形使用兜底分支，`modify-delete` 收到 `local`
  （本意「保留本机」）会走成「接受删除」并删除本机文件；而取回侧对同一输入是
  「保留本机」。现在入口按登记表校验，非法组合整批拒绝且不触碰任何文件。
- 无共同历史时，旧实现把 `null` 传给 `git diff`（spawn 报错被吞），单元表为空，
  全靠 `git merge` 的未合并集合兜底。现在显式按两棵树求并集，A6/A7/A8 参与判定。
- 取回时工作区失败仍被报成成功：`ok` 只看主数据错误。现在由 `operationOk()` 统一判定。
- `result.applied` 从不填充，因此「写入 N 个文件」永不出现。
- HTTP 路由与 agent 工具的 `scope` 默认值不一致（`session` 与 `all`）。
- 冲突预览使用登记表路径而非 `resolveWorkspacePath`，用户改过工作区路径时会读错文件。
- 四处静默失败改为明确告警，其中「`.git/info/attributes` 写入失败」会导致
  会话日志被 git 做行级合并。
- 会话日志修复：首个事件即损坏时，旧实现先写盘再发现失败，留下更坏的文件。

### 文案

全量按「正式、简明、无口语」校订；「两边都留」改为「两版均保留」；
术语统一为「本机 / 远端」。

### 运行要求

- Node >= **22.15.0**（或 >= 23.8.0）。会话日志为 zstd 压缩，`node:zlib` 的
  zstd API 自该版本起提供；更旧的运行时会在 `pretest` 与启动时给出明确提示，
  而不是把每个会话都当成损坏。
- `engines.node` 已由 `>=20` 改为 `>=22.15.0`。

## 1.1.1

- 会话日志只增不减：堵住取回时把本机日志截断的那条路径。

## 1.1.0

- 会话日志的四层防护（原子写、格式校验、只增不减、中断恢复）与截断修复。

## 1.0.0

- 首个版本：沿用 `dsh-chatsync` 的存储布局，但以「逐个会话 / 逐个文件」为同步单位。
