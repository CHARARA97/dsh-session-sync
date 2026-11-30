/**
 * 会话历史里的附件引用 → 附件对象路径。
 *
 * 为什么需要这个模块：会话级同步只搬会话日志，而日志里的图片/文件 block
 * 只记录 `attachmentId`（内容寻址），真实字节在
 *
 *   attachments/v1/objects/<sha 前两位>/<sha>        ← 图片
 *   attachments/v1/file-objects/<sha 前两位>/<sha>   ← 普通文件
 *
 * 不同步这些对象，换机后 DSH 每次构造请求都要读历史上的图片 →
 * `AttachmentError(ATTACHMENT_NOT_FOUND)` → 该错误被上层统一包装成
 * `LlmError("...transport failed", "TRANSPORT")`，界面上表现为"传输失败"、
 * 每次发消息 0.5–1 秒内失败、4 次重试全败，与真实原因毫无关系。
 *
 * 本模块只做「从文本里认出引用了哪些对象」和「对象应该在哪」，不读盘、不判断存在性。
 */

/** `attachmentId` 的唯一合法形状（与 DSH 的 ID_PATTERN 一致）。 */
const ATTACHMENT_ID = /^sha256:([0-9a-f]{64})$/;

/**
 * 递归走一个 JSON 值，收集 `{type:'image'|'file', attachment:{attachmentId}}`。
 * 用结构判定而不是正则扫描字段，是因为 block 内字段顺序不保证，
 * 而 `attachmentId` 也可能出现在不相干的扩展数据里。
 */
function collect(value, out) {
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out);
    return;
  }
  if (!value || typeof value !== 'object') return;

  const kind = value.type === 'image' ? 'image' : value.type === 'file' ? 'file' : null;
  const ref = value.attachment;
  if (kind && ref && typeof ref === 'object') {
    const m = ATTACHMENT_ID.exec(String(ref.attachmentId ?? ''));
    if (m) out.set(m[1], kind);
  }

  for (const item of Object.values(value)) collect(item, out);
}

/**
 * 从会话日志文本里提取全部附件引用。
 *
 * 输入是**已解压**的 JSONL 文本；压缩/解码属于适配器职责。
 * 解析失败的行直接跳过——同步不该因为历史里有一行坏数据就整体失败。
 *
 * @param {string} text 会话日志（解压后）的完整文本
 * @returns {Map<string, 'image'|'file'>} sha256 → 存储类别
 */
export function attachmentRefsFromLog(text) {
  const out = new Map();
  if (typeof text !== 'string' || !text) return out;
  for (const line of text.split('\n')) {
    if (!line.includes('attachmentId')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    collect(row, out);
  }
  return out;
}

/**
 * 一个附件对象在本机/远端树里的相对路径（相对 `<DSH_HOME>`）。
 * @param {string} sha256 64 位十六进制摘要
 * @param {'image'|'file'} kind
 * @returns {string}
 */
function attachmentRelPath(sha256, kind) {
  const dir = kind === 'file' ? 'file-objects' : 'objects';
  return `attachments/v1/${dir}/${sha256.slice(0, 2)}/${sha256}`;
}

/**
 * 一个 `attachmentId` 可能对应的全部路径，按「图片优先」排序。
 * @param {string} sha256
 * @param {'image'|'file'} [kind] 已知类别时只返回一条
 * @returns {string[]}
 */
export function attachmentRelCandidates(sha256, kind) {
  if (kind === 'image') return [attachmentRelPath(sha256, 'image')];
  if (kind === 'file') return [attachmentRelPath(sha256, 'file')];
  return [attachmentRelPath(sha256, 'image'), attachmentRelPath(sha256, 'file')];
}
