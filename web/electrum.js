// Minimal Electrum (Fulcrum) JSON-RPC client over WebSocket, with server failover.
// Used to read UTXOs, watch the host's address, fetch transactions and broadcast.

export const DEFAULT_SERVERS = [
  "wss://bch.imaginary.cash:50004",
  "wss://electroncash.de:60002",
  "wss://bch.loping.net:50004",
  "wss://blackie.c3-soft.com:50004",
  "wss://electrum.imaginary.cash:50004",
];

export class Electrum {
  constructor(servers = DEFAULT_SERVERS) {
    this.servers = servers.slice();
    this.ws = null;
    this.id = 0;
    this.pending = new Map();
    this.subs = new Map(); // scripthash -> Set(callback)
    this.connecting = null;
    this.server = null;
    this.closed = false;
    this.listeners = new Set();
  }

  onStatus(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emitStatus(s) {
    for (const fn of this.listeners) {
      try {
        fn(s, this.server);
      } catch {}
    }
  }

  async connect() {
    if (this.ws && this.ws.readyState === 1) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      // Try every server at once and keep the first one that answers.
      const attempts = this.servers.map((url) => this.probe(url));
      let winner;
      try {
        winner = await Promise.any(attempts);
      } catch {
        this.emitStatus("offline");
        throw new Error("No Electrum server reachable");
      }
      for (const a of attempts) a.then((w) => w.ws !== winner.ws && w.ws.close()).catch(() => {});
      this.adopt(winner.ws, winner.url);
      this.emitStatus("connected");
      for (const sh of this.subs.keys()) {
        this.request("blockchain.scripthash.subscribe", [sh]).catch(() => {});
      }
    })();
    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  // Open a socket and complete the server.version handshake.
  probe(url) {
    return new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new WebSocket(url);
      } catch (e) {
        reject(e);
        return;
      }
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {}
        reject(new Error("timeout " + url));
      }, 8000);
      ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "server.version", params: ["SameFrame", "1.4"] }));
      ws.onmessage = (ev) => {
        clearTimeout(timer);
        ws.onmessage = null;
        try {
          const m = JSON.parse(ev.data);
          if (m.error) throw new Error(m.error.message);
        } catch (e) {
          try {
            ws.close();
          } catch {}
          reject(e);
          return;
        }
        resolve({ ws, url });
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("connect failed " + url));
      };
    });
  }

  adopt(ws, url) {
    this.ws = ws;
    this.server = url;
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onclose = () => this.onClose(ws);
    ws.onerror = null;
  }

  onClose(ws) {
    if (this.ws !== ws) return;
    this.ws = null;
    for (const [, p] of this.pending) p.reject(new Error("connection closed"));
    this.pending.clear();
    this.emitStatus("reconnecting");
    if (!this.closed) setTimeout(() => this.connect().catch(() => {}), 1500);
  }

  onMessage(data) {
    let msgs;
    try {
      msgs = JSON.parse(data);
    } catch {
      return;
    }
    if (!Array.isArray(msgs)) msgs = [msgs];
    for (const m of msgs) {
      if (m.id != null && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
        else p.resolve(m.result);
      } else if (m.method === "blockchain.scripthash.subscribe" && Array.isArray(m.params)) {
        const [sh, status] = m.params;
        for (const fn of this.subs.get(sh) || []) {
          try {
            fn(status);
          } catch {}
        }
      }
    }
  }

  request(method, params = [], timeout = 12000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) {
        reject(new Error("not connected"));
        return;
      }
      const id = ++this.id;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error("timeout " + method));
        }
      }, timeout);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  async call(method, params, timeout) {
    await this.connect();
    return this.request(method, params, timeout);
  }

  async subscribe(scripthash, fn) {
    if (!this.subs.has(scripthash)) this.subs.set(scripthash, new Set());
    this.subs.get(scripthash).add(fn);
    return this.call("blockchain.scripthash.subscribe", [scripthash]);
  }

  unsubscribe(scripthash, fn) {
    const set = this.subs.get(scripthash);
    if (!set) return;
    set.delete(fn);
    if (set.size === 0) {
      this.subs.delete(scripthash);
      if (this.ws && this.ws.readyState === 1) {
        this.request("blockchain.scripthash.unsubscribe", [scripthash]).catch(() => {});
      }
    }
  }

  listUnspent(scripthash) {
    return this.call("blockchain.scripthash.listunspent", [scripthash]);
  }

  mempool(scripthash) {
    return this.call("blockchain.scripthash.get_mempool", [scripthash]);
  }

  history(scripthash) {
    return this.call("blockchain.scripthash.get_history", [scripthash]);
  }

  getTransaction(txid) {
    return this.call("blockchain.transaction.get", [txid, false]);
  }

  broadcast(rawHex) {
    return this.call("blockchain.transaction.broadcast", [rawHex]);
  }

  close() {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {}
  }
}
