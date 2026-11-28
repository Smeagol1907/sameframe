# SameFrame

**Watch together. Understand everyone.**

SameFrame is a watch party where everyone sees the same frame at the same moment, and an AI layer makes the chat work for people who do not share a language: it translates every message into each viewer's own language, hides spoilers, and catches latecomers up.

All AI runs through **Firebase AI Logic hybrid inference**: Gemini Nano inside Chrome when it is available (private, free, works offline), Gemini in the cloud when it is not.

Built for [#BuildHybridAI 2026](https://firebasehybridaihackathon.devpost.com/).

- Live demo: https://sameframe.privkinosu.workers.dev
- How it works (slides): https://sameframe.privkinosu.workers.dev/deck

## Why

Watch parties are for people who are far apart, and people who are far apart often do not share a language. SameFrame started as a private tool for long-distance movie nights, 2,550 km apart: the sync engine fixed "wait, pause, I'm 10 seconds behind", but the chat was still copy-paste into a translator, spoilers slipped through, and whoever joined late asked "what did I miss?".

## Try it in 60 seconds

1. Open the demo, press **Start a watch party**, and enter a name.
2. Open the room link in a second tab or browser (or send it to a friend) and join with another name. Each tab is its own viewer.
3. In one window set **🌐 Translate to** your language. Write in another language from the other window: the message appears with its translation and a badge showing where the AI ran, **🔒 on-device** or **☁️ cloud**.
4. Tick **🙈 Hide spoilers** and write "the bird dies at the end": the message is blurred until you press *show*.
5. Press **🕐 What did I miss?** for a three-bullet summary of the chat.

On desktop Chrome where Chrome's built-in AI (Gemini Nano, Prompt API) is available, the card shows whether the model is ready; if it still needs downloading, press **⬇ Run AI on this device** once, and from then on the badges switch to 🔒 on-device. Every other browser uses the cloud model automatically.

## How the hybrid design works

| Feature | Inference mode | Why |
| --- | --- | --- |
| 🌐 Chat translation | `PREFER_ON_DEVICE`, expected output language = the viewer's language | Chat is personal: with Nano, friends' messages are translated on your own machine. If Nano cannot write the chosen language on this device (Chrome reports it as unavailable), the same call goes to Gemini in the cloud. |
| 🙈 Spoiler shield | `PREFER_ON_DEVICE`, structured JSON output | Every incoming message is classified against the video title and **the scene you are on right now**. Running locally means no per-message cost and no upload of every chat line. |
| 🕐 What did I miss? (short chat) | `PREFER_ON_DEVICE` | A few dozen lines fit the small model comfortably. |
| 🕐 What did I miss? (long chat, over 6,000 characters) | `PREFER_IN_CLOUD` | Deliberate routing: long chats go to the cloud model and its large context window. |

Details that make it work:

- **`inferenceSource`**: every result shows 🔒 on-device or ☁️ cloud, and the AI card counts both, so the routing is visible to users and judges.
- **Per-language capability check**: the language menu marks languages Gemini Nano can write on this device with 🔒, using `LanguageModel.availability()` with `expectedOutputs`.
- **Structured output on both paths**: the JSON schema is passed as `responseConstraint` for Gemini Nano (`onDeviceParams.promptOptions`) and as `responseSchema` for the cloud model (`inCloudParams.generationConfig`).
- **User-initiated download**: `initializeDeviceModel()` runs from the *Run AI on this device* button, with a progress display, as Chrome requires a user gesture.
- **One session at a time**: requests are queued so the on-device model never runs two sessions at once; chat keeps working if the AI is busy or unavailable.
- **App Check** (reCAPTCHA Enterprise / Fraud Defense provider) protects the Gemini API calls. The Firebase web config and reCAPTCHA site key are Worker variables, so the repo holds no project keys.

The AI code is in [`web/ai.js`](web/ai.js); the UI wiring is the *SameFrame AI* section of [`web/app.js`](web/app.js).

## What was built during the hackathon

The whole project was written in November 2026, inside the #BuildHybridAI submission period. The watch-together core (sync engine, rooms, embeds) was first shown at BCH BLAZE 2026 as "BCH Kino". For #BuildHybridAI I added the complete AI layer: Firebase AI Logic hybrid inference, chat translation, the spoiler shield, catch-up summaries, on-device status and download flow, App Check, the new UI and an end-to-end test that exercises both the on-device and the cloud path.

Later in the period I added:

- **Spoiler-safe catch-ups**: messages the spoiler shield has hidden are left out of "What did I miss?" until the viewer reveals them.
- **Host-only video**: only the room's host can change what plays (enforced by the server), and the host can hand the room over to someone else.
- **A chat you can read**: bigger message bubbles, a wide chat mode, a "new messages" jump button and a full emoji panel with search.
- **A [disclaimer](https://sameframe.privkinosu.workers.dev/disclaimer)**: SameFrame does not pick or host videos, never touches tips, and AI output can be wrong; the badges show when text went to the cloud.

Demo video: https://youtu.be/SbitlV2zLvc

## Architecture

```
browser (web/)                                  Cloudflare Worker (src/)
 ├─ ai.js     Firebase AI Logic (hybrid)  ⇄     Durable Object per room: playback state,
 │             ├─ Gemini Nano in Chrome          chat, members (WebSocket)
 │             └─ Gemini in the cloud (App Check)
 ├─ sync.js   video sync engine
 ├─ embeds.js YouTube / Vimeo / VK / Twitch adapters
 └─ app.js    room UI, chat, AI card
```

**Sync engine.** The room keeps one authoritative state `{paused, pos, rate, at}` stamped with server time. Each client estimates its clock offset, computes where the video should be now, and steers toward it: small drift is corrected by nudging `playbackRate`, big drift by a seek. If a viewer buffers, the room waits.

**Optional tips.** The host can set a Bitcoin Cash address and viewers can tip with any wallet; every viewer's browser verifies each tip on chain.

## Run it yourself

1. Create a Firebase project, open **AI Logic** and enable the **Gemini Developer API**.
2. Register a web app and put its config (as a JSON string) in `vars.FIREBASE_WEB_CONFIG` in `wrangler.jsonc`.
3. Create a reCAPTCHA key for your domain in the same Google Cloud project, register it in **App Check** for the web app with the **Fraud Defense (reCAPTCHA Enterprise)** provider, and put the site key in `vars.RECAPTCHA_SITE_KEY`.
4. Then:

```bash
npm install
npm run dev        # builds web/ into src/client_bundle.js and starts wrangler dev
npm run deploy     # deploys to your Cloudflare account (free plan is enough)
```

## Tests

```bash
python3 test/ai_e2e.py   # two viewers; fake Gemini Nano for the on-device path,
                         # intercepted Firebase AI Logic endpoint for the cloud path
python3 test/e2e.py      # sync, embeds, chat and tips across three browsers
```

`test/ai_e2e.py` checks that translation, the spoiler shield and catch-ups run on-device when Nano is present, fall back to the cloud when it is not or when the language is not supported on-device, and that long chats are routed to the cloud.

## License

MIT. Sample films © Blender Foundation, CC BY 3.0.
