# 情况枚举（完整清单）

本文回答一个问题：**同步过程中一共有多少种情况，它们各自会怎么走。**
所有条目都由代码实际跑出（`classifyState` / `deliveryAction` / `retrievalAction` /
`isMutedPath` / `selectFilteredSessions`），不是凭记忆列的。

---

## 1. 单元状态空间

### 1.1 建模

一条路径在三个版本里各有两种存在性：

| 符号 | 含义 |
| --- | --- |
| **B** | 共同祖先（`merge-base`）里的版本 |
| **L** | 本机（`localHead` 树）里的版本 |
| **R** | 远端（`origin/<branch>` 树）里的版本 |

存在性是 2³ = 8 种。存在时的内容关系用**集合划分**计数（Bell 数）：
k 个位置存在时有 `Bell(k)` 种。（Bell(2)=2，Bell(3)=5。）

原始赋值空间 4³ = 64（每位置「不存在 + 3 种内容」），按相等关系折叠后是
**15 种本质情形**。

### 1.2 十五种情形 → 十一个状态

| # | B | L | R | 内容关系 | 状态 | 需裁决 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | ∅ | ∅ | ∅ | — | A1 已同步 | 否 |
| 2 | ∅ | ∅ | 有 | — | A7 远端新增 | 否 |
| 3 | ∅ | 有 | ∅ | — | A6 本机新增 | 否 |
| 4 | ∅ | 有 | 有 | L=R | A1 | 否 |
| 5 | ∅ | 有 | 有 | L≠R | A8 双方各自新增 | **是** |
| 6 | 有 | ∅ | ∅ | — | **A1**（语义上是 A10） | 否 |
| 7 | 有 | ∅ | 有 | R=B | A9 本机已删除 | **是** |
| 8 | 有 | ∅ | 有 | R≠B | A12 本机已删除·远端已修改 | **是** |
| 9 | 有 | 有 | ∅ | L=B | A11 远端已删除 | **是** |
| 10 | 有 | 有 | ∅ | L≠B | A13 远端已删除·本机已修改 | **是** |
| 11 | 有 | 有 | 有 | B=L=R | A1 | 否 |
| 12 | 有 | 有 | 有 | B=L≠R | A3 仅远端已修改 | 否 |
| 13 | 有 | 有 | 有 | B=R≠L | A2 仅本机已修改 | 否 |
| 14 | 有 | 有 | 有 | L=R≠B | A1 | 否 |
| 15 | 有 | 有 | 有 | 两两不等 | A4 双方已修改 | 否 → 可能升 A5 |

**A1 覆盖 5 种情形。**

### 1.3 两个不产出的状态

| 状态 | 性质 | 原因 |
| --- | --- | --- |
| **A10** 双方均已删除 | **编号保留，分类器不产出** | `classifyState` 第一行 `same(l,r)` 对「两边都不存在」成立，直接返回 A1。原来那行 `if (b && !l && !r) return 'A10'` 是死代码，已删除；编号与文案保留（旧记录与界面可能引用） |
| **A5** 双方已修改·待裁决 | **派生状态** | 分类只到 A4；内容层合并失败后才改写为 A5 |

`NEEDS_DECISION_STATES` 含 A5、不含 A10。`classifyState` 的 `@returns` 仍声明 A10。

---

## 2. 处置矩阵（表 B / 表 C）

`kind` 只在 A4 / A5 / A8 分叉：`cache` 走 `cache-ours`（唯一自动裁决），其余走 `merge`。

| 状态 | push | pull |
| --- | --- | --- |
| A1 | `keep-remote` | `passthrough` |
| A2 | `ours` | `passthrough` |
| A3 | `keep-remote` | `passthrough` |
| A4 | `merge` / cache→`cache-ours` | `merge` / cache→`cache-ours` |
| A5 | `merge` / cache→`cache-ours` | `merge` / cache→`cache-ours` |
| A6 | `ours` | `passthrough` |
| A7 | `keep-remote` | `passthrough` |
| A8 | `merge` / cache→`cache-ours` | `merge` / cache→`cache-ours` |
| A9 | 无记忆→`protect-hold`；delete→`delete`；其它→`keep-remote` | `passthrough` |
| A10 | `keep-remote` | `passthrough` |
| A11 | `keep-remote` | 无记忆→`protect-hold`；delete→`unprotect`；其它→`protect` |
| A12 | 同 A9（push） | 同 A11（pull） |
| A13 | delete→`keep-remote`；**remote→`keep-remote`**；其它→`ours` | 同 A11 |

