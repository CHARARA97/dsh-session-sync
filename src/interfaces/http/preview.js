/**
 * 冲突两侧内容的预览（只给摘要，不把整份日志塞进界面）。
 */
import { decodeSessionLog } from '../../domain/session-log.js';

/** 会话日志：抽出最后若干条消息，用于「查看两侧内容」 */
export function sessionPreview(buf, zstd, max = 12) {
  const decoded = decodeSessionLog(buf, zstd);
  if (!decoded) return { ok: false, reason: '无法解码这份会话日志' };

  const msgs = [];
  for (const row of decoded.parsed) {
    if (row.type === 'user/message' && Array.isArray(row.data?.content)) {
      const text = row.data.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      const images = row.data.content.filter((c) => c.type === 'image').length;
      msgs.push({ role: 'user', time: row.time, text: text || (images ? `（${images} 张图片）` : '(空)') });
    } else if (row.type === 'assistant/message' && Array.isArray(row.data?.message?.content)) {
      const text = row.data.message.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      if (text.trim()) msgs.push({ role: 'assistant', time: row.time, text });
    }
  }

  return {
    ok: true,
    id: decoded.header.id,
    cwd: decoded.header.cwd || '',
    events: decoded.rows.length - 1,
    messageCount: msgs.length,
    truncated: msgs.length > max,
    messages: msgs.slice(-max).map((m) => ({
      ...m,
      text: m.text.length > 1200 ? m.text.slice(0, 1199) + '…' : m.text,
    })),
  };
}

/** 普通文件：文本给全文（可截断），二进制只报大小 */
export function textPreview(buf, maxBytes = 64 * 1024) {
  if (!buf || buf.includes(0)) return { binary: true, bytes: buf ? buf.length : 0 };
  const truncated = buf.length > maxBytes;
  const text = (truncated ? buf.subarray(0, maxBytes) : buf).toString('utf8');
  return { binary: false, bytes: buf.length, truncated, text: truncated ? text + '\n…（已截断）' : text };
}
