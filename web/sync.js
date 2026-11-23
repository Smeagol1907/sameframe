// Playback sync for an HTML5 <video>.
// The server keeps one authoritative state { paused, pos, rate, at } stamped
// with server time. Each viewer computes where the video *should* be right now
// and steers toward it: small drift is fixed by nudging playbackRate (no
// visible jump), large drift by a seek.

const DRIFT_NUDGE = 0.2; // s: start nudging
const DRIFT_OK = 0.05; // s: stop nudging
const DRIFT_SEEK = 1.5; // s: jump instead
const PAUSED_TOL = 0.15; // s
const GESTURE_MS = 3000;
const SELF_MS = 600;
const HOLD_AFTER_MS = 1800;
const HOLD_COOLDOWN_MS = 15000;
const HOLD_MAX_GAP = 5;

export class VideoSync {
  constructor(video, { send, now }) {
    this.v = video;
    this.send = send; // (msg) => void
    this.serverNow = now; // () => server time in ms
    this.state = null;
    this.lastGesture = 0;
    this.selfUntil = 0;
    this.nudging = false;
    this.seekLead = 0.15;
    this.holding = false;
    this.lastHold = 0;
    this.waitTimer = null;
    this.enabled = true;
    this.onStatus = () => {};

    this.listeners = [];
    const on = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      this.listeners.push([target, type, fn, opts]);
    };
    const markGesture = () => (this.lastGesture = Date.now());
    for (const ev of ["pointerdown", "keydown", "touchstart"]) on(video, ev, markGesture, { capture: true });
    on(document, "keydown", (e) => {
      if (document.activeElement === video || e.target === document.body) markGesture();
    });

    on(video, "play", () => this.onLocal("play"));
    on(video, "pause", () => this.onLocal("pause"));
    on(video, "seeked", () => this.onLocal("seeked"));
    on(video, "ratechange", () => this.onLocal("ratechange"));
    on(video, "waiting", () => this.onWaiting());
    on(video, "playing", () => this.onPlaying());
    on(video, "loadedmetadata", () => this.state && this.apply(this.state, true));

