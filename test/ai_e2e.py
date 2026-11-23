"""SameFrame AI end-to-end test.

Runs two viewers in one room against a local worker (wrangler dev on :8788).
Chrome's on-device model (window.LanguageModel) is replaced by a small fake
so the on-device path can be tested anywhere, and the Firebase AI Logic cloud
endpoint is intercepted with canned Gemini responses for the cloud path.

  viewer A ("Ayla", writes Turkish)    -> no on-device model: cloud only
  viewer B ("Ben", reads English)      -> fake Gemini Nano: on-device
"""
import json, re, sys, time
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8788"
ROOM = "AIT" + str(int(time.time()) % 100000)
FAKE_CFG = {
    "firebase": {
        "apiKey": "AIzaFakeKeyForTests000000000000000000",
        "authDomain": "sameframe-test.firebaseapp.com",
        "projectId": "sameframe-test",
        "storageBucket": "sameframe-test.appspot.com",
        "messagingSenderId": "1234567890",
        "appId": "1:1234567890:web:abcdef123456",
    },
    "recaptchaSiteKey": "",
    "cloudModel": "gemini-3.5-flash-lite",
}

FAKE_NANO = r"""
(() => {
  const NANO_LANGS = ["en", "es", "ja"];
  window.__nano = { calls: 0, prompts: [] };
  function textOf(msgs) {
    return msgs.map(m => (Array.isArray(m.content) ? m.content.map(c => c.value || "").join("") : String(m.content || ""))).join("\n");
  }
  const fake = {
    availability: async (opts) => {
      const outs = ((opts && opts.expectedOutputs) || []).flatMap(o => o.languages || []);
      return outs.every(l => NANO_LANGS.includes(l)) ? "available" : "unavailable";
    },
    create: async () => ({
      async prompt(msgs, po) {
        const t = textOf(msgs);
        window.__nano.calls++;
        window.__nano.prompts.push(t.slice(0, 200));
        window.__nano.last = t;
        const Q3 = '"'.repeat(3);
        const msg = (t.split("Message: " + Q3)[1] || "").split(Q3)[0];
        if (t.includes("protect viewers from spoilers")) {
          const s = /dies|died|killed|ending|twist/i.test(msg);
          return JSON.stringify({ spoiler: s, why: s ? "reveals a character death" : "just a reaction" });
        }
        if (t.includes("translate chat messages")) {
          return JSON.stringify({ translation: "[nano] " + msg.replace("Bu sahne efsane", "This scene is legendary"), source: /[ğüşıöç]|efsane|Selam/i.test(msg) ? "tr" : "en" });
        }
        return "• [nano] Ayla said hi and loves the scene\n• Nobody asked anything";
      },
      promptStreaming() { throw new Error("not used"); },
      destroy() {},
    }),
  };
  Object.defineProperty(window, "LanguageModel", { value: fake, configurable: true, writable: true });
})();
"""
NO_NANO = 'Object.defineProperty(window, "LanguageModel", { value: undefined, configurable: true, writable: true });'


passes = 0
fails = []


def check(name, cond, detail=""):
    global passes
    if cond:
        passes += 1
        print("  ok  ", name)
    else:
        fails.append(name)
        print("  FAIL", name, detail)


def cloud_reply(route):
    body = route.request.post_data or ""
    try:
        req = json.loads(body)
        prompt = req["contents"][0]["parts"][0]["text"]
    except Exception:
        prompt = body
    msg = (prompt.split('Message: """')[1] if 'Message: """' in prompt else "").split('"""')[0]
    if "protect viewers from spoilers" in prompt:
        out = json.dumps({"spoiler": bool(re.search(r"dies|died|killed|ending", msg, re.I)), "why": "cloud check"})
    elif "translate chat messages" in prompt:
        lang = re.search(r"into ([A-Za-z ]+)\. If", prompt).group(1)
        out = json.dumps({"translation": f"[cloud {lang}] " + msg, "source": "en"})
    else:
        out = "• [cloud] Summary of the chat"
    route.fulfill(
        status=200,
        content_type="application/json",
        body=json.dumps({"candidates": [{"content": {"role": "model", "parts": [{"text": out}]}, "finishReason": "STOP", "index": 0}]}),
    )


def inject_cfg(route):
    resp = route.fetch()
    html = resp.text()
    html = re.sub(r'(<script id="sf-config" type="application/json">)(.*?)(</script>)', lambda m: m.group(1) + json.dumps(FAKE_CFG) + m.group(3), html, flags=re.S)
    route.fulfill(response=resp, body=html)


