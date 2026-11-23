// Embedded players from video platforms (Vimeo, VK Video, Twitch), each
// wrapped so the sync engine can drive it like an HTML5 <video>.
// YouTube lives in youtube.js and follows the same shape.

import { parseYouTube, youTubeUrl, loadYouTubeApi, YouTubeMedia } from "./youtube.js";

// ---------- link parsing ----------

export function parseEmbed(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    return null;
  }
  const yt = parseYouTube(u.href);
  if (yt) return { kind: "youtube", id: yt };

  const host = u.hostname.replace(/^(www|m)\./, "");
  const parts = u.pathname.split("/").filter(Boolean);

  // Vimeo: vimeo.com/123, vimeo.com/123/abcdef (unlisted), player.vimeo.com/video/123?h=abcdef,
  // vimeo.com/channels/staffpicks/123
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const i = parts.findIndex((p) => /^\d{5,12}$/.test(p));
    if (i >= 0) {
      const hash = u.searchParams.get("h") || (parts[i + 1] && /^[0-9a-f]{6,20}$/i.test(parts[i + 1]) ? parts[i + 1] : "");
      return { kind: "vimeo", id: parts[i], hash };
    }
  }

  // VK Video: vk.com/video-22822305_456241864, vkvideo.ru/video-1_2, vk.com/video?z=video-1_2,
  // vk.com/video_ext.php?oid=-1&id=2&hash=abc, also vk.ru
  if (/^(vk\.com|vk\.ru|vkvideo\.ru)$/.test(host)) {
    if (u.pathname === "/video_ext.php") {
      const oid = u.searchParams.get("oid");
      const id = u.searchParams.get("id");
      if (/^-?\d+$/.test(oid || "") && /^\d+$/.test(id || "")) return { kind: "vk", oid, id, hash: u.searchParams.get("hash") || "" };
    }
    const m = (u.pathname + " " + (u.searchParams.get("z") || "")).match(/video(-?\d+)_(\d+)/);
    if (m) return { kind: "vk", oid: m[1], id: m[2], hash: u.searchParams.get("hash") || "" };
  }

  // Twitch: twitch.tv/videos/123 (past broadcast), twitch.tv/channel (live)
  if (host === "twitch.tv") {
    if (parts[0] === "videos" && /^\d+$/.test(parts[1] || "")) return { kind: "twitch", video: parts[1] };
    const reserved = ["directory", "settings", "p", "downloads", "jobs", "search", "videos", "subscriptions", "inventory", "wallet", "drops"];
    if (parts.length === 1 && /^[A-Za-z0-9_]{3,25}$/.test(parts[0]) && !reserved.includes(parts[0].toLowerCase())) {
      return { kind: "twitch", channel: parts[0].toLowerCase() };
    }
  }
  return null;
}

// Canonical link stored in the room, plus a placeholder title.
export function describeEmbed(ref) {
  switch (ref.kind) {
    case "youtube":
      return { url: youTubeUrl(ref.id), title: "YouTube video" };
    case "vimeo":
      return { url: `https://vimeo.com/${ref.id}${ref.hash ? "/" + ref.hash : ""}`, title: "Vimeo video" };
    case "vk":
      return { url: `https://vk.com/video${ref.oid}_${ref.id}${ref.hash ? "?hash=" + ref.hash : ""}`, title: "VK video" };
    case "twitch":
      return ref.video
        ? { url: `https://www.twitch.tv/videos/${ref.video}`, title: "Twitch video" }
        : { url: `https://www.twitch.tv/${ref.channel}`, title: `${ref.channel} (Twitch live)` };
  }
  return null;
}

export function embedKey(ref) {
  return ref ? JSON.stringify(ref) : "";
}

// ---------- script loading ----------

const scripts = new Map();
function loadScript(src, ready) {
  if (ready()) return Promise.resolve();
  if (scripts.has(src)) return scripts.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => (ready() ? resolve() : reject(new Error("Player script did not load")));
    s.onerror = () => {
      scripts.delete(src);
      reject(new Error("Could not load " + new URL(src).hostname));
    };
    document.head.appendChild(s);
  });
  scripts.set(src, p);
  return p;
}

