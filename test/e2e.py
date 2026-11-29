"""End-to-end test: two/three browsers, local worker, fake Electrum, local Nostr
relay and two simulated WizardConnect wallets."""
import json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = "/tmp/kinotest"
BASE = "http://127.0.0.1:8787"
ROOM = "E2E" + str(int(time.time()) % 100000)
Q = "?electrum=ws://127.0.0.1:50111&relay=ws://127.0.0.1:7777"
VIDEO = "http://127.0.0.1:8099/test.mp4"
procs = []
fails = []
passes = 0


def start(cmd, cwd=ROOT, wait_url=None, name=""):
    log = open(f"{TMP}/{name}.log", "w")
    p = subprocess.Popen(cmd, cwd=cwd, stdout=log, stderr=subprocess.STDOUT, start_new_session=True, env={**os.environ, "WRANGLER_SEND_METRICS": "false"})
    procs.append(p)
    if wait_url:
        for _ in range(120):
            try:
                urllib.request.urlopen(wait_url, timeout=1)
                return p
            except Exception:
                time.sleep(0.5)
        raise RuntimeError("not up: " + name)
    time.sleep(1.2)
    return p


def post(url, obj):
    req = urllib.request.Request(url, data=json.dumps(obj).encode(), method="POST")
    return json.loads(urllib.request.urlopen(req, timeout=10).read())


def get(url):
    return json.loads(urllib.request.urlopen(url, timeout=10).read())


def check(name, cond, detail=""):
    global passes
    if cond:
        passes += 1
        print("  ok  ", name)
    else:
        fails.append(name)
        print("  FAIL", name, detail)


def wait_for(fn, timeout=12, step=0.2):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            last = fn()
            if last:
                return last
        except Exception as e:
            last = e
        time.sleep(step)
    return last if last else False


def vstate(page):
    return page.evaluate("() => { const v = document.querySelector('#video'); return { t: v.currentTime, paused: v.paused, rs: v.readyState, rate: v.playbackRate, src: v.currentSrc } }")


def join(page, name):
    page.goto(f"{BASE}/r/{ROOM}{Q}")
    page.fill("#nameInput", name)
    page.click("#joinForm button")
    page.wait_for_function("() => document.querySelector('#conn').dataset.s === 'on'", timeout=10000)


