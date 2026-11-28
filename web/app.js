// SameFrame room page.
import qrcode from "qrcode-generator";
import { SameFrameAI, LANGS, langName } from "./ai.js";
import { VideoSync } from "./sync.js";
import { parseEmbed, describeEmbed, embedKey, createEmbed, isHls, attachHls } from "./embeds.js";
import { Electrum, DEFAULT_SERVERS } from "./electrum.js";
import { WizardWallet } from "./wallet.js";
import { setupEmojiPanel } from "./emoji.js";
import {
  satsToBch,
  bchToSats,
  shortAddress,
  normalizeAddress,
  lockingBytecodeOf,
  scripthashOf,
  bip21,
  paidTo,
} from "./bch.js";

const $ = (s, r = document) => r.querySelector(s);
const ROOM = document.body.dataset.room;
const qs = new URLSearchParams(location.search);
const EXPLORER = "https://blockchair.com/bitcoin-cash/transaction/";

export const SAMPLES = [
  {
    title: "Big Buck Bunny",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/c/c0/Big_Buck_Bunny_4K.webm/Big_Buck_Bunny_4K.webm.720p.vp9.webm",
  },
  {
    title: "Sintel",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/f/f1/Sintel_movie_4K.webm/Sintel_movie_4K.webm.720p.vp9.webm",
  },
  { title: "Tears of Steel (YouTube)", url: "https://www.youtube.com/watch?v=R6MlUcmOul8" },
  { title: "Elephants Dream (YouTube)", url: "https://www.youtube.com/watch?v=TLkA0RELQ1g" },
];
const TIP_PRESETS = [50000, 100000, 500000]; // sats: 0.0005 / 0.001 / 0.005 BCH

