// SameFrame AI: live chat translation, a spoiler shield and "what did I miss?"
// summaries for watch parties.
//
// Every call goes through Firebase AI Logic hybrid inference:
//   * Gemini Nano inside Chrome when it is available, so chat text never
//     leaves the viewer's device, costs nothing and works offline;
//   * Gemini in the cloud when it is not (other browsers, phones, a
//     language Nano cannot write yet, or a chat too long for the small model).
// Each result is labelled with where it ran, using response.inferenceSource.
import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, Schema } from "firebase/ai";

export const LANGS = [
  ["en", "English"],
  ["tr", "Türkçe"],
  ["az", "Azərbaycan dili"],
  ["es", "Español"],
  ["de", "Deutsch"],
  ["fr", "Français"],
  ["it", "Italiano"],
  ["pt", "Português"],
  ["ru", "Русский"],
  ["uk", "Українська"],
  ["ar", "العربية"],
  ["hi", "हिन्दी"],
  ["ja", "日本語"],
  ["ko", "한국어"],
  ["zh", "中文"],
];
const LANG_EN = {
  en: "English",
  tr: "Turkish",
  az: "Azerbaijani",
  es: "Spanish",
  de: "German",
  fr: "French",
  it: "Italian",
  pt: "Portuguese",
  ru: "Russian",
  uk: "Ukrainian",
  ar: "Arabic",
  hi: "Hindi",
  ja: "Japanese",
  ko: "Korean",
  zh: "Simplified Chinese",
};

// Catch-ups longer than this go straight to the cloud model and its large
// context window instead of the small on-device model.
export const LONG_CHAT_CHARS = 6000;
const MAX_QUEUE = 40;

const TRANSLATE_JSON = {
  type: "object",
  properties: {
    translation: { type: "string" },
    source: { type: "string" },
  },
  required: ["translation", "source"],
};
const TRANSLATE_SCHEMA = Schema.object({
  properties: { translation: Schema.string(), source: Schema.string() },
});
const SPOILER_JSON = {
  type: "object",
  properties: {
    spoiler: { type: "boolean" },
    why: { type: "string" },
  },
  required: ["spoiler", "why"],
};
const SPOILER_SCHEMA = Schema.object({
  properties: { spoiler: Schema.boolean(), why: Schema.string() },
});

export function langName(code) {
  return LANG_EN[code] || code;
}

