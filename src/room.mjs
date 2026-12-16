// One Durable Object per room code. Cloudflare runs at most one instance of it,
// and it handles one event at a time; every mutation below is synchronous before
// the storage write, so two roulettes can never take the same last prize.
import { DurableObject } from 'cloudflare:workers';
import * as Logic from './room-logic.mjs';
import Stock from '../public/inventory-core.js';
// The standard prize list. 행사 재고 초기화 always goes back to it.
import standardText from '../public/보상명단.txt';
const standardRows = () => Stock.parseRewardText(standardText);

const secureRandom = () => {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] / 4294967296;
};

const reply = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

export class RouletteRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.state = null;
    ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get('state')) || Logic.freshState();
      // A newly deployed 보상명단.txt replaces the prize list once (issued counts kept).
      if (Logic.syncStandard(this.state, standardRows())) {
        await ctx.storage.put('state', this.state);
        this.broadcast(); // screens still attached after a wake-up see the new list at once
      }
    });
    // Answer keep-alive pings without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  screens() { return this.ctx.getWebSockets().length; }

  snapshot() { return Logic.publicState(this.state, { screens: this.screens() }); }

  broadcast() {
    const message = JSON.stringify({ type: 'state', state: this.snapshot() });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(message); } catch (_) { /* closed socket; cleaned up by webSocketClose */ }
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const action = url.pathname.slice(1);

    if (action === 'ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return reply({ ok: false, error: 'expected-websocket' }, 426);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: 'state', state: this.snapshot() }));
      this.broadcast(); // screen count changed
      return new Response(null, { status: 101, webSocket: client });
    }
    if (action === 'state' && request.method === 'GET') return reply({ ok: true, state: this.snapshot() });
    if (action === 'history' && request.method === 'GET') return reply(Logic.fullHistory(this.state));

    const handlers = {
      draw: body => Logic.draw(this.state, body, secureRandom),
      cancel: body => Logic.cancel(this.state, body),
      undo: body => Logic.undo(this.state, body),
      inventory: body => Logic.saveInventory(this.state, body),
      replace: body => Logic.replaceAll(this.state, body),
      init: body => Logic.initialize(this.state, body, standardRows()),
      'reset-stock': () => Logic.resetStock(this.state, standardRows()),
      'clear-history': () => Logic.clearHistory(this.state),
    };
    const handler = handlers[action];
    if (!handler || !['POST', 'PUT'].includes(request.method)) return reply({ ok: false, error: 'not-found', message: '알 수 없는 요청입니다.' }, 404);

    let body = {};
    try { body = await request.json(); } catch (_) { body = {}; }
    const before = this.state.version;
    let result;
    try {
      // Synchronous: nothing else can run between reading and changing the stock.
      result = handler(body);
    } catch (error) {
      if (error instanceof Logic.RoomError) return reply({ ok: false, error: error.code, message: error.message }, error.status);
      throw error;
    }
    if (this.state.version !== before) {
      await this.ctx.storage.put('state', this.state);
      this.broadcast();
    }
    return reply({ ...result, state: this.snapshot() });
  }

  async webSocketMessage(ws, message) {
    if (message === 'state') ws.send(JSON.stringify({ type: 'state', state: this.snapshot() }));
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, 'bye'); } catch (_) {}
    this.broadcast();
  }

  async webSocketError() { this.broadcast(); }
}