// ---------- small utils ----------
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function store(k, v) {
  try {
    if (v === undefined) return localStorage.getItem(k);
    localStorage.setItem(k, v);
  } catch {
    return null;
  }
}
function randomId(n = 16) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return [...a].map((b) => (b % 36).toString(36)).join("");
}
function toast(text, ms = 3200) {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), ms);
}
function qrSvg(text, alnum) {
  const qr = qrcode(0, "M");
  qr.addData(text, alnum ? "Alphanumeric" : "Byte");
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}
function timeStr(ms) {
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// ---------- state ----------
// One viewer per browser tab: the id lives in sessionStorage, so a reload keeps it (and host rights)
// but a second tab joins as a second viewer instead of replacing the first one.
function tabCid() {
  try {
    let v = sessionStorage.getItem("sf-cid");
    if (!v) sessionStorage.setItem("sf-cid", (v = randomId()));
    return v;
  } catch {
    return randomId();
  }
}
const baseCid = tabCid();
// ?viewer=2 still works as an explicit second identity (used by the tests).
const cid = baseCid + (qs.get("viewer") ? "-" + String(qs.get("viewer")).replace(/[^a-z0-9]/gi, "").slice(0, 8) : "");
let myName = store("bchkino-name") || "";
let ws = null;
let wsTries = 0;
let offset = 0;
let bestRtt = Infinity;
let owner = null;
let payout = "";
let payoutLb = null;
let tipSats = 0;
let usdPerBch = 0;
let members = [];
let pendingQrTip = null; // { sats, since }
const announced = new Set();
const serverNow = () => Date.now() + offset;

const video = $("#video");
let sync = null;
let embed = null; // embedded platform player (YouTube, Vimeo, VK, Twitch) when one is active
let embedKeyNow = "";
let hls = null;
function makeSync(media, keepState) {
  const prev = sync && keepState ? sync.state : null;
  if (sync) sync.destroy();
  sync = new VideoSync(media, { send: (m) => send(m), now: serverNow });
  sync.state = prev;
  sync.myCid = cid;
  sync.onStatus = (s) => $("#blocked").classList.toggle("show", s === "blocked");
  return sync;
}
makeSync(video);

const electrum = new Electrum(qs.get("electrum") ? [qs.get("electrum")] : DEFAULT_SERVERS);
electrum.onStatus((s) => {
  const el = $("#chainStatus");
  el.textContent = s === "connected" ? "BCH node connected" : s === "offline" ? "BCH node offline" : "Reconnecting to BCH node…";
  el.dataset.s = s;
});
const wallet = new WizardWallet({
  dappName: "SameFrame",
  dappIcon: location.origin + "/favicon.svg",
  relayUrls: qs.get("relay") ? [qs.get("relay")] : undefined,
});

// ---------- websocket ----------
function wsUrl() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}/ws/${ROOM}?cid=${encodeURIComponent(cid)}&name=${encodeURIComponent(myName)}`;
}
function send(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function connect() {
  ws = new WebSocket(wsUrl());
  ws.onopen = () => {
    wsTries = 0;
    $("#conn").dataset.s = "on";
    for (let i = 0; i < 5; i++) setTimeout(() => send({ t: "time", c: Date.now() }), i * 250);
  };
  ws.onmessage = (ev) => {
    let d;
    try {
      d = JSON.parse(ev.data);
    } catch {
      return;
    }
    onMessage(d);
  };
  ws.onclose = (ev) => {
    $("#conn").dataset.s = "off";
    if (ev.code === 4001) return;
    const wait = Math.min(8000, 500 * 2 ** wsTries++);
    setTimeout(connect, wait);
  };
}
setInterval(() => {
  if (ws && ws.readyState === 1) {
    ws.send("ping");
    send({ t: "time", c: Date.now() });
  }
}, 20000);

function onMessage(d) {
  switch (d.t) {
    case "time": {
      const now = Date.now();
      const rtt = now - d.c;
      if (rtt < bestRtt + 30) {
        bestRtt = Math.min(bestRtt, rtt);
        offset = d.s - (d.c + rtt / 2);
      }
      return;
    }
    case "welcome":
      offset = d.now - Date.now();
      owner = d.owner;
      members = d.members || [];
      tipSats = d.tipSats || 0;
      renderMembers();
      setPayout(d.payout || "");
      $("#chatList").innerHTML = "";
      chatLog.length = 0;
      aiHistory = (d.chat || []).length;
      for (const m of d.chat || []) addChat(m, true);
      aiHistory = 0;
      renderOwner();
      if (d.video) loadVideo(d.video, d.state);
      else if (isOwner()) chooseVideo(SAMPLES[0]);
      else showWaiting(true);
      renderTotal();
      scrollChat(true);
      return;
    case "members":
      members = d.members || [];
      renderMembers();
      if (d.joined && d.joined.cid !== cid) toast(`${d.joined.name} joined`);
      if (d.left) toast(`${d.left.name} left`);
      return;
    case "state":
      // Our own action echoed back: already applied locally, just record it.
      if (d.state.by === cid && d.state.kind === "user") sync.state = d.state;
      else sync.setState(d.state);
      if (d.state.kind === "hold" && d.state.hold !== cid) toast(`Waiting for ${d.state.name} to buffer…`);
      return;
    case "video":
      loadVideo(d.video, null);
      if (d.by !== cid) toast(`${d.name} picked “${d.video.title}”`);
      return;
    case "owner":
      owner = d.owner;
      renderOwner();
      renderMembers();
      toast(d.owner === cid ? `${d.by} made you the host. You now pick the video.` : `${d.name} is now the host`);
      return;
    case "payout":
      setPayout(d.payout || "");
      toast(d.payout ? `Tips now go to ${shortAddress(d.payout)}` : "Tipping is off");
      return;
    case "chat":
      addChat(d.msg);
      scrollChat(d.msg.cid === cid);
      return;
    case "tip":
      tipSats = d.tipSats || tipSats + d.tip.sats;
      renderTotal();
      addChat(d.tip);
      scrollChat();
      celebrate(d.tip);
      return;
    case "chatDeleted": {
      const el = document.getElementById("m-" + d.id);
      if (el) {
        // Keep the sender's name on the next bubble of the same group.
        const next = el.nextElementSibling;
        if (next && !el.classList.contains("cont") && next.classList.contains("cont") && next.dataset.cid === el.dataset.cid)
          next.classList.remove("cont");
        el.remove();
      }
      return;
    }
    case "react":
      floatEmoji(d.e);
      return;
    case "error":
      toast(d.text);
      return;
  }
}

function isOwner() {
  return owner === cid;
}

// ---------- video ----------
let currentVideo = null;
let loadSeq = 0;
function clearEmbed() {
  if (embed) embed.destroy();
  embed = null;
  embedKeyNow = "";
  $("#yt").innerHTML = "";
  $("#yt").hidden = true;
}
function clearHls() {
  if (hls) {
    try {
      hls.destroy();
    } catch {}
  }
  hls = null;
}
function loadVideo(v, state) {
  currentVideo = v;
  const seq = ++loadSeq;
  $("#videoTitle").textContent = v.title || "Video";
  showPicker(false);
  showWaiting(false);
  const ref = parseEmbed(v.url);
  const initWhenReady = (media) =>
    media.addEventListener(
      "loadedmetadata",
      () => {
        if (seq === loadSeq && !sync.state) sync.init();
      },
      { once: true }
    );

  if (ref) {
    // A video platform link: swap the <video> for that platform's player.
    const key = embedKey(ref);
    if (embed && key === embedKeyNow) {
      if (state) sync.setState(state);
      return;
    }
    clearHls();
    video.pause();
    video.removeAttribute("src");
    delete video.dataset.url;
    video.load();
    video.hidden = true;
    clearEmbed();
    $("#yt").hidden = false;
    makeSync(video).enabled = false; // parks room state until the player exists
    sync.state = state || null;
    embedKeyNow = key;
    createEmbed(ref, $("#yt"))
      .then((media) => {
        if (seq !== loadSeq) {
          media.destroy();
          return;
        }
        embed = media;
        media.addEventListener("loadedmetadata", () => {
          if (media.title && seq === loadSeq) $("#videoTitle").textContent = media.title;
        });
        media.addEventListener("error", () => {
          if (seq !== loadSeq) return;
          showPicker(true);
          toast(media.error?.message || "This video could not be played.", 7000);
        });
        makeSync(media, true);
        if (!sync.state) initWhenReady(media);
      })
      .catch((e) => {
        if (seq !== loadSeq) return;
        showPicker(true);
        toast(`${e.message || "Could not load the player"}. Check your connection or try another link.`, 7000);
      });
    return;
  }

  // Direct video file or HLS stream on the built-in player.
  clearEmbed();
  video.hidden = false;
  if (sync.v !== video || !sync.enabled) makeSync(video);
  if (video.dataset.url !== v.url) {
    sync.state = null;
    clearHls();
    video.dataset.url = v.url;
    if (isHls(v.url)) {
      attachHls(video, v.url, () => {
        if (seq !== loadSeq) return;
        showPicker(true);
        toast("This stream can't be played here (the site may block other players).", 7000);
      })
        .then((h) => (hls = h))
        .catch((e) => {
          showPicker(true);
          toast(e.message, 6000);
        });
    } else {
      video.src = v.url;
    }
  }
  if (state) sync.setState(state);
  else initWhenReady(video);
}

video.addEventListener("error", () => {
  if (!video.getAttribute("src") || video.hidden) return;
  if (!isOwner()) return toast("This video can't be played here. Ask the host to pick another one.", 6000);
  showPicker(true);
  toast("This link can't be played here. Use a YouTube, Vimeo, VK Video or Twitch link, or a direct video file (.mp4, .webm, .m3u8).", 7000);
});
function chooseVideo(v) {
  if (!isOwner()) return toast("Only the host can change the video.");
  send({ t: "video", url: v.url, title: v.title });
}
// Only the host ever sees the video picker.
function showPicker(open) {
  $("#picker").classList.toggle("open", !!open && isOwner());
  if (open && !isOwner()) toast("This video can't be played here. Ask the host to pick another one.", 6000);
}
function showWaiting(on) {
  $("#waiting").hidden = !on;
}

// ---------- members / header ----------
function renderMembers() {
  $("#members").innerHTML = members
    .map((m) => {
      const host = m.cid === owner;
      const give = isOwner() && !host ? ` <button class="mkhost" data-cid="${esc(m.cid)}" title="Make ${esc(m.name)} the host">make host</button>` : "";
      return `<span class="who${host ? " host" : ""}">${host ? "👑 " : ""}${esc(m.name)}${host ? " · host" : ""}${give}</span>`;
    })
    .join("");
  $("#count").textContent = String(members.length);
  for (const b of $("#members").querySelectorAll(".mkhost"))
    b.onclick = () => {
      if (b.dataset.armed) return send({ t: "host", cid: b.dataset.cid });
      b.dataset.armed = "1";
      b.textContent = "sure?";
      setTimeout(() => {
        delete b.dataset.armed;
        b.textContent = "make host";
      }, 3000);
    };
}
function renderOwner() {
  document.body.classList.toggle("is-owner", isOwner());
  if (!isOwner()) $("#picker").classList.remove("open");
}

// ---------- chat ----------
function addChat(m, quiet) {
  const list = $("#chatList");
  if (document.getElementById("m-" + m.id)) return;
  const el = document.createElement("div");
  el.id = "m-" + m.id;
  if (m.kind === "tip") {
    chatLog.push({ name: m.name, text: `tipped the host ${satsToBch(m.sats)} BCH`, at: m.at });
    el.className = "msg tip";
    el.innerHTML = `<div class="tipline">⚡ <b>${esc(m.name)}</b> tipped the host <b>${satsToBch(m.sats)} BCH</b>${usd(m.sats)}</div>
      <div class="tipmeta"><span class="verify" data-s="checking">checking on chain…</span> · <a href="${EXPLORER}${m.txid}" target="_blank" rel="noopener">view tx</a> · ${timeStr(m.at)}</div>`;
    list.appendChild(el);
    verifyTip(m, el.querySelector(".verify"));
    return;
  }
  const prev = list.lastElementChild;
  const cont = prev && prev.dataset.cid === m.cid && !prev.classList.contains("tip") && m.at - Number(prev.dataset.at || 0) < 3 * 60 * 1000;
  el.className = "msg" + (m.cid === cid ? " mine" : "") + (cont ? " cont" : "") + (isJumbo(m.text) ? " jumbo" : "");
  el.dataset.cid = m.cid;
  el.dataset.at = m.at;
  el.innerHTML = `<div class="meta"><b style="color:${nameColor(m.cid || m.name)}">${esc(m.name)}</b></div><div class="text">${linkify(esc(m.text))}</div><div class="mfoot">${
    m.cid === cid ? `<button class="del" title="Delete for everyone">delete</button>` : ""
  }<span class="time">${timeStr(m.at)}</span></div>`;
  const del = el.querySelector(".del");
  if (del)
    del.onclick = () => {
      if (del.dataset.armed) send({ t: "deleteMsg", id: m.id });
      else {
        del.dataset.armed = "1";
        del.textContent = "sure?";
        setTimeout(() => {
          delete del.dataset.armed;
          del.textContent = "delete";
        }, 3000);
      }
    };
  list.appendChild(el);
  if (!quiet && m.cid !== cid && document.hidden) document.title = "• " + document.title.replace(/^• /, "");
  const entry = { name: m.name, text: m.text, at: m.at };
  chatLog.push(entry);
  if (chatLog.length > 400) chatLog.splice(0, chatLog.length - 400);
  if (m.cid !== cid) aiOnMessage(m, el, quiet, entry);
}
// Follow new messages only when the reader is already at the bottom.
function nearBottom() {
  const l = $("#chatList");
  return l.scrollHeight - l.scrollTop - l.clientHeight < 90;
}
function scrollChat(force) {
  const list = $("#chatList");
  if (force || nearBottom()) {
    list.scrollTop = list.scrollHeight;
    $("#newMsgs").hidden = true;
  } else $("#newMsgs").hidden = false;
}
$("#chatList").addEventListener("scroll", () => {
  if (nearBottom()) $("#newMsgs").hidden = true;
});
$("#newMsgs").onclick = () => scrollChat(true);

function nameColor(key) {
  let h = 0;
  for (const ch of String(key)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `hsl(${h % 360} 70% 68%)`;
}
function linkify(escaped) {
  return escaped.replace(/\bhttps?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener nofollow ugc">${u}</a>`);
}
// One to three emoji and nothing else: show them big, like messaging apps do.
const seg = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
function isJumbo(text) {
  const t = String(text || "").replace(/\s+/g, "");
  if (!t || !/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f)+$/u.test(t) || /^[\d#*]+$/.test(t)) return false;
  const n = seg ? [...seg.segment(t)].length : [...t].length;
  return n <= 3;
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) document.title = document.title.replace(/^• /, "");
});
$("#chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const i = $("#chatInput");
  const text = i.value.trim();
  if (!text) return;
  send({ t: "chat", text });
  i.value = "";
});
const emojiPanel = setupEmojiPanel({
  panel: $("#emojiPanel"),
  button: $("#emojiBtn"),
  input: $("#chatInput"),
  tabs: $("#emojiTabs"),
  search: $("#emojiSearch"),
  grid: $("#emojiGrid"),
});
function setBigChat(on) {
  document.body.classList.toggle("big-chat", on);
  $("#bigChat").textContent = on ? "⤡ Smaller" : "⤢ Bigger";
  store("sf-bigchat", on ? "1" : "0");
  scrollChat(true);
}
$("#bigChat").onclick = () => setBigChat(!document.body.classList.contains("big-chat"));
if (store("sf-bigchat") === "1") setBigChat(true);