function clip(s, n) {
  s = String(s ?? "");
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

export function parseJson(text) {
  let t = String(text || "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  return JSON.parse(t);
}

function deviceApi() {
  return typeof globalThis !== "undefined" ? globalThis.LanguageModel : undefined;
}

export class SameFrameAI {
  constructor(cfg) {
    this.ok = false;
    this.reason = "";
    this.cloudModel = (cfg && cfg.cloudModel) || "gemini-3.5-flash-lite";
    this.models = new Map();
    this.langSupport = new Map();
    this.queue = Promise.resolve();
    this.pending = 0;
    this.stats = { on_device: 0, in_cloud: 0 };
    this.onStats = () => {};
    this.onDevice = () => {};
    this.device = "checking";
    this.progress = 0;
    const fb = cfg && cfg.firebase;
    if (!fb || !fb.apiKey || !fb.appId) {
      this.reason = "not-configured";
      return;
    }
    try {
      const app = initializeApp(fb, "sameframe");
      if (cfg.recaptchaSiteKey) {
        initializeAppCheck(app, {
          provider: new ReCaptchaEnterpriseProvider(cfg.recaptchaSiteKey),
          isTokenAutoRefreshEnabled: true,
        });
      }
      this.ai = getAI(app, { backend: new GoogleAIBackend() });
      this.ok = true;
    } catch (e) {
      this.reason = "init-failed";
      console.warn("SameFrame AI init failed", e);
    }
  }

  // ---------- on-device model status ----------
  async checkDevice() {
    const LM = deviceApi();
    if (!LM || typeof LM.availability !== "function") {
      this.setDevice("unsupported");
      return this.device;
    }
    try {
      const opts = {
        expectedInputs: [{ type: "text", languages: ["en"] }],
        expectedOutputs: [{ type: "text", languages: ["en"] }],
      };
      const a = await LM.availability(opts);
      this.setDevice(a);
      // Load Gemini Nano into memory once, so the first chat message does
      // not wait for the cold start (about 10 s on a typical laptop).
      if (a === "available" && this.ok && !this.warmed) {
        this.warmed = true;
        LM.create(opts)
          .then((s) => s && s.destroy && s.destroy())
          .catch(() => {});
      }
    } catch {
      this.setDevice("unsupported");
    }
    return this.device;
  }
  setDevice(s) {
    this.device = s;
    this.onDevice(s, this.progress);
  }

  // Must run after a click: Chrome only downloads Gemini Nano on a user gesture.
  async enableDevice() {
    if (!this.ok) return;
    const m = this.model("base");
    this.setDevice("downloading");
    try {
      await m.initializeDeviceModel((p) => {
        this.progress = p;
        this.onDevice("downloading", p);
      });
    } catch (e) {
      console.warn("on-device download failed", e);
    }
    this.langSupport.clear();
    await this.checkDevice();
  }

  // Can Gemini Nano write this language on this device?
  async langOnDevice(code) {
    if (this.langSupport.has(code)) return this.langSupport.get(code);
    const LM = deviceApi();
    let ok = false;
    if (LM && typeof LM.availability === "function") {
      try {
        const a = await LM.availability({
          expectedInputs: [{ type: "text", languages: ["en"] }],
          expectedOutputs: [{ type: "text", languages: [code] }],
        });
        ok = a === "available";
      } catch {}
    }
    this.langSupport.set(code, ok);
    return ok;
  }

  // ---------- models ----------
  model(key, { lang = "en", json = null, schema = null, mode = InferenceMode.PREFER_ON_DEVICE, maxTokens = 400 } = {}) {
    const id = key + "|" + lang + "|" + mode;
    if (this.models.has(id)) return this.models.get(id);
    const onDeviceParams = {
      createOptions: {
        expectedInputs: [{ type: "text", languages: ["en"] }],
        expectedOutputs: [{ type: "text", languages: [lang] }],
      },
    };
    const generationConfig = { temperature: 0.2, maxOutputTokens: maxTokens };
    if (json) {
      onDeviceParams.promptOptions = { responseConstraint: json };
      generationConfig.responseMimeType = "application/json";
      generationConfig.responseSchema = schema;
    }
    const m = getGenerativeModel(this.ai, {
      mode,
      onDeviceParams,
      inCloudParams: { model: this.cloudModel, generationConfig },
    });
    this.models.set(id, m);
    return m;
  }

  // One request at a time: the on-device model runs one session at a time.
  run(model, prompt) {
    if (!this.ok) return Promise.reject(new Error(this.reason || "AI unavailable"));
    if (this.pending >= MAX_QUEUE) return Promise.reject(new Error("busy"));
    this.pending++;
    const job = this.queue.then(async () => {
      try {
        const r = await model.generateContent(prompt);
        const src = r.response.inferenceSource === "on_device" ? "on_device" : "in_cloud";
        this.stats[src]++;
        this.onStats(this.stats);
        return { text: r.response.text().trim(), src };
      } finally {
        this.pending--;
      }
    });
    this.queue = job.catch(() => {});
    return job;
  }

  // ---------- features ----------
  async translate(text, lang) {
    const name = langName(lang);
    const prompt =
      `You translate chat messages in a movie watch party.\n` +
      `Translate the message below into ${name}. If it is already in ${name}, copy it unchanged. ` +
      `Keep names, emoji, slang and the casual tone. Do not add explanations.\n` +
      `Reply only with JSON: {"translation": "<the message in ${name}>", "source": "<ISO 639-1 code of the original language>"}.\n\n` +
      `Message: """${clip(text, 500)}"""`;
    const m = this.model("translate", { lang, json: TRANSLATE_JSON, schema: TRANSLATE_SCHEMA });
    const { text: out, src } = await this.run(m, prompt);
    const j = parseJson(out);
    const translation = String(j.translation || "").trim();
    const source = String(j.source || "").trim().toLowerCase().slice(0, 5);
    const same = source === lang || translation.toLowerCase() === String(text).trim().toLowerCase();
    return { translation, source, same, src };
  }

  async spoiler(text, ctx) {
    const where = ctx.pos ? `The viewer has seen up to ${ctx.pos}${ctx.dur ? " of " + ctx.dur : ""}.` : "";
    const prompt =
      `You protect viewers from spoilers in a watch-party chat. The group is watching "${clip(ctx.title || "a video", 120)}". ${where}\n` +
      `Decide if the chat message reveals important plot information the viewer may not have seen yet: ` +
      `deaths, twists, the ending, who wins, secret identities, or what happens later in the story. ` +
      `Reactions, jokes, questions, greetings and comments about the current scene are NOT spoilers.\n` +
      `Reply only with JSON: {"spoiler": true or false, "why": "<at most 8 words>"}.\n\n` +
      `Message: """${clip(text, 500)}"""`;
    const m = this.model("spoiler", { json: SPOILER_JSON, schema: SPOILER_SCHEMA, maxTokens: 120 });
    const { text: out, src } = await this.run(m, prompt);
    const j = parseJson(out);
    return { spoiler: j.spoiler === true || j.spoiler === "true", why: clip(String(j.why || ""), 80), src };
  }

  // Short chats stay on the device; long ones are routed to the cloud model,
  // which has a much larger context window.
  async catchUp(lines, ctx, lang = "en") {
    const chat = lines.join("\n");
    const long = chat.length > LONG_CHAT_CHARS;
    const name = langName(lang);
    const prompt =
      `A friend just joined a watch party of "${clip(ctx.title || "a video", 120)}"${ctx.pos ? ` at ${ctx.pos}` : ""}. ` +
      `Summarize the chat below for them in ${name}: at most 3 short bullet points, each starting with "• ", ` +
      `covering what people talked about and anything they should know (tips, plans, questions for them). ` +
      `Only use what is in the chat. Do not reveal plot details of the video. ` +
      `Reply with the bullet points only: no introduction, no title, no markdown.\n\n` +
      `Chat:\n${long ? chat.slice(-60000) : chat}`;
    const m = this.model(long ? "catchup-long" : "catchup", {
      lang,
      mode: long ? InferenceMode.PREFER_IN_CLOUD : InferenceMode.PREFER_ON_DEVICE,
      maxTokens: 300,
    });
    const r = await this.run(m, prompt);
    return { ...r, long };
  }
}
