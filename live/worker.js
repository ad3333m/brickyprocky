// Glitch Alley live server: who's online, and dev pranks.
//
// One Durable Object ("lobby") holds every open connection, so a dev
// command reaches everyone at once. Players never send anything but the name
// they typed on entry and which screen/game they're on. Names aren't accounts:
// a name already online gets a number added (ADAM, ADAM2...).
//
//   GET /live?n=NAME  -> WebSocket
//
// Socket messages, client -> server:
//   {t:"status", view, game}           what the player is looking at
//   {t:"dev", key}                     unlock dev commands (key = DEV_KEY secret, a 5-digit pin)
//   {t:"send", to, cmd, text}          dev only: prank NAME or "all"
// server -> client:
//   {t:"hello", name} {t:"count", n} {t:"cmd", cmd, text, from}
//   {t:"dev", ok} {t:"who", list} {t:"sent", n, cmd, to}

import { DurableObject } from "cloudflare:workers";

const ORIGINS = ["https://glitchalley.pages.dev", "https://ad3333m.github.io", "http://localhost:8093"];
// The Google Sites copy runs inside a Sites "embed code" frame on this host.
const allowed = (o) => ORIGINS.includes(o) || /^https:\/\/[a-z0-9-]+-atari-embeds\.googleusercontent\.com$/.test(o || "");
const IDLE_MS = 90000; // pages send "ping" every 30s; a socket silent this long is a ghost
const NAME = /^[A-Z0-9_]{3,12}$/;
const CMDS = new Set(["scare", "msg", "flip", "shake", "party"]);

function cors(req) {
  const origin = req.headers.get("origin");
  return {
    "access-control-allow-origin": allowed(origin) ? origin : ORIGINS[0],
    "access-control-allow-methods": "GET, OPTIONS",
    vary: "origin",
  };
}

async function sha256(text) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

async function sameSecret(given, real) {
  if (typeof given !== "string" || !real) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(real)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
    const isSocket = req.headers.get("upgrade") === "websocket";
    if (isSocket && !allowed(req.headers.get("origin"))) return new Response("wrong site", { status: 403 });
    const res = await env.LOBBY.get(env.LOBBY.idFromName("lobby")).fetch(req);
    if (isSocket) return res;
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors(req))) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  },
};

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Answers pings without waking the object; the timestamp shows who's still there.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/live" && req.headers.get("upgrade") === "websocket") return this.join(url, req.headers.get("cf-connecting-ip") || "");
    return new Response("glitch alley live", { status: 404 });
  }

  async join(url, ip) {
    let name = String(url.searchParams.get("n") || "").trim().toUpperCase();
    if (!NAME.test(name) || name === "ALL") name = "GUEST" + String(Math.floor(1000 + Math.random() * 9000));
    const taken = new Set(this.open().map((ws) => ws.deserializeAttachment().name));
    for (let i = 2, base = name.slice(0, 10); taken.has(name); i++) name = base + i;

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ name, ip, dev: false, fails: 0, view: "home", game: "", since: Date.now() });
    server.send(JSON.stringify({ t: "hello", name }));
    this.changed();
    return new Response(null, { status: 101, webSocket: client });
  }

  open() {
    const now = Date.now();
    return this.ctx.getWebSockets().filter((ws) => {
      if (ws.readyState !== WebSocket.OPEN) return false;
      const seen = Math.max(+(this.ctx.getWebSocketAutoResponseTimestamp(ws) || 0), ws.deserializeAttachment().since);
      if (now - seen < IDLE_MS) return true;
      try { ws.close(1001, "timed out"); } catch { /* gone */ }
      return false;
    });
  }

  // Someone came, went or moved: new head count for all, full list for devs.
  changed() {
    const sockets = this.open();
    const people = sockets.map((ws) => ws.deserializeAttachment());
    const list = people.map(({ name, dev, view, game, since }) => ({ name, dev, view, game, since }));
    const count = JSON.stringify({ t: "count", n: sockets.length });
    const who = JSON.stringify({ t: "who", list });
    sockets.forEach((ws, i) => {
      try { ws.send(count); if (people[i].dev) ws.send(who); } catch { /* closing */ }
    });
  }

  async webSocketMessage(ws, data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    const me = ws.deserializeAttachment();

    if (m.t === "status") {
      me.view = String(m.view || "").slice(0, 20);
      me.game = String(m.game || "").slice(0, 60);
      ws.serializeAttachment(me);
      this.changed();
    } else if (m.t === "dev") {
      // A 5-digit pin is guessable, so each network gets 5 wrong tries per 10 minutes.
      // ponytail: kept in memory, so it resets if the object restarts; fine for a pin.
      this.fails = this.fails || new Map();
      const f = this.fails.get(me.ip);
      if (f && f.n >= 5 && Date.now() - f.at < 600000) return ws.send(JSON.stringify({ t: "dev", ok: false, locked: true }));
      if (await sameSecret(m.key, this.env.DEV_KEY)) {
        me.dev = true;
        ws.serializeAttachment(me);
        ws.send(JSON.stringify({ t: "dev", ok: true }));
        this.changed();
      } else {
        me.fails += 1;
        const g = f && Date.now() - f.at < 600000 ? f : { n: 0, at: Date.now() };
        g.n += 1;
        this.fails.set(me.ip, g);
        ws.serializeAttachment(me);
        ws.send(JSON.stringify({ t: "dev", ok: false }));
        if (me.fails >= 3) ws.close(4003, "too many wrong keys");
      }
    } else if (m.t === "send" && me.dev && CMDS.has(m.cmd)) {
      const to = String(m.to || "").toUpperCase();
      const out = JSON.stringify({ t: "cmd", cmd: m.cmd, text: String(m.text || "").slice(0, 200), from: me.name });
      let n = 0;
      for (const s of this.open()) {
        if (s === ws) continue;
        if (to === "ALL" || s.deserializeAttachment().name === to) { s.send(out); n++; }
      }
      ws.send(JSON.stringify({ t: "sent", n, cmd: m.cmd, to }));
    }
  }

  webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, "bye"); } catch { /* already closed */ }
    this.changed();
  }

  webSocketError() {
    this.changed();
  }
}
