// Glitch Alley live server: name signups, who's online, and dev pranks.
//
// One Durable Object ("lobby") holds every open connection, so names stay
// unique and a dev command reaches everyone at once. Players never send
// anything but their name and which screen/game they're on.
//
//   POST /signup {name}        -> {name, token}   (token stays in the browser)
//   GET  /live?n=NAME&t=TOKEN  -> WebSocket       (no name/token = guest)
//
// Socket messages, client -> server:
//   {t:"status", view, game}           what the player is looking at
//   {t:"dev", key}                     unlock dev commands (key = DEV_KEY secret)
//   {t:"send", to, cmd, text}          dev only: prank NAME or "all"
// server -> client:
//   {t:"hello", name, member} {t:"count", n} {t:"cmd", cmd, text, from}
//   {t:"dev", ok} {t:"who", list} {t:"sent", n, cmd, to}

import { DurableObject } from "cloudflare:workers";

const ORIGINS = ["https://ad3333m.github.io", "http://localhost:8093"];
const NAME = /^[A-Z0-9_]{3,12}$/;
const CMDS = new Set(["scare", "msg", "flip", "shake", "party"]);

function cors(req) {
  const origin = req.headers.get("origin");
  return {
    "access-control-allow-origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    vary: "origin",
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function sha256(text) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sameSecret(given, real) {
  if (typeof given !== "string" || !real) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(real)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(req) });
    const isSocket = req.headers.get("upgrade") === "websocket";
    if (isSocket && !ORIGINS.includes(req.headers.get("origin"))) return new Response("wrong site", { status: 403 });
    const res = await env.LOBBY.get(env.LOBBY.idFromName("lobby")).fetch(req);
    if (isSocket) return res;
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(cors(req))) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  },
};

export class Lobby extends DurableObject {
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/signup" && req.method === "POST") return this.signup(req);
    if (url.pathname === "/live" && req.headers.get("upgrade") === "websocket") return this.join(url);
    return new Response("glitch alley live", { status: 404 });
  }

  // ponytail: no per-IP signup limit; add one if bots start grabbing names.
  async signup(req) {
    let name;
    try { name = String((await req.json()).name || "").trim().toUpperCase(); } catch { return json({ error: "bad request" }, 400); }
    if (!NAME.test(name) || name === "ALL" || name.startsWith("GUEST")) return json({ error: "3-12 letters, numbers or _" }, 400);
    const token = hex(crypto.getRandomValues(new Uint8Array(24)).buffer);
    const res = await this.env.DB.prepare("INSERT INTO players (name, token_hash, created) VALUES (?, ?, ?) ON CONFLICT(name) DO NOTHING")
      .bind(name, hex(await sha256(token)), Date.now()).run();
    if (!res.meta.changes) return json({ error: "name taken" }, 409);
    return json({ name, token });
  }

  async join(url) {
    let name = String(url.searchParams.get("n") || "").toUpperCase();
    const token = url.searchParams.get("t") || "";
    const stored = NAME.test(name) && token
      ? await this.env.DB.prepare("SELECT token_hash FROM players WHERE name = ?").bind(name).first("token_hash")
      : null;
    const member = !!stored && stored === hex(await sha256(token));
    if (!member) name = "GUEST" + String(Math.floor(1000 + Math.random() * 9000));

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ name, member, dev: false, fails: 0, view: "home", game: "", since: Date.now() });
    server.send(JSON.stringify({ t: "hello", name, member }));
    this.changed();
    return new Response(null, { status: 101, webSocket: client });
  }

  open() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  // Someone came, went or moved: new head count for all, full list for devs.
  changed() {
    const sockets = this.open();
    const people = sockets.map((ws) => ws.deserializeAttachment());
    const list = people.map(({ name, member, dev, view, game, since }) => ({ name, member, dev, view, game, since }));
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
      if (await sameSecret(m.key, this.env.DEV_KEY)) {
        me.dev = true;
        ws.serializeAttachment(me);
        ws.send(JSON.stringify({ t: "dev", ok: true }));
        this.changed();
      } else {
        me.fails += 1;
        ws.serializeAttachment(me);
        ws.send(JSON.stringify({ t: "dev", ok: false }));
        if (me.fails >= 3) ws.close(4003, "too many wrong keys");
      }
    } else if (m.t === "send" && me.dev && CMDS.has(m.cmd)) {
      const to = String(m.to || "").toUpperCase();
      const out = JSON.stringify({ t: "cmd", cmd: m.cmd, text: String(m.text || "").slice(0, 200), from: me.member ? me.name : "THE ARCADE" });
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