with sync_playwright() as p:
    browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required", "--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessChecks"])
    cloud_calls = []

    def make(name, nano):
        ctx = browser.new_context(viewport={"width": 1400, "height": 900})
        ctx.add_init_script(FAKE_NANO if nano else NO_NANO)
        ctx.route(re.compile(r".*/r/[A-Z0-9]+$"), inject_cfg)

        def on_cloud(route):
            cloud_calls.append(name)
            cloud_reply(route)

        ctx.route(re.compile(r"https://firebasevertexai\.googleapis\.com/.*"), on_cloud)
        pg = ctx.new_page()
        pg.on("console", lambda m: (m.type in ("error","warning")) and ("electrum" not in m.text and "50004" not in m.text and "60002" not in m.text and "50002" not in m.text) and print(f"   [{name} {m.type}]", m.text[:300]))
        pg.goto(f"{BASE}/r/{ROOM}")
        pg.fill("#nameInput", name)
        pg.click("#joinForm button")
        pg.wait_for_selector("#conn[data-s=on]", timeout=15000)
        return pg

    print("Room", ROOM)
    a = make("Ayla", nano=False)
    b = make("Ben", nano=True)
    time.sleep(1.5)

    print("Device status")
    check("A (no Nano) shows cloud mode", "Cloud mode" in a.text_content("#aiDevice"), a.text_content("#aiDevice"))
    check("B (Nano) shows on-device", "Gemini Nano is running" in b.text_content("#aiDevice"), b.text_content("#aiDevice"))
    opts_b = b.eval_on_selector_all("#aiLang option", "o => o.map(x => x.textContent)")
    check("B marks English as on-device", any("English 🔒" in o for o in opts_b), opts_b[:4])
    check("B marks Turkish as cloud", any(o == "Türkçe" for o in opts_b), opts_b[:4])

    print("Translation: B reads English on-device")
    b.select_option("#aiLang", "en")
    a.fill("#chatInput", "Selam! Bu sahne efsane")
    a.press("#chatInput", "Enter")
    b.wait_for_selector(".msg .ai.tr", timeout=10000)
    tr = b.text_content(".msg .ai.tr")
    check("B got translation", "This scene is legendary" in tr, tr)
    check("B translation ran on-device", "on-device" in tr, tr)

    print("Translation: A reads Turkish via cloud fallback")
    a.select_option("#aiLang", "tr")
    b.fill("#chatInput", "Hi Ayla, the colors are amazing")
    b.press("#chatInput", "Enter")
    a.wait_for_selector(".msg:not(.mine) .ai.tr", timeout=10000)
    tra = a.text_content(".msg:not(.mine) .ai.tr")
    check("A got Turkish translation from cloud", "[cloud Turkish]" in tra and "cloud" in tra, tra)
    check("cloud endpoint was called by A", "Ayla" in cloud_calls, cloud_calls)

    print("Spoiler shield on B (on-device)")
    b.check("#aiSpoil")
    a.fill("#chatInput", "lol the bunny is so fluffy")
    a.press("#chatInput", "Enter")
    a.fill("#chatInput", "wait until the end, the bird dies and the bunny wins")
    a.press("#chatInput", "Enter")
    b.wait_for_selector(".msg.spoiler", timeout=10000)
    time.sleep(1.0)
    spoilers = b.eval_on_selector_all(".msg.spoiler .text", "e => e.map(x => x.textContent)")
    check("spoiler message is blurred", any("dies" in s for s in spoilers), spoilers)
    check("harmless message is not blurred", not any("fluffy" in s for s in spoilers), spoilers)
    note = b.text_content(".msg.spoiler .ai.spoil")
    check("spoiler label shows on-device", "on-device" in note and "Possible spoiler" in note, note)
    b.click("#aiCatch")
    b.wait_for_selector("#aiSummary .sumtext, #aiSummary .sumlist", timeout=10000)
    last = b.evaluate("window.__nano.last")
    check("catch-up leaves hidden spoilers out", "dies" not in last and "hidden by the spoiler shield" in last, last[-160:])
    b.click(".msg.spoiler .reveal")
    check("reveal unblurs", b.locator(".msg.spoiler").count() == 0)

    print("Catch-up")
    b.click("#aiCatch")
    b.wait_for_selector("#aiSummary .sumtext, #aiSummary .sumlist", timeout=10000)
    s = b.text_content("#aiSummary")
    check("B catch-up on-device", "[nano]" in s and "on-device" in s, s)
    check("revealed message is back in the catch-up", "dies" in b.evaluate("window.__nano.last"))
    a.click("#aiCatch")
    a.wait_for_selector("#aiSummary .sumtext, #aiSummary .sumlist", timeout=10000)
    s2 = a.text_content("#aiSummary")
    check("A catch-up via cloud", "[cloud]" in s2 and "cloud" in s2, s2)

    print("Long chat is routed to the cloud even when Nano is available")
    n_before = len([c for c in cloud_calls if c == "Ben"])
    b.evaluate("""() => { const big = 'x'.repeat(200); for (let i = 0; i < 40; i++) window.__bchkino && 0; }""")
    long_text = "this is a long message about the movie " * 12
    for i in range(14):
        a.fill("#chatInput", f"{i} {long_text}"[:490])
        a.press("#chatInput", "Enter")
        time.sleep(1.05)
    time.sleep(1.5)
    b.uncheck("#aiSpoil")
    b.select_option("#aiLang", "")
    b.click("#aiCatch")
    b.wait_for_function("document.querySelector('#aiSummary .sumtext, #aiSummary .sumlist') && document.querySelector('#aiSummary').textContent.includes('cloud')", timeout=15000)
    s3 = b.text_content("#aiSummary")
    check("long catch-up used the cloud model", "[cloud]" in s3 and "long chat" in s3, s3)
    check("B called the cloud for it", len([c for c in cloud_calls if c == "Ben"]) > n_before)

    stats = b.text_content("#aiStats")
    check("stats counter shows both", re.search(r"🔒 [1-9]\d* on-device · ☁️ [1-9]\d* cloud", stats) is not None, stats)
    b.screenshot(path="/tmp/sf-b.png")
    a.screenshot(path="/tmp/sf-a.png")
    browser.close()

print(f"\n{passes} passed, {len(fails)} failed")
if fails:
    print("failed:", fails)
    sys.exit(1)