    // Players that cannot fine-tune speed (YouTube) are corrected by seeking only.
    this.canNudge = video.canNudge !== false;
    this.seekAt = this.canNudge ? DRIFT_SEEK : 0.8;
    this.loop = setInterval(() => this.tick(), 400);
  }

  destroy() {
    clearInterval(this.loop);
    clearTimeout(this.waitTimer);
    for (const [t, type, fn, opts] of this.listeners) t.removeEventListener(type, fn, opts);
    this.listeners = [];
    this.enabled = false;
  }

  expected(st = this.state) {
    if (!st) return 0;
    if (st.paused) return st.pos;
    return st.pos + ((this.serverNow() - st.at) / 1000) * st.rate;
  }

  // Programmatic changes fire the same events as user actions; ignore those.
  self(fn) {
    this.selfUntil = Date.now() + SELF_MS;
    try {
      return fn();
    } catch {}
  }

  isUser() {
    // Inside a cross-origin player (YouTube) we cannot see clicks; the player
    // adapter tells us whether a change was ours or the viewer's.
    if (this.v.trustsEvents && typeof this.v.userCaused === "boolean") return this.v.userCaused;
    if (Date.now() <= this.selfUntil) return false;
    if (this.v.trustsEvents) return true;
    return Date.now() - this.lastGesture < GESTURE_MS;
  }

  onLocal(kind) {
    if (!this.enabled) return;
    if (kind === "ratechange" && this.nudging) return;
    if (!this.isUser()) {
      // Something other than the viewer changed playback (autoplay, a script,
      // the end of the video). Put it back in line with the room.
      if (this.state && Date.now() > this.selfUntil) setTimeout(() => this.apply(this.state, true), 50);
      return;
    }
    this.publish("user");
  }

  publish(kind) {
    const v = this.v;
    const st = {
      t: "state",
      kind,
      paused: v.paused,
      pos: v.currentTime || 0,
      rate: this.nudging ? (this.state?.rate || 1) : v.playbackRate || 1,
      at: this.serverNow(),
    };
    this.send(st);
    // Optimistic local copy so drift control does not fight the viewer.
    this.state = { ...this.state, paused: st.paused, pos: st.pos, rate: st.rate, at: st.at, kind, hold: null };
  }

  init() {
    if (this.state) return;
    this.send({ t: "state", kind: "init", paused: true, pos: 0, rate: 1, at: this.serverNow() });
  }

  setState(st) {
    this.state = st;
    this.driftSince = 0;
    this.apply(st, true);
  }

  apply(st, force) {
    if (!st || !this.enabled) return;
    const v = this.v;
    if (v.readyState < 1) return; // metadata not loaded yet; loadedmetadata re-applies
    const want = this.expected(st);
    const cur = v.currentTime || 0;

    if (v.noPositionSync) {
      // Live streams: everyone is already at "now"; only play/pause matter.
      if (st.paused && !v.paused) this.self(() => v.pause());
      if (!st.paused && v.paused) this.self(() => v.play());
      this.onStatus("ok");
      return;
    }

    if (st.paused) {
      this.setNudge(false, st.rate);
      if (!v.paused) this.self(() => v.pause());
      if (Math.abs(cur - want) > PAUSED_TOL) this.self(() => (v.currentTime = Math.max(0, want)));
    } else {
      if (Math.abs(cur - want) > this.seekAt || (force && Math.abs(cur - want) > 0.5)) {
        this.self(() => (v.currentTime = Math.max(0, want + this.seekLead)));
      }
      if (Math.abs(v.playbackRate - st.rate) > 0.001 && !this.nudging) {
        this.self(() => (v.playbackRate = st.rate));
      }
      if (v.paused) {
        this.self(() => {
          const p = v.play();
          if (p && p.catch) {
            p.catch(() => this.onStatus("blocked"));
          }
        });
      }
    }
    if (st.paused || !v.paused) this.onStatus("ok");
  }

  setNudge(on, base, faster) {
    const v = this.v;
    if (on) {
      const r = base * (faster ? 1.05 : 0.95);
      if (Math.abs(v.playbackRate - r) > 0.001) {
        this.nudging = true;
        v.playbackRate = r;
      }
    } else if (this.nudging) {
      this.self(() => (v.playbackRate = base));
      this.nudging = false;
    }
  }

  tick() {
    const st = this.state;
    const v = this.v;
    if (!st || !this.enabled) return;
    if (st.paused) {
      if (st.hold && st.hold === this.myCid) this.maybeUnhold(this.myCid);
      else this.holding = false;
      return;
    }
    if (v.readyState < 2 || v.seeking) return;
    if (v.paused) {
      // Room is playing but we are not (e.g. autoplay was blocked).
      if (!this.pausedSince) this.pausedSince = Date.now();
      if (Date.now() - this.pausedSince > 2500) this.onStatus("blocked");
      if (!this.holding) this.apply(st, false);
      return;
    }
    if (this.pausedSince) this.onStatus("ok");
    this.pausedSince = 0;
    if (v.noPositionSync) return;
    const diff = this.expected(st) - v.currentTime; // + : we are behind
    const ad = Math.abs(diff);
    if (ad > this.seekAt && this.v.trustsEvents) {
      // Embedded players report the viewer's own seeks a little late; give
      // them a moment before pulling the video back to the room position.
      if (!this.driftSince) this.driftSince = Date.now();
      if (Date.now() - this.driftSince < 900) return;
    }
    if (ad <= this.seekAt) this.driftSince = 0;
    if (ad > this.seekAt) {
      this.driftSince = 0;
      const before = Date.now();
      this.self(() => (v.currentTime = this.expected(st) + this.seekLead));
      v.addEventListener(
        "seeked",
        () => {
          // Learn how long seeks take here, to land on time next time.
          const took = (Date.now() - before) / 1000;
          this.seekLead = Math.min(1, Math.max(0.05, 0.7 * this.seekLead + 0.3 * took));
        },
        { once: true }
      );
      this.setNudge(false, st.rate);
    } else if (this.canNudge && ad > DRIFT_NUDGE) {
      this.setNudge(true, st.rate, diff > 0);
    } else if (ad < DRIFT_OK) {
      this.setNudge(false, st.rate);
    }
    this.lastDiff = diff;
  }

  onWaiting() {
    if (!this.state || this.state.paused) return;
    clearTimeout(this.waitTimer);
    this.waitTimer = setTimeout(() => {
      const st = this.state;
      if (!st || st.paused || this.v.readyState >= 3) return;
      // A tab in the background (or a second tab of the same person) must not
      // stall the whole room, and one slow viewer may pause it at most every 15 s.
      if (typeof document !== "undefined" && document.hidden) return;
      if (Date.now() - this.lastHold < HOLD_COOLDOWN_MS) return;
      // Pause the room where the room is, never where this (late) player is:
      // a player still stuck at 0:00 used to rewind everyone to the start.
      const want = this.expected(st);
      if (Math.abs((this.v.currentTime || 0) - want) > HOLD_MAX_GAP) return;
      this.lastHold = Date.now();
      this.holding = true;
      this.send({ t: "state", kind: "hold", paused: true, pos: Math.max(0, want), rate: st.rate, at: this.serverNow() });
    }, HOLD_AFTER_MS);
  }

  onPlaying() {
    clearTimeout(this.waitTimer);
  }

  // Called when our own hold is in effect and the buffer has recovered.
  maybeUnhold(myCid) {
    const st = this.state;
    if (!st || st.hold !== myCid) {
      this.holding = false;
      return;
    }
    if (this.v.readyState >= 3) {
      this.holding = false;
      this.send({ t: "state", kind: "unhold", paused: false, pos: st.pos, rate: st.rate, at: this.serverNow() });
    }
  }
}
