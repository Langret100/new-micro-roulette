# Capsule Shake! — shared-stock server version

Cloudflare Worker + one Durable Object per room code. All 5–8 roulettes draw from one
shared prize stock; the draw and the stock decrement happen in one step on the server,
so simultaneous draws never over-issue. Korean deployment guide: **배포안내.md**.

- Deploy: `npm install && npx wrangler login && npx wrangler deploy` (or Cloudflare dashboard → Import a repository).
- Use: every device opens the same bare workers.dev URL. Drawing needs no key; the optional `ACCESS_KEY` secret
  is only for editing prizes/stock/records (edits stay locked until it is set).
- Tests: `npm test` (offline), `tests/concurrency-live.mjs` and `tests/app-e2e-jsdom.mjs` (against `wrangler dev`)