另有两个入口覆盖：`forced === 'delete'` → `DELETE`；`forced` 其它 → `OURS`（跳过一切合并判断）。

**动作值域 9 种全部会被产生**，无死动作。

---

## 3. 已记住的裁决（5 种输入 → 3 种语义）

| 记忆值 | `decisionState` | 说明 |
| --- | --- | --- |
| 无 | `ask` | 没回答过 |
| `{choice:'delete'}` | `delete` | 明确删除 |
| `{choice:'keep'}` | `keep` | 明确保留 |
| `{choice:'local'}` | `keep` | 删除类里的脏值 |
| `{choice:'remote'}` | `keep` | 同上 |
| `{}` | `keep` | 有记录即算已答 |

规则：**只有 `delete` 是 delete，其余非空一律 keep。** 理由是安全侧——最坏是「删除没同步过去」，而不是「数据被误删」。

---

## 4. 冲突情形（13 条）

### 4.1 删除类（4 条，状态与情形一对一）

| 状态 | 情形 | 选项 × 效果 |
| --- | --- | --- |
| A9 | CC-10 `delete-local` | `delete`→push-delete / `keep`→keep-as-is |
| A11 | CC-11 `remote-deleted` | `delete`→accept-delete / `keep`→keep-as-is |
| A12 | CC-12 `delete-modify` | `delete`→push-delete / `keep`→take-remote |
| A13 | CC-13 `modify-delete` | `delete`→accept-delete / `keep`→keep-local |

`delete-local` 只在**推送侧**产生（`sideHint: 'delivery'`）。

### 4.2 内容 / 损坏类（9 条）

CC-01 `divergent-session-history`、CC-02 `header-mismatch`、CC-03 `unreadable`、
CC-04 `corrupt-session-log`、CC-05 `text-overlap`、CC-06 `binary-both-changed`、
CC-07 `no-common-base`、CC-08 `json-invalid-after-merge`、CC-09 `merge-file-failed`

9 条**全部只有 `local` / `remote` / `both`**。它们从 A4/A8 的「试合并失败」派生，不来自分类状态。

### 4.3 选项 × 效果（5 个值 → 6 种效果）

| 选项 | 效果 | 用于 |
| --- | --- | --- |
| `local` | keep-local | CC-01…CC-09 |
| `remote` | take-remote | CC-01…CC-09 |
| `both` | both | CC-01…CC-09 |
| `delete` | **push-delete** | CC-10、CC-12 |
| `delete` | **accept-delete** | CC-11、CC-13 |
| `keep` | keep-as-is | CC-10、CC-11 |
| `keep` | **take-remote** | CC-12 |
| `keep` | **keep-local** | CC-13 |

同一个 `delete` 在 CC-10/12 是「删远端」、在 CC-11/13 是「删本机」；
同一个 `keep` 有 3 种不同含义。**界面只显示「删除 / 保留」会误导，语义取决于情形。**

---

## 5. 忽略判定（`isMutedPath`）

三个路径类型 × 会话是否被忽略 × 有无未决冲突 = 12 种

| 路径类型 | 会话被忽略 | 有未决冲突 | 结果 |
| --- | --- | --- | --- |
| 会话日志 | 否 | 否 | 进入 A1–A13 |
| 会话日志 | 是 | — | IGNORED |
| 会话日志 | 否 | 是 | IGNORED |
| 会话投影缓存 | 否 | 否 | 进入分类（A4/A8 时走 cache-ours） |
| 会话投影缓存 | 是 | — | IGNORED |
| 会话投影缓存 | 否 | 是 | IGNORED |
| 普通文件 | —（无关） | 否 | 进入 A1–A13 |
| 普通文件 | —（无关） | 是 | IGNORED |

**普通文件不受「忽略会话」影响**：非会话路径的会话 id 恒为 null。

---

## 6. 仓库维度（两个独立仓库）

| 仓库 | 远端 ref | 忽略来源 | 冲突落点 |
| --- | --- | --- | --- |
| `main`（主数据） | `origin/main` | `pathIsMuted`（忽略清单 + 未决冲突） | delivery / retrieval |
| `ws:<id>`（工作区影子） | `origin/ws/<id>` | `info/exclude`（git 自己算） | `resolveInRepo` |

