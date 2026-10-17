# 会话同步（dsh-chat-sync）

把 DeepSeek Harness 的**会话**与**工作区项目文件**托管在你自己的 **GitHub 私有仓库**里，
在多台电脑之间手动搬运。

它是照着 [`dsh-chatsync`](https://www.npmjs.com/package/@dpskk2/dsh-chatsync) 的存储布局重写的，
但**同步模型完全不同**：以「逐个会话 / 逐个文件」为单位，而不是整条分支。

> 完整逻辑规格（含 13 种单元状态与对应行为）见 [docs/design-sync-model.md](docs/design-sync-model.md)。

## 核心性质

- **main 是唯一真相，而且立即可信**：你推送时，main 立刻接受你的改动。
- **推送永远不强迫你拉取**：推送不修改本机工作树、不修改本机 HEAD、不修改真实 index。
  它是在 git 对象层面构造一个「交付提交」直接推进 main。
- **本机分支永不分叉**，只可能「落后」；取回时为**纯快进**，不产生合并提交。
- **可逐个会话忽略**：被忽略的会话不参与同步，其落后状态**不影响**其他条目交付。
- **部分交付**：一次推送中若存在真冲突，无冲突条目正常交付至 main，冲突条目留待裁决。

## 界面在哪

- **设置 → 会话同步**：完整页面（始终存在）；
- **侧栏底部「会话同步」按钮**：打开同一个面板的浮层 —— 可以在面板里关掉
  （勾选框「在侧栏左下角显示同步按钮」，存 `chat-sync.json` 的 `showSidebarButton`）。

控件：

1. **操作**：`推送（本机 → 远端）` / `取回（远端 → 本机）`
2. **范围**：`全部会话` / `单个会话`（搜索标题 / 目录 / id）
3. **与远端的差异**：逐单元状态表 —— 每个会话/文件是
   `已同步 / 仅本机改了 / 仅远端改了 / 两边都改了·可自动合并 / 两边都改了·需裁决 / 本机删除了 /
   远端删除了 / 本机删除+远端修改 / 远端删除+本机修改 / 已忽略`，每行可单独 **忽略 / 取消忽略**
4. **工作区**：勾选后同步项目文件；每个工作区可 **忽略整个工作区** 或 **改本机路径**
5. **重新对齐（纯快进）**：把本机拉到与远端一致，永远安全、不产生合并提交
6. **开始**：过程日志实时滚动
7. **需要你裁决的冲突**：逐项决定，且能看到两侧具体内容

## 逐个单元的行为

推送前会对每个单元独立比较三个版本：`B`（共同祖先）、`L`（本机）、`R`（main）。

| 状态 | 推送（本机 → main） | 取回（main → 本机） |
| --- | --- | --- |
| 已同步 | 不做 | 不做 |
| 仅本机改 | 交付给 main | 不做 |
| 仅远端改 | main 保持不变 | 写进本机 |
| 两边都改·纯追加 | 自动拼接后交付 | 自动拼接后写入本机 |
| 两边都改·真冲突 | **保留 main，登记待裁决** | **暂停，本机文件不做改动** |
| 本机新增 | 交付给 main | 不做 |
| 远端新增 | main 保持不变 | 写进本机（新会话） |
| 本机删除 | **待裁决**（删除绝不自动传播） | 不做 |
| 远端删除 | 不做 | **待裁决**（本机文件不动） |
| 删除 + 修改 | **待裁决** | **待裁决** |
| 已忽略 | 不推 | 不拉 |

**会话日志只有「严格追加」才算可拼接**：事件带 `seq` / `turn` / `step`，两边各自追加会撞号，
硬拼出来的日志解不开。所以「两边都追加了」是真冲突，不是可自动合并。

唯一自动裁决的例外是**会话投影缓存**（`storages/session_projcache/**`）：它是 DSH 会重建的
派生数据，两边都改时直接取本机，避免给每个可自动合并的会话都多加一条无意义的裁决项。

## 待裁决的选项

| 类型 | 选项 |
| --- | --- |
| 会话分叉 / 文本重叠 / 二进制两边都改 | `保留本机`（本轮把本机这一版交付给 main） / `采用远端`（用 main 的覆盖本机） / `两版均保留`（本机交付给 main，同时把 main 的版本导入成新会话或另存副本） |
| 本机删除 / 远端删除 / 删除+修改 | `删除` / `保留` —— 选择会被**记住**，不会每次推送重复问同一件事 |

裁决前本机文件不做任何改动。会话类裁决均可「查看两侧内容」（两侧各自的事件数与最后若干条消息）。

## 会话日志损坏了怎么办

会话日志是**追加式**的：表头之后每一行带一个 `seq`，从 0 开始、严格 +1。DSH 加载时会逐行核对，
一旦发现断点或重复就**拒绝加载整个会话**（报错形如
`released v2 row 2792 has seq gap (expected 2792, got 1789)`）。

**为什么会坏**：两份日志被拼在了一起。最常见的原因是**同一台机器上跑着两个 DSH 实例**
（比如桌面版 + `dsh web`）同时开着同一个会话，各自维护自己的 seq 计数器。

**插件现在怎么防**（四层）：

1. **原子写** —— 会话日志一律「写临时文件再 rename」，任何时刻中断都不会留下半截文件；
2. **格式校验** —— 交付和合并前都校验 seq 的连续性；本机日志已损坏就**不上传**，避免把损坏带到别的机器；
   合并时任何一侧损坏就**不拼**；
3. **只增不减** —— 同步操作绝不把会话日志改回较旧的内容（DSH 一直在追加，覆盖会抹掉刚写的行）；
4. **中断恢复** —— 每次操作开始前检查是否停在上一次的合并中途，是就先恢复；
   合并结果若不再合法，自动换回合并前的那一份并告警。

**已经坏了怎么修**：界面冲突卡里会给出「预览修复」，走的是**截断到最后一个合法前缀**：

- 保留表头 + 第一处问题之前的全部行（这些一定完好）；
- 丢掉后面那段；
- **不触碰任何 seq 编号** —— 这一点很关键：日志里的 `sourceEventSeqs`、`throughSeq` 会按 seq
  引用别的事件，重新编号会让日志「照常打开但历史悄悄错位」；
- 执行前把原件逐字节备份到 `<DSH_HOME>/.chat-sync/session-backup/<时间戳>/`（本机专属，不参与同步）。

代价是明确可见的：**对话会在某处提前结束**。相比「看不见的错误」，这是更好的失败方式。

命令行/Agent 也能触发同一个动作（会先返回预览，确认后带 `confirm=true` 再调一次）：

```
chat_sync  action: repair   path: sessions/<slug>/<id>/session.v4.jsonl.zstd
```

## 安装到另一台机器

本插件以 Cordis bundle 形式装在 DSH 的 profile 里，源码仓库是
<https://github.com/CHARARA97/dsh-session-sync>，包名 `@charara97/dsh-session-sync`。

> **运行要求：Node >= 22.15.0**（或 >= 23.8.0）。
> 会话日志是 zstd 压缩的多帧文件，而 `node:zlib` 的 zstd API 自 22.15 / 23.8 起才提供。
> 更旧的 Node 无法解码会话日志，同步会把每个会话都当成损坏 ——
> `npm test` 与运行时都会明确报出这一条，不会让你去猜。

两种安装方式，任选其一。

**从 npm 装**（发布在 <https://www.npmjs.com/package/@charara97/dsh-session-sync>）：

```sh
# 在 DSH 的 profile 目录里（<DSH_HOME>/profiles/<profile>）
pnpm add @charara97/dsh-session-sync
```

再把包名加进该 profile `package.json` 的 `dsh.profile.bundles`，然后重启 DSH。

**从源码装**：

```sh
git clone https://github.com/CHARARA97/dsh-session-sync.git
```

然后在 DSH 里用插件管理器把这个目录装成 bundle（`target` 传克隆下来的**绝对路径**）：

```
plugin_manager  action: install_bundle
                target: /绝对路径/dsh-session-sync
```

装完**重启 DSH**。宿主模块有 ESM 缓存，只刷新页面不够。

<details>
<summary>手动等效做法（本机就是这么装的，供参考）</summary>

在 `<DSH_HOME>/profiles/<profile>/package.json` 里加一条依赖，并把包名加进 bundle 列表：

```json
{
  "dependencies": {
    "@charara97/dsh-session-sync": "link:/绝对路径/dsh-session-sync"
  },
  "dsh": { "profile": { "bundles": [ "...", "@charara97/dsh-session-sync" ] } }
}
```

然后在同一个目录 `pnpm install`，重启 DSH。
（`<profile>` 是 profile 名，例如 `web`；它也在 `$DSH_PROFILE` 里。）
</details>

**注意两件事不同**：

1. **本插件仓库**（公开，就是上面这个）与**你的会话数据仓库**（私有）是两个仓库。
   数据仓库地址在「设置 → 会话同步 → 连接设置」里填，那才是存放会话与工作区文件的地方。
2. 本机专属设置（忽略清单、已记住的裁决）放在 `<DSH_HOME>/.chat-sync/ignore.json`，
   它**不随同步走**，换机器需要重新配置。

## 在两台机器上同步项目源码

工作区（你在 DSH 里打开的项目目录）会连同会话一起同步，所以源码可以在两台机器之间来回改。

**两条规则要记住：**

1. **嵌套的 git 仓库不会被跟着同步**（它们有自己的 git 远端时，保持这样就好）。 git 对子目录里的另一个仓库只会记一个 gitlink（一个提交号），
   不会带上内容 —— 跟着父目录提交必然失败。所以插件把它们排除掉，并在每次同步时明确告诉你：

   ```
   工作区「default-workspace」里有 2 个独立的 git 仓库（chillfocus-repos/focused、…）：
   它们的内容不随本工作区同步 —— 想让源码也同步，请把那个目录在 DSH 里作为工作区打开。
   ```

   **想让那个项目的源码也同步：在 DSH 里把该目录打开成工作区**（一次即可，工作区登记表
   `storages/workspace.json` 本身也是同步的，所以另一台机器会自动认出来）。之后它就是一个
   独立工作区，有自己的影子仓库、自己的忽略规则、自己的冲突裁决。

   **确定不需要同步**（例如它由自己的 git 远端管理）：把它的相对路径写进 `chat-sync.json` 的
   `workspaceExtraIgnore`，同步日志里就不再提示这件事。

2. **同一个文件不要在两边同时改。** 一边改、另一边没动时，同步就是干净的覆盖；
   两边都改了会让 git 做三方合并，合不动的会停下来等你在冲突区逐项裁决（可以「两版均保留」）。

**方便快捷的两个做法：**

- 只同步某个工作区：在「工作区」那一行勾选它、范围选「全部会话」后点推送/取回 ——
  插件按工作区逐个处理，某个工作区失败不会影响其他工作区。
- 每个工作区根目录下的 `.dsh-chat-sync-ignore` 可以排除「不想同步但项目本身要留」的东西
  （构建产物、本地配置等），见上一节。

## 配置

设置页「连接设置」里可改：仓库地址、分支、自动建仓仓库名、Git 代理、工作区统一目录。
保存到 `<DSH_HOME>/chat-sync.json`。

首次使用可以不填地址：远端为空时点「开始推送」，插件会用 `gh` 查找或创建一个**私有**仓库
（复用前会确认它确实是私有；确认不了就不上传）。

兼容读取：如果存在旧插件的 `<DSH_HOME>/dsh-sync.json`，只从中继承 `remote`/`branch`/`proxy`
等连接类字段，**绝不改写那个文件**。

### 本机专属设置（不随仓库同步）

放在 `<DSH_HOME>/.chat-sync/ignore.json`。**故意不放进 `chat-sync.json`** —— 后者会随仓库同步，
那样 A 机器的忽略会静默改变 B 机器的行为。

| 字段 | 说明 |
| --- | --- |
| `sessions` | 本机忽略的会话 id（既不推也不拉） |
| `workspaces` | 本机忽略的整个工作区 |
| `workspaceFiles` | `{ "<工作区id>": ["规则", …] }`，gitignore 语法（等价于直接编辑忽略文件，供工具用） |
| `decisions` | 已记住的裁决（删除类） |

### 哪些东西永远不同步

除下面这些外，`<DSH_HOME>` 下的内容都会被同步。它们由插件自动写进 `.gitignore`，
并会**从 git 索引里移出**（本地文件保留），所以即使旧版本曾经跟踪过它们，也会被纠正：

| 路径 | 为什么是本机专属 |
| --- | --- |
| `profiles/*/package.json` | 含本机绝对路径（`link:/home/xxx/...`）；同步过去会让对方的插件依赖指向不存在的目录，反而装不上插件 |
| `profiles/*/pnpm-lock.yaml` | 由上面派生，含同样的绝对路径 |
| `profiles/*/pnpm-workspace.yaml` | pnpm 生成，含本机时间点相关的条目 |
| `profiles/*/cordis.yml` | 启动时按各层补丁重新组合生成，同步没有意义 |
| `.credentials.yaml`、`.anonymous-user-id`、`.dshw-*` | 机器本地机密与状态 |
| `cache/`、`logs/`、`**/*.log`、`**/node_modules/` | 可再生 / 需各自安装 |
| `storages/workspace-local-paths.json`、`.chat-sync/` | 「换位置」覆盖与忽略清单都是本机专属 |
| `workspace-repos/` | 各工作区的影子仓库 |

`profiles/*/cordis.patch.yml` **仍然同步** —— 那是你自己编辑的 profile 补丁层（启用哪些插件、
各项配置），跨机器带过去通常正是你要的。

### 工作区里的同步忽略文件

**每个工作区根目录下的 `.dsh-chat-sync-ignore` 即该工作区的忽略规则文件**，每行一条，gitignore 语法：

```
dist/            整个目录不同步
*.log            所有 .log 文件不同步
notes/secret.md  单个文件不同步
!keep.log        例外：它仍然同步（放在忽略规则之后才生效）
```

- 第一次同步这个工作区时会**自动创建**它并写上说明（已有就不动）；
- 界面上工作区那一行有 **「忽略规则」** 按钮，可以直接在面板里编辑并保存，也能看到文件的绝对路径；
- 它**本身不参与同步**，属各机器独立设置；
- 规则同时作用于**推送与取回**两个方向；命中路径不进入工作区影子仓库；
- 想关掉自动创建：`chat-sync.json` 里设 `createWorkspaceIgnoreFile: false`。

> 项目自身的 `.gitignore` 已直接对同步生效（git 会读取工作树中的 `.gitignore`，此处影子仓库的
> 工作树即项目目录）。`.dsh-chat-sync-ignore` 用于声明「本机不同步、但项目仍需保留」的内容，
> 无需修改项目的 `.gitignore`。

其他可用字段（写在 `chat-sync.json` 里）：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `remote` | `""` | Git 远端地址；空值时尝试用 `gh` 自动建仓 |
| `branch` | `"main"` | 主数据分支 |
| `proxy` | `""` | Git 代理，如 `http://127.0.0.1:7890` |
| `autoRepo` | `true` | 远端为空时是否允许自动建仓 |
| `repoName` / `repoOwner` | `"dsh-sync"` / `""` | 自动建仓用的仓库名与账号 |
| `workspaceBase` | `""` | 把各工作区统一放到这个目录下（按文件夹名） |
| `workspaceBranchPrefix` | `"ws"` | 工作区分支前缀；已有同步数据时不要改 |
| `workspaceExtraIgnore` | `["node_modules",…]` | 工作区额外排除；`node_modules` 与嵌套 git 仓库总是排除 |
| `showSidebarButton` | `true` | 是否在侧栏左下角显示同步按钮 |
| `createWorkspaceIgnoreFile` | `true` | 是否在工作区根目录自动创建 `.dsh-chat-sync-ignore` |
| `extraIgnore` | `[]` | 只在**首次生成** `.gitignore` 时追加；已有文件请直接编辑 |

工作区在本机的目录按这个顺序决定：本机覆盖（界面上「改本机路径」写的就是它）
→ `workspaceBase` 配置 → 登记表里的路径（本机存在时）→ 把 `/home/<别的用户名>/…` 换成本机主目录。

## HTTP API

界面用的接口（前缀 `/chat-sync/api/`）：
`status`、`ping`、`units`、`progress`、`config`、`ignore`、`run`、`align`、
`pending`、`pending/preview`、`pending/resolve`、`pending/discard`、`workspace/path`。

另有一个 `chat_sync` Agent 工具，参数是
`action`（`status` / `push` / `pull` / `conflicts` / `resolve` / `preview`）、
`scope`、`sessionIds`、`includeWorkspace`、`pendingId`、`conflictId`、`decisions`。
界面和工具走同一套引擎方法，没有两套逻辑。

## 边界与注意事项

- **`scope` 的真实含义**：它只决定「哪些改动被**提交**进本端历史」。一旦提交，下一次推送就会
  交付它们。这是必须的 —— 交付提交的父提交包含本机 HEAD，如果交付树故意排除某个已提交的改动，
  本机后续快进到该交付提交时那个改动会被**回退**掉。
- **本机的 `main` 分支不再是「我的分支」**：交付之后本机总是落后，落后的提交里也包含你自己刚
  推上去的那批。所以界面不按分支术语说话，而按「每个会话相对远端的状态」说话。想对齐就点
  「重新对齐（纯快进）」。
- **取回永远是「把远端并入本机」**：git 的分支是整份快照，没法只前进一个文件。
  取回时不能自动覆盖的单元（忽略的、有未裁决冲突的、删除类的）会被**保护**住并登记。
- **无共同历史时不作推断**：三方比较不成立，所有「双方均有且内容不同」的路径一律走内容合并或
  提交裁决，不以 main 为基线假定改动来源。
- **取回前会先把本机改动提交成一个本地快照**（只提交，不上传）—— 这是 git 的要求：工作树有
  未提交改动时它拒绝合并；DSH 又几乎一直在写会话日志。
- **工作区文件同理**：推送工作区也走交付提交，本机项目文件不被改动；冲突则停下等裁决。
- **取回新会话后需刷新侧栏**：本机新增的会话需 DSH 重建索引后才会显示，必要时重启 DSH。
- 严格意义上这不是备份：它会**传播删除与错误修改**（删除需逐次确认）。
  重要资料请另留副本。
- `.credentials.yaml` 与 `**/node_modules/` 等机器本地内容不会被同步；但写在会话、附件、`.env`
  里的密钥仍可能被上传 —— 仓库私有也不等于加密。

## 开发

```sh
npm test                        # 一次跑完四层（会先重建 client.js）
node tests/unit/*.test.mjs      # 纯判定 + 端口契约 + 结构守卫
node tests/contract/*.test.mjs  # HTTP 载荷形状与入口契约
node tests/integration/engine.test.mjs     # 双机 push/pull / 工作区 / 忽略 / 裁决（27 项）
node tests/integration/delivery.test.mjs   # 交付模型的核心性质（16 项）
node tests/client/render.test.mjs          # 界面渲染（21 项）
npm run build                   # 只重建 client.js
```

**结构是写进测试的，不是写在文档里靠自觉**。下面四个测试文件是可执行的工程约定，
失败时请去改代码，不要改它们：

| 测试 | 它守住什么 |
| --- | --- |
| `tests/unit/dependency-rules.test.mjs` | 分层单向：domain/ports 纯净、app 不直接 IO、只有 composition 能 import 适配器 |
| `tests/unit/structure.test.mjs` | 单文件不超过 400 行、命名规范、分层目录齐全、domain 不读时钟/随机数 |
| `tests/unit/exports.test.mjs` | 每个 export 都得有别的文件在用 —— 不允许留"先写个 API 备着" |
| `tests/unit/ports.test.mjs` | 六个端口的方法清单与实际实现逐个对齐 |

「新代码该放哪里」见 [docs/architecture.md](docs/architecture.md) 第 10 节的决策表。

### 发布

完整流程（含 2FA、版本号语义、失败对照、回滚）见 [docs/RELEASE.md](docs/RELEASE.md)。
最短路径：

```sh
nvm use 22                   # Node >= 22.15（zstd）
npm version patch            # 或 minor / major
npm publish                  # prepublishOnly 会先跑 npm test（含客户端重建）
```

`files` 是白名单：只发 `index.js`、`client.js`、`src/`、`locale/`、三个构建脚本、
`cordis.patch.yml`、`icon.svg`、`docs/` 与文档。测试与对拍脚本不进包。
变更记录见 [CHANGELOG.md](CHANGELOG.md)。

### 行为等价性对拍（重构/大改后跑一次）

```sh
npm run parity
```

两个脚本，都是**只读**、都只碰临时目录与你自己机器的 `~/.dsh`：

| 脚本 | 它回答什么 |
| --- | --- |
| `scripts/parity-real-home.mjs` | 在**真实数据**上（51 个会话、13 个工作区、几百兆历史），新引擎的 `status` / `unitStates` / `config` / `localSessions` / 工作区路径解析与旧引擎**逐字段相同** |
| `scripts/parity-fixture.mjs` | 用**从真实 `~/.dsh` 拷出来的会话日志**造出 A2/A3/A4/A6/A7/A9 六种状态，再让两个引擎各自判定并逐条比较 |

第二个脚本会先断言"夹具**确实覆盖**了这六种状态"——否则「两边都是空表」也会假绿，
这是这个仓库自己踩过的坑（见 [docs/HANDOFF.md](docs/HANDOFF.md) 4.4）。

两个脚本在找不到旧引擎（`../dsh-chat-sync`）或真实 `~/.dsh` 时会**跳过并退出 0**，
所以迁移完成、旧目录删掉之后它们会自然失效，不会变成负担。

- **engine / delivery**：在临时目录里造两台「机器」和一个裸仓库当远端。
  delivery 那套专门验证：本端落后时仍可推送、推送后 main 同时具备双方内容而本机工作树未变、
  本端永不分叉、被忽略的会话不参与同步且不阻塞其他条目交付。
  它们只用自己创建的临时目录，不读写真实 `~/.dsh`，也不改 `~/.gitconfig`
  （`file://` 传输所需的 `protocol.file.allow` 通过一次性的 `GIT_CONFIG_GLOBAL` 提供）。
- **client/render**：这个环境没有浏览器控制，也没有可用的 react/react-dom（React 由宿主在浏览器里
  提供），所以用一个最小 React 模拟器把 `client.js` 真的渲染一遍。它**不能验证外观**，
  但能挡住「渲染期抛异常导致槽位空白」这类问题。纯逻辑（reducer / 选择器）另有
  `tests/client/panel-state.test.mjs`，不需要 React 就能跑。
- **客户端是产物**：`client.js` 由 `scripts/build-client.mjs` 从 `src/interfaces/client/**` 生成。
  装了 esbuild 就用 esbuild，没有就用内置的零依赖打包器（离线也能构建）。改了客户端源码要重新构建。

分层与依赖规则见 [docs/architecture.md](docs/architecture.md)。

| 路径 | 作用 |
| --- | --- |
| `index.js` | 宿主入口：**只做装配**（构建标记 + 组装根 + 两个驱动适配器） |
| `src/domain/` | 纯判定：状态分类、合并策略、计划、会话日志与「只增不减」不变量 |
| `src/ports/` | 端口契约（git / fs / zstd / 状态存储 / DSH 布局 / 过程日志） |
| `src/adapters/` | 端口的实现（spawn git、Node fs、zstd、文件状态、DSH 磁盘布局） |
| `src/app/` | 用例编排：push / pull / 工作区 / 裁决 / 对齐 / 修复 / 状态 / 运行管理 |
| `src/interfaces/` | 驱动适配器：HTTP 路由、`chat_sync` 工具、浏览器端 UI 源码 |
| `src/composition/` | 组装根：把上面几层接起来，导出与旧版同名的门面 |
| `scripts/build-client.mjs` | 把 `src/interfaces/client/**` 打成根目录 `client.js`（有 esbuild 用它，否则用内置零依赖打包器） |
| `client.js` | 浏览器端**产物**（不要直接改，改 src 后跑 `npm run build`） |
| `docs/design-sync-model.md` | 同步模型规格（13 种状态 × 推/拉行为） |
