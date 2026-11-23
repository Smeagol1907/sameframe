// In-memory Electrum/Fulcrum stand-in for end-to-end tests.
// WebSocket JSON-RPC + HTTP control: POST /fund {address, sats} creates a payment.
import http from "node:http";
import { WebSocketServer } from "ws";
import {
  binToHex, hexToBin, decodeTransaction, encodeTransaction, hashTransactionUiOrder,
  cashAddressToLockingBytecode, sha256, generateRandomBytes, createVirtualMachineBch,
} from "@bitauth/libauth";

const port = +process.argv[2] || 50111;
const utxos = new Map(); // outpoint "txid:n" -> { sh, txid, n, value, lockingBytecode }
const history = new Map(); // sh -> [{tx_hash, height}]
const txs = new Map(); // txid -> raw hex
const subs = new Map(); // sh -> Set(ws)
const log = [];

const shOf = (lb) => binToHex(sha256.hash(lb).slice().reverse());
function addHistory(sh, txid) {
  if (!history.has(sh)) history.set(sh, []);
  const h = history.get(sh);
  if (!h.some((x) => x.tx_hash === txid)) h.push({ tx_hash: txid, height: 0, fee: 0 });
}
function notify(sh) {
  for (const ws of subs.get(sh) || []) {
    try { ws.send(JSON.stringify({ jsonrpc: "2.0", method: "blockchain.scripthash.subscribe", params: [sh, binToHex(generateRandomBytes(32))] })); } catch {}
  }
}
function applyTx(raw, verify) {
  const bin = hexToBin(raw);
  const tx = decodeTransaction(bin);
  if (typeof tx === "string") throw new Error("decode: " + tx);
  const txid = binToHex(hashTransactionUiOrder(bin));
  if (txs.has(txid)) return txid;
  if (verify) {
    const sourceOutputs = tx.inputs.map((i) => {
      const u = utxos.get(binToHex(i.outpointTransactionHash) + ":" + i.outpointIndex);
      if (!u) throw new Error("missing input " + binToHex(i.outpointTransactionHash) + ":" + i.outpointIndex);
      return { ...i, lockingBytecode: u.lockingBytecode, valueSatoshis: BigInt(u.value) };
    });
    const ok = createVirtualMachineBch().verify({ sourceOutputs, transaction: tx });
    if (ok !== true) throw new Error("invalid transaction: " + ok);
  }
  const touched = new Set();
  for (const i of tx.inputs) {
    const k = binToHex(i.outpointTransactionHash) + ":" + i.outpointIndex;
    const u = utxos.get(k);
    if (u) { utxos.delete(k); addHistory(u.sh, txid); touched.add(u.sh); }
  }
  tx.outputs.forEach((o, n) => {
    const sh = shOf(o.lockingBytecode);
    utxos.set(txid + ":" + n, { sh, txid, n, value: Number(o.valueSatoshis), lockingBytecode: o.lockingBytecode });
    addHistory(sh, txid);
    touched.add(sh);
  });
  txs.set(txid, raw);
  log.push({ txid, outputs: tx.outputs.map((o) => [binToHex(o.lockingBytecode), Number(o.valueSatoshis)]) });
  for (const sh of touched) notify(sh);
  return txid;
}
function fund(address, sats) {
  const lb = cashAddressToLockingBytecode(address);
  if (typeof lb === "string") throw new Error(lb);
  const tx = {
    version: 2, locktime: 0,
    inputs: [{ outpointTransactionHash: generateRandomBytes(32), outpointIndex: 0, sequenceNumber: 0xffffffff, unlockingBytecode: new Uint8Array([0x51]) }],
    outputs: [{ lockingBytecode: lb.bytecode, valueSatoshis: BigInt(sats) }],
  };
  return applyTx(binToHex(encodeTransaction(tx)), false);
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    try {
      if (req.url === "/fund" && req.method === "POST") {
        const { address, sats } = JSON.parse(body);
        const txid = fund(address, sats);
        res.end(JSON.stringify({ txid }));
      } else if (req.url === "/log") {
        res.end(JSON.stringify(log));
      } else { res.statusCode = 404; res.end("{}"); }
    } catch (e) { res.statusCode = 400; res.end(JSON.stringify({ error: String(e.message || e) })); }
  });
});
const wss = new WebSocketServer({ server });
wss.on("connection", (ws) => {
  ws.on("message", (data) => {
    let m; try { m = JSON.parse(data); } catch { return; }
    const reply = (result, error) => ws.send(JSON.stringify(error ? { jsonrpc: "2.0", id: m.id, error: { code: 1, message: error } } : { jsonrpc: "2.0", id: m.id, result }));
    const p = m.params || [];
    try {
      switch (m.method) {
        case "server.version": return reply(["FakeFulcrum 1.0", "1.4"]);
        case "blockchain.scripthash.subscribe":
          if (!subs.has(p[0])) subs.set(p[0], new Set());
          subs.get(p[0]).add(ws);
          return reply((history.get(p[0]) || []).length ? "status" : null);
        case "blockchain.scripthash.unsubscribe": subs.get(p[0])?.delete(ws); return reply(true);
        case "blockchain.scripthash.listunspent":
          return reply([...utxos.values()].filter((u) => u.sh === p[0]).map((u) => ({ tx_hash: u.txid, tx_pos: u.n, value: u.value, height: 0 })));
        case "blockchain.scripthash.get_history": return reply(history.get(p[0]) || []);
        case "blockchain.scripthash.get_mempool": return reply(history.get(p[0]) || []);
        case "blockchain.transaction.get":
          if (!txs.has(p[0])) return reply(null, "No such mempool or blockchain transaction");
          return reply(txs.get(p[0]));
        case "blockchain.transaction.broadcast": {
          const raw = p[0];
          const bin = hexToBin(raw);
          const txid = binToHex(hashTransactionUiOrder(bin));
          if (txs.has(txid)) return reply(null, "Transaction already in the mempool");
          return reply(applyTx(raw, true));
        }
        default: return reply(null, "unknown method " + m.method);
      }
    } catch (e) { reply(null, String(e.message || e)); }
  });
  ws.on("close", () => { for (const s of subs.values()) s.delete(ws); });
});
server.listen(port, () => console.log("fake electrum on", port));
