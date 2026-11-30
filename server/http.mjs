// HTTP の小さな道具（API サーバーの各ファイルで共通に使う）

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* 壊れた値は無視 */ }
    }
  }
  return out;
}

export function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

export const tooMany = (res, wait) => send(res, 429, { error: 'too many requests' }, { 'Retry-After': String(wait) });

export function readJson(req, limit) {
  if (Number(req.headers['content-length'] ?? 0) > limit) return Promise.reject(new HttpError(413, 'too large'));
  // Cloudflare Workers の入口（server/worker.mjs）は、本文を文字列で渡してくる
  if (typeof req.bodyText === 'string') {
    if (new TextEncoder().encode(req.bodyText).length > limit) return Promise.reject(new HttpError(413, 'too large'));
    try {
      return Promise.resolve(JSON.parse(req.bodyText || 'null'));
    } catch {
      return Promise.reject(new HttpError(400, 'bad json'));
    }
  }
  return new Promise((ok, ng) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        ng(new HttpError(413, 'too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); } catch { ng(new HttpError(400, 'bad json')); }
    });
    req.on('error', ng);
  });
}

/** 別サイトからのフォーム送信などを弾く（同一オリジンの fetch は JSON で来る） */
export const isJsonRequest = (req) => String(req.headers['content-type'] ?? '').startsWith('application/json');

export const STAR_IDS = new Set(['hoshi', 'ne', 'kaze', 'hana', 'mori', 'ame', 'umi', 'taiyo', 'tsuki', 'mi', 'yama', 'kawa']);
