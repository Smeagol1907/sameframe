// YouTube support: wraps the YouTube IFrame Player in an object that looks
// enough like an HTML5 <video> for VideoSync to drive it.

const YT_STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

export function parseYouTube(url) {
  let u;
  try {
    u = new URL(String(url).trim());
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\.|^m\.|^music\./, "");
  let id = null;
  if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else {
      const m = u.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/);
      if (m) id = m[1];
    }
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

export function youTubeUrl(id) {
  return "https://www.youtube.com/watch?v=" + id;
}

let apiPromise = null;
export function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      try {
        prev && prev();
      } catch {}
      resolve(window.YT);
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.async = true;
    s.onerror = () => {
      apiPromise = null;
      reject(new Error("Could not load YouTube"));
    };
    document.head.appendChild(s);
  });
  return apiPromise;
}

const ERRORS = {
  2: "That YouTube link looks broken.",
  5: "This YouTube video can't be played in an embedded player.",
  100: "This YouTube video was removed or is private.",
  101: "The owner of this YouTube video doesn't allow playing it on other sites.",
  150: "The owner of this YouTube video doesn't allow playing it on other sites.",
};

export class YouTubeMedia extends EventTarget {
  constructor(container, id, YT) {
    super();
    this.id = id;
    this.src = "youtube:" + id;
    this.kind = "youtube";
    this.canNudge = false; // YouTube only supports a few fixed speeds
    this.trustsEvents = true; // clicks inside the cross-origin iframe are invisible to us
    this.ready = false;
    this.state = YT_STATE.UNSTARTED;
    this.wantPlay = false;
    this.userCaused = undefined;
    this.seekingUntil = 0;
    this.error = null;
    this.title = "";
    const el = document.createElement("div");
    container.appendChild(el);
    this.player = new YT.Player(el, {
      videoId: id,
      width: "100%",
      height: "100%",
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: location.origin },
      events: {
        onReady: () => {
          this.ready = true;
          try {
            this.title = this.player.getVideoData?.().title || "";
          } catch {}
          this.lastT = this.safeTime();
          this.lastPoll = Date.now();
          this.fire("loadedmetadata");
        },
        onStateChange: (e) => this.onState(e.data),
        onPlaybackRateChange: () => {
          this.userCaused = Date.now() > (this.rateSetAt || 0) + 1500;
          this.fire("ratechange");
        },
        onError: (e) => {
          this.error = { code: e.data, message: ERRORS[e.data] || "YouTube could not play this video." };
          this.fire("error");
        },
      },
    });
    // YouTube has no "seeked" event: notice jumps in the timeline ourselves.
    this.poll = setInterval(() => this.checkJump(), 250);
  }

  fire(type) {
    this.dispatchEvent(new Event(type));
  }

  safeTime() {
    try {
      return this.player.getCurrentTime() || 0;
    } catch {
      return 0;
    }
  }

  // userCaused tells the sync engine whether a change came from the viewer
  // (inside the YouTube iframe) or from our own play()/pause()/seek calls.
  onState(s) {
    const prev = this.state;
    this.state = s;
    if (s === YT_STATE.PLAYING) {
      // Starting playback usually goes CUED/PAUSED -> BUFFERING -> PLAYING,
      // so "play" is announced on the first PLAYING after a stop.
      const asked = this.wantPlay;
      this.wantPlay = true;
      if (!this.isPlaying) {
        this.isPlaying = true;
        this.userCaused = !asked;
        this.fire("play");
      }
      this.fire("playing");
    } else if (s === YT_STATE.PAUSED || s === YT_STATE.ENDED) {
      const wasPlaying = this.wantPlay;
      const was = this.isPlaying;
      this.wantPlay = false;
      this.isPlaying = false;
      if (wasPlaying || was) {
        this.userCaused = wasPlaying;
        this.fire("pause");
      }
    } else if (s === YT_STATE.BUFFERING) {
      this.fire("waiting");
    }
  }

  checkJump() {
    if (!this.ready) return;
    const now = Date.now();
    const t = this.safeTime();
    const dt = (now - this.lastPoll) / 1000;
    const expected = this.lastT + (this.state === YT_STATE.PLAYING ? dt * this.playbackRate : 0);
    if (Math.abs(t - expected) > 1.2) {
      this.userCaused = true;
      this.fire("seeked");
    }
    this.lastT = t;
    this.lastPoll = now;
  }

  get readyState() {
    if (!this.ready) return 0;
    return this.state === YT_STATE.BUFFERING ? 2 : 4;
  }

  get seeking() {
    return Date.now() < this.seekingUntil;
  }

  get paused() {
    if (this.state === YT_STATE.PLAYING) return false;
    if (this.state === YT_STATE.BUFFERING) return !this.wantPlay;
    return true;
  }

  get currentTime() {
    return this.safeTime();
  }

  set currentTime(t) {
    if (!this.ready) return;
    this.seekingUntil = Date.now() + 500;
    this.player.seekTo(Math.max(0, t), true);
    this.lastT = t;
    this.lastPoll = Date.now();
    setTimeout(() => {
      this.userCaused = false;
      this.fire("seeked");
    }, 300);
  }

  get duration() {
    try {
      return this.player.getDuration() || NaN;
    } catch {
      return NaN;
    }
  }

  get playbackRate() {
    try {
      return this.player.getPlaybackRate() || 1;
    } catch {
      return 1;
    }
  }

  set playbackRate(r) {
    this.rateSetAt = Date.now();
    try {
      this.player.setPlaybackRate(r);
    } catch {}
  }

  play() {
    this.wantPlay = true;
    try {
      this.player.playVideo();
    } catch {}
    return Promise.resolve();
  }

  pause() {
    this.wantPlay = false;
    try {
      this.player.pauseVideo();
    } catch {}
  }

  destroy() {
    clearInterval(this.poll);
    try {
      this.player.destroy();
    } catch {}
  }
}
