// Cloudflare Worker entry: serves the roulette web app (static assets in ./public)
// and the shared-stock API. Each room code maps to one Durable Object, which is
// the single source of truth for that room's prizes and stock.
import { RouletteRoom } from './room.mjs';
export { RouletteRoom };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Roulette-Key',
  'Access-Control-Max-Age': '86400',
};

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...headers },
  });
}

function sameKey(given, expected) {
  const a = new TextEncoder().encode(String(given || ''));
  const b = new TextEncoder().encode(String(expected || ''));
  // Constant-time compare (length leak only).
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      // Static files (index.html, app.js, sounds …). Only reached if no asset matched.
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/api/health') return json({ ok: true, service: 'micro-roulette', keyConfigured: !!env.ACCESS_KEY });

    const match = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9-]{1,32})\/([a-z-]+)$/);
    if (!match) return json({ ok: false, error: 'not-found', message: '알 수 없는 주소입니다.' }, 404);
    if (!env.ACCESS_KEY) {
      return json({ ok: false, error: 'no-key-configured', message: '서버에 ACCESS_KEY 비밀값이 설정되지 않았습니다. 배포 안내의 "접속 키 설정"을 따라 주세요.' }, 503);
    }
    // Browsers cannot add headers to a WebSocket, so the socket sends the key in the query string.
    const key = request.headers.get('X-Roulette-Key') || url.searchParams.get('key');
    if (!sameKey(key, env.ACCESS_KEY)) return json({ ok: false, error: 'bad-key', message: '접속 키가 맞지 않습니다. 운영 → 공유 서버에서 키를 확인해 주세요.' }, 401);

    const room = match[1].toLowerCase();
    const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
    const inner = new URL('https://room/' + match[2]);
    inner.searchParams.set('room', room);
    const response = await stub.fetch(new Request(inner, request));
    if (response.webSocket) return response;
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
    return new Response(response.body, { status: response.status, headers });
  },
};
