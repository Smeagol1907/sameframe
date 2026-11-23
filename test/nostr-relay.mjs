// Minimal NIP-01 Nostr relay for local WizardConnect tests.
import { WebSocketServer } from "ws";
const port = +process.argv[2] || 7777;
const events = [];
const subs = new Map(); // ws -> Map(subId -> filters)
function match(f, e) {
  if (f.ids && !f.ids.some((x) => e.id.startsWith(x))) return false;
  if (f.authors && !f.authors.some((x) => e.pubkey.startsWith(x))) return false;
  if (f.kinds && !f.kinds.includes(e.kind)) return false;
  if (f.since && e.created_at < f.since) return false;
  if (f.until && e.created_at > f.until) return false;
  for (const k of Object.keys(f)) {
    if (k[0] === "#") {
      const vals = f[k];
      const tag = k.slice(1);
      if (!e.tags.some((t) => t[0] === tag && vals.includes(t[1]))) return false;
    }
  }
  return true;
}
const wss = new WebSocketServer({ port });
wss.on("connection", (ws) => {
  subs.set(ws, new Map());
  ws.on("message", (data) => {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (m[0] === "EVENT") {
      const e = m[1];
      events.push(e);
      ws.send(JSON.stringify(["OK", e.id, true, ""]));
      for (const [c, map] of subs) for (const [id, filters] of map) if (filters.some((f) => match(f, e))) c.send(JSON.stringify(["EVENT", id, e]));
    } else if (m[0] === "REQ") {
      const [, id, ...filters] = m;
      subs.get(ws).set(id, filters);
      for (const f of filters) {
        let list = events.filter((e) => match(f, e));
        if (f.limit) list = list.slice(-f.limit);
        for (const e of list) ws.send(JSON.stringify(["EVENT", id, e]));
      }
      ws.send(JSON.stringify(["EOSE", id]));
    } else if (m[0] === "CLOSE") {
      subs.get(ws).delete(m[1]);
    }
  });
  ws.on("close", () => subs.delete(ws));
});
console.log("nostr relay on", port);
