// WizardConnect integration: pair a BCH wallet (Paytaca, Cashonize, ...) by QR,
// read its receive address, and ask it to sign + broadcast a tip transaction.

import { initiateDappRelay } from "@wizardconnect/core";
import { sourceOutputToRelay, transactionToHex } from "@wizardconnect/core/hdwalletv1-serialize";
import { DappConnectionManager, loadSession, clearSession } from "@wizardconnect/dapp";
import {
  p2pkhAddress,
  p2pkhLockingBytecode,
  scripthashOf,
  buildTipTransaction,
  txidOf,
} from "./bch.js";

const SESSION_KEY = "bchkino-wizardconnect";
const SCAN_RECEIVE = 12;
const SCAN_CHANGE = 6;
const CHILD = { receive: 0, change: 1 };

export class WizardWallet extends EventTarget {
  constructor({ dappName = "SameFrame", dappIcon, relayUrls } = {}) {
    super();
    this.dappName = dappName;
    this.dappIcon = dappIcon;
    this.relayUrls = relayUrls;
    this.manager = null;
    this.relay = null;
    this.state = "idle"; // idle | pairing | connected | reconnecting
    this.walletName = "";
    this.uri = "";
    this.qrUri = "";
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  setState(s) {
    this.state = s;
    this.emit("state", s);
  }

  hasStoredSession() {
    try {
      const s = loadSession(SESSION_KEY);
      return !!(s && s.walletPublicKey);
    } catch {
      return false;
    }
  }

  start(existing) {
    this.stop(false);
    const mgr = new DappConnectionManager(this.dappName, this.dappIcon, { session: { key: SESSION_KEY } });
    this.manager = mgr;
    mgr.on("walletready", () => {
      if (this.manager !== mgr) return;
      this.walletName = mgr.walletName || "Wallet";
      this.setState("connected");
      this.emit("ready", { walletName: this.walletName, address: this.receiveAddress() });
    });
    mgr.on("reconnecting", () => this.manager === mgr && this.setState("reconnecting"));
    mgr.on("disconnect", () => {
      if (this.manager !== mgr) return;
      mgr.clearStoredSession();
      this.stop(false);
      this.setState("idle");
      this.emit("disconnected");
    });
    const relay = initiateDappRelay(
      (payload) => mgr.updateConnection(payload.client, payload.status),
      { existingCredentials: existing, explicitRelayUrls: this.relayUrls }
    );
    this.relay = relay;
    mgr.attachRelay(relay);
    if (!existing) {
      this.uri = relay.uri;
      this.qrUri = relay.qrUri;
      this.setState("pairing");
      this.emit("pairing", { uri: relay.uri, qrUri: relay.qrUri });
    } else {
      this.setState("reconnecting");
    }
  }

  connect() {
    this.start(undefined);
  }

  // Resume a stored pairing after a page reload.
  resume() {
    const s = loadSession(SESSION_KEY);
    if (!s || !s.walletPublicKey) return false;
    try {
      this.start({ privateKey: s.privateKey, secret: s.secret, walletPublicKey: s.walletPublicKey });
      if (s.paths && this.manager) this.manager.restoreSessionPaths(s.paths);
      if (s.walletName) this.walletName = s.walletName;
      return true;
    } catch {
      clearSession(SESSION_KEY);
      return false;
    }
  }

  async disconnect() {
    const mgr = this.manager;
    if (mgr) {
      try {
        await Promise.race([mgr.sendDisconnect("User disconnected"), new Promise((r) => setTimeout(r, 1500))]);
      } catch {}
      mgr.clearStoredSession();
    }
    this.stop(true);
    this.setState("idle");
    this.emit("disconnected");
  }

  stop(destroy = true) {
    const mgr = this.manager;
    const relay = this.relay;
    this.manager = null;
    this.relay = null;
    if (mgr && destroy) {
      Promise.race([mgr.destroy(), new Promise((r) => setTimeout(r, 6000))]).finally(() => relay?.cleanup());
    } else {
      try {
        relay?.cleanup();
      } catch {}
    }
  }

  isConnected() {
    return this.state === "connected" && !!this.manager?.hasPath(CHILD.receive);
  }

  pubkey(pathName, index) {
    return this.manager?.getPubkey(CHILD[pathName], BigInt(index));
  }

  receiveAddress(index = 0) {
    const pk = this.pubkey("receive", index);
    return pk ? p2pkhAddress(pk) : "";
  }

  // Find spendable, token-free coins on the first receive/change addresses.
  async collectUtxos(electrum) {
    const jobs = [];
    for (const [pathName, count] of [
      ["receive", SCAN_RECEIVE],
      ["change", SCAN_CHANGE],
    ]) {
      if (!this.manager?.hasPath(CHILD[pathName])) continue;
      for (let i = 0; i < count; i++) {
        const pk = this.pubkey(pathName, i);
        if (!pk) continue;
        const lb = p2pkhLockingBytecode(pk);
        jobs.push(
          electrum.listUnspent(scripthashOf(lb)).then((list) =>
            (list || [])
              .filter((u) => !u.token_data)
              .map((u) => ({
                txid: u.tx_hash,
                vout: u.tx_pos,
                sats: BigInt(u.value),
                lockingBytecode: lb,
                path: [pathName, i],
              }))
          )
        );
      }
    }
    const results = await Promise.all(jobs);
    return results.flat();
  }

  /**
   * Ask the paired wallet to sign and broadcast a tip.
   * Returns { txid, rawHex }.
   */
  async sendTip({ electrum, toLockingBytecode, sats, prompt, signal }) {
    if (!this.isConnected()) throw new Error("Connect a wallet first.");
    const utxos = await this.collectUtxos(electrum);
    if (!utxos.length) throw new Error("The connected wallet has no spendable BCH yet.");
    const changePk = this.pubkey(this.manager.hasPath(CHILD.change) ? "change" : "receive", 0);
    const built = buildTipTransaction({
      utxos,
      amount: BigInt(sats),
      toLockingBytecode,
      changeLockingBytecode: p2pkhLockingBytecode(changePk),
    });
    const request = {
      transaction: {
        transaction: transactionToHex(built.transaction.inputs, built.transaction.outputs, 2, 0),
        sourceOutputs: built.sourceOutputs.map(sourceOutputToRelay),
        broadcast: true,
        userPrompt: prompt,
      },
      inputPaths: built.inputPaths,
    };
    const res = await this.manager.signTransaction(request, { signal });
    if (res.error) throw new Error(res.error);
    const rawHex = res.signedTransaction;
    if (!rawHex || !/^[0-9a-f]+$/i.test(rawHex)) throw new Error("The wallet did not return a signed transaction.");
    // The wallet broadcasts it; we broadcast too, in case it did not.
    try {
      await electrum.broadcast(rawHex);
    } catch (e) {
      const m = String(e.message || e);
      if (!/already|known|txn-mempool-conflict|missing/i.test(m)) console.warn("broadcast:", m);
    }
    return { txid: txidOf(rawHex), rawHex, fee: built.fee };
  }
}
