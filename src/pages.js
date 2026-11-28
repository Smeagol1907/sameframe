import { CONFIG } from "./config.js";

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#0ac18e"/><path d="M22 18l26 14-26 14z" fill="#04140e"/></svg>`
  );

function shell(title, body, { bodyAttrs = "", scripts = "" } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="SameFrame: watch any video in sync with friends, and let on-device AI translate the chat, hide spoilers and catch latecomers up. Built with Firebase AI Logic hybrid inference.">
<link rel="icon" href="${FAVICON}">
<link rel="stylesheet" href="/app.css">
</head>
<body ${bodyAttrs}>
${banner()}
${body}
${scripts}
</body>
</html>`;
}

// Top banner: project links for the #BuildHybridAI 2026 judges.
export function banner() {
  return `<div class="blaze">
  <b>✨ #BuildHybridAI 2026</b>
  <span>Hybrid AI with Firebase AI Logic: Gemini Nano on your device, Gemini in the cloud</span>
  <a href="${esc(CONFIG.githubUrl)}" target="_blank" rel="noopener">💻 Source code (GitHub)</a>
</div>`;
}

export function landingPage(origin) {
  const body = `
<div class="wrap">
  <div class="nav">
    <a class="logo" href="/"><i>▶</i> SameFrame</a>
    <a class="btn ghost" href="/deck">How it works</a>
  </div>

  <section class="hero">
    <div>
      <h1>Watch together.<br><em>Understand everyone.</em></h1>
      <p class="lead">Open a room, send the link, and everyone sees the same frame at the same moment. SameFrame's AI translates the chat into each viewer's own language, hides spoilers, and catches latecomers up. It runs on your device with Gemini Nano when it can, and in the cloud when it must.</p>
      <div class="cta">
        <button class="btn" id="newRoom">▶ Start a watch party</button>
        <form class="joinCode" id="joinCode"><input id="code" placeholder="Room code" maxlength="12" autocomplete="off"><button class="btn ghost">Join</button></form>
      </div>
      <p class="small" style="margin-top:14px">Takes 5 seconds: open a room in two browser tabs (or send it to a friend), press play in one, and watch the other follow. Works with YouTube, Vimeo, VK Video and Twitch links, video files and HLS streams. No sign-up.</p>
    </div>
    <div class="mock" aria-hidden="true">
      <div class="screen">🎬<div class="bubble">🌐 “Bu sahne efsane!” → “This scene is legendary!” <span class="pilltag">🔒 on-device</span></div></div>
      <div class="row"><span>● 2 watching</span><span>in sync ±0.05 s</span><span>Gemini Nano + Gemini</span></div>
    </div>
  </section>

  <section class="steps">
    <div class="card"><div class="n">01</div><h3>Open a room</h3><p>Pick an open movie, or paste a YouTube, Vimeo, VK Video or Twitch link, or any video file. You are the host.</p></div>
    <div class="card"><div class="n">02</div><h3>Share the link</h3><p>Friends join from any browser. Play, pause and seek stay in sync for everyone, even on slow connections.</p></div>
    <div class="card"><div class="n">03</div><h3>Talk in any language</h3><p>Everyone writes in their own language and reads the chat in theirs. Spoilers stay hidden, and “What did I miss?” sums up the chat for latecomers.</p></div>
  </section>

  <section class="section grid2">
    <div class="card">
      <h3>🔒 Private by default</h3>
      <p>On Chrome with Gemini Nano, translation, spoiler checks and summaries run on your own device through Firebase AI Logic. Your friends' messages are never sent to a server for AI, it costs nothing, and it keeps working offline.</p>
    </div>
    <div class="card">
      <h3>☁️ Cloud when it helps</h3>
      <p>No on-device model on your phone or browser? A language Nano cannot write yet? A chat too long for a small model? The same call falls back to Gemini in the cloud. Every AI result shows where it ran.</p>
    </div>
    <div class="card">
      <h3>🙈 Spoiler shield</h3>
      <p>Your friend finished the series last year. Messages that reveal deaths, twists or the ending are blurred until you choose to read them, judged against the scene you are on right now.</p>
    </div>
    <div class="card">
      <h3>Sync that actually holds</h3>
      <p>Server-timestamped state plus clock-offset estimation. Small drift is corrected by nudging playback speed (no jumps), big drift by a seek. If someone buffers, the room waits for them. Optional: tip the host in Bitcoin Cash.</p>
    </div>
  </section>

  <div class="foot">
    Built for <a href="${esc(CONFIG.hackathonUrl)}" target="_blank" rel="noopener">#BuildHybridAI 2026</a> with Firebase AI Logic · Open source (MIT) · <a href="/disclaimer">Disclaimer</a> · Sample films © Blender Foundation, CC BY 3.0.
  </div>
</div>
<div id="toast"></div>
<script>
(function () {
  var A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  function code() { var a = new Uint8Array(6); crypto.getRandomValues(a); var s = ""; for (var i = 0; i < 6; i++) s += A[a[i] % A.length]; return s; }
  document.getElementById("newRoom").onclick = function () { location.href = "/r/" + code(); };
  document.getElementById("joinCode").onsubmit = function (e) {
    e.preventDefault();
    var c = document.getElementById("code").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (c.length >= 4) location.href = "/r/" + c;
  };
})();
</script>`;
  return shell("SameFrame · Watch together, understand everyone", body);
}

export function roomPage(origin, code, ai = CONFIG.ai) {
  const body = `
<div class="topbar">
  <a class="logo" href="/"><i>▶</i> SameFrame</a>
  <span class="pill">Room <b id="roomCode">${esc(code)}</b></span>
  <button class="btn ghost" id="invite">🔗 Copy invite link</button>
  <span class="pill" id="conn" data-s="off">👥 <span id="count">0</span></span>
  <span class="pill" id="chainStatus" data-s="off">Connecting to BCH node…</span>
  <span class="spacer"></span>
  <button class="btn ghost" id="walletBtn" data-s="off">Connect wallet</button>
</div>
<div class="room">
  <div class="main">
    <div id="stage">
      <video id="video" controls playsinline preload="auto"></video>
      <div id="yt" hidden></div>
      <button id="blocked">▶ Click to join playback</button>
      <div id="waiting" hidden>🎬<span>Waiting for the host to pick a video…</span></div>
    </div>
    <div class="under">
      <span class="title" id="videoTitle">No video yet</span>
      <button class="react" data-react="❤️">❤️</button>
      <button class="react" data-react="😂">😂</button>
      <button class="react" data-react="😮">😮</button>
      <button class="react" data-react="🔥">🔥</button>
      <button class="react" data-react="👏">👏</button>
      <button class="react" data-react="😢">😢</button>
      <button class="react" data-react="🍿">🍿</button>
      <button class="btn ghost" id="changeVideo">🎞 Change video</button>
      <span class="pill hostLock" title="Only the room's host can choose what everyone watches">🔒 Host picks the video</span>
    </div>
    <div id="picker">
      <div class="small">Pick an open movie:</div>
      <div id="samples"></div>
      <form id="urlForm"><input id="urlInput" placeholder="…or paste a YouTube, Vimeo, VK Video or Twitch link, or a video file / .m3u8 link"><button class="btn ghost">Load</button></form>
      <div class="credit">Sample films © Blender Foundation, CC BY 3.0 (Wikimedia Commons and the official Blender YouTube channel).</div>
    </div>
  </div>
  <aside class="side">
    <div id="tipCard" class="off">
      <h3>⚡ Tip the host</h3>
      <div class="sub">Straight to the host's wallet: <span class="addr" id="payoutAddr">not set</span></div>
      <div class="total">Tipped in this room: <b id="tipTotal">0 BCH</b></div>
      <div id="presets"></div>
      <div class="row amount"><input id="customTip" inputmode="decimal" placeholder="Custom amount in BCH"></div>
      <button class="btn" id="tipBtn">Send tip</button>
      <div class="offnote">The host has not chosen a tip address yet.</div>
      <div class="hostOnly">
        <div class="small"><b>You are the host.</b> Where should tips go?</div>
        <form id="payoutForm"><input id="payoutInput" placeholder="bitcoincash:q…" autocomplete="off"><button class="btn ghost">Save</button></form>
        <div class="small" style="margin-top:6px">or <button type="button" class="linkbtn" id="useWallet">use my wallet's address via WizardConnect</button></div>
      </div>
    </div>
    <div class="chat">
      <h4><span>💬 Chat</span><span class="chatTools"><span class="small">messages stay in this room</span><button type="button" id="bigChat" title="Make the chat bigger">⤢ Bigger</button></span></h4>
      <div id="aiCard">
        <div class="aihead"><b>✨ SameFrame AI</b><span id="aiDevice" data-s="checking">Checking for on-device AI…</span></div>
        <div class="airow"><label class="ailang" title="Translate everyone's messages into your language">🌐 Translate to <select id="aiLang"></select></label><label class="tog" title="Blur messages that reveal what happens later"><input type="checkbox" id="aiSpoil"> 🙈 Hide spoilers</label></div>
        <div class="airow"><button class="btn ghost sm" id="aiCatch" type="button">🕐 What did I miss?</button><button class="btn ghost sm" id="aiEnable" type="button" hidden>⬇ Run AI on this device</button><span class="aistats" id="aiStats"></span></div>
        <div id="aiSummary" hidden></div>
      </div>
      <div id="members"></div>
      <div id="chatWrap"><div id="chatList"></div><button type="button" id="newMsgs" hidden>New messages ↓</button></div>
      <div id="emojiPanel" hidden>
        <div class="etabs" id="emojiTabs"></div>
        <input id="emojiSearch" placeholder="Search emoji" autocomplete="off">
        <div id="emojiGrid"></div>
      </div>
      <form id="chatForm"><button type="button" id="emojiBtn" title="Emoji" aria-label="Emoji">😊</button><input id="chatInput" placeholder="Type a message" maxlength="500" autocomplete="off"><button class="btn">Send</button></form>
      <div class="chatFoot small">By using SameFrame you accept the <a href="/disclaimer" target="_blank" rel="noopener">disclaimer</a>.</div>
    </div>
  </aside>
</div>

<div class="modal" id="join">
  <div class="sheet">
    <h3>Join watch party <span id="joinCodeLabel">${esc(code)}</span></h3>
    <p class="small">Pick a name so others know who is here. No account needed.</p>
    <form id="joinForm"><input id="nameInput" placeholder="Your name" maxlength="24" autocomplete="off"><button class="btn">Enter room</button></form>
    <p class="small legal">By entering you accept the <a href="/disclaimer" target="_blank" rel="noopener">disclaimer</a>: you alone are responsible for the videos you watch or share, what you write in chat, and any payment you send or receive. SameFrame has no part in them.</p>
  </div>
</div>

<div class="modal" id="tipModal">
  <div class="sheet">
    <button class="x" data-close="#tipModal">×</button>
    <h3>Tip <span id="tipAmountLabel"></span></h3>
    <div class="small">to the host's address</div>
    <div class="addr" id="tipTo"></div>
    <div class="qr" id="tipQr"></div>
    <a class="btn ghost wide" id="tipUri" href="#">Open in wallet app</a>
    <div class="or">or</div>
    <button class="btn wide" id="payWallet">Pay with WizardConnect</button>
    <div class="status" id="tipStatus" data-s="wait">Waiting for payment…</div>
    <p class="small">Scan with any Bitcoin Cash wallet (Paytaca, Selene, Cashonize…). The payment is detected automatically from the chain.</p>
    <p class="small legal">Tips go straight from your wallet to the host's wallet. SameFrame never holds funds, is not a party to the payment and cannot reverse or refund it. <a href="/disclaimer" target="_blank" rel="noopener">Disclaimer</a></p>
  </div>
</div>

<div class="modal" id="walletModal">
  <div class="sheet">
    <button class="x" data-close="#walletModal">×</button>
    <h3>Connect with WizardConnect</h3>
    <p class="small">Scan this code with a WizardConnect wallet such as <b>Paytaca</b> or <b>Cashonize</b>. Your keys never leave your wallet; you approve every payment there.</p>
    <div class="qr" id="wcQr"></div>
    <input id="wcUri" readonly>
    <div class="cta" style="margin-top:8px"><a class="btn ghost" id="wcOpen" href="#">Open wallet on this device</a><button class="btn ghost" id="wcCopy">Copy link</button></div>
  </div>
</div>

<div id="toast"></div>`;
  const aiConfig = JSON.stringify(ai || {}).replace(/</g, "\\u003c");
  return shell(`SameFrame · Room ${code}`, body, {
    bodyAttrs: `data-room="${esc(code)}"`,
    scripts: `<script id="sf-config" type="application/json">${aiConfig}</script>\n<script type="module" src="/app.js"></script>`,
  });
}

export function deckPage(origin) {
  const host = esc(origin.replace(/^https?:\/\//, ""));
  const slides = [
    `<div class="tag">#BuildHybridAI 2026</div><h1>SameFrame</h1><p>Watch together. Understand everyone.</p><p>${host} · ${esc(CONFIG.githubUrl.replace(/^https:\/\//, ""))}</p>`,
    `<h2>The problem</h2><p>Watch parties are for people who are far apart, and people who are far apart often do not share a language. The chat becomes copy-paste into a translator, spoilers slip through, and whoever joins late asks “what did I miss?”.</p>`,
    `<h2>What SameFrame does</h2><ul><li>Frame-accurate sync for YouTube, Vimeo, VK Video, Twitch, files and HLS</li><li>🌐 Live chat translation into each viewer's own language</li><li>🙈 Spoiler shield, judged against the scene you are on</li><li>🕐 “What did I miss?” summaries for latecomers</li></ul>`,
    `<h2>Hybrid by design</h2><ul><li>Firebase AI Logic, <b>PREFER_ON_DEVICE</b>: Gemini Nano in Chrome runs translation, spoiler checks and short summaries. Private, free, offline.</li><li>Automatic cloud fallback to Gemini for phones, other browsers and languages Nano cannot write yet</li><li>Deliberate routing: long chats go <b>PREFER_IN_CLOUD</b> for the large context window</li><li>Every result is labelled 🔒 on-device or ☁️ cloud from <code>inferenceSource</code></li></ul>`,
    `<h2>Why on-device matters here</h2><p>Chat is personal. With Nano, your friends' messages are classified and translated on your own machine: nothing is uploaded for AI, there is no per-message cost, and it keeps working when the connection drops mid-movie.</p>`,
    `<h1>Try it</h1><p>Open a room, send the link to a friend who speaks another language, and chat.</p><p><a href="/">${host}</a></p>`,
  ];
  const body = `<div class="deck">${slides
    .map((s, i) => `<section class="slide"><span class="num">${i + 1}/${slides.length}</span>${s}</section>`)
    .join("")}</div>`;
  return shell("SameFrame · How it works", body);
}