// ---------- shared adapter ----------

class EmbedMedia extends EventTarget {
  constructor(kind) {
    super();
    this.kind = kind;
    this.canNudge = false; // corrected by seeking only
    this.trustsEvents = true; // clicks inside cross-origin players are invisible to us
    this.ready = false;
    this.title = "";
    this.error = null;
    this.rate = 1;
    this.dur = NaN;
    this._t = 0;
    this._tAt = Date.now();
    this._playing = false;
    this._buffering = false;
    this.wantPlay = false;
    this.userCaused = undefined;
    this.seekingUntil = 0;
    this.lastT = 0;
    this.lastPoll = Date.now();
    this.poll = setInterval(() => this._poll(), 250);
  }

  fire(type) {
    this.dispatchEvent(new Event(type));
  }

  _setTime(t) {
    if (typeof t !== "number" || !Number.isFinite(t)) return;
    const predicted = this.currentTime;
    this._t = t;
    this._tAt = Date.now();
    // A jump we did not ask for: the viewer scrubbed inside the player.
    if (this.ready && !this.noPositionSync && Date.now() > this.seekingUntil && Math.abs(t - predicted) > 1.2) {
      this.lastT = t;
      this.lastPoll = Date.now();
      this.userCaused = true;
      this.fire("seeked");
    }
  }

  get currentTime() {
    return this._playing ? this._t + ((Date.now() - this._tAt) / 1000) * this.rate : this._t;
  }

  set currentTime(t) {
    if (!this.ready || this.noPositionSync) return;
    t = Math.max(0, t);
    this.seekingUntil = Date.now() + 600;
    this._setTime(t);
    this.lastT = t;
    this.lastPoll = Date.now();
    this.doSeek(t);
    setTimeout(() => {
      this.userCaused = false;
      this.fire("seeked");
    }, 300);
  }

  get paused() {
    if (this._playing) return false;
    return !(this._buffering && this.wantPlay);
  }

  get readyState() {
    if (!this.ready) return 0;
    return this._buffering ? 2 : 4;
  }

  get seeking() {
    return Date.now() < this.seekingUntil;
  }

  get duration() {
    return this.dur;
  }

  get playbackRate() {
    return this.rate;
  }

  set playbackRate(r) {
    this.rateSetAt = Date.now();
    this.doRate(r);
  }

  play() {
    this.wantPlay = true;
    this.doPlay();
    return Promise.resolve();
  }

  pause() {
    this.wantPlay = false;
    this.doPause();
  }

  // Called by the drivers when the platform reports something.
  _onReady() {
    if (this.ready) return;
    this.ready = true;
    clearTimeout(this.readyTimer);
    this.lastT = this.currentTime;
    this.lastPoll = Date.now();
    this.fire("loadedmetadata");
  }

  _onPlaying() {
    const asked = this.wantPlay;
    const was = this._playing;
    this._playing = true;
    this._buffering = false;
    this.wantPlay = true;
    if (!was) {
      this.userCaused = !asked;
      this.fire("play");
    }
    this.fire("playing");
  }

  _onPaused() {
    const wanted = this.wantPlay;
    const was = this._playing;
    this._playing = false;
    this._buffering = false;
    this.wantPlay = false;
    if (was || wanted) {
      this.userCaused = wanted;
      this.fire("pause");
    }
  }

  _onBuffering() {
    this._buffering = true;
    this.fire("waiting");
  }

  _onError(message) {
    this.error = { message };
    this.fire("error");
  }

  _failIfNotReady(ms, message) {
    this.readyTimer = setTimeout(() => !this.ready && this._onError(message), ms);
  }