**两者 ref 不同。** 硬编码 `origin/main` 会让工作区查不到自己的远端——这是真实发生过的缺陷。
工作区侧的忽略判定曾经被写死成 `() => false`，导致 `info/exclude` 排除的路径仍进入三方比较，
一次产生 155 项假的 A9 冲突。

---

## 7. 工作区路径解析（5 个来源）

按优先级：

1. `override` —— 界面「改本机路径」写的（本机专属）
2. `base` —— 配置的统一目录 + basename
3. `recorded`（本机存在）—— 登记表路径
4. `remapped` —— 跨机器主目录前缀重映射
5. `recorded`（回退）—— 认不出来原样返回，让上层报"路径不存在"

另有 `none`（登记项没有 path）。

---

## 8. 工作区结果（8 种）× 失败原因（4 种）

| outcome | 级别 | 失败原因 |
| --- | --- | --- |
| pushed / pulled / upToDate / empty | ok | — |
| ignored / skipped | skip | — |
| held | warn | — |
| error | error | no-path / mkdir / conflict / merge |

8 个结果 + 4 个原因 = **12 种语义**（只有 `error` 带原因）。

---

## 9. 会话日志处理链

| 环节 | 取值 |
| --- | --- |
| 校验问题 | empty / missing-seq / gap / rewind / unreadable（5） |
| 合并结果 | equal / ours / theirs / divergent / header-mismatch / unreadable（6） |
| 写入模式 | same / write / keep-disk / conflict（4） |
| 写后复核 | shorter / invalid / unreadable（3） |

关系：

- 合并 `equal` / `ours` / `theirs` → 可直接写，无需复核
- 合并 `divergent` / `header-mismatch` / `unreadable` → 不再合并，转内容冲突
- 写入 `same` / `write` → 通过；`keep-disk` / `conflict` → 停手
- 写后复核命中任一 → 拒绝写入并回滚

---

## 10. 会话可见性（24 种）

来源（user / subagent）× 归档（是 / 否）× 归档筛选（hide / all / only）× 显示子代理（开 / 关）

24 种组合里 **12 可见、12 隐藏**。规律：

- `user` + 未归档：除 `only` 外都可见
- `user` + 已归档：`hide` 隐藏，`all` / `only` 可见
- `subagent` + 未归档：必须**打开子代理开关**才可见（`only` 下仍隐藏）
- `subagent` + 已归档：`hide` 恒隐藏；`all` / `only` 需开关打开

**`only` + 子代理开关打开 + 子代理未归档 → 仍不可见**（子代理从不归档）。
这是一条由数据事实推出的不可达组合。

---

## 11. 运行入口（16 种）

方向（push / pull）× 范围（all / session）× 来源（web / agent-tool / resolve-conflicts / test）

| 范围 | 语义 |
| --- | --- |
| `all` | 全部会话 + 主数据 + 全部工作区 |
| `session` | 仅选中会话所在工作区 + 主数据 |

---

## 12. 其余单值维度

| 维度 | 取值 |
| --- | --- |
| 单元类型 | session-log / cache / text / binary（4） |
| 工作区取回方式 | ff / merge / reset（3） |
| 强制覆盖方向 | pull / push（2） |
| 对齐结果 | upToDate / aligned（2） |
| 裁决结果 | applied / needs-choice（2） |
| 仓库状态 | no-remote / no-local / unrelated / empty / uptodate（5） |
| 会话概览状态 | same / differs / remote-only / local-only（4） |
| 裁决错误 | 14 条（`RE-01`…`RE-14`） |

---

## 13. 死分支与不可达清单

| 项 | 性质 |
| --- | --- |
| `A10` 分支 | **已删除**（原本被 `same(l,r)` 短路，属死代码）；编号保留在 `STATE_LABEL` |
| `A5` | 不由分类器产生，内容层派生 |
| `delete-local` 在取回侧 | 不可能出现（`sideHint: delivery`） |
| `only` + 子代理 | 子代理从不归档，该组合下不可见 |
| 普通文件 × 忽略会话 | 无关（id 恒为 null） |
| 工作区 × `origin/main` | ref 不存在（必须用 `origin/ws/<id>`） |

---

## 14. 如何复核本文

```sh
node tests/unit/cases.test.mjs        # 13 条情形与选项
node tests/unit/outcomes.test.mjs     # 各族的代号与文案
node tests/unit/session-origin.test.mjs
node tests/client/panel-state.test.mjs  # 可见性组合
```