export function disclaimerPage(origin) {
  const site = esc(origin.replace(/^https?:\/\//, ""));
  const body = `
<div class="wrap legalPage">
  <div class="nav"><a class="logo" href="/"><i>▶</i> SameFrame</a><a class="btn ghost" href="/">Back to SameFrame</a></div>
  <h1>Disclaimer</h1>
  <p class="small">Last updated: 28 November 2026 · Applies to ${site} and all of its rooms.</p>

  <div class="card"><h2>In short</h2>
  <ul>
    <li><b>Videos:</b> SameFrame does not host, choose or check any video. Whatever is watched in a room, and whatever is said about it, is the sole responsibility of the people in that room. SameFrame has nothing to do with it.</li>
    <li><b>Money:</b> tips go directly from one person's wallet to another's. SameFrame never touches the money, is not a party to any transfer and cannot reverse, refund or recover a payment.</li>
    <li>If you do not agree with this disclaimer, please do not use the site.</li>
  </ul></div>

  <h2>1. What SameFrame is</h2>
  <p>SameFrame is a free, open-source, experimental web app built for the #BuildHybridAI 2026 hackathon. It keeps video playback in sync between people in the same room, provides a chat with AI translation, spoiler hiding and summaries, and lets people send each other Bitcoin Cash tips. It is provided "as is" and "as available", without warranties of any kind, express or implied.</p>

  <h2>2. Videos and conversations</h2>
  <p>SameFrame does not host, upload, store, select, review, moderate or recommend any video. Videos are played either from third-party platforms (such as YouTube, Vimeo, VK Video and Twitch) through their official players, or from links that users paste themselves. Only the host of a room decides what is played in it.</p>
  <p>Users are solely and fully responsible for the videos they choose, play, share or watch, and for everything they write or say in a room. Watching, sharing or discussing illegal content, content that infringes copyright or other rights, or content related to any crime or criminal activity is strictly forbidden.</p>
  <p>SameFrame, its developer and its contributors have no connection with, no control over, no knowledge of and no involvement in any video watched or any conversation held in a room, and accept no responsibility or liability for any such content, conversation or activity, or for its consequences. Any criminal or unlawful act committed through the site is the sole responsibility of the person who commits it.</p>
  <p>If you come across illegal content, leave the room and report it to the platform that hosts the video and to the competent authorities.</p>

  <h2>3. Payments and money transfers</h2>
  <p>Tips are sent on the Bitcoin Cash network directly from the sender's wallet to the receiver's wallet. SameFrame never receives, holds, controls, converts or forwards any funds. It is not a party to any transfer and is not a payment service, money transmitter, exchange, bank, broker or custodian.</p>
  <p>Blockchain payments are final: they cannot be cancelled, reversed or refunded. Users are solely responsible for checking addresses and amounts, for keeping their wallets, keys and devices safe, for the legality of the payments they send or receive, and for any tax or legal obligations that come with them.</p>
  <p>SameFrame, its developer and its contributors accept no responsibility or liability for any payment, mistake, loss, theft, fraud, scam or dispute between users, or for the value of any cryptocurrency. A tip is a voluntary gift between users; it does not buy any product, service, content, access or right.</p>
  <p><b>Never share your seed phrase or private keys with anyone. SameFrame will never ask for them.</b></p>

  <h2>4. AI features</h2>
  <p>Chat translation, the spoiler shield and "What did I miss?" summaries are produced by AI models (Gemini Nano on your device when available, otherwise Gemini in the cloud through Firebase AI Logic). AI output can be wrong, incomplete or misleading: a translation may change the meaning of a message, a spoiler may slip through, and a summary may miss or invent details. Do not rely on it for anything important. When a result is labelled ☁️ cloud, the message text was sent to Google's Gemini API to produce it; when it is labelled 🔒 on-device, it stayed on your device.</p>

  <h2>5. Chat, privacy and data</h2>
  <p>Names and chat messages are visible to everyone in the same room. Rooms, including their chat history, are deleted automatically 24 hours after the last person leaves. There are no accounts and no tracking cookies. Do not share personal or sensitive information in a room.</p>

  <h2>6. No advice, no affiliation</h2>
  <p>Nothing on this site is financial, investment, legal or tax advice. SameFrame is an independent project and is not affiliated with, endorsed by or sponsored by Google, Firebase, YouTube, Vimeo, VK, Twitch or any Bitcoin Cash organisation. All trademarks belong to their owners.</p>

  <h2>7. Limitation of liability</h2>
  <p>To the fullest extent permitted by law, SameFrame, its developer and its contributors are not liable for any direct, indirect, incidental or consequential damage, loss or claim arising from the use of, or the inability to use, the site, including anything related to videos, conversations, AI output or payments between users. You use the site at your own risk. By using the site you confirm that you have read and accept this disclaimer.</p>

  <h2>8. Contact</h2>
  <p>Questions or reports: <a href="${esc(CONFIG.githubUrl)}/issues" target="_blank" rel="noopener">${esc(CONFIG.githubUrl.replace(/^https:\/\//, ""))}/issues</a></p>
</div>`;
  return shell("Disclaimer · SameFrame", body);
}

export function notFoundPage(origin) {
  return shell(
    "Not found · SameFrame",
    `<div class="wrap" style="padding:60px 20px;text-align:center"><h2>Page not found</h2><p><a class="btn" href="/">Back to SameFrame</a></p></div>`
  );
}