// ---------- reactions ----------
for (const b of document.querySelectorAll("[data-react]")) {
  b.onclick = () => {
    send({ t: "react", e: b.dataset.react });
    floatEmoji(b.dataset.react);
  };
}
function floatEmoji(e) {
  const f = document.createElement("div");
  f.className = "float";
  f.textContent = e;
  f.style.left = 10 + Math.random() * 80 + "%";
  $("#stage").appendChild(f);
  setTimeout(() => f.remove(), 2600);
}
function celebrate(tip) {
  for (let i = 0; i < 6; i++) setTimeout(() => floatEmoji(i % 2 ? "⚡" : "💚"), i * 120);
  toast(`⚡ ${tip.name} tipped ${satsToBch(tip.sats)} BCH`);
}

// ---------- BCH: payout, price, tips ----------
function usd(sats) {
  if (!usdPerBch || !Number(sats)) return "";
  const v = (Number(sats) / 1e8) * usdPerBch;
  return ` <span class="usd">≈ $${v < 0.01 ? v.toFixed(4) : v.toFixed(2)}</span>`;
}
async function loadPrice() {
  try {
    const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin-cash&vs_currencies=usd");
    const j = await r.json();
    usdPerBch = Number(j["bitcoin-cash"]?.usd) || 0;
    renderTotal();
    renderPresets();
  } catch {}
}

