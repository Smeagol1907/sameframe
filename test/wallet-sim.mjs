// Simulated WizardConnect wallet (stands in for Paytaca in local tests).
// HTTP control: POST /connect {uri}, GET /info. Auto-approves sign requests.
import http from "node:http";
import WebSocket from "ws";
import { WalletConnectionManager, DerivationPath } from "@wizardconnect/wallet";
import { toUint8Array, toBigInt } from "@wizardconnect/core";
import {
  deriveHdPrivateNodeFromSeed, deriveHdPath, deriveHdPrivateNodeChild, deriveHdPublicNode,
  encodeHdPublicKey, sha256, utf8ToBin, hexToBin, binToHex, decodeTransaction, encodeTransaction,
  walletTemplateP2pkhNonHd, walletTemplateToCompilerBch, generateTransaction, hash160, encodeCashAddress,
} from "@bitauth/libauth";

const port = +process.argv[2] || 7788;
const electrumUrl = process.argv[3] || "ws://127.0.0.1:50111";
const seed = sha256.hash(utf8ToBin("bch-kino test wallet " + (process.argv[4] || "a")));
const account = deriveHdPath(deriveHdPrivateNodeFromSeed(seed), "m/44'/145'/0'");
const branch = (p) => deriveHdPrivateNodeChild(account, p);
const priv = (p, i) => deriveHdPrivateNodeChild(branch(p), Number(i));
const xpub = (p) => encodeHdPublicKey({ network: "mainnet", node: deriveHdPublicNode(branch(p)) }).hdPublicKey;
const pubkey = (p, i) => deriveHdPublicNode(priv(p, i)).publicKey;
const address = (p, i) => {
  const r = encodeCashAddress({ prefix: "bitcoincash", type: "p2pkh", payload: hash160(pubkey(p, i)) });
  return typeof r === "string" ? r : r.address;
};
const PATHS = { receive: DerivationPath.Receive, change: DerivationPath.Change, defi: DerivationPath.Cauldron };
const signed = [];

function electrumCall(method, params) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(electrumUrl);
    ws.on("open", () => ws.send(JSON.stringify({ id: 1, method, params })));
    ws.on("message", (d) => { const m = JSON.parse(d); ws.close(); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
    ws.on("error", reject);
  });
}

function sign(request) {
  const req = request.transaction;
  const tx = decodeTransaction(hexToBin(req.transaction));
  if (typeof tx === "string") throw new Error(tx);
  const compiler = walletTemplateToCompilerBch(walletTemplateP2pkhNonHd);
  const so = req.sourceOutputs.map((o) => ({
    outpointTransactionHash: toUint8Array(o.outpointTransactionHash), outpointIndex: o.outpointIndex,
    sequenceNumber: o.sequenceNumber, unlockingBytecode: toUint8Array(o.unlockingBytecode),
    lockingBytecode: toUint8Array(o.lockingBytecode), valueSatoshis: toBigInt(o.valueSatoshis),
  }));
  const inputs = tx.inputs.map((inp, i) => {
    const path = request.inputPaths.find((p) => p[0] === i);
    if (!path) throw new Error("no path for input " + i);
    const k = priv(PATHS[path[1]], path[2]);
    return { ...inp, unlockingBytecode: { compiler, data: { keys: { privateKeys: { key: k.privateKey } } }, script: "unlock", valueSatoshis: so[i].valueSatoshis } };
  });
  const gen = generateTransaction({ ...tx, inputs });
  if (!gen.success) throw new Error("sign failed");
  return binToHex(encodeTransaction(gen.transaction));
}

const adapter = {
  walletName: "SimWallet",
  walletIcon: "",
  getRelayPrivateKey: (uri) => sha256.hash(utf8ToBin("relay" + uri + binToHex(seed))),
  getPublicKey: (path, index) => pubkey(path, index),
  getXpub: (path) => xpub(path),
  async signTransaction(request) { return { signedTransaction: sign(request) }; },
};
const mgr = new WalletConnectionManager(adapter);
mgr.on("pendingSignRequest", async ({ connectionId, request }) => {
  try {
    const hex = sign(request);
    if (request.transaction.broadcast) {
      try { await electrumCall("blockchain.transaction.broadcast", [hex]); } catch (e) { console.log("wallet broadcast:", e.message); }
    }
    signed.push({ prompt: request.transaction.userPrompt, hex });
    await mgr.sendSignResponse(connectionId, request.sequence, hex);
  } catch (e) {
    console.log("sign error", e);
    await mgr.sendSignError(connectionId, request.sequence, String(e.message || e));
  }
});

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    try {
      if (req.url === "/connect") {
        const { uri } = JSON.parse(body);
        const id = mgr.connect(uri);
        res.end(JSON.stringify({ id }));
      } else if (req.url === "/info") {
        res.end(JSON.stringify({ receive0: address(PATHS.receive, 0), receive1: address(PATHS.receive, 1), change0: address(PATHS.change, 0), signed: signed.length, connections: Object.values(mgr.getConnections()).map((c) => c.status) }));
      } else { res.statusCode = 404; res.end("{}"); }
    } catch (e) { res.statusCode = 400; res.end(JSON.stringify({ error: String(e.message || e) })); }
  });
}).listen(port, () => console.log("wallet sim on", port));
