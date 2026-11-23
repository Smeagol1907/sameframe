// Builds a tip transaction from fake HD-wallet coins exactly like the browser
// does, signs it the way a wallet would, and checks it with libauth's BCH VM.
import assert from "node:assert/strict";
import {
  deriveHdPrivateNodeFromSeed,
  deriveHdPath,
  deriveHdPublicNode,
  deriveHdPrivateNodeChild,
  deriveHdPublicNodeChild,
  encodeHdPublicKey,
  decodeHdPublicKey,
  generateRandomBytes,
  walletTemplateP2pkhNonHd,
  walletTemplateToCompilerBch,
  generateTransaction,
  createVirtualMachineBch,
  encodeTransaction,
  binToHex,
  hexToBin,
  decodeTransaction,
} from "@bitauth/libauth";
import { sourceOutputToRelay, transactionToHex } from "@wizardconnect/core/hdwalletv1-serialize";
import {
  buildTipTransaction,
  p2pkhLockingBytecode,
  p2pkhAddress,
  paidTo,
  txidOf,
  scripthashOf,
  lockingBytecodeOf,
  bip21,
  normalizeAddress,
  satsToBch,
} from "../web/bch.js";

const seed = generateRandomBytes(32);
const root = deriveHdPrivateNodeFromSeed(seed);
const account = deriveHdPath(root, "m/44'/145'/0'");
const recvPriv = deriveHdPrivateNodeChild(account, 0);
const chgPriv = deriveHdPrivateNodeChild(account, 1);
const recvXpub = encodeHdPublicKey({ network: "mainnet", node: deriveHdPublicNode(recvPriv) }).hdPublicKey;
const recvPub = decodeHdPublicKey(recvXpub);
assert.equal(typeof recvPub, "object");

function key(pathName, i) {
  const node = deriveHdPrivateNodeChild(pathName === "receive" ? recvPriv : chgPriv, i);
  return { priv: node.privateKey, pub: deriveHdPublicNode(node).publicKey };
}

// Dapp side derives public keys from the xpub only.
const pub3 = deriveHdPublicNodeChild(recvPub.node, 3).publicKey;
assert.equal(binToHex(pub3), binToHex(key("receive", 3).pub));

const host = key("receive", 50); // pretend host
const hostAddr = p2pkhAddress(host.pub);
assert.match(hostAddr, /^bitcoincash:q[0-9a-z]{41}$/);
assert.equal(normalizeAddress(hostAddr.replace("bitcoincash:", "")), hostAddr);
assert.equal(normalizeAddress("bitcoincash:qnotvalid"), "");
const hostLb = lockingBytecodeOf(hostAddr);
assert.equal(binToHex(hostLb), binToHex(p2pkhLockingBytecode(host.pub)));
assert.equal(scripthashOf(hostLb).length, 64);
assert.equal(bip21(hostAddr, 100000, "hi there"), hostAddr + "?amount=0.001&message=hi+there");
assert.equal(satsToBch(123456789), "1.23456789");
assert.equal(satsToBch(50000), "0.0005");

const fakeTxid = () => binToHex(generateRandomBytes(32));
const coins = [
  { txid: fakeTxid(), vout: 0, sats: 30000n, path: ["receive", 0] },
  { txid: fakeTxid(), vout: 1, sats: 80000n, path: ["receive", 2] },
  { txid: fakeTxid(), vout: 2, sats: 15000n, path: ["change", 1] },
].map((c) => ({ ...c, lockingBytecode: p2pkhLockingBytecode(key(...c.path).pub) }));

const changeLb = p2pkhLockingBytecode(key("change", 0).pub);

function signAndVerify(built) {
  // Wallet side: sign every input with the key at its path.
  const compiler = walletTemplateToCompilerBch(walletTemplateP2pkhNonHd);
  const tx = built.transaction;
  const inputs = tx.inputs.map((inp, i) => {
    const [idx, pathName, index] = built.inputPaths[i];
    assert.equal(idx, i);
    const k = key(pathName, index);
    return {
      ...inp,
      unlockingBytecode: {
        compiler,
        data: { keys: { privateKeys: { key: k.priv } } },
        script: "unlock",
        valueSatoshis: built.sourceOutputs[i].valueSatoshis,
      },
    };
  });
  const gen = generateTransaction({ ...tx, inputs });
  if (!gen.success) { console.dir(gen, { depth: 6 }); }
  assert.equal(gen.success, true);
  const vm = createVirtualMachineBch();
  const ok = vm.verify({ sourceOutputs: built.sourceOutputs, transaction: gen.transaction });
  assert.equal(ok, true, String(ok));
  return binToHex(encodeTransaction(gen.transaction));
}

// 1) needs two coins (80k + 30k) for a 100k tip
{
  const b = buildTipTransaction({ utxos: coins, amount: 100000n, toLockingBytecode: hostLb, changeLockingBytecode: changeLb });
  assert.equal(b.transaction.inputs.length, 2);
  assert.equal(b.transaction.outputs.length, 2);
  const inSum = b.sourceOutputs.reduce((s, o) => s + o.valueSatoshis, 0n);
  const outSum = b.transaction.outputs.reduce((s, o) => s + o.valueSatoshis, 0n);
  assert.equal(inSum - outSum, b.fee);
  assert.ok(b.fee >= 370n && b.fee < 1000n, "fee " + b.fee);
  const raw = signAndVerify(b);
  assert.equal(paidTo(raw, hostLb), 100000n);
  assert.equal(txidOf(raw).length, 64);
  // relay serialization round-trip
  const relayTx = transactionToHex(b.transaction.inputs, b.transaction.outputs, 2, 0);
  const decoded = decodeTransaction(hexToBin(relayTx));
  assert.equal(typeof decoded, "object");
  assert.equal(decoded.inputs.length, 2);
  const so = b.sourceOutputs.map(sourceOutputToRelay);
  assert.match(so[0].valueSatoshis, /^<bigint: \d+n>$/);
  assert.equal(so[0].outpointTransactionHash, coins.find((c) => c.sats === 80000n).txid);
  JSON.stringify({ transaction: relayTx, sourceOutputs: so }); // must not throw on bigint
  console.log("ok two-input tip, fee", b.fee, "sats, size", raw.length / 2, "bytes");
}

// 2) one coin, leftover below dust goes to fee (no change output)
{
  const b = buildTipTransaction({
    utxos: [coins[0]],
    amount: 29500n,
    toLockingBytecode: hostLb,
    changeLockingBytecode: changeLb,
  });
  assert.equal(b.transaction.outputs.length, 1);
  signAndVerify(b);
  console.log("ok no-change tip");
}

// 3) not enough money
assert.throws(
  () => buildTipTransaction({ utxos: [coins[2]], amount: 100000n, toLockingBytecode: hostLb, changeLockingBytecode: changeLb }),
  /Not enough BCH/
);
// 4) dust
assert.throws(
  () => buildTipTransaction({ utxos: coins, amount: 100n, toLockingBytecode: hostLb, changeLockingBytecode: changeLb }),
  /at least 546/
);
console.log("all tx tests passed");
