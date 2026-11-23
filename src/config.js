// SameFrame settings. The Firebase web config and the reCAPTCHA site key are
// normally set as Worker variables (see wrangler.jsonc: FIREBASE_WEB_CONFIG,
// RECAPTCHA_SITE_KEY); the empty values below are only the fallback.
export const CONFIG = {
  projectName: "SameFrame",
  githubUrl: "https://github.com/Smeagol1907/sameframe",
  hackathonUrl: "https://firebasehybridaihackathon.devpost.com/",
  ai: {
    firebase: {
      apiKey: "",
      authDomain: "",
      projectId: "",
      storageBucket: "",
      messagingSenderId: "",
      appId: "",
    },
    // reCAPTCHA (Fraud Defense / Enterprise) site key registered for App Check.
    recaptchaSiteKey: "",
    // Cloud fallback model used by Firebase AI Logic hybrid inference.
    cloudModel: "gemini-3.5-flash-lite",
  },
};