let watchHash = null;
let watchFn = null;
let seenTx = new Set();

async function setPayout(addr) {
  payout = addr;
  payoutLb = null;
  $("#tipCard").classList.toggle("off", !addr);
  $("#payoutAddr").textContent = addr ? shortAddress(addr) : "not set";
  $("#payoutAddr").title = addr || "";
  if (isOwner()) $("#payoutInput").value = addr || "";
  if (watchHash && watchFn) electrum.unsubscribe(watchHash, watchFn);
  watchHash = null;
  if (!addr) return;
  try {
    payoutLb = lockingBytecodeOf(addr);
  } catch {
    return;
  }
  watchHash = scripthashOf(payoutLb);
  const hash = watchHash;
  seenTx = new Set();
  watchFn = () => checkIncoming(hash);
  try {
    const hist = await electrum.history(hash);
    for (const h of hist || []) seenTx.add(h.tx_hash);
    await electrum.subscribe(hash, watchFn);
  } catch (e) {
    console.warn("watch", e);
  }
}

// Something changed on the host's address: find new payments to it.
async function checkIncoming(hash) {
  if (hash !== watchHash) return;
  let list = [];
  try {
    const [mem, hist] = await Promise.all([electrum.mempool(hash), electrum.history(hash)]);
    list = [...(mem || []), ...(hist || []).slice(-20)];
  } catch {
    return;
  }
  for (const h of list) {
    const txid = h.tx_hash;
    if (seenTx.has(txid)) continue;
    seenTx.add(txid);
    try {
      const raw = await electrum.getTransaction(txid);
      const sats = Number(paidTo(raw, payoutLb));
      if (sats <= 0) continue;
      if (pendingQrTip && Date.now() - pendingQrTip.since < 15 * 60 * 1000) {
        // We were showing a tip QR code: this payment is ours.
        pendingQrTip = null;
        announceTip(txid, sats, false);
        tipDone(txid, sats);
      } else if (isOwner()) {
        // A payment from someone outside the room (or who did not say so).
        setTimeout(() => announceTip(txid, sats, true), 5000);
      }
    } catch (e) {
      console.warn("check tx", e);
    }
  }
}

