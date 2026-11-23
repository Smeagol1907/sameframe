// Bitcoin Cash helpers: addresses, BIP21 links, building a tip transaction for
// WizardConnect wallets, and reading payments straight from the chain.

import {
  binToHex,
  hexToBin,
  hash160,
  sha256,
  encodeCashAddress,
  cashAddressToLockingBytecode,
  lockingBytecodeToCashAddress,
  decodeTransaction,
  encodeTransaction,
  hashTransactionUiOrder,
} from "@bitauth/libauth";

export const SATS_PER_BCH = 100_000_000;
export const DUST = 546n;
const FEE_PER_BYTE = 1;

export function satsToBch(sats) {
  const s = Number(sats) / SATS_PER_BCH;
  return s.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}

export function bchToSats(bch) {
  return Math.round(Number(bch) * SATS_PER_BCH);
}

export function shortAddress(addr) {
  const s = String(addr || "").replace(/^bitcoincash:/, "");
  return s.length > 14 ? s.slice(0, 8) + "…" + s.slice(-6) : s;
}

export function normalizeAddress(a) {
  let s = String(a || "").trim().toLowerCase();
  if (!s) return "";
  if (!s.includes(":")) s = "bitcoincash:" + s;
  const r = cashAddressToLockingBytecode(s);
  if (typeof r === "string") return "";
  return s;
}

export function lockingBytecodeOf(address) {
  const r = cashAddressToLockingBytecode(address);
  if (typeof r === "string") throw new Error(r);
  return r.bytecode;
}

// Electrum indexes outputs by sha256(lockingBytecode), byte-reversed, as hex.
export function scripthashOf(lockingBytecode) {
  return binToHex(sha256.hash(lockingBytecode).slice().reverse());
}

export function p2pkhLockingBytecode(pubkey) {
  const h = hash160(pubkey);
  return Uint8Array.from([0x76, 0xa9, 0x14, ...h, 0x88, 0xac]);
}

export function p2pkhAddress(pubkey, prefix = "bitcoincash") {
  const r = encodeCashAddress({ prefix, type: "p2pkh", payload: hash160(pubkey) });
  return typeof r === "string" ? r : r.address;
}

export function bip21(address, sats, label) {
  const params = new URLSearchParams();
  if (sats) params.set("amount", satsToBch(sats));
  if (label) params.set("message", label);
  const q = params.toString();
  return address + (q ? "?" + q : "");
}

// Sum of all outputs of a raw transaction that pay `lockingBytecode`.
export function paidTo(rawHex, lockingBytecode) {
  const tx = decodeTransaction(hexToBin(rawHex));
  if (typeof tx === "string") throw new Error(tx);
  const target = binToHex(lockingBytecode);
  let sats = 0n;
  for (const o of tx.outputs) {
    if (binToHex(o.lockingBytecode) === target) sats += BigInt(o.valueSatoshis);
  }
  return sats;
}

export function txidOf(rawHex) {
  return binToHex(hashTransactionUiOrder(hexToBin(rawHex)));
}

export function estimateSize(nIn, nOut) {
  return 10 + nIn * 148 + nOut * 34;
}

/**
 * Pick coins (largest first) and build an unsigned P2PKH transaction that pays
 * `amount` sats to `toLockingBytecode`, with change back to `changeLockingBytecode`.
 *
 * utxos: [{ txid, vout, sats: bigint, lockingBytecode, path: [pathName, index] }]
 * Returns { transaction, sourceOutputs, inputPaths, fee, change } in libauth form.
 */
export function buildTipTransaction({ utxos, amount, toLockingBytecode, changeLockingBytecode }) {
  const want = BigInt(amount);
  if (want < DUST) throw new Error("Tip must be at least 546 satoshis.");
  const coins = utxos.slice().sort((a, b) => (b.sats > a.sats ? 1 : b.sats < a.sats ? -1 : 0));
  const chosen = [];
  let total = 0n;
  let fee = 0n;
  let change = 0n;
  for (const c of coins) {
    chosen.push(c);
    total += c.sats;
    const feeWithChange = BigInt(estimateSize(chosen.length, 2) * FEE_PER_BYTE);
    const feeNoChange = BigInt(estimateSize(chosen.length, 1) * FEE_PER_BYTE);
    if (total >= want + feeWithChange + DUST) {
      fee = feeWithChange;
      change = total - want - fee;
      break;
    }
    if (total >= want + feeNoChange) {
      fee = total - want; // leftover below dust goes to the miner
      change = 0n;
      break;
    }
  }
  if (!chosen.length || total < want + fee || fee === 0n) {
    const need = want + BigInt(estimateSize(Math.max(1, chosen.length), 1));
    throw new Error(
      `Not enough BCH in the connected wallet. Needs about ${satsToBch(need)} BCH, found ${satsToBch(total)} BCH.`
    );
  }

  const inputs = chosen.map((c) => ({
    outpointTransactionHash: hexToBin(c.txid),
    outpointIndex: c.vout,
    sequenceNumber: 0xffffffff,
    unlockingBytecode: new Uint8Array(),
  }));
  const outputs = [{ lockingBytecode: toLockingBytecode, valueSatoshis: want }];
  if (change > 0n) outputs.push({ lockingBytecode: changeLockingBytecode, valueSatoshis: change });

  const sourceOutputs = chosen.map((c, i) => ({
    ...inputs[i],
    lockingBytecode: c.lockingBytecode,
    valueSatoshis: c.sats,
  }));
  const inputPaths = chosen.map((c, i) => [i, c.path[0], c.path[1]]);
  const transaction = { version: 2, inputs, outputs, locktime: 0 };
  return { transaction, sourceOutputs, inputPaths, fee, change };
}

export function encodeUnsigned(transaction) {
  return binToHex(encodeTransaction(transaction));
}

export { binToHex, hexToBin, lockingBytecodeToCashAddress };
