/**
 * 横切文案登记表 —— **重复出现**的用户可见说法只在这里写一次。
 *
 * 起因：审计发现 `'已有同步任务进行中，请稍后重试。'` 在 11 个地方各写了一遍，
 * `'method not allowed'` 也是 11 遍，另有若干条 2–3 遍。改一次措辞要改十几处，
 * 漏一处就是两种说法并存 —— 用户看到的是"同一个错误偶尔换个说法"。
 *
 * 边界（刻意不搬）：
 *   - **一次性、带上下文插值**的说明（例如"工作区「x」的忽略规则写入失败（原因）"）
 *     留在出事的地方 —— 搬进登记表只会把上下文和代码拆开，反而更难读。
 *   - 日志里的过程文案（`progress.info('stage', '…')`）属于叙事，不是错误码。
 *
 * 守卫：`tests/unit/messages.test.mjs` 断言每条登记文案在 src 里**只出现一次**
 * （即只出现在这个文件里）。
 */

export const MESSAGES = Object.freeze({
  /** 同一时刻只允许一个同步操作 */
  BUSY: '已有同步任务进行中，请稍后重试。',
  /** HTTP 方法不对 */
  METHOD_NOT_ALLOWED: 'method not allowed',
  /** 本机没有 git */
  GIT_MISSING: '本机没有找到 git，请先安装 Git 后重试。',
  /** 找不到工作区登记项 */
  WORKSPACE_NOT_FOUND: '未找到该工作区。',
  /** 请求里缺 path */
  MISSING_PATH: '缺少 path。',
  /** 工作区在本机没有可用目录（登记路径不存在且无法重映射） */
  WORKSPACE_NO_PATH: '该工作区在本机无可用路径。',
  /** 会话日志修复：本机没有这份文件 */
  NO_SUCH_FILE: '本机没有这个文件。',
  /** 会话日志修复：路径不是会话日志 */
  NOT_SESSION_LOG: '这不是会话日志的路径。',
  /** 强制覆盖：mode 只能是 pull / push（两个变体已统一成这一句） */
  FORCE_MODE: 'mode 仅可为 pull（以远端覆盖本机）或 push（以本机覆盖远端）。',
  /** 请求体超过 2 MiB */
  BODY_TOO_LARGE: '请求体过大',
  /** 请求体不是 JSON 对象 */
  INVALID_BODY: '请求体必须是 JSON 对象',
  /** 裁决请求里缺 pendingId */
  MISSING_PENDING_ID: '缺少 pendingId。',
  /** 工作区路径请求里缺 workspaceId */
  MISSING_WORKSPACE_ID: '缺少 workspaceId。',
  /** 待裁决记录不见了（已处理 / 被清理）——两个变体统一成这一条 */
  PENDING_NOT_FOUND: '未找到该待裁决记录（可能已处理或清理）。',
  /** 冲突项 id 对不上 */
  CONFLICT_NOT_FOUND: '未找到该冲突项。',
  /** 一项都没选就点了应用 */
  NO_CHOICE: '还没有选择任何一项的处理方式。',
});

/** 便于测试遍历 */
export const MESSAGE_VALUES = Object.freeze(Object.values(MESSAGES));
