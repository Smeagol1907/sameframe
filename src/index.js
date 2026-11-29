// SameFrame server: one Cloudflare Worker + one Durable Object per room.
// Browsers connect over WebSocket; play / pause / seek state is stamped with
// server time and fanned out so every viewer lands on the same frame.
// Tips are paid peer to peer in Bitcoin Cash: the server never holds funds,
// it only relays tip announcements that every client re-checks on chain.

import { DurableObject } from "cloudflare:workers";
import { APP_JS, APP_CSS } from "./client_bundle.js";
import { landingPage, roomPage, deckPage, notFoundPage, disclaimerPage } from "./pages.js";
import { handleSource } from "./source.js";
import { CONFIG } from "./config.js";

// Firebase web config and reCAPTCHA site key come from Worker variables
// (FIREBASE_WEB_CONFIG as JSON, RECAPTCHA_SITE_KEY), so the repo holds no
// project-specific keys. Without them the AI card says it is not configured.
function aiConfig(env) {
  let firebase = CONFIG.ai.firebase;
  try {
    if (env.FIREBASE_WEB_CONFIG) firebase = JSON.parse(env.FIREBASE_WEB_CONFIG);
  } catch {}
  return {
    ...CONFIG.ai,
    firebase,
    recaptchaSiteKey: env.RECAPTCHA_SITE_KEY || CONFIG.ai.recaptchaSiteKey,
  };
}

const MAX_MSG = 8192;
const MAX_SOCKETS = 12;
const ROOM_TTL_MS = 24 * 60 * 60 * 1000; // empty rooms are wiped after 24h

const SEC_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...SEC_HEADERS },
  });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
      ...SEC_HEADERS,
    },
  });
}

const CODE_RE = /^[A-Za-z0-9]{4,12}$/;

export function cleanName(s) {
  return String(s || "")
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .trim()
    .slice(0, 24);
}