  // The platforms have no "seeked" for user scrubbing: notice timeline jumps.
  _poll() {
    if (!this.ready) return;
    try {
      this.refresh?.();
    } catch {}
    const now = Date.now();
    const t = this.currentTime;
    const expected = this.lastT + (this._playing ? ((now - this.lastPoll) / 1000) * this.rate : 0);
    if (Math.abs(t - expected) > 1.2 && now > this.seekingUntil && !this.noPositionSync) {
      this.userCaused = true;
      this.fire("seeked");
    }
    this.lastT = t;
    this.lastPoll = now;
  }

  doRate() {}

  destroy() {
    clearInterval(this.poll);
    clearTimeout(this.readyTimer);
    try {
      this.doDestroy?.();
    } catch {}
  }
}

// ---------- Vimeo (player.js) ----------

class VimeoMedia extends EmbedMedia {
  constructor(container, ref) {
    super("vimeo");
    const el = document.createElement("div");
    el.className = "embed-fill";
    container.appendChild(el);
    const opts = { width: 640, dnt: true, playsinline: true };
    if (ref.hash) opts.url = `https://vimeo.com/${ref.id}/${ref.hash}`;
    else opts.id = Number(ref.id);
    const p = (this.player = new window.Vimeo.Player(el, opts));
    p.ready()
      .then(async () => {
        try {
          this.dur = await p.getDuration();
          this.title = await p.getVideoTitle();
          this._setTime(await p.getCurrentTime());
        } catch {}
        this._onReady();
      })
      .catch(() => this._onError("This Vimeo video can't be played on other sites (private or embedding disabled)."));
    p.on("play", () => this._onPlaying());
    p.on("playing", () => this._onPlaying());
    p.on("pause", (e) => {
      this._setTime(e?.seconds);
      this._onPaused();
    });
    p.on("ended", () => this._onPaused());
    p.on("timeupdate", (e) => {
      this._setTime(e?.seconds);
      if (e?.duration) this.dur = e.duration;
    });
    p.on("seeked", (e) => this._setTime(e?.seconds));
    p.on("bufferstart", () => this._onBuffering());
    p.on("bufferend", () => {
      this._buffering = false;
      if (this._playing) this.fire("playing");
    });
    p.on("playbackratechange", (e) => {
      this.rate = e?.playbackRate || 1;
      this.userCaused = Date.now() > (this.rateSetAt || 0) + 1500;
      this.fire("ratechange");
    });
    p.on("error", (e) => this._onError(e?.message || "Vimeo could not play this video."));
  }
  doPlay() {
    this.player.play().catch(() => {});
  }
  doPause() {
    this.player.pause().catch(() => {});
  }
  doSeek(t) {
    this.player.setCurrentTime(t).catch(() => {});
  }
  doRate(r) {
    this.player.setPlaybackRate(r).catch(() => {});
  }
  doDestroy() {
    this.player.destroy().catch(() => {});
  }
}

// ---------- VK Video (videoplayer.js) ----------

class VkMedia extends EmbedMedia {
  constructor(container, ref) {
    super("vk");
    const f = (this.iframe = document.createElement("iframe"));
    f.className = "embed-fill";
    f.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
    f.allowFullscreen = true;
    f.src =
      `https://vk.ru/video_ext.php?oid=${encodeURIComponent(ref.oid)}&id=${encodeURIComponent(ref.id)}` +
      (ref.hash ? `&hash=${encodeURIComponent(ref.hash)}` : "") +
      "&hd=2&js_api=1";
    container.appendChild(f);
    const p = (this.player = window.VK.VideoPlayer(f));
    const t = (s) => this._setTime(s?.time);
    p.on("inited", (s) => {
      t(s);
      this.dur = s?.duration || p.getDuration?.() || NaN;
      this._onReady();
    });
    p.on("started", (s) => {
      t(s);
      this._onPlaying();
    });
    p.on("resumed", (s) => {
      t(s);
      this._onPlaying();
    });
    p.on("paused", (s) => {
      t(s);
      this._onPaused();
    });
    p.on("ended", (s) => {
      t(s);
      this._onPaused();
    });
    p.on("timeupdate", t);
    p.on("error", () =>
      this._onError("VK could not play this video. Private videos need the embed link with its hash (Share › Export).")
    );
    this._failIfNotReady(
      20000,
      "This VK video did not load. It may be private, region-locked, or need the embed link from Share › Export."
    );
  }
  refresh() {
    const s = this.player.getState?.();
    if (s === "playing") {
      if (!this._playing) this._onPlaying();
    } else if ((s === "paused" || s === "ended") && this._playing) this._onPaused();
  }
  doPlay() {
    this.player.play();
  }
  doPause() {
    this.player.pause();
  }
  doSeek(t) {
    this.player.seek(t);
  }
  doDestroy() {
    this.player.destroy?.();
    this.iframe.remove();
  }
}

