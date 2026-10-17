import { MESSAGES } from '../../shared/messages.js';
/**
 * HTTP 响应与请求体工具。
 *
 * 约定（与旧实现一致，客户端依赖它）：**错误也返回 200**，body 为 `{ok:false,error}`。
 * 这样前端只需要读 JSON，不必区分网络层错误与业务错误。
 */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

export function json(res, code, payload) {
  try {
    res.writeHead(code, JSON_HEADERS);
    res.end(JSON.stringify(payload));
  } catch { /* 连接可能已断开 */ }
}

/** 读请求体；上限 2 MiB（与旧实现一致），超限直接断开 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (d) => {
      buf += d;
      if (buf.length > 2 * 1024 * 1024) {
        reject(new Error(MESSAGES.BODY_TOO_LARGE));
        req.destroy();
      }
    });
    req.on('end', () => resolve(buf));
    req.on('error', reject);
  });
}

/** 读并解析 JSON 对象体；空体视为 {} */
export async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  const j = JSON.parse(raw);
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error(MESSAGES.INVALID_BODY);
  return j;
}

/** 统一的错误包装：任何 handler 抛错都变成 200 + {ok:false,error} */
export async function guard(res, fn) {
  try {
    await fn();
  } catch (e) {
    json(res, 200, { ok: false, error: String(e?.message || e) });
  }
}
