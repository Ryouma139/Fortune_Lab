// FORTUNE LAB の Cloudflare Workers の入口。
//
// - /api/* だけがこの Worker に来る（wrangler.jsonc の assets.run_worker_first）。
//   画面のファイル（index.html・admin.html・assets/）は Cloudflare が静的ファイルとして直接配る。
// - DB は Hyperdrive 経由の Neon。リクエストごとに接続を開き、応答を返した後に閉じる（server/db.mjs）。
// - 中身の処理は Node の入口と同じ server/app.mjs。Node の http に似た req / res を作って渡す。

import { handleRequest } from './app.mjs';
import { runWithDb } from './db.mjs';

/** 本文の上限（いちばん大きい「まとめて保存」の 512KB に余裕を足したもの） */
const MAX_BODY = 600 * 1024;

/** Response に付けられない／付けても意味のないヘッダー */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding']);

/** 本文を上限まで読む。上限を超えたら null */
async function readBody(request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** app.mjs が使う res（setHeader / writeHead / end）を Response にまとめる */
class ResponseCollector {
  status = 200;
  headers = new Headers();
  body = null;
  headersSent = false;

  setHeader(name, value) {
    if (HOP_BY_HOP.has(name.toLowerCase())) return;
    this.headers.delete(name);
    for (const v of Array.isArray(value) ? value : [value]) this.headers.append(name, String(v));
  }

  writeHead(status, headers = {}) {
    this.status = status;
    for (const [k, v] of Object.entries(headers)) this.setHeader(k, v);
    this.headersSent = true;
  }

  end(body) {
    this.body = body ?? null;
    this.headersSent = true;
  }

  /** secure：HTTPS で来たリクエストなら、Cookie に Secure を必ず付ける（HTTPS のときだけ送られるように） */
  toResponse(secure) {
    if (secure) {
      const cookies = this.headers.getSetCookie();
      if (cookies.length) {
        this.headers.delete('Set-Cookie');
        for (const c of cookies) this.headers.append('Set-Cookie', /;\s*Secure(;|$)/i.test(c) ? c : `${c}; Secure`);
      }
    }
    // 204・304 は本文を持てない
    const body = this.status === 204 || this.status === 304 ? null : this.body;
    return new Response(body, { status: this.status, headers: this.headers });
  }
}

const json = (status, obj) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    const headers = {};
    request.headers.forEach((v, k) => { headers[k] = v; });

    let bodyText;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      bodyText = await readBody(request);
      if (bodyText === null) return json(413, { error: 'too large' });
    }

    const req = {
      method: request.method,
      url: url.pathname + url.search,
      headers,
      socket: { remoteAddress: headers['cf-connecting-ip'] ?? '' },
      bodyText,
    };
    const res = new ResponseCollector();
    try {
      await runWithDb(env.HYPERDRIVE.connectionString, () => handleRequest(req, res), (p) => ctx.waitUntil(p));
    } catch (e) {
      console.error(e);
      return json(503, { error: 'unavailable' });
    }
    return res.toResponse(url.protocol === 'https:');
  },
};