// ---------- Twitch (embed v1) ----------

class TwitchMedia extends EmbedMedia {
  constructor(container, ref) {
    super("twitch");
    const T = window.Twitch;
    const el = document.createElement("div");
    el.id = "tw-" + Math.random().toString(36).slice(2);
    el.className = "embed-fill";
    container.appendChild(el);
    // Live channels have no shared timeline: only play/pause are synced.
    this.noPositionSync = !ref.video;
    const opts = { width: "100%", height: "100%", autoplay: false, parent: [location.hostname] };
    if (ref.video) opts.video = "v" + ref.video;
    else opts.channel = ref.channel;
    const p = (this.player = new T.Player(el.id, opts));
    p.addEventListener(T.Player.READY, () => {
      this.dur = p.getDuration?.() || NaN;
      this._setTime(p.getCurrentTime?.() || 0);
      this.title = ref.video ? "Twitch video" : `${ref.channel} (Twitch live)`;
      this._onReady();
    });
    p.addEventListener(T.Player.PLAYING, () => this._onPlaying());
    p.addEventListener(T.Player.PLAY, () => this._onPlaying());
    p.addEventListener(T.Player.PAUSE, () => this._onPaused());
    p.addEventListener(T.Player.ENDED, () => this._onPaused());
    if (T.Player.OFFLINE && !ref.video) {
      p.addEventListener(T.Player.OFFLINE, () => this._onError(`${ref.channel} is not live on Twitch right now.`));
    }
    this._failIfNotReady(20000, "This Twitch video did not load.");
  }
  refresh() {
    this._setTime(this.player.getCurrentTime?.() || 0);
  }
  doPlay() {
    this.player.play();
  }
  doPause() {
    this.player.pause();
  }
  doSeek(t) {
    this.player.seek(t);
  }
  doDestroy() {
    try {
      this.player.pause();
    } catch {}
  }
}

// ---------- factory ----------

export async function createEmbed(ref, container) {
  switch (ref.kind) {
    case "youtube": {
      const YT = await loadYouTubeApi();
      return new YouTubeMedia(container, ref.id, YT);
    }
    case "vimeo":
      await loadScript("https://player.vimeo.com/api/player.js", () => !!window.Vimeo?.Player);
      return new VimeoMedia(container, ref);
    case "vk":
      await loadScript("https://vk.ru/js/api/videoplayer.js", () => !!window.VK?.VideoPlayer);
      return new VkMedia(container, ref);
    case "twitch":
      await loadScript("https://player.twitch.tv/js/embed/v1.js", () => !!window.Twitch?.Player);
      return new TwitchMedia(container, ref);
  }
  throw new Error("Unsupported link");
}

// ---------- HLS streams (.m3u8) on the normal <video> ----------

export function isHls(url) {
  try {
    return /\.m3u8$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export async function attachHls(video, url, onFatal) {
  if (video.canPlayType("application/vnd.apple.mpegurl")) {
    video.src = url; // Safari plays HLS natively
    return null;
  }
  await loadScript("https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js", () => !!window.Hls);
  const Hls = window.Hls;
  if (!Hls.isSupported()) throw new Error("This browser can't play HLS streams.");
  const hls = new Hls({ enableWorker: true });
  hls.on(Hls.Events.ERROR, (_e, data) => {
    if (data?.fatal) onFatal?.(data);
  });
  hls.loadSource(url);
  hls.attachMedia(video);
  return hls;
}