function announceTip(txid, sats, anon) {
  if (announced.has(txid)) return;
  announced.add(txid);
  send({ t: "tip", txid, sats, anon });
}

// Every viewer checks each tip against the chain itself.
async function verifyTip(tip, el) {
  for (let i = 0; i < 6; i++) {
    try {
      const raw = await electrum.getTransaction(tip.txid);
      const lb = lockingBytecodeOf(tip.to || payout);
      const paid = Number(paidTo(raw, lb));
      if (paid >= tip.sats) {
        el.dataset.s = "ok";
        el.textContent = "✓ verified on chain";
      } else {
        el.dataset.s = "bad";
        el.textContent = "⚠ amount does not match";
      }
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 2500 * (i + 1)));
    }
  }
  el.dataset.s = "bad";
  el.textContent = "not found on chain yet";
}

function renderTotal() {
  $("#tipTotal").innerHTML = `${satsToBch(tipSats)} BCH${usd(tipSats)}`;
}

let tipAmount = TIP_PRESETS[1];
function renderPresets() {
  $("#presets").innerHTML = TIP_PRESETS.map(
    (s) => `<button data-sats="${s}" class="${s === tipAmount ? "on" : ""}">${satsToBch(s)} BCH${usd(s)}</button>`
  ).join("");
  for (const b of $("#presets").querySelectorAll("button")) {
    b.onclick = () => {
      tipAmount = Number(b.dataset.sats);
      $("#customTip").value = "";
      renderPresets();
    };
  }
}
$("#customTip").addEventListener("input", (e) => {
  const v = bchToSats(e.target.value);
  if (v >= 546) {
    tipAmount = v;
    for (const b of $("#presets").querySelectorAll("button")) b.classList.remove("on");
  }
});

function openModal(id) {
  $(id).classList.add("open");
}
function closeModal(id) {
  $(id).classList.remove("open");
}
for (const b of document.querySelectorAll("[data-close]")) b.onclick = () => closeModal(b.dataset.close);
function closeTipModal() {
  // Keep listening briefly: a phone wallet may confirm right after the QR closes.
  if (pendingQrTip) pendingQrTip.since = Date.now() - 15 * 60 * 1000 + 20000;
  closeModal("#tipModal");
}
$("#tipModal .x").onclick = closeTipModal;

$("#tipBtn").onclick = () => {
  if (!payout) return toast("The host has not set a tip address yet.");
  const uri = bip21(payout, tipAmount, `SameFrame tip (room ${ROOM})`);
  $("#tipQr").innerHTML = qrSvg(uri, false);
  $("#tipUri").href = uri;
  $("#tipAmountLabel").innerHTML = `${satsToBch(tipAmount)} BCH${usd(tipAmount)}`;
  $("#tipTo").textContent = payout;
  $("#tipStatus").textContent = "Waiting for payment…";
  $("#tipStatus").dataset.s = "wait";
  $("#payWallet").disabled = false;
  $("#payWallet").textContent = wallet.isConnected() ? `Pay with ${wallet.walletName}` : "Pay with WizardConnect";
  pendingQrTip = { sats: tipAmount, since: Date.now() };
  openModal("#tipModal");
};