try:
    os.makedirs(TMP, exist_ok=True)
    subprocess.run(["node", "scripts/build.mjs"], cwd=ROOT, check=True)
    start(["node", f"{TMP}/static.mjs", f"{TMP}/test.mp4", "8099"], name="static")
    start(["node", "test/fake-electrum.mjs", "50111"], wait_url="http://127.0.0.1:50111/log", name="electrum")
    start(["node", "test/nostr-relay.mjs", "7777"], name="relay")
    start(["node", "test/wallet-sim.mjs", "7788", "ws://127.0.0.1:50111", "guest"], wait_url="http://127.0.0.1:7788/info", name="wallet-guest")
    start(["node", "test/wallet-sim.mjs", "7789", "ws://127.0.0.1:50111", "host"], wait_url="http://127.0.0.1:7789/info", name="wallet-host")
    start(["npx", "wrangler", "dev", "--port", "8787", "--ip", "127.0.0.1", "--persist-to", f"{TMP}/state"], wait_url=BASE + "/health", name="wrangler")

    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--autoplay-policy=no-user-gesture-required", "--mute-audio"])
        ctxA = browser.new_context(viewport={"width": 1280, "height": 760})
        ctxB = browser.new_context(viewport={"width": 1280, "height": 760})
        FAKE_YT = f"window.__FAKE_YT_SRC = '{VIDEO}';\n" + open(os.path.join(ROOT, "test/fake-yt.js")).read() + "\n" + open(os.path.join(ROOT, "test/fake-embeds.js")).read()
        ctxA.add_init_script(script=FAKE_YT)
        ctxB.add_init_script(script=FAKE_YT)
        A = ctxA.new_page()
        B = ctxB.new_page()
        errs = []
        for p, n in ((A, "A"), (B, "B")):
            p.on("pageerror", lambda e, n=n: errs.append(f"{n}: {e}"))

        print("landing")
        A.goto(BASE + "/")
        check("landing has top banner", A.locator(".blaze").count() == 1)
        check("landing has source code link", 'href="/source"' in A.inner_html(".blaze"))
        A.goto(BASE + "/deck")
        check("deck has 6 slides", A.locator(".slide").count() == 6)
        A.goto(BASE + "/disclaimer")
        t = A.inner_text("body")
        check("disclaimer page covers videos and payments", "nothing to do with it" in t and "not a party to any transfer" in t)
        A.goto(BASE + "/")
        check("landing links the disclaimer", A.locator(".foot a[href='/disclaimer']").count() == 1)

        print("join + video")
        join(A, "Host")
        check("A is owner", A.evaluate("() => document.body.classList.contains('is-owner')"))
        # The default sample is unreachable offline; the picker opens by itself on error.
        A.wait_for_function("() => document.querySelector('#picker').classList.contains('open')", timeout=15000)
        A.fill("#urlInput", VIDEO)
        A.click("#urlForm button")
        A.wait_for_function("() => document.querySelector('#video').readyState >= 1", timeout=15000)
        join(B, "Guest")
        check("B not owner", not B.evaluate("() => document.body.classList.contains('is-owner')"))
        B.wait_for_function("() => document.querySelector('#video').readyState >= 1", timeout=15000)
        check("B loaded same video", vstate(B)["src"] == VIDEO)
        check("members shown", wait_for(lambda: A.inner_text("#count") == "2"))

        print("sync")
        GESTURE = "() => { window.__bchkino.sync.lastGesture = Date.now() }"
        A.evaluate(GESTURE)
        A.evaluate("() => document.querySelector('#video').play()")
        ok = wait_for(lambda: not vstate(B)["paused"], 6)
        check("B starts playing when A plays", ok)
        time.sleep(3)
        a, b = vstate(A), vstate(B)
        check("playing drift < 0.3s", abs(a["t"] - b["t"]) < 0.3, f"{a['t']:.2f} vs {b['t']:.2f}")

        A.evaluate(GESTURE)
        A.evaluate("() => { document.querySelector('#video').currentTime = 60 }")
        ok = wait_for(lambda: abs(vstate(B)["t"] - vstate(A)["t"]) < 0.4 and vstate(B)["t"] > 59, 8)
        check("seek follows (B near 60s)", ok, str(vstate(B)))
        time.sleep(2)
        a, b = vstate(A), vstate(B)
        check("drift after seek < 0.3s", abs(a["t"] - b["t"]) < 0.3, f"{a['t']:.2f} vs {b['t']:.2f}")

        B.evaluate(GESTURE)
        B.evaluate("() => document.querySelector('#video').pause()")
        ok = wait_for(lambda: vstate(A)["paused"], 5)
        check("A pauses when B pauses", ok)
        time.sleep(0.8)
        a, b = vstate(A), vstate(B)
        check("paused positions match", abs(a["t"] - b["t"]) < 0.2, f"{a['t']:.2f} vs {b['t']:.2f}")

        # A non-user change (script) gets reverted to the room state
        B.evaluate("() => { window.__bchkino.sync.lastGesture = 0; window.__bchkino.sync.selfUntil = 0; document.querySelector('#video').play() }")
        time.sleep(1.5)
        check("non-user play is reverted", vstate(B)["paused"] and vstate(A)["paused"], f"{vstate(B)} {vstate(A)} {B.evaluate('() => JSON.stringify(window.__bchkino.state)')}")

        B.evaluate(GESTURE)
        B.evaluate("() => document.querySelector('#video').play()")
        time.sleep(0.25)
        B.evaluate(GESTURE)
        B.evaluate("() => document.querySelector('#video').pause()")
        time.sleep(1.5)
        check("fast play-then-pause respected", vstate(A)["paused"] and vstate(B)["paused"], f"{vstate(A)} {vstate(B)}")

        print("chat")
        A.fill("#chatInput", "hello from host")
        A.click("#chatForm .btn")
        check("B sees chat", wait_for(lambda: "hello from host" in B.inner_text("#chatList")))
        B.fill("#chatInput", "oops typo")
        B.click("#chatForm .btn")
        wait_for(lambda: "oops typo" in A.inner_text("#chatList"))
        B.locator(".msg.mine .del").last.click()
        B.locator(".msg.mine .del").last.click()
        check("deleted msg gone for A", wait_for(lambda: "oops typo" not in A.inner_text("#chatList")))

        print("chat: emoji panel, jumbo emoji, grouping")
        B.click("#emojiBtn")
        check("emoji panel opens", B.is_visible("#emojiPanel"))
        check("emoji panel has 1500+ emoji", B.locator("#emojiGrid .em").count() > 1500, B.locator("#emojiGrid .em").count())
        B.fill("#emojiSearch", "popcorn")
        B.locator("#emojiGrid .em").first.click()
        check("emoji inserted into the message", "🍿" in B.input_value("#chatInput"), B.input_value("#chatInput"))
        B.keyboard.press("Escape")
        check("emoji panel closes on Escape", not B.is_visible("#emojiPanel"))
        B.click("#chatForm .btn")
        check("emoji-only message shows big", wait_for(lambda: A.locator(".msg.jumbo").count() >= 1))
        A.fill("#chatInput", "first line")
        A.click("#chatForm .btn")
        time.sleep(0.4)
        A.fill("#chatInput", "second line")
        A.click("#chatForm .btn")
        check("messages from the same person are grouped", wait_for(lambda: B.locator(".msg.cont").count() >= 1))
        check("own messages sit on the right", A.evaluate("() => getComputedStyle(document.querySelector('.msg.mine')).alignSelf") == "flex-end")
        w = A.evaluate("() => document.querySelector('.side').getBoundingClientRect().width")
        check("chat panel is wider than before (>= 380px)", w >= 380, w)
        A.click("#bigChat")
        w2 = A.evaluate("() => document.querySelector('.side').getBoundingClientRect().width")
        check("bigger chat button widens the panel", w2 > w + 60, f"{w} -> {w2}")
        A.click("#bigChat")

        print("only the host picks the video")
        check("guest has no Change video button", not B.is_visible("#changeVideo"))
        check("guest sees the host lock", B.is_visible(".hostLock"))
        check("host still has Change video", A.is_visible("#changeVideo"))
        res = B.evaluate("""() => new Promise(res => {
          const w = new WebSocket(location.origin.replace('http', 'ws') + '/ws/' + document.body.dataset.room + '?cid=intruder1&name=Intruder');
          w.onmessage = (e) => {
            const d = JSON.parse(e.data);
            if (d.t === 'welcome') w.send(JSON.stringify({ t: 'video', url: 'https://example.com/x.mp4', title: 'X' }));
            if (d.t === 'error') { res(d.text); w.close(); }
          };
          setTimeout(() => { res('timeout'); w.close(); }, 5000);
        })""")
        check("server rejects a video change from a guest", "Only the host" in res, res)
        time.sleep(0.6)
        check("video unchanged for everyone", vstate(A)["src"] == VIDEO and vstate(B)["src"] == VIDEO)

        print("host payout via WizardConnect")
        check("tip card off before payout", B.evaluate("() => document.querySelector('#tipCard').classList.contains('off')"))
        A.click("#useWallet")
        A.wait_for_selector("#walletModal.open", timeout=8000)
        uri = A.input_value("#wcUri")
        check("pairing uri", uri.startswith("wiz://"), uri[:40])
        check("pairing QR rendered", A.locator("#wcQr svg").count() == 1)
        post("http://127.0.0.1:7789/connect", {"uri": uri})
        host_info = get("http://127.0.0.1:7789/info")
        ok = wait_for(lambda: A.evaluate("() => window.__bchkino.wallet.state") == "connected", 15)
        check("host wallet connected", ok == True or ok == "connected", str(ok))
        ok = wait_for(lambda: host_info["receive0"].replace("bitcoincash:", "")[:8] in B.inner_text("#payoutAddr"), 8)
        check("payout = host wallet receive address (seen by B)", ok, B.inner_text("#payoutAddr"))
        check("tip card on", not B.evaluate("() => document.querySelector('#tipCard').classList.contains('off')"))
        host_addr = host_info["receive0"]

        print("tip via QR (any wallet)")
        B.locator("#presets button").nth(1).click()
        B.click("#tipBtn")
        B.wait_for_selector("#tipModal.open")
        check("BIP21 link", B.get_attribute("#tipUri", "href") == host_addr + "?amount=0.001&message=SameFrame+tip+%28room+" + ROOM + "%29", B.get_attribute("#tipUri", "href"))
        check("tip QR rendered", B.locator("#tipQr svg").count() == 1)
        time.sleep(0.5)
        r = post("http://127.0.0.1:50111/fund", {"address": host_addr, "sats": 100000})
        ok = wait_for(lambda: "Guest tipped the host 0.001 BCH" in A.inner_text("#chatList"), 12)
        check("QR tip announced to A as Guest", ok, A.inner_text("#chatList")[-300:])
        ok = wait_for(lambda: "verified on chain" in A.inner_text("#chatList") and "verified on chain" in B.inner_text("#chatList"), 12)
        check("QR tip verified on chain by both", ok)
        check("tip total", wait_for(lambda: A.inner_text("#tipTotal").startswith("0.001 BCH")), A.inner_text("#tipTotal"))
        B.wait_for_function("() => !document.querySelector('#tipModal').classList.contains('open')", timeout=8000)

        print("tip via WizardConnect (guest wallet signs)")
        guest = get("http://127.0.0.1:7788/info")
        post("http://127.0.0.1:50111/fund", {"address": guest["receive0"], "sats": 120000})
        post("http://127.0.0.1:50111/fund", {"address": guest["receive1"], "sats": 90000})
        B.click("#walletBtn")
        B.wait_for_selector("#walletModal.open", timeout=8000)
        post("http://127.0.0.1:7788/connect", {"uri": B.input_value("#wcUri")})
        ok = wait_for(lambda: B.evaluate("() => window.__bchkino.wallet.state") == "connected", 15)
        check("guest wallet connected", ok == True or ok == "connected", str(ok))
        check("wallet button shows name", "SimWallet" in B.inner_text("#walletBtn"))
        B.locator("#presets button").nth(2).click()  # 0.005 BCH = 500000 > funds? no: 210000 available
        B.fill("#customTip", "0.0015")
        B.click("#tipBtn")
        B.wait_for_selector("#tipModal.open")
        B.click("#payWallet")
        ok = wait_for(lambda: "Guest tipped the host 0.0015 BCH" in A.inner_text("#chatList"), 15)
        check("WizardConnect tip announced", ok, B.inner_text("#tipStatus"))
        ok = wait_for(lambda: A.inner_text("#chatList").count("verified on chain") >= 2, 12)
        check("WizardConnect tip verified on chain", ok)
        elog = get("http://127.0.0.1:50111/log")
        check("signed tx accepted by node (VM verified)", any(any(o[1] == 150000 for o in t["outputs"]) for t in elog))
        check("wallet signed exactly once", get("http://127.0.0.1:7788/info")["signed"] == 1)

        print("insufficient funds error")
        B.fill("#customTip", "5")
        B.click("#tipBtn")
        B.click("#payWallet")
        ok = wait_for(lambda: "Not enough BCH" in B.inner_text("#tipStatus"), 8)
        check("clear error when wallet lacks funds", ok, B.inner_text("#tipStatus"))
        B.click("#tipModal .x")
        time.sleep(21)  # QR claim window after closing the modal

        print("external payment (nobody in room claims it)")
        post("http://127.0.0.1:50111/fund", {"address": host_addr, "sats": 20000})
        ok = wait_for(lambda: "Someone tipped the host 0.0002 BCH" in B.inner_text("#chatList"), 14)
        check("host announces anonymous payment", ok)

        print("late joiner while playing")
        A.evaluate(GESTURE)
        A.evaluate("() => document.querySelector('#video').play()")
        time.sleep(2)
        ctxC = browser.new_context()
        ctxC.add_init_script(script=FAKE_YT)
        C = ctxC.new_page()
        C.on("pageerror", lambda e: errs.append(f"C: {e}"))
        join(C, "Late")
        C.wait_for_function("() => document.querySelector('#video').readyState >= 2", timeout=15000)
        ok = wait_for(lambda: (not vstate(C)["paused"]) and abs(vstate(C)["t"] - vstate(A)["t"]) < 0.4, 12)
        check("late joiner in sync", ok, f"{vstate(C)} {vstate(A)}")
        check("late joiner sees tip history", "verified on chain" in wait_for(lambda: C.inner_text("#chatList"), 3) or wait_for(lambda: "verified on chain" in C.inner_text("#chatList"), 10))

        print("YouTube links")
        def yt_state(p):
            return p.evaluate("() => { const y = window.__bchkino.yt; if (!y || !y.ready) return null; return { t: y.currentTime, paused: y.paused, title: document.querySelector('#videoTitle').textContent, videoHidden: document.querySelector('#video').hidden } }")
        def open_picker(p):
            if not p.evaluate("() => document.querySelector('#picker').classList.contains('open')"):
                p.click("#changeVideo")
        open_picker(A)
        A.fill("#urlInput", "https://youtu.be/dQw4w9WgXcQ?si=abc")
        A.click("#urlForm button")
        for p, n in ((A, "A"), (B, "B"), (C, "C")):
            ok = wait_for(lambda p=p: yt_state(p), 15)
            check(f"{n} switched to YouTube player", bool(ok), str(ok))
        st = yt_state(B)
        check("YouTube title shown", st and st["title"] == "Fake YouTube dQw4w9WgXcQ", str(st))
        check("html5 video hidden", st and st["videoHidden"])
        A.evaluate("() => window.__bchkino.yt.player.playVideo()")
        ok = wait_for(lambda: yt_state(B) and not yt_state(B)["paused"], 8)
        check("YouTube: B plays when A plays", ok, str(yt_state(B)))
        time.sleep(3)
        a, b = yt_state(A), yt_state(B)
        check("YouTube drift < 0.8s", abs(a["t"] - b["t"]) < 0.8, f"{a['t']:.2f} vs {b['t']:.2f}")
        A.evaluate("() => window.__bchkino.yt.player.seekTo(50)")
        ok = wait_for(lambda: abs(yt_state(B)["t"] - yt_state(A)["t"]) < 0.8 and yt_state(B)["t"] > 49, 8)
        check("YouTube: seek follows", ok, f"{yt_state(A)} {yt_state(B)}")
        B.evaluate("() => window.__bchkino.yt.player.pauseVideo()")
        ok = wait_for(lambda: yt_state(A)["paused"] and yt_state(C)["paused"], 6)
        check("YouTube: pause from B reaches A and C", ok)
        open_picker(A)
        A.fill("#urlInput", "https://www.youtube.com/watch?v=BLOCKEDxxxx")
        A.click("#urlForm button")
        ok = wait_for(lambda: "allow playing it on other sites" in A.inner_text("#toast"), 8)
        check("YouTube embed error explained", ok, A.inner_text("#toast"))
        check("picker reopens on error", A.evaluate("() => document.querySelector('#picker').classList.contains('open')"))
        A.fill("#urlInput", VIDEO)
        A.click("#urlForm button")
        ok = wait_for(lambda: B.evaluate("() => !document.querySelector('#video').hidden && window.__bchkino.yt === null && document.querySelector('#video').readyState >= 1"), 12)
        check("back to direct video file", ok)
        A.evaluate(GESTURE)
        A.evaluate("() => document.querySelector('#video').play()")
        ok = wait_for(lambda: not vstate(B)["paused"], 8)
        check("direct video syncs again after YouTube", ok)

        print("Vimeo, VK Video, Twitch links")
        def emb(p):
            return p.evaluate("""() => { const e = window.__bchkino.embed; const v = document.querySelector('#yt video'); if (!e || !e.ready || !v) return null;
                return { kind: e.kind, t: v.currentTime, paused: v.paused, title: document.querySelector('#videoTitle').textContent } }""")
        for label, url, kind, title, live in [
            ("Vimeo", "https://vimeo.com/76979871", "vimeo", "Fake Vimeo 76979871", False),
            ("VK", "https://vkvideo.ru/video-22822305_456241864", "vk", "VK video", False),
            ("Twitch VOD", "https://www.twitch.tv/videos/2250000001", "twitch", "Twitch video", False),
            ("Twitch live", "https://www.twitch.tv/somechannel", "twitch", "somechannel (Twitch live)", True),
        ]:
            open_picker(A)
            A.fill("#urlInput", url)
            A.click("#urlForm button")
            for p, n in ((A, "A"), (B, "B")):
                ok = wait_for(lambda p=p: (emb(p) or {}).get("kind") == kind, 15)
                check(f"{label}: {n} loaded the {kind} player", ok, str(emb(p)))
            check(f"{label}: title", wait_for(lambda: (emb(B) or {}).get("title") == title, 5), str(emb(B)))
            A.evaluate("() => document.querySelector('#yt video').play()")
            ok = wait_for(lambda: emb(B) and not emb(B)["paused"], 8)
            check(f"{label}: B plays when A plays inside the player", ok, str(emb(B)))
            if not live:
                time.sleep(2.5)
                a, b = emb(A), emb(B)
                check(f"{label}: drift < 0.9s", abs(a["t"] - b["t"]) < 0.9, f"{a['t']:.2f} vs {b['t']:.2f}")
                A.evaluate("() => { document.querySelector('#yt video').currentTime = 40 }")
                ok = wait_for(lambda: emb(B)["t"] > 39 and abs(emb(B)["t"] - emb(A)["t"]) < 0.9, 8)
                check(f"{label}: seek inside the player follows", ok, f"{emb(A)} {emb(B)}")
            B.evaluate("() => document.querySelector('#yt video').pause()")
            ok = wait_for(lambda: emb(A)["paused"], 6)
            check(f"{label}: pause from B reaches A", ok, str(emb(A)))
            time.sleep(0.8)

        print("reload keeps wallet session")
        B.reload()
        B.fill("#nameInput", "Guest")
        B.click("#joinForm button")
        ok = wait_for(lambda: B.evaluate("() => window.__bchkino.wallet.state") == "connected", 15)
        check("wallet resumes after reload", ok == True or ok == "connected", str(ok))

        print("host hand-over")
        chip = A.locator("#members .who", has_text="Guest").locator(".mkhost")
        chip.click()
        chip.click()
        check("B becomes host", wait_for(lambda: B.evaluate("() => document.body.classList.contains('is-owner')")))
        check("A is no longer host", wait_for(lambda: not A.evaluate("() => document.body.classList.contains('is-owner')")))
        check("A loses Change video", wait_for(lambda: not A.is_visible("#changeVideo")))
        check("B gets Change video", B.is_visible("#changeVideo"))

        check("no page errors", not errs, "\n".join(errs[:5]))
        A.screenshot(path=f"{TMP}/host.png")
        B.screenshot(path=f"{TMP}/guest.png")
        browser.close()
except Exception:
    import traceback
    traceback.print_exc()
    fails.append("exception")
finally:
    import signal
    for p in procs:
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except Exception:
            pass
    print(f"\n{passes} passed, {len(fails)} failed")
    if fails:
        print("FAILED:", fails)
        sys.exit(1)
