// Offline stand-ins for the Vimeo, VK Video and Twitch player APIs, each
// backed by a local <video> and firing the same events the real ones do.
(() => {
  const mk = () => {
    const v = document.createElement("video");
    v.src = window.__FAKE_YT_SRC;
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.className = "fake-embed";
    return v;
  };
  class Emitter {
    constructor() { this.h = {}; }
    on(n, f) { (this.h[n] = this.h[n] || []).push(f); }
    off(n, f) { this.h[n] = (this.h[n] || []).filter((x) => x !== f); }
    emit(n, d) { (this.h[n] || []).forEach((f) => f(d)); }
  }

  class VimeoPlayer extends Emitter {
    constructor(el, opts) {
      super();
      const v = (this.v = mk());
      el.appendChild(v);
      this.id = opts.id || opts.url;
      this.readyP = new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true }));
      v.addEventListener("playing", () => this.emit("play", { seconds: v.currentTime }));
      v.addEventListener("pause", () => this.emit("pause", { seconds: v.currentTime }));
      v.addEventListener("ended", () => this.emit("ended", {}));
      v.addEventListener("timeupdate", () => this.emit("timeupdate", { seconds: v.currentTime, duration: v.duration }));
      v.addEventListener("seeked", () => this.emit("seeked", { seconds: v.currentTime }));
      v.addEventListener("waiting", () => this.emit("bufferstart", {}));
    }
    ready() { return this.readyP; }
    getDuration() { return Promise.resolve(this.v.duration); }
    getVideoTitle() { return Promise.resolve("Fake Vimeo " + this.id); }
    getCurrentTime() { return Promise.resolve(this.v.currentTime); }
    play() { return this.v.play(); }
    pause() { this.v.pause(); return Promise.resolve(); }
    setCurrentTime(t) { this.v.currentTime = t; return Promise.resolve(t); }
    setPlaybackRate(r) { this.v.playbackRate = r; return Promise.resolve(r); }
    destroy() { this.v.remove(); return Promise.resolve(); }
  }
  window.Vimeo = { Player: VimeoPlayer };

  window.VK = {
    VideoPlayer(iframe) {
      iframe.src = "about:blank";
      iframe.style.display = "none";
      const v = mk();
      iframe.after(v);
      const em = new Emitter();
      let started = false;
      const st = () => ({ time: v.currentTime, duration: v.duration, state: v.ended ? "ended" : v.paused ? "paused" : "playing" });
      v.addEventListener("loadedmetadata", () => em.emit("inited", st()), { once: true });
      v.addEventListener("playing", () => { em.emit(started ? "resumed" : "started", st()); started = true; });
      v.addEventListener("pause", () => { if (!v.ended) em.emit("paused", st()); });
      v.addEventListener("ended", () => em.emit("ended", st()));
      v.addEventListener("timeupdate", () => em.emit("timeupdate", st()));
      return {
        play: () => v.play().catch(() => {}),
        pause: () => v.pause(),
        seek: (t) => (v.currentTime = t),
        getCurrentTime: () => v.currentTime,
        getDuration: () => v.duration,
        getState: () => st().state,
        on: (n, f) => em.on(n, f),
        off: (n, f) => em.off(n, f),
        destroy: () => v.remove(),
      };
    },
  };

  class TwitchPlayer {
    constructor(id, opts) {
      const el = document.getElementById(id);
      const v = (this.v = mk());
      el.appendChild(v);
      this.h = {};
      const fire = (n) => (this.h[n] || []).forEach((f) => f());
      v.addEventListener("loadedmetadata", () => fire("ready"), { once: true });
      v.addEventListener("playing", () => fire("playing"));
      v.addEventListener("pause", () => { if (!v.ended) fire("pause"); });
      v.addEventListener("ended", () => fire("ended"));
    }
    addEventListener(n, f) { (this.h[n] = this.h[n] || []).push(f); }
    play() { this.v.play().catch(() => {}); }
    pause() { this.v.pause(); }
    seek(t) { this.v.currentTime = t; }
    getCurrentTime() { return this.v.currentTime; }
    getDuration() { return this.v.duration; }
  }
  Object.assign(TwitchPlayer, { READY: "ready", PLAY: "play", PLAYING: "playing", PAUSE: "pause", ENDED: "ended", OFFLINE: "offline" });
  window.Twitch = { Player: TwitchPlayer };
})();