$("#payWallet").onclick = async () => {
  if (!wallet.isConnected()) {
    closeModal("#tipModal");
    startPairing();
    return;
  }
  const btn = $("#payWallet");
  btn.disabled = true;
  $("#tipStatus").dataset.s = "wait";
  $("#tipStatus").textContent = `Confirm the payment in ${wallet.walletName}…`;
  try {
    const { txid } = await wallet.sendTip({
      electrum,
      toLockingBytecode: payoutLb,
      sats: tipAmount,
      prompt: `Tip ${satsToBch(tipAmount)} BCH to the host of SameFrame room ${ROOM}`,
    });
    pendingQrTip = null;
    seenTx.add(txid);
    announceTip(txid, tipAmount, false);
    tipDone(txid, tipAmount);
  } catch (e) {
    $("#tipStatus").dataset.s = "bad";
    $("#tipStatus").textContent = String(e.message || e);
    btn.disabled = false;
  }
};

function tipDone(txid, sats) {
  $("#tipStatus").dataset.s = "ok";
  $("#tipStatus").innerHTML = `Sent ${satsToBch(sats)} BCH. <a href="${EXPLORER}${txid}" target="_blank" rel="noopener">View transaction</a>`;
  setTimeout(() => closeModal("#tipModal"), 2500);
}

// Host: choose the tip address
$("#payoutForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const raw = $("#payoutInput").value.trim();
  if (!raw) return send({ t: "payout", address: "" });
  const a = normalizeAddress(raw);
  if (!a) return toast("That is not a valid Bitcoin Cash address.");
  send({ t: "payout", address: a });
});
$("#useWallet").onclick = () => {
  if (wallet.isConnected()) {
    const a = wallet.receiveAddress(0);
    if (a) send({ t: "payout", address: a });
  } else {
    wallet.addEventListener("ready", (ev) => isOwner() && ev.detail.address && send({ t: "payout", address: ev.detail.address }), {
      once: true,
    });
    startPairing();
  }
};

// ---------- WizardConnect ----------
function renderWallet() {
  const b = $("#walletBtn");
  if (wallet.state === "connected") {
    b.textContent = `● ${wallet.walletName} · ${shortAddress(wallet.receiveAddress(0))}`;
    b.dataset.s = "on";
  } else if (wallet.state === "pairing") {
    b.textContent = "Waiting for wallet…";
    b.dataset.s = "wait";
  } else if (wallet.state === "reconnecting") {
    b.textContent = "Reconnecting wallet…";
    b.dataset.s = "wait";
  } else {
    b.textContent = "Connect wallet";
    b.dataset.s = "off";
  }
}
function startPairing() {
  wallet.connect();
}
wallet.addEventListener("state", renderWallet);
wallet.addEventListener("pairing", (ev) => {
  $("#wcQr").innerHTML = qrSvg(ev.detail.qrUri, true);
  $("#wcUri").value = ev.detail.uri;
  $("#wcOpen").href = ev.detail.uri;
  openModal("#walletModal");
});
wallet.addEventListener("ready", (ev) => {
  closeModal("#walletModal");
  toast(`${ev.detail.walletName} connected`);
  renderWallet();
});
wallet.addEventListener("disconnected", () => {
  closeModal("#walletModal");
  renderWallet();
});
$("#walletBtn").onclick = () => {
  if (wallet.state === "connected" || wallet.state === "reconnecting") {
    if (confirmArm($("#walletBtn"), "Disconnect?")) wallet.disconnect();
  } else startPairing();
};
$("#wcCopy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("#wcUri").value);
    toast("Connection link copied");
  } catch {}
};
function confirmArm(btn, label) {
  if (btn.dataset.armed) return true;
  btn.dataset.armed = "1";
  const old = btn.textContent;
  btn.textContent = label;
  setTimeout(() => {
    delete btn.dataset.armed;
    btn.textContent = old;
    renderWallet();
  }, 2500);
  return false;
}

// ---------- SameFrame AI (Firebase AI Logic hybrid inference) ----------
const chatLog = [];
let aiHistory = 0; // >0 while replaying chat history on join
function readAiConfig() {
  try {
    return JSON.parse($("#sf-config").textContent || "{}");
  } catch {
    return {};
  }
}
const sfai = new SameFrameAI(readAiConfig());
let aiLang = store("sf-ai-lang") || "";
let aiSpoil = store("sf-ai-spoil") === "1";
const SRC_BADGE = { on_device: `<span class="src dev" title="Ran on this device with Gemini Nano">🔒 on-device</span>`, in_cloud: `<span class="src cloud" title="Ran in the cloud with Gemini">☁️ cloud</span>` };

