// Stand-in for the YouTube IFrame API in offline tests: a YT.Player backed by
// a local <video>, firing the same state changes the real player does.
(() => {
  const S = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
  class Player {
    constructor(el, opts) {
      const v = document.createElement("video");
      v.src = window.__FAKE_YT_SRC;
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.style.width = "100%";
      v.style.height = "100%";
      el.replaceWith(v);
      this.v = v;
      this.state = S.UNSTARTED;
      this.videoId = opts.videoId;
      const ev = opts.events || {};
      const set = (s) => {
        this.state = s;
        ev.onStateChange && ev.onStateChange({ data: s, target: this });
      };
      if (opts.videoId === "BLOCKEDxxxx") {
        setTimeout(() => ev.onError && ev.onError({ data: 150 }), 100);
        return;
      }
      v.addEventListener("loadedmetadata", () => { set(S.CUED); ev.onReady && ev.onReady({ target: this }); }, { once: true });
      v.addEventListener("play", () => set(S.BUFFERING)); // the real player buffers first
      v.addEventListener("playing", () => set(S.PLAYING));
      v.addEventListener("pause", () => { if (!v.ended) set(S.PAUSED); });
      v.addEventListener("waiting", () => set(S.BUFFERING));
      v.addEventListener("ended", () => set(S.ENDED));
      v.addEventListener("ratechange", () => ev.onPlaybackRateChange && ev.onPlaybackRateChange({ data: v.playbackRate }));
    }
    getCurrentTime() { return this.v.currentTime; }
    seekTo(t) { this.v.currentTime = t; }
    playVideo() { this.v.play().catch(() => {}); }
    pauseVideo() { this.v.pause(); }
    getPlayerState() { return this.state; }
    getDuration() { return this.v.duration; }
    getPlaybackRate() { return this.v.playbackRate; }
    setPlaybackRate(r) {
      const allowed = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      this.v.playbackRate = allowed.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a));
    }
    getVideoData() { return { title: "Fake YouTube " + this.videoId }; }
    destroy() { this.v.pause(); this.v.remove(); }
  }
  window.YT = { Player, PlayerState: S };
})();