export function cleanText(s, max) {
  return String(s || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
}

export function cleanUrl(u, max = 2000) {
  try {
    const x = new URL(String(u));
    if (x.protocol !== "https:" && x.protocol !== "http:") return "";
    return x.href.length > max ? "" : x.href;
  } catch {
    return "";
  }
}

// Accepts P2PKH / P2SH cash addresses with or without the prefix.
export function cleanCashAddress(a) {
  let s = String(a || "").trim().toLowerCase();
  if (!s) return "";
  if (!s.includes(":")) s = "bitcoincash:" + s;
  if (!/^bitcoincash:[qpzr][02-9ac-hj-np-z]{41}$/.test(s)) return "";
  return s;
}

function num(v, def = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function roomStub(env, code) {
  return env.ROOMS.get(env.ROOMS.idFromName(code.toUpperCase()));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const source = handleSource(url);
    if (source) return source;

    if (path === "/" || path === "/index.html") return html(landingPage(url.origin));
    if (path === "/deck" || path === "/deck/") return html(deckPage(url.origin));
    if (path === "/disclaimer" || path === "/disclaimer/") return html(disclaimerPage(url.origin));
    if (path === "/health") return new Response("ok");

    if (path === "/app.js") {
      return new Response(APP_JS, {
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "public, max-age=300",
          ...SEC_HEADERS,
        },
      });
    }
    if (path === "/app.css") {
      return new Response(APP_CSS, {
        headers: { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=300" },
      });
    }

    let m = path.match(/^\/r\/([A-Za-z0-9]{4,12})\/?$/);
    if (m) return html(roomPage(url.origin, m[1].toUpperCase(), aiConfig(env)));

    m = path.match(/^\/ws\/([A-Za-z0-9]{4,12})$/);
    if (m) {
      if ((request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
        return new Response("Expected WebSocket", { status: 426 });
      }
      return roomStub(env, m[1]).fetch(request);
    }

    m = path.match(/^\/api\/room\/([A-Za-z0-9]{4,12})$/);
    if (m) return roomStub(env, m[1]).fetch(new Request("https://room/info"));

    return html(notFoundPage(url.origin), 404);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.chat = null;
    this.rate = new Map();
    try {
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    } catch {}
  }

  async load() {
    if (!this.room) {
      this.room = (await this.ctx.storage.get("room")) || {
        state: null,
        video: null,
        owner: null,
        payout: "",
        tips: [],
      };
      if (!Array.isArray(this.room.tips)) this.room.tips = [];
    }
    return this.room;
  }

  async save() {
    await this.ctx.storage.put("room", this.room);
  }

  async loadChat() {
    if (!this.chat) this.chat = (await this.ctx.storage.get("chat")) || [];
    return this.chat;
  }

  async pushChat(entry) {
    const chat = await this.loadChat();
    chat.push(entry);
    if (chat.length > 150) chat.splice(0, chat.length - 150);
    await this.ctx.storage.put("chat", chat);
  }

  // At most 10 messages per 10 seconds per viewer.
  allow(cid, bucket = "chat", max = 10) {
    const key = bucket + ":" + cid;
    const now = Date.now();
    const list = (this.rate.get(key) || []).filter((t) => now - t < 10000);
    if (list.length >= max) {
      this.rate.set(key, list);
      return false;
    }
    list.push(now);
    this.rate.set(key, list);
    return true;
  }

  attachment(ws) {
    try {
      return ws.deserializeAttachment() || {};
    } catch {
      return {};
    }
  }

  setAttachment(ws, a) {
    try {
      ws.serializeAttachment(a);
    } catch {}
  }

  sockets(exclude) {
    return this.ctx.getWebSockets().filter((ws) => {
      if (ws === exclude) return false;
      if (ws.readyState !== 1) return false;
      return !this.attachment(ws).gone;
    });
  }

  members(exclude) {
    const seen = new Map();
    for (const ws of this.sockets(exclude)) {
      const a = this.attachment(ws);
      if (a.cid && !seen.has(a.cid)) seen.set(a.cid, { cid: a.cid, name: a.name });
    }
    return [...seen.values()];
  }

  send(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {}
  }

  broadcast(obj, exclude) {
    const s = JSON.stringify(obj);
    for (const ws of this.sockets(exclude)) {
      try {
        ws.send(s);
      } catch {}
    }
  }

  tipTotal(room) {
    return room.tips.reduce((s, t) => s + (t.sats || 0), 0);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const room = await this.load();

    if (url.pathname === "/info") {
      return json({
        exists: !!(room.owner || room.video || this.members().length),
        video: room.video,
        payout: room.payout,
        members: this.members().map((m) => m.name),
        tips: room.tips.length,
        tipSats: this.tipTotal(room),
      });
    }

    const cid =
      String(url.searchParams.get("cid") || "")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 40) || crypto.randomUUID();
    const name = cleanName(url.searchParams.get("name")) || "Guest";

    // A reconnect from the same browser replaces its old socket.
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.attachment(ws);
      if (a.cid === cid && !a.gone) {
        a.gone = true;
        this.setAttachment(ws, a);
        try {
          ws.close(4001, "replaced");
        } catch {}
      }
    }

    if (this.sockets().length >= MAX_SOCKETS) {
      return new Response("Room is full", { status: 429 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    this.setAttachment(server, { cid, name, gone: false });

    // The first viewer of a brand-new room owns it (chooses where tips go).
    if (!room.owner) {
      room.owner = cid;
      await this.save();
    }

    const chat = await this.loadChat();
    this.send(server, {
      t: "welcome",
      you: cid,
      owner: room.owner,
      state: room.state,
      video: room.video,
      payout: room.payout,
      tipSats: this.tipTotal(room),
      members: this.members(),
      chat: chat.slice(-80),
      now: Date.now(),
    });
    this.broadcast({ t: "members", members: this.members(), joined: { cid, name } }, server);
    await this.ctx.storage.deleteAlarm();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > MAX_MSG) return;
    let d;
    try {
      d = JSON.parse(message);
    } catch {
      return;
    }
    if (!d || typeof d !== "object") return;
    const a = this.attachment(ws);
    if (a.gone || !a.cid) return;

    switch (d.t) {
      case "time":
        this.send(ws, { t: "time", c: num(d.c), s: Date.now() });
        return;

      case "state":
        await this.onState(ws, a, d);
        return;

      case "video": {
        const u = cleanUrl(d.url);
        if (!u) return;
        // Only the room's host chooses what everyone watches.
        if ((await this.load()).owner !== a.cid) {
          this.send(ws, { t: "error", text: "Only the host can change the video." });
          return;
        }
        if (!this.allow(a.cid, "video", 8)) {
          this.send(ws, { t: "error", text: "Changing videos too fast, wait a few seconds." });
          return;
        }
        const room = await this.load();
        room.video = { url: u, title: cleanText(d.title, 120) || "Video" };
        room.state = null; // new video starts paused at 0
        await this.save();
        this.broadcast({ t: "video", video: room.video, by: a.cid, name: a.name });
        return;
      }

      case "host": {
        // The host can hand the room over to someone who is in it right now.
        const room = await this.load();
        if (room.owner !== a.cid) return;
        const to = String(d.cid || "").slice(0, 60);
        const target = this.members().find((m) => m.cid === to);
        if (!target || to === a.cid) return;
        room.owner = to;
        room.payout = ""; // tips should go to the new host's wallet, not the old one
        await this.save();
        this.broadcast({ t: "owner", owner: to, name: target.name, by: a.name });
        this.broadcast({ t: "payout", payout: "", name: a.name });
        return;
      }

      case "payout": {
        const room = await this.load();
        if (room.owner !== a.cid) {
          this.send(ws, { t: "error", text: "Only the host can choose where tips go." });
          return;
        }
        const addr = d.address === "" ? "" : cleanCashAddress(d.address);
        if (d.address && !addr) {
          this.send(ws, { t: "error", text: "That does not look like a Bitcoin Cash address." });
          return;
        }
        room.payout = addr;
        await this.save();
        this.broadcast({ t: "payout", payout: addr, name: a.name });
        return;
      }

      case "tip": {
        // Tip announcement. Every client verifies it against the chain itself,
        // so a fake announcement only ever shows up as "unverified".
        const txid = String(d.txid || "").toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(txid)) return;
        const sats = Math.floor(num(d.sats));
        if (!(sats > 0 && sats < 2.1e15)) return;
        if (!this.allow(a.cid, "tip", 6)) return;
        const room = await this.load();
        if (!room.payout) return;
        if (room.tips.some((t) => t.txid === txid)) return;
        const tip = {
          id: "tip-" + txid.slice(0, 10),
          kind: "tip",
          txid,
          sats,
          to: room.payout,
          cid: d.anon ? "" : a.cid,
          name: d.anon ? "Someone" : a.name,
          at: Date.now(),
        };
        room.tips.push(tip);
        if (room.tips.length > 200) room.tips.splice(0, room.tips.length - 200);
        await this.save();
        await this.pushChat(tip);
        this.broadcast({ t: "tip", tip, tipSats: this.tipTotal(room) });
        return;
      }

      case "name": {
        const n = cleanName(d.name);
        if (!n) return;
        a.name = n;
        this.setAttachment(ws, a);
        this.broadcast({ t: "members", members: this.members() });
        return;
      }

      case "chat": {
        const text = cleanText(d.text, 500);
        if (!text) return;
        if (!this.allow(a.cid)) {
          this.send(ws, { t: "error", text: "Slow down a little, then try again." });
          return;
        }
        const msg = { id: crypto.randomUUID().slice(0, 12), cid: a.cid, name: a.name, text, at: Date.now() };
        await this.pushChat(msg);
        this.broadcast({ t: "chat", msg });
        return;
      }

      case "deleteMsg": {
        // Everyone can delete their own messages, for everyone.
        const id = String(d.id || "").slice(0, 20);
        const chat = await this.loadChat();
        const i = chat.findIndex((m) => m.id === id);
        if (i < 0 || chat[i].cid !== a.cid || chat[i].kind === "tip") return;
        chat.splice(i, 1);
        await this.ctx.storage.put("chat", chat);
        this.broadcast({ t: "chatDeleted", id });
        return;
      }

      case "react": {
        const e = ["❤️", "😂", "😮", "🔥", "👏", "😢", "🍿", "😱"].includes(d.e) ? d.e : null;
        if (!e || !this.allow(a.cid, "react", 12)) return;
        this.broadcast({ t: "react", e, name: a.name });
        return;
      }
    }
  }

  async onState(ws, a, d) {
    const room = await this.load();
    const now = Date.now();
    const kinds = ["user", "init", "hold", "unhold"];
    const kind = kinds.includes(d.kind) ? d.kind : "user";

    const pos = Number(d.pos);
    if (!Number.isFinite(pos) || pos < 0 || pos > 1e7) return;
    let at = Number(d.at);
    if (!Number.isFinite(at) || at < now - 10000 || at > now + 2000) at = now;
    if (at > now) at = now;
    let rate = Number(d.rate);
    if (!Number.isFinite(rate) || rate < 0.0625 || rate > 16) rate = 1;

    const cur = room.state;
    if (kind === "init" && cur) {
      this.send(ws, { t: "state", state: cur });
      return;
    }
    if (kind === "hold" && (!cur || cur.paused)) return;
    if (kind === "unhold" && (!cur || cur.hold !== a.cid)) return;

    const state = {
      paused: kind === "hold" ? true : kind === "unhold" ? false : !!d.paused,
      pos,
      rate,
      at,
      by: a.cid,
      name: a.name,
      kind,
      hold: kind === "hold" ? a.cid : null,
      seq: (cur?.seq || 0) + 1,
    };
    room.state = state;
    await this.save();
    this.broadcast({ t: "state", state });
  }

  async webSocketClose(ws) {
    await this.onGone(ws);
    try {
      ws.close(1000, "bye");
    } catch {}
  }

  async webSocketError(ws) {
    await this.onGone(ws);
  }

  async onGone(ws) {
    const a = this.attachment(ws);
    const wasGone = !!a.gone;
    a.gone = true;
    this.setAttachment(ws, a);
    const members = this.members(ws);
    const stillHere = members.some((m) => m.cid === a.cid);

    if (!wasGone && !stillHere) {
      this.broadcast({ t: "members", members, left: { cid: a.cid, name: a.name } }, ws);
      const room = await this.load();
      if (room.state && room.state.hold === a.cid) {
        room.state = { ...room.state, hold: null, paused: false, kind: "user", seq: room.state.seq + 1, at: Date.now() };
        await this.save();
        this.broadcast({ t: "state", state: room.state }, ws);
      }
    }
    if (members.length === 0) {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
    }
  }

  async alarm() {
    if (this.sockets().length === 0) {
      await this.ctx.storage.deleteAll();
      this.room = null;
      this.chat = null;
    }
  }
}