function fmtClock(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
function videoCtx() {
  const v = sync && sync.v;
  return {
    title: (currentVideo && currentVideo.title) || $("#videoTitle").textContent || "a video",
    pos: fmtClock(v ? v.currentTime : 0),
    dur: fmtClock(v ? v.duration : 0),
  };
}
function renderAiDevice(s, p) {
  const el = $("#aiDevice");
  if (!el) return;
  const ready = sfai.ok;
  el.dataset.s = !ready ? "off" : s;
  el.textContent = !ready
    ? "AI is not configured on this server"
    : s === "available"
      ? "🔒 Gemini Nano is running on this device"
      : s === "downloading"
        ? `⬇ Downloading Gemini Nano… ${p ? Math.round(p * 100) + "%" : ""}`
        : s === "downloadable"
          ? "☁️ Cloud for now: Gemini Nano can run on this device"
          : s === "checking"
            ? "Checking for on-device AI…"
            : "☁️ Cloud mode: this browser has no on-device model";
  $("#aiEnable").hidden = !(ready && s === "downloadable");
}
function renderAiStats(st) {
  $("#aiStats").textContent = `🔒 ${st.on_device} on-device · ☁️ ${st.in_cloud} cloud`;
}
async function renderAiLangs() {
  const opts = [`<option value="">Off</option>`];
  for (const [code, label] of LANGS) {
    const dev = sfai.ok && (await sfai.langOnDevice(code));
    opts.push(`<option value="${code}"${code === aiLang ? " selected" : ""}>${esc(label)}${dev ? " 🔒" : ""}</option>`);
  }
  $("#aiLang").innerHTML = opts.join("");
}
function aiNote(el, cls, html) {
  // A note makes the bubble taller: stay pinned to the newest message if the reader was there.
  const stick = nearBottom();
  let n = el.querySelector("." + cls);
  if (!n) {
    n = document.createElement("div");
    n.className = "ai " + cls;
    el.insertBefore(n, el.querySelector(".mfoot")); // above the time line of the bubble
  }
  n.innerHTML = html;
  if (stick) scrollChat(true);
  return n;
}
function aiOnMessage(m, el, quiet, entry) {
  if (!sfai.ok || !m.text) return;
  // On join, only the last few history messages are processed.
  if (quiet && aiHistory > 0) {
    const idx = chatLog.length;
    if (idx < aiHistory - 8) return;
  }
  if (aiSpoil) aiSpoilerCheck(m, el, entry);
  if (aiLang) aiTranslate(m, el);
}
async function aiSpoilerCheck(m, el, entry) {
  el.classList.add("ai-checking");
  try {
    const r = await sfai.spoiler(m.text, videoCtx());
    el.classList.remove("ai-checking");
    if (r.spoiler) {
      el.classList.add("spoiler");
      // Hidden messages also stay out of "What did I miss?" until the viewer reveals them.
      if (entry) entry.spoiler = true;
      const n = aiNote(el, "spoil", `🙈 Possible spoiler${r.why ? `: ${esc(r.why)}` : ""} · <button class="linkbtn reveal">show</button> ${SRC_BADGE[r.src]}`);
      n.querySelector(".reveal").onclick = () => {
        el.classList.remove("spoiler");
        if (entry) entry.spoiler = false;
        n.remove();
      };
    }
  } catch (e) {
    el.classList.remove("ai-checking");
    aiError(e);
  }
}
async function aiTranslate(m, el) {
  const lang = aiLang;
  try {
    const r = await sfai.translate(m.text, lang);
    if (lang !== aiLang || r.same || !r.translation) return;
    aiNote(el, "tr", `<span class="trtext">${esc(r.translation)}</span> <span class="trmeta">${esc(r.source || "?")} → ${esc(lang)} ${SRC_BADGE[r.src]}</span>`);
    scrollChat();
  } catch (e) {
    aiError(e);
  }
}
let aiErrShown = 0;
function aiError(e) {
  console.warn("SameFrame AI", e);
  if (Date.now() - aiErrShown > 15000) {
    aiErrShown = Date.now();
    toast("AI is busy or unavailable right now; chat still works.");
  }
}
function retranslateVisible() {
  const msgs = [...document.querySelectorAll("#chatList .msg:not(.mine):not(.tip)")].slice(-8);
  for (const el of msgs) {
    const old = el.querySelector(".ai.tr");
    if (old) old.remove();
    const text = el.querySelector(".text") && el.querySelector(".text").textContent;
    if (aiLang && text) aiTranslate({ text }, el);
  }
}
$("#aiLang").onchange = () => {
  aiLang = $("#aiLang").value;
  store("sf-ai-lang", aiLang);
  retranslateVisible();
};
$("#aiSpoil").checked = aiSpoil;
$("#aiSpoil").onchange = () => {
  aiSpoil = $("#aiSpoil").checked;
  store("sf-ai-spoil", aiSpoil ? "1" : "0");
  if (!aiSpoil) {
    for (const el of document.querySelectorAll("#chatList .spoiler")) el.classList.remove("spoiler");
    for (const c of chatLog) c.spoiler = false;
  }
};
$("#aiEnable").onclick = () => sfai.enableDevice().then(renderAiLangs);
// Models sometimes add an intro line or **markdown**; show just the bullet points.
function summaryHtml(text) {
  const inline = (t) => esc(t.replace(/\*\*(.+?)\*\*/g, "\u0001$1\u0002").replace(/\*\*/g, "")).replace(/\u0001/g, "<b>").replace(/\u0002/g, "</b>");
  const lines = String(text || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const bullets = lines.filter((l) => /^([•*\-–]|\d+[.)])\s+/.test(l)).map((l) => l.replace(/^([•*\-–]|\d+[.)])\s+/, ""));
  if (!bullets.length) return `<div class="sumtext">${inline(lines.join("\n"))}</div>`;
  return `<ul class="sumlist">${bullets.map((b) => `<li>${inline(b)}</li>`).join("")}</ul>`;
}
$("#aiCatch").onclick = async () => {
  const box = $("#aiSummary");
  const lines = chatLog.slice(-200).map((c) => `${c.name}: ${c.spoiler ? "(a message hidden by the spoiler shield)" : c.text}`);
  box.hidden = false;
  if (!lines.length) {
    box.innerHTML = `<div class="small">Nothing to catch up on yet: the chat is empty.</div>`;
    return;
  }
  box.innerHTML = `<div class="small">✨ Reading ${lines.length} messages…</div>`;
  try {
    const r = await sfai.catchUp(lines, videoCtx(), aiLang || "en");
    box.innerHTML = `<div class="sumhead"><b>What you missed</b> ${SRC_BADGE[r.src]}${r.long ? ` <span class="small">long chat, sent to the cloud model</span>` : ""}<button class="x" title="Close">×</button></div>${summaryHtml(r.text)}`;
    box.querySelector(".x").onclick = () => (box.hidden = true);
  } catch (e) {
    box.innerHTML = `<div class="small">Could not summarize right now.</div>`;
    aiError(e);
  }
};
sfai.onStats = renderAiStats;
sfai.onDevice = renderAiDevice;
renderAiStats(sfai.stats);
renderAiDevice(sfai.ok ? "checking" : "off");
if (sfai.ok) sfai.checkDevice().then(renderAiLangs);
else {
  renderAiLangs();
  for (const id of ["#aiLang", "#aiSpoil", "#aiCatch"]) $(id).disabled = true;
}

