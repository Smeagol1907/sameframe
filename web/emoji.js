// WhatsApp-style emoji panel: category tabs, one scrolling grid with section
// headers, search by name and a "recent" row kept in localStorage.
import { EMOJI_GROUPS } from "./emoji-data.js";

const GROUPS = [
  { key: "people", icon: "😀", label: "Smileys & people" },
  { key: "nature", icon: "🐻", label: "Animals & nature" },
  { key: "food", icon: "🍔", label: "Food & drink" },
  { key: "activity", icon: "⚽", label: "Activity" },
  { key: "travel", icon: "✈️", label: "Travel & places" },
  { key: "objects", icon: "💡", label: "Objects" },
  { key: "symbols", icon: "❤️", label: "Symbols" },
  { key: "flags", icon: "🏳️", label: "Flags" },
];
const RECENT_KEY = "sf-emoji-recent";
const RECENT_MAX = 32;
const DEFAULT_RECENT = ["😂", "❤️", "😍", "🔥", "👏", "😮", "😢", "🍿", "👍", "🙏", "😱", "🥰"];

let parsed = null;
function data() {
  if (!parsed) {
    parsed = {};
    for (const g of GROUPS) {
      parsed[g.key] = EMOJI_GROUPS[g.key].split("\u0002").map((x) => {
        const [e, name] = x.split("\u0001");
        return { e, name };
      });
    }
  }
  return parsed;
}

function loadRecent() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "null");
    if (Array.isArray(v) && v.length) return v.slice(0, RECENT_MAX);
  } catch {}
  return DEFAULT_RECENT.slice();
}
function saveRecent(list) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)));
  } catch {}
}

export function setupEmojiPanel({ panel, button, input, tabs, search, grid }) {
  let built = false;
  let recent = loadRecent();

  function btn(e, name) {
    return `<button type="button" class="em" data-e="${e}" title="${name || ""}">${e}</button>`;
  }
  function section(key, label, items) {
    return `<div class="esec" data-k="${key}"><div class="ehead">${label}</div><div class="erow">${items}</div></div>`;
  }
  function render() {
    const d = data();
    let html = section("recent", "Recent", recent.map((e) => btn(e)).join(""));
    for (const g of GROUPS) html += section(g.key, g.label, d[g.key].map((x) => btn(x.e, x.name)).join(""));
    grid.innerHTML = html;
  }
  function renderTabs() {
    tabs.innerHTML =
      `<button type="button" data-k="recent" title="Recent" class="on">🕘</button>` +
      GROUPS.map((g) => `<button type="button" data-k="${g.key}" title="${g.label}">${g.icon}</button>`).join("");
  }
  function build() {
    if (built) return;
    built = true;
    renderTabs();
    render();
  }
  function setActiveTab(k) {
    for (const b of tabs.querySelectorAll("button")) b.classList.toggle("on", b.dataset.k === k);
  }

  tabs.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (search.value) {
      search.value = "";
      render();
    }
    const sec = grid.querySelector(`.esec[data-k="${b.dataset.k}"]`);
    if (sec) grid.scrollTop = sec.offsetTop - grid.offsetTop;
    setActiveTab(b.dataset.k);
  });
  grid.addEventListener("scroll", () => {
    if (search.value) return;
    let cur = "recent";
    for (const sec of grid.querySelectorAll(".esec")) {
      if (sec.offsetTop - grid.offsetTop <= grid.scrollTop + 8) cur = sec.dataset.k;
    }
    setActiveTab(cur);
  });
  grid.addEventListener("click", (ev) => {
    const b = ev.target.closest(".em");
    if (!b) return;
    insert(b.dataset.e);
  });
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    if (!q) return render();
    const d = data();
    const hits = [];
    for (const g of GROUPS) for (const x of d[g.key]) if (x.name.includes(q)) hits.push(btn(x.e, x.name));
    grid.innerHTML = hits.length
      ? section("search", `Results for “${q.replace(/[<>&"]/g, "")}”`, hits.slice(0, 400).join(""))
      : `<div class="enone">No emoji found</div>`;
    grid.scrollTop = 0;
  });

  function insert(e) {
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    if (input.value.length - (end - start) + e.length > (input.maxLength > 0 ? input.maxLength : 500)) return;
    input.setRangeText(e, start, end, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    if (!matchMedia("(pointer: coarse)").matches) input.focus();
    recent = [e, ...recent.filter((x) => x !== e)].slice(0, RECENT_MAX);
    saveRecent(recent);
  }

  function open() {
    if (built && !search.value) {
      const row = grid.querySelector('.esec[data-k="recent"] .erow');
      if (row) row.innerHTML = recent.map((e) => btn(e)).join("");
    }
    build();
    panel.hidden = false;
    button.classList.add("on");
  }
  function close() {
    panel.hidden = true;
    button.classList.remove("on");
    if (search.value) {
      search.value = "";
      render();
    }
  }
  button.addEventListener("click", () => (panel.hidden ? open() : close()));
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !panel.hidden) close();
  });
  document.addEventListener("pointerdown", (ev) => {
    if (panel.hidden) return;
    if (panel.contains(ev.target) || button.contains(ev.target) || ev.target === input) return;
    close();
  });
  return { open, close, insert };
}