// ---------- picker ----------
$("#samples").innerHTML = SAMPLES.map((s, i) => `<button data-i="${i}">${esc(s.title)}</button>`).join("");
for (const b of $("#samples").querySelectorAll("button")) b.onclick = () => chooseVideo(SAMPLES[+b.dataset.i]);
$("#changeVideo").onclick = () => showPicker(!$("#picker").classList.contains("open"));
$("#urlForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const u = $("#urlInput").value.trim();
  const ref = parseEmbed(u);
  if (ref) {
    chooseVideo(describeEmbed(ref));
    $("#urlInput").value = "";
    return;
  }
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) throw 0;
    chooseVideo({ url: x.href, title: decodeURIComponent(x.pathname.split("/").pop() || "Video").slice(0, 80) });
    $("#urlInput").value = "";
  } catch {
    toast("Paste a YouTube, Vimeo, VK Video or Twitch link, or a direct video link (.mp4, .webm, .m3u8)");
  }
});

// ---------- invite / name / join ----------
$("#invite").onclick = async () => {
  const link = location.origin + "/r/" + ROOM;
  try {
    await navigator.clipboard.writeText(link);
    toast("Invite link copied");
  } catch {
    prompt("Invite link", link);
  }
};
$("#blocked").onclick = () => {
  $("#blocked").classList.remove("show");
  sync.lastGesture = Date.now();
  if (sync.state) sync.apply(sync.state, true);
};

function enter() {
  const n = $("#nameInput").value.trim().slice(0, 24);
  if (!n) {
    $("#nameInput").focus();
    return;
  }
  myName = n;
  store("bchkino-name", n);
  $("#join").classList.remove("open");
  connect();
  electrum.connect().catch(() => {});
  loadPrice();
  if (wallet.hasStoredSession()) wallet.resume();
  renderWallet();
}
$("#joinForm").addEventListener("submit", (e) => {
  e.preventDefault();
  enter();
});
$("#nameInput").value = myName;
$("#roomCode").textContent = ROOM;
renderPresets();
renderWallet();
$("#join").classList.add("open");
$("#nameInput").focus();

// Exposed for tests.
window.__bchkino = {
  get sync() {
    return sync;
  },
  get yt() {
    return embed;
  },
  get embed() {
    return embed;
  },
  wallet,
  electrum,
  ai: sfai,
  emojiPanel,
  get owner() {
    return owner;
  },
  get state() {
    return sync.state;
  },
  get offset() {
    return offset;
  },
};
