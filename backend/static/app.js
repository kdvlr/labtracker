// ---------------- state ----------------
const state = {
  members: [],
  testTypes: [],
  activeMember: null,
  view: "household",
  search: "",
  collapsed: {},
  statusFilter: null,
  access: { has_pin: false, unlocked: false },
  // NOTE: a single unlock session (in localStorage) gates both private profiles
  // and settings — no separate settings scope.
};

state.pushCount = 0;

function isViewPrivate(view, activeMemberId) {
  if (view === "settings" && state.access.has_pin) return true;
  if (!activeMemberId) return false;
  const m = state.members.find(x => x.id === activeMemberId);
  return m ? !!m.private : false;
}

function getHashForState(s) {
  if (s.view === "household") return "#/household";
  if (s.view === "overview") return `#/overview?member=${s.activeMember}`;
  if (s.view === "detail") return `#/detail?member=${s.activeMember}&test_type=${s._detail?.testTypeId}`;
  if (s.view === "upload") return `#/upload?member=${s.activeMember}`;
  if (s.view === "documents") return "#/documents";
  if (s.view === "review-doc") return `#/review-doc?doc=${s._reviewDoc?.id}`;
  if (s.view === "settings") return "#/settings";
  if (s.view === "report") return `#/report?member=${s._report?.member?.id}`;
  return "#/household";
}

function getStateSnapshot() {
  return {
    view: state.view,
    activeMember: state.activeMember,
    search: state.search,
    statusFilter: state.statusFilter,
    _detail: state._detail ? { ...state._detail } : null,
    _doc: state._doc ? { ...state._doc } : null,
    _reviewDoc: state._reviewDoc ? { ...state._reviewDoc } : null,
    _report: state._report ? { ...state._report } : null
  };
}

let isPopStateNavigation = false;

// ---------------- Nivas-compatible Theme Engine ----------------
const THEME_STYLES = [
  { id: "material", icon: "✨", label: "Material You", desc: "Warm cream, emerald-teal & soft elevation" },
  { id: "glass", icon: "🫧", label: "Liquid Glass", desc: "Translucent frosted glass & azure blue" },
  { id: "woodland", icon: "🌲", label: "Woodland", desc: "Warm neutrals, cedar brown & earthy contrast" },
];

const APPEARANCES = [
  { id: "auto", icon: "⏰", label: "Auto (6 AM – 7 PM)" },
  { id: "light", icon: "☀️", label: "Light" },
  { id: "dark", icon: "🌙", label: "Dark" },
];

const FONTS = [
  { id: "outfit", label: "Outfit", stack: "'Outfit', sans-serif" },
  { id: "roboto", label: "Roboto", stack: "'Roboto', sans-serif" },
  { id: "nunito", label: "Nunito", stack: "'Nunito', sans-serif" },
  { id: "quicksand", label: "Quicksand", stack: "'Quicksand', sans-serif" },
  { id: "inter", label: "Inter", stack: "'Inter', sans-serif" },
  { id: "arial", label: "Arial", stack: "Arial, Helvetica, sans-serif" },
];

const ACCENT_PRESETS = [
  { label: "Theme Default", value: null },
  { label: "Teal Emerald", value: "#00796b" },
  { label: "Azure Blue", value: "#007aff" },
  { label: "Cedar Brown", value: "#8d6e63" },
  { label: "Deep Indigo", value: "#3f51b5" },
  { label: "Crimson Rose", value: "#c2185b" },
  { label: "Sage Slate", value: "#455a64" },
];

function isDaytime(date = new Date()) {
  const hour = date.getHours();
  return hour >= 6 && hour < 19;
}

function getStoredAppearance() {
  const v = localStorage.getItem("appearance") || localStorage.getItem("theme");
  return v === "light" || v === "dark" ? v : "auto";
}

function getStoredThemeStyle() {
  const s = localStorage.getItem("themeStyle");
  return s === "glass" || s === "woodland" ? s : "material";
}

function getStoredFont() {
  const f = localStorage.getItem("fontFamily");
  return FONTS.some((item) => item.id === f) ? f : "outfit";
}

function getStoredAccent() {
  return localStorage.getItem("accentColor") || null;
}

function contrastInkForHex(hex) {
  if (!hex || typeof hex !== "string") return null;
  const m = hex.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const toLin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
  return lum > 0.36 ? "#10161c" : "#ffffff";
}

function applyTheme(appearance = getStoredAppearance(), style = getStoredThemeStyle()) {
  const dark = appearance === "dark" || (appearance === "auto" && !isDaytime());
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.dataset.theme = style;
  document.documentElement.dataset.font = getStoredFont();

  const accent = getStoredAccent();
  if (accent) {
    document.documentElement.style.setProperty("--accent", accent);
    const ink = contrastInkForHex(accent);
    if (ink) document.documentElement.style.setProperty("--accent-ink", ink);
  } else {
    document.documentElement.style.removeProperty("--accent");
    document.documentElement.style.removeProperty("--accent-ink");
  }

  updateSidebarThemeBtn();
  try {
    if (state.members && state.members.length && typeof renderMobileTopbar === "function") {
      renderMobileTopbar();
    }
  } catch {}
}

function setAppearance(a) {
  localStorage.setItem("appearance", a);
  localStorage.removeItem("theme");
  applyTheme(a, getStoredThemeStyle());
}

function setThemeStyle(s) {
  localStorage.setItem("themeStyle", s);
  applyTheme(getStoredAppearance(), s);
}

function setFont(f) {
  localStorage.setItem("fontFamily", f);
  applyTheme(getStoredAppearance(), getStoredThemeStyle());
}

function setAccentColor(c) {
  if (c) {
    localStorage.setItem("accentColor", c);
  } else {
    localStorage.removeItem("accentColor");
  }
  applyTheme(getStoredAppearance(), getStoredThemeStyle());
}

function updateSidebarThemeBtn() {
  const btn = document.getElementById("theme-quick-btn");
  if (!btn) return;
  const app = getStoredAppearance();
  const iconSpan = btn.querySelector(".ico");
  const labelSpan = btn.querySelector(".theme-btn-label");
  const dark = document.documentElement.classList.contains("dark");
  if (iconSpan) {
    iconSpan.textContent = app === "auto" ? "🌓" : (dark ? "🌙" : "☀️");
  }
  if (labelSpan) {
    labelSpan.textContent = app === "auto" ? "Auto" : (dark ? "Dark" : "Light");
  }
}

function cycleAppearance() {
  const cur = getStoredAppearance();
  const next = cur === "auto" ? "light" : (cur === "light" ? "dark" : "auto");
  setAppearance(next);
  toast(`Appearance: ${next === "auto" ? "Auto (Day/Night)" : next.charAt(0).toUpperCase() + next.slice(1)}`);
}

function initThemeWatcher() {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const check = () => {
    if (getStoredAppearance() === "auto") applyTheme();
  };
  mq.addEventListener("change", check);
  setInterval(check, 30000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && getStoredAppearance() === "auto") {
      applyTheme();
    }
  });
}

// Apply early
applyTheme();
initThemeWatcher();

function parseHash(hash) {
  if (!hash) return { view: "household", extras: {} };
  
  const parts = hash.split("?");
  const route = parts[0];
  const params = new URLSearchParams(parts[1] || "");
  
  const view = route.replace("#/", "");
  const extras = {};
  
  if (view === "overview") {
    extras.activeMember = parseInt(params.get("member")) || null;
  } else if (view === "detail") {
    extras.activeMember = parseInt(params.get("member")) || null;
    const ttId = parseInt(params.get("test_type"));
    if (ttId) {
      const member = state.members.find(m => m.id === extras.activeMember) || null;
      extras._detail = { member, testTypeId: ttId };
    }
  } else if (view === "upload") {
    extras.activeMember = parseInt(params.get("member")) || null;
  } else if (view === "review-doc") {
    const docId = parseInt(params.get("doc"));
    extras._reviewDoc = { id: docId };
  } else if (view === "report") {
    const memberId = parseInt(params.get("member"));
    extras._report = { member: state.members.find(m => m.id === memberId) || null };
  }
  
  return { view, extras };
}

window.addEventListener("popstate", async (e) => {
  let targetState = e.state;
  const hash = window.location.hash;
  
  if (!targetState) {
    const { view, extras } = parseHash(hash);
    targetState = { view, activeMember: extras.activeMember, ...extras };
  }
  
  isPopStateNavigation = true;
  try {
    const targetPrivate = isViewPrivate(targetState.view, targetState.activeMember);

    if (state.access.has_pin && !state.access.unlocked && targetPrivate) {
      openUnlockModal(
        async () => { Object.assign(state, targetState); render(); },
        () => {
          if (e.state) {
            history.back();
          } else {
            state.view = "household";
            history.replaceState(getStateSnapshot(), "", "#/household");
            render();
          }
        }
      );
      return;
    }

    Object.assign(state, targetState);
    render();
  } finally {
    isPopStateNavigation = false;
  }
});

function handleInitialHash() {
  const hash = window.location.hash;
  if (!hash) {
    history.replaceState(getStateSnapshot(), "", "#/household");
    return;
  }
  
  const { view, extras } = parseHash(hash);
  const targetMemberId = extras.activeMember !== undefined ? extras.activeMember : state.activeMember;
  const targetPrivate = isViewPrivate(view, targetMemberId);
  
  if (state.access.has_pin && !state.access.unlocked && targetPrivate) {
    openUnlockModal(
      async () => {
        state.view = view;
        Object.assign(state, extras);
        history.replaceState(getStateSnapshot(), "", hash);
        render();
      },
      () => {
        state.view = "household";
        history.replaceState(getStateSnapshot(), "", "#/household");
        render();
      }
    );
    return;
  }
  
  state.view = view;
  Object.assign(state, extras);
  history.replaceState(getStateSnapshot(), "", hash);
}

function navigateTo(view, extras = {}) {
  // Ignore redundant clicks on the current view/member
  if (state.view === view && (extras.activeMember === undefined || extras.activeMember === state.activeMember)) {
    return;
  }

  const targetMemberId = extras.activeMember !== undefined ? extras.activeMember : state.activeMember;
  const targetPrivate = isViewPrivate(view, targetMemberId);

  // Only prompt when the destination is actually gated (a private profile, or
  // Settings). Public profiles must never ask for a PIN.
  if (state.access.has_pin && !state.access.unlocked && targetPrivate) {
    openUnlockModal(async () => { navigateTo(view, extras); }, () => {});
    return;
  }

  // Deliberately no auto-lock here. An unlock lasts until the user taps Lock
  // (or the session expires). The previous private→public auto-lock tore down
  // the session seconds after unlocking — and fired unpredictably, because it
  // keyed off whichever member happened to still be active rather than the view
  // actually being left.
  performNavigation(view, extras);
}

function performNavigation(view, extras) {
  state.view = view;
  Object.assign(state, extras);
  
  if (!isPopStateNavigation) {
    const hash = getHashForState(state);
    history.pushState(getStateSnapshot(), "", hash);
    state.pushCount = (state.pushCount || 0) + 1;
  }
  
  render();
}

function navigateBack() {
  if ((state.pushCount || 0) > 0) {
    state.pushCount--;
    history.back();
  } else {
    // Fallback if local history stack is empty (e.g. loaded direct link)
    if (state.view === "detail") {
      navigateTo("overview", { activeMember: state.activeMember });
    } else if (state.view === "overview" || state.view === "documents" || state.view === "settings" || state.view === "review-doc") {
      navigateTo("household");
    } else {
      navigateTo("household");
    }
  }
}

function openMemberHistory(memberId) {
  state.docFilter = {
    search: "",
    memberId: String(memberId),
    statusGroup: "all",
    limit: 15,
    offset: 0
  };
  performNavigation("documents", {});
}


const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, props = {}, children = []) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "html") n.innerHTML = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) n.setAttribute(k, v);
  }
  for (const c of [].concat(children)) if (c != null) n.append(c.nodeType ? c : document.createTextNode(c));
  return n;
};

// A device that has entered the private PIN keeps that token in localStorage
// and resends it forever — this is the whole "no login" mechanism.
const UNLOCK_KEY = "rc-unlock-token";
const getUnlockToken = () => { try { return localStorage.getItem(UNLOCK_KEY); } catch { return null; } };
const setUnlockToken = (t) => { try { t ? localStorage.setItem(UNLOCK_KEY, t) : localStorage.removeItem(UNLOCK_KEY); } catch {} };

async function api(path, opts = {}) {
  // One unlock token for everything — it both reveals private profiles and
  // authorizes settings/privacy changes.
  let tok = getUnlockToken();
  if (opts.token !== undefined) {
    tok = opts.token;
  }
  const res = await fetch("/api" + path, {
    headers: {
      ...(opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...(tok ? { "X-Unlock": tok } : {}),
    },
    ...opts,
    body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body,
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch {}
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

// Open a stored report in a new tab.
//
// A plain <a href="/api/documents/N/file" target="_blank"> cannot work here: the
// unlock token rides in the X-Unlock *header*, and a browser navigation sends no
// custom headers. The server then sees an unauthenticated request, and because a
// private member's documents 404 rather than 403 (so a locked device cannot
// confirm a profile exists), every report on a private profile opened as
// "Not found".
//
// So fetch it with the header, hand the browser a blob instead, and keep the
// token out of the URL entirely — a query-string token would leak into history.
async function openDocumentFile(docId, pageNumber) {
  // Opened synchronously, before any await: a window.open() after an await is
  // no longer trusted as user-initiated and gets blocked.
  const win = window.open("", "_blank");
  try {
    const tok = getUnlockToken();
    const res = await fetch(`/api/documents/${docId}/file`, {
      headers: tok ? { "X-Unlock": tok } : {},
    });
    if (!res.ok) {
      // A 404 here is deliberately ambiguous on the server — a locked device
      // gets the same answer as a missing file, so a private profile is never
      // confirmed to exist. Passing the server's bare "Not found" through is
      // what made this unreadable, so say what the user can actually do about
      // it. Other statuses keep the server's message, which is informative.
      if (res.status === 404) {
        throw new Error(getUnlockToken()
          ? "That report isn't available. It may have been deleted, or the file is missing from storage."
          : "This device is locked. Unlock it to open reports for private profiles.");
      }
      let msg = `Couldn't open the report (${res.status})`;
      try { msg = (await res.json()).detail || msg; } catch {}
      throw new Error(msg);
    }
    const url = URL.createObjectURL(await res.blob());
    // #page=N is honoured by the built-in PDF viewers.
    const target = pageNumber ? `${url}#page=${pageNumber}` : url;
    if (win) win.location = target; else window.open(target, "_blank");
    // Revoked once the tab has loaded it; revoking immediately can race the load.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    if (win) win.close();
    toast(e.message);
  }
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2600);
}

// Charts render into an SVG viewBox; on a phone that box is scaled down, so the
// chart picks a narrower geometry rather than shrinking its own labels.
const isNarrow = () => window.matchMedia("(max-width: 860px)").matches;
// iPadOS reports as "MacIntel" but is touch-only, unlike a real Mac.
const isIOS = () => /iP(hone|od|ad)/.test(navigator.platform)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const fmtNum = (n) => (n == null ? "—" : Number(n).toLocaleString(undefined, { maximumFractionDigits: 3 }));
// A non-detect ("<0.01") must never render as a bare measurement — keep the
// comparator the lab printed.
const fmtVal = (n, qualifier) => (n == null ? "—" : (qualifier ? qualifier : "") + fmtNum(n));
// A collection date is a calendar date, not a moment in time. `new Date("2025-01-15")`
// parses a bare ISO date as UTC midnight, so anywhere behind UTC it rendered as
// the 14th — every date in the app was a day early in the Americas. Build these
// from the parts instead so the date shown is the date stored. Timestamps that
// carry a time component still go through the normal (zone-aware) path.
const fmtDate = (s) => {
  if (!s) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s).trim());
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
  return isNaN(d) ? String(s)
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};
// SQLite CURRENT_TIMESTAMP is UTC without a zone marker; append Z so it renders
// in the viewer's local time rather than as if it were already local.
const fmtDateTime = (s) => {
  if (!s) return "—";
  const iso = /Z|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(" ", "T") + "Z";
  const d = new Date(iso);
  return isNaN(d) ? s : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};
const today = () => new Date().toISOString().slice(0, 10);

function ageOf(dob) {
  if (!dob) return null;
  const b = new Date(dob);
  if (isNaN(b)) return null;
  const now = new Date();
  let a = now.getFullYear() - b.getFullYear();
  if (now.getMonth() < b.getMonth() || (now.getMonth() === b.getMonth() && now.getDate() < b.getDate())) a--;
  return a;
}
function memberMeta(m) {
  const parts = [];
  const a = ageOf(m.dob);
  if (a != null) parts.push(`${a} yrs`);
  if (m.sex) parts.push(m.sex);
  return parts.join(" · ");
}

// ---------------- charts (hand-drawn SVG) ----------------
function sparkline(points, w = 240, h = 44) {
  if (points.length === 0) return el("div");
  const vals = points.map((p) => p.value_canonical);
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const pad = 4;
  const xs = (i) => pad + (points.length === 1 ? (w - 2 * pad) / 2 : (i / (points.length - 1)) * (w - 2 * pad));
  const ys = (v) => h - pad - ((v - min) / span) * (h - 2 * pad);
  const d = points.map((p, i) => `${i ? "L" : "M"}${xs(i).toFixed(1)},${ys(p.value_canonical).toFixed(1)}`).join(" ");
  const svg = svgNode("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: h, class: "spark" });
  svg.append(svgNode("path", { d, class: "series-line" }));
  const last = points[points.length - 1];
  svg.append(svgNode("circle", { cx: xs(points.length - 1), cy: ys(last.value_canonical), r: 3.5, class: "pt" + (last.flag ? " pt-" + last.flag : "") }));
  return svg;
}

function svgNode(tag, attrs = {}) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

// Compact inline sparkline from a plain array of numbers (dense list rows).
function miniSpark(values, flag) {
  const w = 84, h = 26, pad = 3;
  const svg = svgNode("svg", { viewBox: `0 0 ${w} ${h}`, class: "row-spark", preserveAspectRatio: "none" });
  if (!values || !values.length) return svg;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const xs = (i) => pad + (values.length === 1 ? (w - 2 * pad) / 2 : (i / (values.length - 1)) * (w - 2 * pad));
  const ys = (v) => h - pad - ((v - min) / span) * (h - 2 * pad);
  if (values.length > 1) {
    const d = values.map((v, i) => `${i ? "L" : "M"}${xs(i).toFixed(1)},${ys(v).toFixed(1)}`).join(" ");
    svg.append(svgNode("path", { d, class: "series-line", "stroke-width": "1.6" }));
  }
  const li = values.length - 1;
  svg.append(svgNode("circle", { cx: xs(li).toFixed(1), cy: ys(values[li]).toFixed(1), r: 2.6, class: "pt" + (flag ? " pt-" + flag : "") }));
  return svg;
}


// A "nice" axis step (1/2/2.5/5/10 x10^n) so ticks land on round numbers
// instead of arbitrary fractions of the data range (120.96, 114.48, …).
function niceStep(span, count) {
  const raw = (span || 1) / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  const mult = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return Number((mult * mag).toPrecision(12));
}
// Decimals implied by the step itself: a step of 5 needs none, 0.5 needs one.
// This is what keeps a lymphocyte count on whole numbers while HbA1c keeps its
// tenths — the precision follows the scale rather than a fixed guess.
function decimalsFor(step) {
  const m = String(step).match(/\.(\d+)/);
  return m ? Math.min(6, m[1].length) : 0;
}
const fmtTick = (v, dec) => Number(v).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });

function trendChart(points, opts) {
  // opts: { unit, zones (canonical), convert, onViewDoc }
  // Visual-first interactive chart: tapping/clicking a specific data point opens
  // a crisp floating pop-up anchored directly to that point (no static prose wall).
  const narrow = isNarrow();
  const W = narrow ? 350 : 960, H = narrow ? 240 : 300;
  const m = narrow ? { t: 22, r: 24, b: 30, l: 44 } : { t: 24, r: 44, b: 34, l: 58 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const conv = opts.convert;
  const vals = points.map((p) => conv(p.value_canonical));
  const dz = opts.zones ? opts.zones.map((z) => ({ c: z.c, label: z.label, to: z.to == null ? null : conv(z.to) })) : null;

  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (dz) {
    const az = zoneOf(vals[vals.length - 1], dz);
    const i = dz.indexOf(az);
    for (const edge of [i > 0 ? dz[i - 1].to : null, az.to]) {
      if (edge != null) { lo = Math.min(lo, edge); hi = Math.max(hi, edge); }
    }
  }
  if (lo === hi) { const d = Math.abs(lo) * 0.1 || 1; lo -= d; hi += d; }
  const padv = (hi - lo) * 0.18;
  lo -= padv; hi += padv;
  const step = niceStep(hi - lo, 5);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  if (Math.min(...vals) >= 0 && lo < 0) lo = 0;
  const dec = decimalsFor(step);
  const span = hi - lo || 1;

  const times = points.map((p) => new Date(p.taken_at).getTime());
  const tmin = Math.min(...times), tmax = Math.max(...times);
  const tspan = tmax - tmin || 1;
  const xs = (t) => m.l + (points.length === 1 ? iw / 2 : ((t - tmin) / tspan) * iw);
  const ys = (v) => m.t + ih - ((v - lo) / span) * ih;
  const clampY = (y) => Math.max(m.t, Math.min(m.t + ih, y));

  const stage = el("div", { class: "chart-stage" });
  const svg = svgNode("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: "trend-svg", style: "width:100%;height:auto;display:block" });

  // Zone bands
  if (dz) {
    let prev = null;
    for (const z of dz) {
      const top = clampY(ys(z.to == null ? hi : z.to));
      const bot = clampY(ys(prev == null ? lo : prev));
      if (bot - top > 0.5) {
        svg.append(svgNode("rect", { x: m.l, y: top, width: iw, height: bot - top, class: "zband " + z.c }));
      }
      if (z.to != null && z.to > lo && z.to < hi) {
        svg.append(svgNode("line", { x1: m.l, x2: m.l + iw, y1: ys(z.to), y2: ys(z.to), class: "zbound" }));
      }
      prev = z.to;
    }
  }

  // y gridlines + ticks
  for (let v = lo; v <= hi + step * 1e-9; v += step) {
    const y = ys(v);
    svg.append(svgNode("line", { x1: m.l, x2: m.l + iw, y1: y, y2: y, class: "grid-line" }));
    const t = svgNode("text", { x: m.l - 8, y: y + 4, "text-anchor": "end", class: "tick" });
    t.textContent = fmtTick(v, dec);
    svg.append(t);
  }
  svg.append(svgNode("line", { x1: m.l, x2: m.l + iw, y1: m.t + ih, y2: m.t + ih, class: "axis-line" }));

  if (opts.unit) {
    const u = svgNode("text", { x: 1, y: m.t - 9, "text-anchor": "start", class: "tick axis-unit" });
    u.textContent = opts.unit;
    svg.append(u);
  }

  // x ticks
  const nx = Math.min(points.length, narrow ? 4 : 6);
  for (let i = 0; i < nx; i++) {
    const t = points.length === 1 ? tmin : tmin + (tspan * i) / (nx - 1);
    const lbl = svgNode("text", { x: xs(t), y: H - 10, "text-anchor": "middle", class: "tick" });
    lbl.textContent = new Date(t).toLocaleDateString(undefined, { month: "short", year: "2-digit" });
    svg.append(lbl);
  }

  // Solid crisp trend line
  if (points.length > 1) {
    const d = "M" + points.map((p, i) => `${xs(times[i]).toFixed(1)},${ys(vals[i]).toFixed(1)}`).join(" L");
    svg.append(svgNode("path", { d, class: "series-line" }));
  }

  // Floating pop-up element (hidden until a specific point is tapped/selected)
  let activeIdx = null;
  let popoverEl = null;
  const circleEls = [];
  const pillEls = [];

  const hidePopover = () => {
    activeIdx = null;
    if (popoverEl) { popoverEl.remove(); popoverEl = null; }
    circleEls.forEach((c) => c.classList.remove("selected"));
    pillEls.forEach((b) => b.classList.remove("active"));
  };

  const showPopover = (idx) => {
    if (activeIdx === idx && popoverEl) {
      hidePopover();
      return;
    }
    hidePopover();
    activeIdx = idx;
    const p = points[idx];
    const cx = xs(times[idx]), cy = ys(vals[idx]);
    const zInfo = dz ? zoneOf(vals[idx], dz) : { c: "green", label: "Recorded" };
    const valStr = `${fmtVal(conv(p.value_canonical), p.qualifier)}${opts.unit ? " " + opts.unit : ""}`;

    if (circleEls[idx]) circleEls[idx].classList.add("selected");
    if (pillEls[idx]) pillEls[idx].classList.add("active");

    const xPct = (cx / W) * 100;
    const yPct = (cy / H) * 100;
    // Clamp horizontal center so the floating card stays inside the chart bounds
    const clampedX = Math.max(26, Math.min(74, xPct));
    const arrowPct = Math.max(12, Math.min(88, 50 + (xPct - clampedX) * 1.4));
    const placeBelow = yPct < 22;

    const pop = el("div", {
      class: "chart-floating-popover" + (placeBelow ? " below" : ""),
      style: `left:${clampedX.toFixed(1)}%;top:${(placeBelow ? yPct + 8 : yPct - 7).toFixed(1)}%;--arrow-left:${arrowPct.toFixed(1)}%;`,
      onclick: (e) => e.stopPropagation(),
    }, [
      el("div", { class: "cfp-top" }, [
        el("span", { class: "cfp-date" }, fmtDate(p.taken_at)),
        el("button", { class: "cfp-close", "aria-label": "Close popup", onclick: hidePopover }, "✕"),
      ]),
      el("div", { style: "display:flex;align-items:center;gap:8px;margin-top:4px;flex-wrap:wrap;" }, [
        el("span", { class: "cfp-val " + zInfo.c }, valStr),
        el("span", { class: "status-badge " + (BADGE_CLASS[zInfo.c] || "na"), style: "font-size:11px;padding:2px 8px;" }, zInfo.label),
      ]),
      p.lab_name || p.document_filename ? el("div", { class: "cfp-meta" }, p.lab_name || p.document_filename) : null,
      p.document_id ? el("button", {
        class: "cfp-link",
        onclick: () => {
          if (typeof openDocumentPdf === "function") openDocumentPdf(p.document_id, p.source_page || 1);
          else window.open(`/api/documents/${p.document_id}/file${p.source_page ? "#page=" + p.source_page : ""}`, "_blank");
        },
      }, "View PDF →") : null,
    ].filter(Boolean));

    stage.append(pop);
    popoverEl = pop;
  };

  // Click empty chart background to dismiss floating pop-up
  svg.addEventListener("click", (e) => {
    if (!e.target.closest(".pt-group")) hidePopover();
  });

  // Points with 48px touch hit halos
  points.forEach((p, i) => {
    const isLast = i === points.length - 1;
    const cx = xs(times[i]), cy = ys(vals[i]);
    const zc = dz ? zoneOf(vals[i], dz).c : "green";

    const ptGroup = svgNode("g", {
      class: "pt-group",
      role: "button",
      tabindex: "0",
      "aria-label": `${fmtDate(p.taken_at)}: ${fmtVal(conv(p.value_canonical), p.qualifier)} ${opts.unit || ""}`,
    });

    if (isLast) ptGroup.append(svgNode("circle", { cx, cy, r: narrow ? 13 : 11, class: "pt-halo " + zc }));
    const c = svgNode("circle", { cx, cy, r: isLast ? 7.5 : 6, class: "pt " + zc + (isLast ? " latest" : "") });
    circleEls.push(c);
    ptGroup.append(c);

    // Large invisible 48px touch target halo
    const hit = svgNode("circle", { cx, cy, r: 22, class: "pt-hit-halo" });
    ptGroup.append(hit);

    ptGroup.addEventListener("click", (e) => { e.stopPropagation(); showPopover(i); });
    ptGroup.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showPopover(i); }
    });
    svg.append(ptGroup);
  });

  stage.append(svg);

  // Compact visual recent-readings pill strip right below the chart (tap any pill to pop up that point)
  if (points.length >= 1) {
    const strip = el("div", { class: "chart-recent-strip" });
    const recentIndices = points.map((_, i) => i).reverse().slice(0, 6);
    for (const idx of recentIndices) {
      const p = points[idx];
      const dShort = new Date(p.taken_at).toLocaleDateString(undefined, { month: "short", year: "2-digit" });
      const valShort = `${fmtVal(conv(p.value_canonical), p.qualifier)}`;
      const pill = el("button", {
        class: "chart-recent-pill",
        onclick: (e) => { e.stopPropagation(); showPopover(idx); },
      }, `${dShort} · ${valShort}`);
      pillEls[idx] = pill;
      strip.append(pill);
    }
    stage.append(strip);
  }

  return stage;
}

// unit conversion for a test type in the frontend (from canonical to display unit)
function converter(testType, displayUnit) {
  const conv = testType.conversions || {};
  const canon = testType.canonical_unit;
  if (!displayUnit || norm(displayUnit) === norm(canon)) return (v) => v;
  // find spec: canonical = raw*f + o  ->  raw = (canonical - o)/f
  for (const [u, spec] of Object.entries(conv)) {
    if (norm(u) === norm(displayUnit)) {
      const f = spec.factor ?? 1, o = spec.offset ?? 0;
      return (v) => (v - o) / f;
    }
  }
  return (v) => v;
}
const norm = (u) => (u || "").toLowerCase().replace(/[µμ]/g, "u").replace(/\s/g, "");
function unitOptions(t) {
  const set = new Set([t.canonical_unit, ...Object.keys(t.conversions || {})]);
  return [...set];
}

function askDuplicateDecision(duplicates) {
  return new Promise((resolve) => {
    const d = duplicates || [];
    const listItems = d.map(x => el("li", {}, [
      el("strong", {}, x.name),
      `: ${fmtNum(x.value)} ${x.unit || ""} on `,
      el("span", { class: "muted-inline" }, fmtDate(x.date))
    ]));
    
    const bodyText = el("div", {}, [
      el("p", { class: "modal-lead" },
        `${d.length} result${d.length > 1 ? "s are" : " is"} already saved with the same date and value:`
      ),
      el("ul", { class: "modal-list" }, listItems),
      el("p", { class: "modal-lead" }, d.length > 1
        ? "You can skip them and save only the new results."
        : "You can skip it and save only the new results."),
    ]);

    // The safe action is the primary one and is what Enter/tap lands on. Saving a
    // second copy is possible but has to be chosen deliberately.
    const actions = [
      el("button", {
        class: "btn btn-quiet",
        onclick: () => { closeModal(); resolve("cancel"); }
      }, "Cancel"),
      el("button", {
        class: "btn btn-quiet",
        onclick: () => { closeModal(); resolve("duplicate"); }
      }, "Keep both"),
      el("button", {
        class: "btn btn-primary",
        onclick: () => { closeModal(); resolve("ignore"); }
      }, `Skip ${d.length > 1 ? "duplicates" : "duplicate"}`),
    ];

    openModal("Some results are already saved", [bodyText], actions);
  });
}

// Commit results, but if the server reports duplicates (same date + value
// already on file), ask the user before forcing them in. Returns the final
// commit response, or {cancelled:true} if the user declined the override.
async function commitResults(body) {
  let res = await api("/results/commit", { method: "POST", body });
  if (res.needs_confirmation) {
    const decision = await askDuplicateDecision(res.duplicates);
    if (decision === "cancel") {
      return { cancelled: true };
    } else if (decision === "ignore") {
      res = await api("/results/commit", { method: "POST", body: { ...body, ignore_duplicates: true } });
    } else if (decision === "duplicate") {
      res = await api("/results/commit", { method: "POST", body: { ...body, force: true } });
    }
  }
  return res;
}

// ---------------- data loading ----------------
async function loadCore() {
  [state.members, state.testTypes, state.access] = await Promise.all([
    api("/members"), api("/test-types"), api("/access"),
  ]);
  // If the active member just disappeared (e.g. this device locked, or someone
  // else's device never had the PIN), fall back to the first visible member
  // rather than showing an empty page for a member that no longer resolves.
  if (!state.members.some((m) => m.id === state.activeMember)) {
    state.activeMember = state.members[0]?.id || null;
  }
}

// ---------------- rendering ----------------
const initials = (name) => (name || "?").trim().slice(0, 1).toUpperCase();

function renderSidebar() {
  const nav = $("#member-nav");
  nav.innerHTML = "";
  for (const m of state.members) {
    nav.append(el("button", {
      class: "member-item" + (m.id === state.activeMember && state.view === "overview" ? " active" : ""),
      onclick: () => { navigateTo("overview", { activeMember: m.id }); },

    }, [el("span", { class: "avatar", style: `background:${m.color || "#5c554e"}` }, initials(m.name)), m.name]));
  }
}

// A single quiet chip, present only once a PIN exists anywhere in the household
// — never shown on a fresh install, so a device that will never unlock (a
// parent's phone) sees nothing extra at all until the day someone sets one up,
// and even then it's a one-line "Unlock" toggle, not a login wall.
function renderLockBtn() {
  const btn = document.getElementById("sidebar-lock-btn");
  if (!btn) return;
  
  if (!state.access.has_pin) {
    btn.style.setProperty("display", "none", "important");
    return;
  }
  
  btn.style.removeProperty("display");
  const locked = !state.access.unlocked;
  
  btn.innerHTML = "";
  const icoSpan = el("span", { class: "ico" }, locked ? "🔒" : "🔓");
  const textNode = document.createTextNode(locked ? " Unlock" : " Lock");
  btn.append(icoSpan, textNode);
  
  btn.onclick = (e) => {
    e.preventDefault();
    if (locked) {
      openUnlockModal();
    } else {
      lockDevice();
    }
  };
}

function renderMobileTopbar() {
  const bar = document.getElementById("mobile-topbar");
  if (!bar) return;
  bar.innerHTML = "";

  const active = state.members.find((m) => m.id === state.activeMember) || state.members[0];
  const switcherWrap = el("div", { class: "mobile-switcher-wrap" });
  let menuOpen = false;
  let menuEl = null;

  const closeMenu = () => {
    menuOpen = false;
    if (menuEl) { menuEl.remove(); menuEl = null; }
    document.removeEventListener("click", onDocClick);
  };
  const onDocClick = (e) => {
    if (!switcherWrap.contains(e.target)) closeMenu();
  };

  const switcherBtn = el("button", {
    class: "mobile-switcher-btn",
    "aria-haspopup": "menu",
    onclick: (e) => {
      e.stopPropagation();
      if (menuOpen) { closeMenu(); return; }
      menuOpen = true;
      menuEl = el("div", { class: "mobile-switcher-menu", role: "menu" }, [
        ...state.members.map((m) => el("button", {
          class: "member-item" + (m.id === state.activeMember ? " active" : ""),
          onclick: () => { closeMenu(); navigateTo("overview", { activeMember: m.id }); },
        }, [
          el("span", { class: "avatar", style: `background:${m.color || "#5c554e"}` }, initials(m.name)),
          el("span", {}, m.name),
        ])),
        el("button", {
          class: "ghost-btn",
          onclick: () => { closeMenu(); openAddMember(); },
        }, "＋ Add family member"),
      ]);
      switcherWrap.append(menuEl);
      setTimeout(() => document.addEventListener("click", onDocClick), 0);
    },
  }, active ? [
    el("span", { class: "avatar", style: `background:${active.color || "#00796b"}` }, initials(active.name)),
    el("span", { class: "mobile-switcher-name" }, active.name),
    el("span", { style: "font-size:13px;opacity:0.7" }, "▾"),
  ] : [
    el("span", {}, "🩸 Rakta Charitra"),
  ]);
  switcherWrap.append(switcherBtn);

  const actions = el("div", { class: "mobile-topbar-actions" });
  if (state.access && state.access.has_pin) {
    const locked = !state.access.unlocked;
    actions.append(el("button", {
      class: "mobile-icon-btn",
      "aria-label": locked ? "Unlock private profiles" : "Lock private profiles",
      onclick: () => locked ? openUnlockModal() : lockDevice(),
    }, locked ? "🔒" : "🔓"));
  }
  const app = getStoredAppearance();
  const dark = document.documentElement.classList.contains("dark");
  actions.append(el("button", {
    class: "mobile-icon-btn",
    "aria-label": "Switch light or dark theme",
    onclick: () => {
      const next = app === "auto" ? "light" : (app === "light" ? "dark" : "auto");
      setAppearance(next);
    },
  }, app === "auto" ? "🌓" : (dark ? "🌙" : "☀️")));

  bar.append(switcherWrap, actions);
}

function renderAskAiFab() {
  const root = document.getElementById("fab-root");
  if (!root) return;
  root.innerHTML = "";
  const member = state.members.find((m) => m.id === state.activeMember) || state.members[0];
  if (!member) return;
  const showViews = ["overview", "detail", "household", "documents"];
  if (!showViews.includes(state.view)) return;
  root.append(el("button", {
    class: "ask-ai-fab",
    "aria-label": `Ask AI about ${member.name}'s lab results`,
    onclick: () => openAsk(member),
  }, [
    el("span", { class: "ask-ai-fab-ico" }, "✦"),
    el("span", {}, "Ask AI"),
  ]));
}

function render() {
  renderSidebar();
  renderLockBtn();
  renderMobileTopbar();
  renderAskAiFab();
  const main = $("#main");
  main.innerHTML = "";
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  if (state.view === "household") renderHousehold(main);
  else if (state.view === "overview") renderOverview(main);
  else if (state.view === "detail") renderDetail(main);
  else if (state.view === "upload") renderUpload(main);
  else if (state.view === "documents") renderDocuments(main);
  else if (state.view === "review-doc") renderReviewDoc(main);
  else if (state.view === "settings") renderSettings(main);
  else if (state.view === "report") renderReport(main);
}

// ---------------- whole-member AI health analysis ----------------
const SEVERITY = {
  urgent: { cls: "sev-urgent", label: "Urgent", icon: "🔴" },
  monitor: { cls: "sev-monitor", label: "Monitor", icon: "🟡" },
  minor: { cls: "sev-minor", label: "Minor", icon: "⚪" },
};
// Direction carries the clinical weight, so it gets the clinical palette:
// red = getting worse, yellow = holding, green = getting better. "new" and
// "not enough history" stay neutral grey — they are an absence of a trend, not
// a steady one, and colouring them yellow would overstate what we know.
const TREND = {
  worsening: { cls: "bad", arrow: "↘", label: "worsening" },
  improving: { cls: "good", arrow: "↗", label: "improving" },
  stable: { cls: "warn", arrow: "→", label: "stable" },
  new: { cls: "flat", arrow: "•", label: "new" },
  insufficient: { cls: "flat", arrow: "·", label: "not enough history" },
};
// How sure the model is about a cross-panel pattern. Deliberately NOT the
// status palette: green/amber/red mean clinical status everywhere else in this
// app, and a tentative pattern is not a mild illness. Neutral weights instead.
const CONFIDENCE = {
  strong:    { cls: "conf-strong",    label: "Strong signal" },
  moderate:  { cls: "conf-moderate",  label: "Moderate signal" },
  tentative: { cls: "conf-tentative", label: "Tentative — worth checking" },
};
// Plain-English names for the pattern taxonomy the prompt uses.
const PATTERN_LABEL = {
  within_range_drift: "Drifting within the normal range — never flagged by a lab",
  cross_panel: "Spans panels that were ordered separately",
  ratio: "A ratio the lab doesn't print",
  medication: "Possible medication interaction",
  discordance: "Markers that usually move together are diverging",
  temporal: "One marker shifting after another",
};
// A marker name as written by the AI, turned into a chip you can trace.
//
// The analysis names markers as free text, so the name has to be resolved back
// to a catalog test before it can link anywhere. A name that doesn't resolve
// stays an inert chip rather than a dead link — and is itself worth noticing,
// since it means the model named something not in the catalog.
function markerChip(name, member) {
  const wanted = String(name || "").trim().toLowerCase();
  const tt = (state.testTypes || []).find(
    (t) => (t.name || "").trim().toLowerCase() === wanted
  ) || (state.testTypes || []).find(
    (t) => (t.aliases || []).some((a) => String(a).trim().toLowerCase() === wanted)
  );
  if (!tt || !member) return el("span", { class: "marker-chip" }, name);
  return el("button", {
    class: "marker-chip marker-chip-link",
    title: `Where did ${tt.name} come from?`,
    onclick: () => openMarkerProvenance(member, tt),
  }, [name, el("span", { class: "marker-chip-caret" }, "›")]);
}

// Every reading of one marker, and the report each came from.
async function openMarkerProvenance(member, tt) {
  const body = el("div", {}, el("p", { class: "settings-note" },
    [el("span", { class: "spinner" }), " Tracing readings…"]));
  openModal(tt.name, [body], [el("button", { class: "btn", onclick: closeModal }, "Close")]);

  let data;
  try {
    data = await api(`/members/${member.id}/markers/${tt.id}/provenance`);
  } catch (e) {
    body.innerHTML = "";
    body.append(el("div", { class: "warn" }, "Couldn't load: " + e.message));
    return;
  }

  body.innerHTML = "";
  if (!data.readings.length) {
    body.append(el("div", { class: "empty" }, "No readings on file for this marker."));
    return;
  }
  // Worth stating plainly: the date is not independent evidence. It was read
  // off the PDF by the AI at import, and the report date, every reading in that
  // report and even the stored filename all inherit that one reading. So if a
  // date looks wrong, nothing on this screen can confirm it — only the PDF can.
  body.append(el("p", { class: "settings-note" },
    `${data.readings.length} reading${data.readings.length === 1 ? "" : "s"} on file. ` +
    "Each date was read off the report by AI at import, and every reading in a report shares it — " +
    "so if a date looks wrong, open the original to check it against the page."));

  const list = el("div", { class: "prov-list" });
  for (const r of data.readings) {
    const val = r.value_canonical !== null && r.value_canonical !== undefined
      ? `${fmtVal(r.value_canonical, r.qualifier)} ${data.canonical_unit || ""}`.trim()
      : (r.value_text || "—");
    const rows = [
      el("div", { class: "prov-head" }, [
        el("span", { class: "prov-date" }, fmtDate(r.taken_at)),
        el("span", { class: "prov-value" }, val + (r.flag ? ` (${r.flag})` : "")),
      ]),
    ];
    if (r.document_id) {
      rows.push(el("div", { class: "prov-source" }, [
        el("span", {}, r.filename || "Report"),
        r.lab_name ? el("span", { class: "prov-dim" }, " · " + r.lab_name) : null,
        r.page_number ? el("span", { class: "prov-dim" }, ` · page ${r.page_number}`) : null,
        r.auto_imported ? el("span", { class: "prov-dim" }, " · imported automatically") : null,
      ].filter(Boolean)));
      // The check that answers "why does it say January 2025?" — the reading's
      // date against the date on the document it came from.
      if (r.date_matches_document === false) {
        rows.push(el("div", { class: "prov-mismatch" },
          `This reading is dated ${fmtDate(r.taken_at)} but its report is dated ${fmtDate(r.report_date)}.`));
      }
      rows.push(el("div", { class: "prov-actions" }, [
        el("button", { class: "btn btn-sm",
          onclick: () => openDocumentFile(r.document_id, r.page_number) }, "Open source PDF"),
      ]));
    } else {
      rows.push(el("div", { class: "prov-source prov-dim" }, "Entered manually — no source report."));
    }
    list.append(el("div", { class: "prov-row" }, rows));
  }
  body.append(list);
}

// A small labelled chip for one trend horizon; null when the direction is unknown.
function trendChip(horizon, dir) {
  const t = TREND[dir];
  if (!t) return null;
  return el("span", { class: "trend-chip trend-" + t.cls }, `${horizon}: ${t.arrow} ${t.label}`);
}

async function renderHealthAnalysis(mount, member) {
  mount.innerHTML = "";
  let data;
  try { data = await api(`/members/${member.id}/analysis`); }
  catch { return; }              // locked or error — stay quiet, not a blocker
  if (!data.has_data) return;

  const card = el("div", { class: "analysis-card" });
  mount.append(card);

  const generate = async () => {
    card.innerHTML = "";
    card.append(el("div", { class: "analysis-loading" }, [
      el("span", { class: "spinner" }),
      el("div", {}, [
        el("div", { style: "font-weight:600" }, "Analyzing the full picture…"),
        el("div", { class: "page-sub", style: "margin:4px 0 0" }, `Reading all ${data.marker_count || ""} biomarkers and their history. This usually takes a few minutes — you can leave this page and come back.`),
      ]),
    ]));
    try {
      const fresh = await api(`/members/${member.id}/analysis`, { method: "POST", body: {} });
      renderAnalysisBody(card, fresh, member, generate);
    } catch (e) {
      card.innerHTML = "";
      card.append(el("div", { class: "analysis-head" }, el("div", { class: "analysis-title" }, "🩺 Full Health Analysis")));
      card.append(el("div", { class: "warn", style: "margin-top:10px" }, "Couldn't generate the analysis: " + e.message));
      card.append(el("button", { class: "btn", style: "margin-top:12px", onclick: generate }, "Try again"));
    }
  };

  if (!data.analysis) {
    if (isNarrow()) {
      card.style.padding = "0";
      card.style.background = "none";
      card.style.border = "none";
      card.style.boxShadow = "none";
      card.append(el("div", { class: "analysis-collapsed-bar", style: "cursor:default;" }, [
        el("div", { class: "analysis-collapsed-left" }, [
          el("span", { style: "font-size:20px;flex:none;" }, "🩺"),
          el("div", { class: "analysis-collapsed-title" }, "AI Health Summary"),
        ]),
        el("button", { class: "btn btn-primary btn-sm", onclick: generate }, "✨ Analyze"),
      ]));
      return;
    }
    // Never generated — a clear one-tap call to action.
    card.append(
      el("div", { class: "analysis-head" }, el("div", { class: "analysis-title" }, "🩺 Full Health Analysis")),
      el("p", { class: "page-sub", style: "margin:6px 0 14px" }, "Let AI review every biomarker and its full history together — spotting trends, cross-marker patterns, and anything worth discussing with a doctor."),
      el("button", { class: "btn btn-primary", onclick: generate }, "✨ Analyze all results"),
    );
    return;
  }
  renderAnalysisBody(card, data, member, generate);
}

function renderAnalysisBody(card, data, member, regenerate) {
  card.innerHTML = "";
  const a = data.analysis || {};

  // On mobile phones, keep the primary overview strictly visual & above the fold:
  // collapse the long-form AI prose into a single tappable bar by default.
  if (isNarrow() && !card.dataset.expanded) {
    const problems = Array.isArray(a.problem_areas) ? a.problem_areas : [];
    const summaryHint = a.headline
      ? a.headline
      : (problems.length ? `${problems.length} area${problems.length > 1 ? "s" : ""} noted — tap to read` : "All clear — tap to read full notes");
    const bar = el("button", {
      class: "analysis-collapsed-bar",
      onclick: () => {
        card.dataset.expanded = "1";
        renderAnalysisBody(card, data, member, regenerate);
      },
    }, [
      el("div", { class: "analysis-collapsed-left" }, [
        el("span", { style: "font-size:20px;flex:none;" }, "🩺"),
        el("div", { style: "min-width:0;" }, [
          el("div", { class: "analysis-collapsed-title" }, "Full Health Analysis"),
          el("div", { class: "analysis-collapsed-sub" }, summaryHint),
        ]),
      ]),
      el("span", { style: "font-weight:700;color:var(--accent);flex:none;" }, "Read ▾"),
    ]);
    card.style.padding = "0";
    card.style.background = "none";
    card.style.border = "none";
    card.style.boxShadow = "none";
    card.append(bar);
    return;
  }
  card.style.padding = "";
  card.style.background = "";
  card.style.border = "";
  card.style.boxShadow = "";

  const genLabel = data.generated_at ? `Generated ${fmtDateTime(data.generated_at)}` : "";
  const headRight = el("div", { style: "display:flex;gap:8px;align-items:center;" }, [
    el("button", { class: "btn btn-sm", onclick: regenerate }, "↻ Regenerate"),
    isNarrow() ? el("button", {
      class: "btn btn-sm",
      onclick: () => { delete card.dataset.expanded; renderAnalysisBody(card, data, member, regenerate); },
    }, "Hide ▴") : null,
  ].filter(Boolean));
  card.append(el("div", { class: "analysis-head" }, [
    el("div", {}, [
      el("div", { class: "analysis-title" }, "🩺 Full Health Analysis"),
      genLabel ? el("div", { class: "page-sub", style: "margin-top:2px;font-size:13px" }, genLabel) : null,
    ]),
    headRight,
  ]));

  if (data.stale) {
    card.append(el("div", { class: "analysis-stale" }, [
      "New results have been added since this analysis. ",
      el("button", { class: "linkish", onclick: regenerate }, "Regenerate"),
    ]));
  }

  if (a.headline) card.append(el("p", { class: "analysis-headline" }, a.headline));

  // Problem areas — ranked, color-coded by severity.
  const problems = Array.isArray(a.problem_areas) ? a.problem_areas : [];
  if (problems.length) {
    card.append(el("div", { class: "analysis-section-label" }, "Areas to look at"));
    for (const p of problems) {
      const sev = SEVERITY[p.severity] || SEVERITY.minor;
      // New schema splits trend into recent/long-term; fall back to the old
      // single `trend` field for analyses cached before this change.
      const recent = p.recent_trend || p.trend;
      const longTerm = p.long_term_trend;
      const trendChips = [trendChip("Recent", recent), trendChip("Long-term", longTerm)].filter(Boolean);
      const block = el("div", { class: "problem-card " + sev.cls }, [
        el("div", { class: "problem-head" }, [
          el("span", { class: "problem-title" }, p.title || "Concern"),
          el("span", { class: "sev-pill" }, `${sev.icon} ${sev.label}`),
        ]),
        trendChips.length ? el("div", { class: "trend-chips" }, trendChips) : null,
        p.explanation ? el("p", { class: "problem-body" }, p.explanation) : null,
        p.trend_note ? el("p", { class: "trend-note" }, "📈 " + p.trend_note) : null,
        Array.isArray(p.markers) && p.markers.length
          ? el("div", { class: "problem-markers" }, p.markers.map((m) => markerChip(m, member)))
          : null,
        Array.isArray(p.actions) && p.actions.length
          ? el("ul", { class: "problem-actions" }, p.actions.map((s) => el("li", {}, s)))
          : null,
      ].filter(Boolean));
      card.append(block);
    }
  } else {
    card.append(el("div", { class: "analysis-allclear" }, "✓ No specific concerns flagged in this review."));
  }

  // Cross-panel correlations — patterns that span panels, years or labs, which
  // no single visit puts on one page. Rendered distinctly from "areas to look
  // at": these are observations to raise, not established problems, so each one
  // shows its evidence and its confidence rather than a severity.
  const correlations = Array.isArray(a.correlations) ? a.correlations : [];
  if (correlations.length) {
    card.append(el("div", { class: "analysis-section-label" }, "Patterns across your full history"));
    card.append(el("p", { class: "analysis-section-note" },
      "Your records span several panels and years. These are connections that show up across the whole picture rather than on any one report — worth raising with your doctor, who has the examination and symptoms this cannot see."));
    for (const c of correlations) {
      const conf = CONFIDENCE[c.confidence] || CONFIDENCE.tentative;
      card.append(el("div", { class: "correlation-card" }, [
        el("div", { class: "correlation-head" }, [
          el("div", { class: "correlation-title" }, c.title || ""),
          el("span", { class: "conf-chip " + conf.cls }, conf.label),
        ]),
        PATTERN_LABEL[c.pattern]
          ? el("div", { class: "correlation-kind" }, PATTERN_LABEL[c.pattern]) : null,
        Array.isArray(c.markers) && c.markers.length
          ? el("div", { class: "problem-markers" },
              c.markers.map((m) => markerChip(m, member))) : null,
        c.interpretation ? el("p", { class: "problem-body" }, c.interpretation) : null,
        // The numbers behind the claim. Shown, not hidden: a pattern assembled
        // from readings years apart is only trustworthy if you can see them.
        c.evidence ? el("div", { class: "correlation-evidence" }, c.evidence) : null,
        c.why_easy_to_miss
          ? el("div", { class: "correlation-missed" }, [
              el("span", { class: "correlation-missed-label" }, "Why it's easy to miss: "),
              el("span", {}, c.why_easy_to_miss),
            ]) : null,
        c.ask_doctor
          ? el("div", { class: "correlation-ask" }, [
              el("span", { class: "correlation-ask-label" }, "Ask your doctor: "),
              el("span", {}, c.ask_doctor),
            ]) : null,
      ].filter(Boolean)));
    }
  }

  // Trends — each marker gets a short-term and a long-term horizon (with
  // fallback to the pre-split `direction` field for older cached analyses).
  const trends = Array.isArray(a.trends) ? a.trends : [];
  if (trends.length) {
    card.append(el("div", { class: "analysis-section-label" }, "Trends over time (recent vs. long-term)"));
    const list = el("div", { class: "trend-list" });
    for (const t of trends) {
      const recent = t.recent_trend || t.direction;
      const chips = [trendChip("Recent", recent), trendChip("Long-term", t.long_term_trend)].filter(Boolean);
      list.append(el("div", { class: "trend-row" }, [
        el("div", { class: "trend-row-head" }, [
          el("strong", {}, t.marker || ""),
          ...chips,
        ]),
        t.detail ? el("div", { class: "trend-detail" }, t.detail) : null,
      ].filter(Boolean)));
    }
    card.append(list);
  }

  // Positives
  const positives = Array.isArray(a.positives) ? a.positives : [];
  if (positives.length) {
    card.append(el("div", { class: "analysis-section-label" }, "What's going well"));
    card.append(el("ul", { class: "positive-list" }, positives.map((s) => el("li", {}, s))));
  }

  // Doctor questions
  const dq = Array.isArray(a.doctor_questions) ? a.doctor_questions : [];
  if (dq.length) {
    card.append(el("div", { class: "analysis-section-label" }, "Questions for your doctor"));
    card.append(el("ul", { class: "doctor-list" }, dq.map((s) => el("li", {}, s))));
  }

  if (a.age_context) {
    card.append(el("div", { class: "analysis-section-label" }, "In the context of age"));
    card.append(el("p", { class: "problem-body", style: "margin:0" }, a.age_context));
  }

  // Tests that would settle a question raised above — the useful inverse of the
  // findings, and something only a full-history view can identify.
  const gaps = Array.isArray(a.data_gaps) ? a.data_gaps : [];
  if (gaps.length) {
    card.append(el("div", { class: "analysis-section-label" }, "Worth measuring next time"));
    card.append(el("ul", { class: "doctor-list" }, gaps.map((s) => el("li", {}, s))));
  }

  card.append(el("p", { class: "analysis-disclaimer" }, a.disclaimer || "This is an automated summary, not a medical diagnosis. Always consult a clinician."));
}

async function renderOverview(main) {
  if (!state.activeMember) {
    main.append(el("div", { class: "card empty-card empty" }, [
      el("span", { class: "empty-icon" }, "👋"),
      el("div", {}, "No family members yet."),
      el("div", { style: "margin-top:14px" }, el("button", { class: "btn btn-primary", onclick: openAddMember }, "＋ Add your first member")),
    ]));
    return;
  }
  const member = state.members.find((m) => m.id === state.activeMember);
  const meta = memberMeta(member);
  main.append(el("div", { class: "page-head" }, [
    el("div", {}, [
      el("h1", { class: "page-title" }, member.name),
      el("p", { class: "page-sub" }, "Lab results overview" + (meta ? " · " + meta : "")),
    ]),
    el("div", { class: "head-actions overview-head-desktop-only" }, [
      el("button", { class: "btn", onclick: () => openEditMember(member) }, "✎ Edit"),
      el("button", { class: "btn", onclick: () => openMemberHistory(member.id) }, "📁 Reports History"),
      el("button", { class: "btn", onclick: () => { navigateTo("report", { _report: { member } }); } }, "🖨 Doctor report"),
      el("button", { class: "btn", onclick: () => { navigateTo("upload"); } }, "＋ Add results"),
      el("button", { class: "btn btn-primary", onclick: () => openAsk(member) }, "✨ Ask AI"),
    ]),
  ]));

  const infoBarItems = [];
  if (member.medical_info && member.medical_info.trim()) {
    infoBarItems.push(el("div", { class: "info-bar-item" }, [
      el("strong", {}, "Medical History: "),
      el("span", {}, member.medical_info.trim())
    ]));
  }
  if (member.medications && member.medications.trim()) {
    infoBarItems.push(el("div", { class: "info-bar-item" }, [
      el("strong", {}, "Current Medications: "),
      el("span", {}, member.medications.trim())
    ]));
  }
  if (infoBarItems.length > 0) {
    main.append(el("div", { class: "member-info-bar" }, infoBarItems));
  }
  const skeletonMount = el("div", { class: "cat-body", style: "margin-top: 18px;" }, [
    el("div", { class: "skeleton-card" }, [
      el("div", { style: "display:flex;justify-content:space-between;align-items:center;" }, [
        el("div", { class: "skeleton skeleton-line title" }),
        el("div", { class: "skeleton skeleton-badge" }),
      ]),
      el("div", { class: "skeleton skeleton-line short" }),
      el("div", { class: "skeleton skeleton-bar", style: "margin-top:6px;" }),
    ]),
    el("div", { class: "skeleton-card" }, [
      el("div", { style: "display:flex;justify-content:space-between;align-items:center;" }, [
        el("div", { class: "skeleton skeleton-line title" }),
        el("div", { class: "skeleton skeleton-badge" }),
      ]),
      el("div", { class: "skeleton skeleton-line short" }),
      el("div", { class: "skeleton skeleton-bar", style: "margin-top:6px;" }),
    ]),
    el("div", { class: "skeleton-card" }, [
      el("div", { style: "display:flex;justify-content:space-between;align-items:center;" }, [
        el("div", { class: "skeleton skeleton-line title" }),
        el("div", { class: "skeleton skeleton-badge" }),
      ]),
      el("div", { class: "skeleton skeleton-line short" }),
      el("div", { class: "skeleton skeleton-bar", style: "margin-top:6px;" }),
    ]),
    el("div", { class: "skeleton-card" }, [
      el("div", { style: "display:flex;justify-content:space-between;align-items:center;" }, [
        el("div", { class: "skeleton skeleton-line title" }),
        el("div", { class: "skeleton skeleton-badge" }),
      ]),
      el("div", { class: "skeleton skeleton-line short" }),
      el("div", { class: "skeleton skeleton-bar", style: "margin-top:6px;" }),
    ]),
  ]);
  main.append(skeletonMount);

  const summary = await api(`/members/${member.id}/summary`);
  skeletonMount.remove();

  if (!summary.length) {
    main.append(el("div", { class: "card empty-card empty" }, [
      el("span", { class: "empty-icon" }, "🧫"),
      el("div", {}, `No results for ${member.name} yet.`),
      el("div", { style: "margin-top:6px;font-size:13.5px" }, "Upload a lab report and AI will extract the values — or type results in manually."),
      el("div", { style: "margin-top:16px" }, el("button", { class: "btn btn-primary", onclick: () => { navigateTo("upload"); } }, "＋ Add results")),
    ]));
    return;
  }
  // Compute clinical status totals right away for the Visual Health Snapshot
  const totals = { red: 0, amber: 0, green: 0 };
  for (const s of summary) { const st = statusOf(s); if (totals[st] != null) totals[st]++; }
  const attnTotal = totals.red + totals.amber;

  // Senior-friendly Visual Health Snapshot (2 big color-coded tiles above the fold)
  const snapshotGrid = el("div", { class: "senior-snapshot-grid" });
  main.append(snapshotGrid);

  // Whole-member AI analysis (collapsed by default on mobile so biomarkers stay above the fold)
  const analysisMount = el("div");
  main.append(analysisMount);
  renderHealthAnalysis(analysisMount, member);

  // Search + Expand/Collapse All toggle in toolbar.
  const search = el("input", { type: "text", placeholder: "Search biomarkers…", value: state.search || "" });
  search.addEventListener("input", () => { state.search = search.value; paint(); });

  const toggleAllBtn = el("button", { class: "expand-all-btn", onclick: () => {
    const q = (state.search || "").trim().toLowerCase();
    const flt = state.statusFilter;
    let rows = q ? summary.filter((s) => s.name.toLowerCase().includes(q)) : summary.slice();
    if (flt === "attn") rows = rows.filter((s) => ["red", "amber"].includes(statusOf(s)));
    else if (flt) rows = rows.filter((s) => statusOf(s) === flt);
    const byCat = {};
    for (const s of rows) (byCat[s.category || "Other"] ||= []).push(s);
    const cats = Object.keys(byCat);
    const allOpen = cats.every((cat) => !state.collapsed[cat]);
    for (const cat of cats) state.collapsed[cat] = allOpen;
    paint();
  } }, "⇲ Expand All");

  main.append(el("div", { class: "toolbar" }, [
    el("div", { class: "search-box" }, [el("span", { class: "mag" }, "⌕"), search]),
    toggleAllBtn,
  ]));

  // Overall status filter pills
  const summaryStrip = el("div", { class: "status-summary" });
  const chip = (key, cls, text) => el("button", {
    class: `filter-pill ${cls}` + (state.statusFilter === key ? " active" : ""),
    onclick: () => { state.statusFilter = state.statusFilter === key ? null : key; paint(); },
  }, text);
  main.append(summaryStrip);

  const jumpRail = el("div", { class: "cat-jump-rail" });
  main.append(jumpRail);

  const listMount = el("div");
  main.append(listMount);

  function paint() {
    // Paint Senior-Friendly Visual Health Snapshot tiles
    snapshotGrid.innerHTML = "";
    snapshotGrid.append(
      el("button", {
        class: "senior-stat-tile attn" + (state.statusFilter === "attn" ? " active" : ""),
        onclick: () => { state.statusFilter = state.statusFilter === "attn" ? null : "attn"; paint(); },
      }, [
        el("span", { class: "senior-stat-ico" }, "⚠️"),
        el("div", {}, [
          el("div", { class: "senior-stat-num" }, String(attnTotal)),
          el("div", { class: "senior-stat-lbl" }, attnTotal === 1 ? "Needs Attention" : "Need Attention"),
        ]),
      ]),
      el("button", {
        class: "senior-stat-tile good" + (state.statusFilter === "green" ? " active" : ""),
        onclick: () => { state.statusFilter = state.statusFilter === "green" ? null : "green"; paint(); },
      }, [
        el("span", { class: "senior-stat-ico" }, "✓"),
        el("div", {}, [
          el("div", { class: "senior-stat-num" }, String(totals.green)),
          el("div", { class: "senior-stat-lbl" }, "Normal"),
        ]),
      ])
    );

    // Repaint the filter pills (active state) each time; hide zero counts.
    summaryStrip.innerHTML = "";
    if (totals.red) summaryStrip.append(chip("red", "out", `${totals.red} out of range`));
    if (totals.amber) summaryStrip.append(chip("amber", "borderline", `${totals.amber} borderline`));
    if (totals.green) summaryStrip.append(chip("green", "in", `${totals.green} in range`));

    listMount.innerHTML = "";
    jumpRail.innerHTML = "";
    const q = (state.search || "").trim().toLowerCase();
    const flt = state.statusFilter;
    let rows = q ? summary.filter((s) => s.name.toLowerCase().includes(q)) : summary.slice();
    if (flt === "attn") rows = rows.filter((s) => ["red", "amber"].includes(statusOf(s)));
    else if (flt) rows = rows.filter((s) => statusOf(s) === flt);
    if (!rows.length) {
      const msg = flt ? `No biomarkers are ${{ attn: "needing attention", red: "out of range", amber: "borderline", green: "in range" }[flt]}${q ? " matching your search" : ""}.` : "No biomarkers match your search.";
      listMount.append(el("div", { class: "overview-empty-cat" }, msg));
      toggleAllBtn.style.display = "none";
      return;
    }
    toggleAllBtn.style.display = "";

    const byCat = {};
    for (const s of rows) (byCat[s.category || "Other"] ||= []).push(s);
    const cats = Object.keys(byCat).sort((a, b) => (a === "Other") - (b === "Other") || a.localeCompare(b));

    const allOpen = cats.every((cat) => !state.collapsed[cat]);
    toggleAllBtn.textContent = allOpen ? "⇱ Collapse All" : "⇲ Expand All";

    // Build sticky category jump rail
    if (cats.length > 1) {
      for (const cat of cats) {
        const catCount = byCat[cat].length;
        const pill = el("button", {
          class: "cat-jump-pill",
          onclick: (e) => {
            e.preventDefault();
            state.collapsed[cat] = false;
            paint();
            const safeId = "cat-group-" + cat.toLowerCase().replace(/[^a-z0-9]/g, "-");
            const targetEl = document.getElementById(safeId);
            if (targetEl) {
              targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
            }
          }
        }, [
          el("span", {}, cat),
          el("span", { class: "cat-jump-count" }, String(catCount))
        ]);
        jumpRail.append(pill);
      }
    }

    for (const cat of cats) {
      const items = byCat[cat].sort((a, b) => a.name.localeCompare(b.name));
      const outN = items.filter((s) => statusOf(s) === "red").length;
      const borderN = items.filter((s) => statusOf(s) === "amber").length;
      const inN = items.filter((s) => statusOf(s) === "green").length;
      // Default: categories with an out-of-range result start expanded (review
      // first) — except the "Other" catch-all, which stays collapsed so it never
      // dumps a wall of ungrouped biomarkers.
      if (state.collapsed[cat] === undefined) state.collapsed[cat] = outN === 0 || cat === "Other";
      // A search or a status filter forces every matching group open.
      const open = q || flt ? true : !state.collapsed[cat];

      const safeId = "cat-group-" + cat.toLowerCase().replace(/[^a-z0-9]/g, "-");
      const header = el("button", {
        class: "cat-header" + (open ? " open" : ""),
        "aria-expanded": open ? "true" : "false",
        onclick: () => { state.collapsed[cat] = !state.collapsed[cat]; paint(); }
      }, [
        el("span", { class: "chev" }, "▶"),
        el("span", { class: "cat-name" }, cat),
        el("span", { class: "cat-count" }, `(${items.length} biomarker${items.length > 1 ? "s" : ""})`),
        el("span", { class: "spacer" }),
        outN ? el("span", { class: "count-pill out" }, `${outN} out of range`) : null,
        borderN ? el("span", { class: "count-pill borderline" }, `${borderN} borderline`) : null,
        inN ? el("span", { class: "count-pill in" }, `${inN} in range`) : null,
      ]);
      const bodyWrapper = el("div", { class: "cat-body-wrapper" + (open ? " open" : "") });
      const bodyInner = el("div", { class: "cat-body-inner" });
      const body = el("div", { class: "cat-body" });
      items.forEach((s) => body.append(bioCard(member, s)));
      bodyInner.append(body);
      bodyWrapper.append(bodyInner);
      const group = el("div", { class: "cat-group", id: safeId }, [header, bodyWrapper]);
      listMount.append(group);
    }
  }
  paint();
}



// ---------------- member edit ----------------
const MEMBER_PALETTE = ["#2a78d6", "#1baf7a", "#eda100", "#e34948", "#4a3aa7", "#e87ba4", "#eb6834"];

// ---------------- private profiles: unlock / lock ----------------
// Nothing here is shown to a device that has never unlocked and has no reason
// to: the lock affordance only appears once a PIN exists at all, and even then
// it's a single quiet icon, not a login wall.
function openUnlockModal(onSuccess = null, onCancel = null) {
  const pin = el("input", {
    type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "8",
    placeholder: "PIN", autocomplete: "off",
  });
  const err = el("p", { class: "modal-lead", style: "color:var(--high);display:none" });
  const submit = async () => {
    const v = pin.value.trim();
    if (!v) return;
    try {
      const res = await api("/unlock", { method: "POST", body: { pin: v } });
      setUnlockToken(res.token);
      closeModal();
      await loadCore();
      if (onSuccess) {
        onSuccess();
      } else {
        render();
        toast("Unlocked");
      }
    } catch (e) {
      err.textContent = e.message || "Incorrect PIN";
      err.style.display = "";
      pin.value = ""; pin.focus();
    }
  };
  pin.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });

  openModal("Enter PIN", [
    el("p", { class: "modal-lead" }, "Enter the PIN to unlock private profiles and settings on this device."),
    el("div", { class: "field" }, pin),
    err,
  ], [
    el("button", { class: "btn btn-quiet", onclick: () => { closeModal(); if (onCancel) onCancel(); } }, "Cancel"),
    el("button", { class: "btn btn-primary", onclick: submit }, "Unlock"),
  ]);
  setTimeout(() => pin.focus(), 50);
}

async function lockDevice() {
  await api("/lock", { method: "POST", token: getUnlockToken() }).catch(() => {});
  setUnlockToken(null);
  await loadCore();
  if (state.view !== "household" && state.view !== "settings") navigateTo("household");
  else render();
  toast("Locked");
}

function openEditMember(member) {
  const name = el("input", { type: "text", value: member.name });
  const dob = el("input", { type: "date", value: member.dob || "" });
  const sex = el("select", {}, [["", "—"], ["female", "Female"], ["male", "Male"], ["other", "Other"]]
    .map(([v, l]) => el("option", { value: v, ...(v === (member.sex || "") ? { selected: "" } : {}) }, l)));
  const medicalInfo = el("textarea", { placeholder: "Relevant medical history, allergies, chronic conditions, etc.", style: "width:100%; height:60px;" }, member.medical_info || "");
  const medications = el("textarea", { placeholder: "Medication names, dosages, frequencies, etc.", style: "width:100%; height:60px;" }, member.medications || "");
  let color = member.color || MEMBER_PALETTE[0];
  const swatches = el("div", { class: "swatches" });
  for (const c of MEMBER_PALETTE) {
    const b = el("button", { class: "swatch" + (c === color ? " on" : ""), style: `background:${c}`, onclick: () => {
      color = c;
      swatches.querySelectorAll(".swatch").forEach((s) => s.classList.remove("on"));
      b.classList.add("on");
    } });
    swatches.append(b);
  }
  // Only offer the private toggle when this device could actually act on it —
  // otherwise checking it would just 403. Setting up privacy in the first
  // place happens from Settings, where the PIN gets created.
  const canTogglePrivate = state.access.unlocked || !state.access.has_pin;
  let priv = !!member.private;
  const privField = canTogglePrivate ? el("div", { class: "field" }, [
    el("label", { class: "check-row" }, [
      el("input", { type: "checkbox", ...(priv ? { checked: "" } : {}), onchange: (e) => { priv = e.target.checked; } }),
      " Private — hidden unless the PIN is entered on this device",
    ]),
  ]) : null;
  openModal(`Edit ${member.name}`, [
    el("div", { class: "field" }, [el("label", {}, "Name"), name]),
    el("div", { class: "row" }, [
      el("div", { class: "field" }, [el("label", {}, "Date of birth"), dob]),
      el("div", { class: "field" }, [el("label", {}, "Sex"), sex]),
    ]),
    el("div", { class: "field" }, [el("label", {}, "Relevant Medical Information"), medicalInfo]),
    el("div", { class: "field" }, [el("label", {}, "Current Medications"), medications]),
    el("div", { class: "field" }, [el("label", {}, "Color"), swatches]),
    privField,
  ].filter(Boolean), [
    el("button", { class: "btn btn-danger", style: "margin-right:auto", onclick: async () => {
      if (confirm(`Delete ${member.name} and ALL their results? This cannot be undone.`)) {
        await api(`/members/${member.id}`, { method: "DELETE" });
        await loadCore();
        closeModal();
        navigateTo("overview", { activeMember: state.members[0]?.id || null });
        toast("Member deleted");
      }
    } }, "Delete member"),
    el("button", { class: "btn", onclick: closeModal }, "Cancel"),
    el("button", { class: "btn btn-primary", onclick: async () => {
      if (!name.value.trim()) return toast("Name required");
      await api(`/members/${member.id}`, { method: "PUT", body: {
        name: name.value.trim(), dob: dob.value || null, sex: sex.value || null, color,
        medical_info: medicalInfo.value.trim() || null, medications: medications.value.trim() || null,
        ...(canTogglePrivate ? { private: priv } : {}),
      } });
      await loadCore(); closeModal(); render();
      toast("Saved");
    } }, "Save"),
  ]);
}

// The server resolves ONE range per marker (the report's own range whole, else
// the catalog range for this member's sex/age). Never re-blend the two here.
const rangeLow = (s) => s.ref_low;
const rangeHigh = (s) => s.ref_high;

// Interpretation bands: the marker's own multi-zone bands if defined, else a
// simple in/out band derived from the effective reference range.
function effectiveZones(s) {
  const lo = rangeLow(s), hi = rangeHigh(s);
  let zones = (Array.isArray(s.zones) && s.zones.length) ? s.zones : null;
  if (!zones) {
    if (lo != null && hi != null) {
      zones = lo <= 0
        ? [{ to: hi, c: "green", label: "In range" }, { to: null, c: "red", label: "High" }]
        : [{ to: lo, c: "red", label: "Low" }, { to: hi, c: "green", label: "In range" }, { to: null, c: "red", label: "High" }];
    }
    else if (hi != null) zones = [{ to: hi, c: "green", label: "In range" }, { to: null, c: "red", label: "High" }];
    else if (lo != null) zones = [{ to: lo, c: "red", label: "Low" }, { to: null, c: "green", label: "In range" }];
    else return null;
  }
  return reconcileZones(zones, lo, hi);
}

// A curated band must never contradict the lab's own reference range: a "green"
// (optimal) zone that lies entirely beyond the lab's normal range is downgraded
// to amber, so a value the lab flagged out-of-range can never read as green.
function reconcileZones(zones, lo, hi) {
  if (lo == null && hi == null) return zones;
  return zones.map((z, i) => {
    if (z.c !== "green") return z;
    const zLo = i === 0 ? -Infinity : zones[i - 1].to;
    const zHi = z.to == null ? Infinity : z.to;
    const aboveHi = hi != null && zLo >= hi;
    const belowLo = lo != null && zHi <= lo;
    return (aboveHi || belowLo) ? { ...z, c: "amber", label: z.label } : z;
  });
}
function zoneOf(value, zones) {
  for (const z of zones) if (z.to == null || value < z.to) return z;
  return zones[zones.length - 1];
}
// A result is qualitative when the lab reported text ("Negative") instead of a
// number. It has no scale, so no zones and no chart — only the lab's own flag
// can mark it abnormal.
const isQualitative = (s) => s?.latest?.value_text != null && s?.latest?.value_canonical == null;

// status color: "green" | "amber" | "red" | "na"
function statusOf(s) {
  if (isQualitative(s)) return s.latest.flag ? "red" : "na";
  const v = s.latest?.value_canonical;
  const zones = effectiveZones(s);
  if (v == null || !zones) return "na";
  return zoneOf(v, zones).c;
}
const BADGE_CLASS = { green: "ok", amber: "warn", red: "bad", na: "na" };

// ---------------- household (everyone at a glance) ----------------
async function renderHousehold(main) {
  document.querySelectorAll('[data-view="household"]').forEach((b) => b.classList.add("active"));
  main.append(el("div", { class: "page-head" }, [
    el("div", {}, [
      el("h1", { class: "page-title" }, "Household"),
      el("p", { class: "page-sub" }, "Everyone at a glance — who needs a closer look."),
    ]),
    el("div", { class: "head-actions" }, [
      el("button", { class: "btn btn-primary", onclick: openAddMember }, "＋ Add family member"),
    ]),
  ]));

  // Fetch documents for the waiting results banner
  let docs = [];
  try {
    docs = await api("/documents");
  } catch (e) {
    console.error("Failed fetching documents for banner", e);
  }
  const pending = docs.filter((d) => d.status === "needs_review");
  if (pending.length > 0) {
    main.append(el("div", { 
      class: "banner waiting-results-banner", 
      style: "margin-bottom: 20px; display: flex; align-items: center; justify-content: space-between; background: var(--low-soft); border: 1px solid var(--hairline); padding: 12px 16px; border-radius: var(--radius-sm); color: var(--text-primary);" 
    }, [
      el("div", { style: "display: flex; align-items: center; gap: 8px;" }, [
        el("span", { style: "font-size: 1.2rem;" }, "⏳"),
        el("span", { style: "font-weight: 500;" }, 
          `You have ${pending.length} document${pending.length > 1 ? "s" : ""} with extracted results waiting for review.`
        )
      ]),
      el("button", { 
        class: "btn btn-sm btn-primary", 
        style: "margin: 0;",
        onclick: () => navigateTo("documents") 
      }, "Review Documents")
    ]));
  }

  if (!state.members.length) {
    main.append(el("div", { class: "card empty-card empty" }, [
      el("span", { class: "empty-icon" }, "👋"),
      el("div", {}, "No family members yet."),
      el("div", { style: "margin-top:14px" }, el("button", { class: "btn btn-primary", onclick: openAddMember }, "＋ Add your first member")),
    ]));
    return;
  }

  const mount = el("div", { class: "household-grid" });
  main.append(mount);
  mount.append(el("div", { class: "empty" }, [el("span", { class: "spinner" }), " Loading household…"]));

  let summaries, counts;
  try {
    [summaries, counts] = await Promise.all([
      Promise.all(state.members.map((m) => api(`/members/${m.id}/summary`))),
      api("/members/analyses/counts")
    ]);
  } catch (e) {
    mount.innerHTML = "";
    mount.append(el("div", { class: "warn" }, "Couldn't load household: " + e.message));
    return;
  }
  mount.innerHTML = "";

  state.members.forEach((m, i) => {
    const summary = summaries[i] || [];
    const latest = summary.reduce((a, s) => (!a || (s.latest_at || "") > a ? (s.latest_at || "") : a), "");
    const mCounts = counts[String(m.id)] || { urgent: 0, monitor: 0, minor: 0 };

    const card = el("div", { class: "hh-card" }, [
      el("div", { class: "hh-head", onclick: () => { navigateTo("overview", { activeMember: m.id }); } }, [
        el("span", { class: "avatar", style: `background:${m.color || "#5c554e"}` }, initials(m.name)),
        el("div", { style: "min-width:0" }, [
          el("div", { class: "hh-name" }, m.name),
          el("div", { class: "hh-meta" }, summary.length
            ? `${summary.length} biomarkers · last ${fmtDate(latest)}`
            : "No results yet"),
        ]),
        el("span", { class: "spacer" }),
        el("span", { class: "row-chev" }, "›"),
      ]),
    ]);

    if (!summary.length) {
      card.append(el("div", { class: "hh-empty" }, "Upload a report to start tracking."));
      mount.append(card);
      return;
    }

    const pills = [];
    if (mCounts.urgent) pills.push(el("span", { class: "count-pill out" }, `${mCounts.urgent} urgent`));
    if (mCounts.monitor) pills.push(el("span", { class: "count-pill borderline" }, `${mCounts.monitor} monitoring`));
    if (mCounts.minor) pills.push(el("span", { class: "count-pill minor" }, `${mCounts.minor} minor`));
    
    if (pills.length === 0) {
      pills.push(el("span", { class: "count-pill minor" }, "No concerns flagged"));
    }

    const footerRow = el("div", {
      style: "display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border);"
    }, [
      el("div", { class: "hh-pills", style: "margin-bottom: 0;" }, pills)
    ]);

    card.append(footerRow);
    mount.append(card);
  });
}

function miniSparkline(points, color = "var(--accent)") {
  if (!points || points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = (max - min) || 1;
  const w = 44, h = 15, pad = 2;
  const coords = points.map((p, i) => {
    const x = pad + (i / (points.length - 1)) * (w - 2 * pad);
    const y = h - pad - ((p - min) / range) * (h - 2 * pad);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const pathD = `M ${coords.join(" L ")}`;
  const lastCoord = coords[coords.length - 1].split(",");

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("class", "mini-sparkline");
  svg.setAttribute("style", `width:${w}px;height:${h}px;overflow:visible;vertical-align:middle;flex:none;`);

  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", color);
  path.setAttribute("stroke-width", "1.75");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);

  const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  dot.setAttribute("cx", lastCoord[0]);
  dot.setAttribute("cy", lastCoord[1]);
  dot.setAttribute("r", "2");
  dot.setAttribute("fill", color);
  svg.appendChild(dot);

  return svg;
}

function bioCard(member, s) {
  const qual = isQualitative(s);
  const v = s.latest?.value_canonical;
  const zones = qual ? null : effectiveZones(s);
  const z = !qual && v != null && zones ? zoneOf(v, zones) : null;
  const c = qual ? statusOf(s) : (z ? z.c : "na");
  const badgeText = qual
    ? (s.latest.flag === "H" ? "Abnormal" : s.latest.flag === "L" ? "Abnormal" : "Recorded")
    : (z ? z.label : "No range");

  let sparkColor = "var(--accent)";
  if (c === "red") sparkColor = "var(--high)";
  else if (c === "amber") sparkColor = "var(--low)";
  else if (c === "green") sparkColor = "var(--good)";

  const sparkEl = !qual && s.spark && s.spark.length >= 2 ? miniSparkline(s.spark, sparkColor) : null;

  return el("div", { class: "bio-card", onclick: () => openDetail(member, s.test_type_id) }, [
    el("div", { class: "bio-card-head" }, [
      el("div", {}, [
        el("div", { class: "bio-name" }, s.name),
        el("div", { class: "bio-meta-row" }, [
          el("span", { class: "bio-date" }, fmtDate(s.latest_at)),
          s.n > 1 ? el("span", { class: "bio-count-pill" }, `${s.n} tests`) : null,
        ]),
      ]),
      el("div", { class: "bio-right" }, [
        sparkEl ? el("div", { class: "bio-spark-wrap", title: `${s.n} historical readings` }, sparkEl) : null,
        el("div", { class: "bio-value " + c }, qual
          ? [s.latest.value_text]
          : [fmtVal(v, s.latest?.qualifier), s.canonical_unit ? el("span", { class: "u" }, s.canonical_unit) : null]),
        el("span", { class: "status-badge " + BADGE_CLASS[c] }, badgeText),
      ]),
    ]),
    // A qualitative result has no scale to place it on.
    qual ? null : rangeBar(v, zones),
  ]);
}

// Multi-zone range bar: each interpretation band is a colored segment (green /
// amber / red) on a continuous scale, with a value marker and breakpoint labels.
function rangeBar(value, zones) {
  if (value == null || !zones) {
    return el("div", { class: "rbar" }, el("div", { class: "rbar-none" }, "No reference range on file"));
  }
  const brks = zones.map((z) => z.to).filter((t) => t != null);
  let d0, d1;
  if (brks.length) {
    const loB = Math.min(...brks), hiB = Math.max(...brks);
    const span = (hiB - loB) || Math.abs(hiB) || 1;
    const pad = span * 0.45;
    d0 = loB - pad; d1 = hiB + pad;
    // If the lowest band isn't a "low/red" one, the scale can start at its edge.
    if (d0 < 0 && loB >= 0 && zones[0].c !== "red") d0 = 0;
  } else { d0 = value - 1; d1 = value + 1; }
  const m = (d1 - d0) * 0.08;
  if (value < d0) d0 = value - m;
  if (value > d1) d1 = value + m;
  const span = (d1 - d0) || 1;
  const pos = (x) => Math.max(0, Math.min(100, ((x - d0) / span) * 100));
  const vz = zoneOf(value, zones) || { c: "green" };

  const track = el("div", { class: "rbar-track" });
  let prev = d0;
  for (const z of zones) {
    const to = z.to == null ? d1 : z.to;
    const l = pos(prev), r = pos(to);
    
    let color;
    if (z === vz) {
      if (z.c === "green") color = "var(--range-in)";
      else if (z.c === "amber") color = "var(--low)";
      else if (z.c === "red") color = "var(--high)";
    } else {
      if (z.c === "green") color = "var(--good-soft)";
      else if (z.c === "amber") color = "var(--range-warn)";
      else if (z.c === "red") color = "var(--range-out)";
    }

    if (r > l) track.append(el("div", { class: "rbar-seg", style: `left:${l.toFixed(1)}%;width:${(r - l).toFixed(1)}%;background:${color}` }));
    prev = to;
  }
  
  const wrap = el("div", { style: "position: relative;" });
  wrap.append(track);
  
  const markerContainer = el("div", { class: "rbar-marker-container", style: `left:${pos(value).toFixed(1)}%` }, [
    el("div", { class: "rbar-marker " + vz.c }, fmtNum(value)),
    el("div", { class: "rbar-tooltip" }, vz.label || ("Value: " + fmtNum(value))),
  ]);
  wrap.append(markerContainer);

  const labels = el("div", { class: "rbar-labels" });
  const seen = new Set();
  for (const z of zones) if (z.to != null && !seen.has(z.to)) { seen.add(z.to); labels.append(el("span", { style: `left:${pos(z.to).toFixed(1)}%` }, fmtNum(z.to))); }
  return el("div", { class: "rbar" }, [wrap, labels]);

}

async function openDetail(member, testTypeId) {
  navigateTo("detail", { _detail: { member, testTypeId } });
}

async function renderDetail(main) {
  const { member, testTypeId } = state._detail;
  const t = state.testTypes.find((x) => x.id === testTypeId);
  const [rows, summary] = await Promise.all([
    api(`/results?member_id=${member.id}&test_type_id=${testTypeId}`),
    api(`/members/${member.id}/summary`),
  ]);
  state._detail.unit = state._detail.unit || t.canonical_unit;
  state._detail.tab = state._detail.tab || (isNarrow() ? "results" : "description");

  const displayUnit = state._detail.unit;
  const convert = converter(t, displayUnit);

  const openInfoSheet = () => {
    const infoBody = [descriptionSection(t)];
    if (rows.length) infoBody.unshift(aiSummaryBlock(t, member));
    openModal(`About ${t.name}`, infoBody, [
      el("button", { class: "btn btn-primary", onclick: closeModal }, "Done"),
    ]);
  };

  main.append(el("div", { class: "detail-head", style: "display:flex;align-items:center;justify-content:space-between;gap:10px;" }, [
    el("button", { class: "back", onclick: () => { navigateBack(); } }, "← Back"),
    el("button", {
      class: "detail-info-btn",
      "aria-label": `About ${t.name}`,
      title: `About ${t.name}`,
      onclick: openInfoSheet,
    }, "i"),
  ]));

  const last = rows[rows.length - 1];
  const pseudo = {
    zones: t.zones,
    ref_low: last ? last.eff_ref_low : t.ref_low,
    ref_high: last ? last.eff_ref_high : t.ref_high,
    latest: last ? { value_canonical: last.value_canonical, value_text: last.value_text, flag: last.flag } : null,
  };
  const qual = isQualitative(pseudo);
  const zones = qual ? null : effectiveZones(pseudo);
  const displayZones = zones ? zones.map((zItem) => ({ c: zItem.c, label: zItem.label, to: zItem.to == null ? null : convert(zItem.to) })) : null;
  const displayVal = !qual && last && last.value_canonical != null ? convert(last.value_canonical) : null;
  const z = !qual && last && zones ? zoneOf(last.value_canonical, zones) : null;
  const c = qual ? statusOf(pseudo) : (z ? z.c : "na");
  const badgeText = qual
    ? (last.flag ? "Abnormal" : "Recorded")
    : (z ? z.label : "No range");

  main.append(el("div", { class: "page-head" }, [
    el("div", {}, [
      el("h1", { class: "page-title" }, [t.name, " ", el("span", { class: "status-badge " + BADGE_CLASS[c], style: "vertical-align:middle;font-size:13px" }, badgeText)]),
      el("p", { class: "page-sub" }, `${member.name} · ${rows.length} result${rows.length !== 1 ? "s" : ""}${t.category ? " · " + t.category : ""}`),
    ]),
    el("div", { class: "head-actions", style: "align-items:flex-end" }, [
      el("button", { class: "btn", onclick: () => openQuickAdd(member, t) }, "＋ Add result"),
      unitToggle(t),
    ]),
  ]));

function zoneLegend(zones, value, unitLabel) {
  const wrap = el("div", { style: "display: flex; gap: 16px; margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); flex-wrap: wrap;" });
  let prev = null;
  const activeZone = zoneOf(value, zones);
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const to = z.to;
    let rangeText = "";
    if (prev === null) {
      rangeText = to != null ? `< ${fmtNum(to)}` : "All values";
    } else if (to == null) {
      rangeText = `> ${fmtNum(prev)}`;
    } else {
      rangeText = `${fmtNum(prev)} – ${fmtNum(to)}`;
    }
    prev = to;

    const fill = { green: "var(--good)", amber: "var(--low)", red: "var(--high)" };
    const isActive = (z === activeZone);
    const activeStyle = isActive ? "font-weight: 750; color: var(--text-primary);" : "font-weight: 500; color: var(--text-secondary);";
    const dotStyle = `width: 7px; height: 7px; border-radius: 50%; background: ${fill[z.c]}; display: inline-block; transition: all 0.15s ease; ${isActive ? "transform: scale(1.4); box-shadow: 0 0 4px " + fill[z.c] + ";" : ""}`;

    wrap.append(el("div", { style: `display: flex; align-items: center; gap: 6px; font-size: 12.5px; ${activeStyle}` }, [
      el("span", { style: dotStyle }),
      el("span", {}, z.label),
      el("span", { style: "color: var(--muted); font-size: 11.5px;" }, `(${rangeText} ${unitLabel || ""})`)
    ]));
  }
  return wrap;
}

  // headline value + multi-zone bar (unified in displayUnit!)
  if (last) {
    const headlineCard = el("div", { class: "card", style: "margin-bottom:16px" }, [
      el("div", { class: "bio-value " + c, style: "font-size:32px" }, qual
        ? [last.value_text]
        : [fmtVal(displayVal, last.qualifier), displayUnit ? el("span", { class: "u" }, displayUnit) : null]),
      el("div", { class: "bio-date", style: "margin-bottom:2px" }, `Latest · ${fmtDate(last.taken_at)}`),
      qual ? null : rangeBar(displayVal, displayZones),
    ]);
    if (!qual && displayZones && displayZones.length) {
      headlineCard.append(zoneLegend(displayZones, displayVal, displayUnit));
    }
    main.append(headlineCard);
  }

  // trend chart — dominant above the fold, floating pop-up on point tap
  const numericRows = rows.filter((r) => r.value_canonical != null);
  const card = el("div", { class: "card" });
  if (qual || !numericRows.length) {
    card.append(el("div", { class: "empty" }, qual
      ? "This is a qualitative result — see the history below."
      : "No data points."));
  } else if (numericRows.length) {
    const wrap = el("div", { class: "chart-wrap" });
    wrap.append(trendChart(numericRows, { unit: displayUnit, zones, convert }));
    card.append(wrap);
  }
  main.append(card);

  // On desktop, show AI summary block; on mobile keep screen visual & uncluttered (available via (i) Info button)
  if (last && !isNarrow()) {
    main.append(aiSummaryBlock(t, member));
  }

  // tabs
  const tabNames = isNarrow()
    ? [["results", "History"], ["family", "Family"], ["related", "Related"], ["description", "About"]]
    : [["description", "Description"], ["results", "Your Results"], ["family", "Family"], ["related", "Related Tests"]];
  const tabContent = el("div", { style: "margin-top:16px" });
  const tabs = el("div", { class: "tabs" }, tabNames.map(([key, label]) =>
    el("button", { class: "tab" + (state._detail.tab === key ? " active" : ""), onclick: () => { state._detail.tab = key; paintTab(); tabs.querySelectorAll(".tab").forEach((b, i) => b.classList.toggle("active", tabNames[i][0] === key)); } }, label)
  ));
  main.append(el("div", { style: "margin-top:20px" }, [tabs, tabContent]));

  function paintTab() {
    tabContent.innerHTML = "";
    if (state._detail.tab === "description") tabContent.append(descriptionSection(t));
    else if (state._detail.tab === "related") tabContent.append(relatedSection(member, summary, t));
    else if (state._detail.tab === "family") tabContent.append(familySection(t, displayUnit, convert));
    else tabContent.append(el("div", { class: "table-scroll-wrap" }, resultsSection(t, rows, convert, displayUnit)));
  }
  paintTab();
}



function resultsSection(t, rows, convert, displayUnit) {
  if (!rows.length) return el("div", { class: "empty" }, "No results yet.");
  const table = el("table");
  table.append(el("thead", {}, el("tr", {}, [
    el("th", {}, "Date"), el("th", {}, `Value (${displayUnit})`), el("th", {}, "As reported"),
    el("th", {}, "Flag"), el("th", {}, ""),
  ])));
  const tb = el("tbody");
  [...rows].reverse().forEach((r) => {
    tb.append(el("tr", {}, [
      el("td", {}, fmtDate(r.taken_at)),
      el("td", { class: "num" }, r.value_text != null ? r.value_text : fmtVal(convert(r.value_canonical), r.qualifier)),
      el("td", {}, r.value_text != null ? r.value_text : `${fmtVal(r.value, r.qualifier)} ${r.unit}`),
      el("td", {}, r.flag ? el("span", { class: "pill pill-" + r.flag }, r.flag === "H" ? "HIGH" : "LOW") : "—"),
      el("td", {}, el("button", { class: "btn btn-sm btn-danger", onclick: async () => {
        if (confirm("Delete this result?")) { await api(`/results/${r.id}`, { method: "DELETE" }); render(); }
      } }, "Delete")),
    ]));
  });
  table.append(tb);
  return el("div", { class: "card" }, table);
}

function sanitizeDescText(text, label) {
  if (!text) return "";
  let clean = text.trim();
  const prefixes = [
    label.toLowerCase() + ":",
    label.toLowerCase(),
    "description:",
    "high:",
    "low:",
    "age related details:",
    "related tests:",
    "age-related details:",
    "related-tests:"
  ];
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const p of prefixes) {
      if (clean.toLowerCase().startsWith(p)) {
        clean = clean.slice(p.length).trim();
        stripped = true;
      }
    }
  }
  clean = clean.replace(/^[:\-\s\u2013\u2014]+/, "").trim();
  return clean;
}

function renderDescriptionTabContent(container, descObj) {
  const descText = sanitizeDescText(descObj.description, "Description");
  if (descText && descText !== "N/A" && descText !== "none") {
    container.append(el("div", { class: "desc-block desc-hero" }, [
      el("div", { class: "desc-label" }, [
        el("span", { class: "desc-icon" }, "📋"),
        el("span", { class: "desc-title" }, "What this biomarker measures")
      ]),
      el("p", { class: "desc-body-text" }, descText)
    ]));
  }

  const grid = el("div", { class: "desc-grid" });

  const lowText = sanitizeDescText(descObj.low, "Low");
  if (lowText && lowText !== "N/A" && lowText !== "none") {
    grid.append(el("div", { class: "desc-block low" }, [
      el("div", { class: "desc-label" }, [
        el("span", { class: "desc-icon" }, "▼"),
        el("span", { class: "desc-title" }, "Low levels")
      ]),
      el("p", { class: "desc-body-text" }, lowText)
    ]));
  }

  const highText = sanitizeDescText(descObj.high, "High");
  if (highText && highText !== "N/A" && highText !== "none") {
    grid.append(el("div", { class: "desc-block high" }, [
      el("div", { class: "desc-label" }, [
        el("span", { class: "desc-icon" }, "▲"),
        el("span", { class: "desc-title" }, "High levels")
      ]),
      el("p", { class: "desc-body-text" }, highText)
    ]));
  }

  const ageText = sanitizeDescText(descObj.age_related, "Age Related Details");
  if (ageText && ageText !== "N/A" && ageText !== "none") {
    grid.append(el("div", { class: "desc-block info" }, [
      el("div", { class: "desc-label" }, [
        el("span", { class: "desc-icon" }, "🎂"),
        el("span", { class: "desc-title" }, "Age Related Details")
      ]),
      el("p", { class: "desc-body-text" }, ageText)
    ]));
  }

  container.append(grid);
}

function renderAiSummary(container, descObj) {
  const relatedText = sanitizeDescText(descObj.related_tests, "Related Tests");
  if (relatedText && relatedText !== "N/A" && relatedText !== "none") {
    container.append(el("div", { class: "desc-block related", style: "border-left: 4px solid var(--accent); background: var(--panel-2);" }, [
      el("div", { class: "desc-label" }, [
        el("span", { class: "desc-icon", style: "color: var(--accent);" }, "🧪"),
        el("span", { class: "desc-title", style: "color: var(--accent);" }, "Clinical Summary & Panel Relations")
      ]),
      el("p", { class: "desc-body-text" }, relatedText)
    ]));
  } else {
    container.append(el("div", { class: "empty" }, "No dynamic panel summary available."));
  }
}

function aiSummaryBlock(t, member) {
  const container = el("div", { class: "ai-summary-container", style: "margin-bottom: 24px;" });
  const head = el("div", { style: "display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;" }, [
    el("h2", { style: "margin: 0; font-size: 14px; font-weight: 750; color: var(--text-primary); text-transform: uppercase; letter-spacing: 0.05em;" }, "AI Generated Summary"),
    el("div", { style: "display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--muted);" }, [
      el("span", { id: "ai-generated-time" }, "Checking cache..."),
      el("button", { 
        class: "btn btn-sm ghost-btn", 
        style: "padding: 3px 8px; font-size: 11px; display: flex; align-items: center; gap: 4px; border: 1px solid var(--border); border-radius: 6px;",
        onclick: () => fetchSummary(true)
      }, [el("span", {}, "🔄"), "Regenerate"])
    ])
  ]);
  container.append(head);

  const body = el("div", { id: "ai-summary-body" });
  container.append(body);

  function fetchSummary(force = false) {
    body.innerHTML = "";
    body.append(el("p", { class: "desc-text" }, [el("span", { class: "spinner" }), " Analyzing biomarkers & generating summary…"]));
    
    const timeSpan = head.querySelector("#ai-generated-time");
    if (timeSpan) timeSpan.textContent = "...";

    const url = `/test-types/${t.id}/describe?member_id=${member.id}` + (force ? "&force_refresh=true" : "");
    api(url, { method: "POST", body: {} })
      .then((res) => {
        state._detail.description = res.description;
        state._detail.generated_at = res.generated_at;
        
        body.innerHTML = "";
        renderAiSummary(body, res.description);
        
        if (timeSpan) {
          const dt = res.generated_at ? new Date(res.generated_at + "Z").toLocaleString() : "just now";
          timeSpan.textContent = `Generated: ${dt}`;
        }
        
        // Repaint Description tab if currently viewing it to stay in sync
        const activeTabContent = document.querySelector(".tabs .tab.active");
        if (activeTabContent && activeTabContent.textContent.trim() === "Description") {
          const tabContentDiv = document.querySelector(".tabs").nextSibling;
          if (tabContentDiv) {
            tabContentDiv.innerHTML = "";
            tabContentDiv.append(descriptionSection(t));
          }
        }
      })
      .catch((e) => {
        body.innerHTML = "";
        body.append(el("p", { class: "warn" }, "Couldn't generate summary: " + e.message));
        if (timeSpan) timeSpan.textContent = "Error";
      });
  }

  fetchSummary(false);
  return container;
}

function descriptionSection(t) {
  const container = el("div", { style: "display: flex; flex-direction: column; gap: 14px;" });
  if (state._detail.description) {
    renderDescriptionTabContent(container, state._detail.description);
    return container;
  }
  const loadingCard = el("div", { class: "card", id: "desc-body" }, [
    el("p", { class: "desc-text" }, [el("span", { class: "spinner" }), " Generating clinical reference…"])
  ]);
  container.append(loadingCard);
  
  const { member } = state._detail;
  api(`/test-types/${t.id}/describe?member_id=${member.id}`, { method: "POST", body: {} })
    .then((res) => {
      state._detail.description = res.description;
      state._detail.generated_at = res.generated_at;
      const b = container.querySelector("#desc-body");
      if (b) b.remove();
      renderDescriptionTabContent(container, res.description);
      
      const timeSpan = document.getElementById("ai-generated-time");
      if (timeSpan) {
        const dt = res.generated_at ? new Date(res.generated_at + "Z").toLocaleString() : "just now";
        timeSpan.textContent = `Generated: ${dt}`;
      }
      const topBody = document.getElementById("ai-summary-body");
      if (topBody) {
        topBody.innerHTML = "";
        renderAiSummary(topBody, res.description);
      }
    })
    .catch((e) => {
      const b = container.querySelector("#desc-body");
      if (b) b.innerHTML = `<p class="warn">Couldn't generate description: ${e.message}</p>`;
    });
  return container;
}





function relatedSection(member, summary, t) {
  const related = summary.filter((s) => s.test_type_id !== t.id && (s.category || "Other") === (t.category || "Other")).slice(0, 8);
  if (!related.length) return el("div", { class: "empty" }, `No other ${t.category || "related"} biomarkers on file yet.`);
  const wrap = el("div", { class: "cat-body", style: "margin-top:2px" });
  related.forEach((s) => wrap.append(bioCard(member, s)));
  return wrap;
}

// Overlay one biomarker across every family member — hereditary patterns
// (cholesterol, glucose, thyroid) show up side by side.
function familySection(t, displayUnit, convert) {
  const card = el("div", { class: "card" });
  card.append(el("p", { class: "page-sub", style: "margin:0 0 12px" },
    `How ${t.name} compares across the family.`));
  const mount = el("div");
  mount.append(el("span", { class: "spinner" }));
  card.append(mount);
  api(`/results?test_type_id=${t.id}`).then((rows) => {
    mount.innerHTML = "";
    const groups = {};
    for (const r of rows) (groups[r.member_id] ||= []).push(r);
    const series = state.members
      .filter((m) => (groups[m.id] || []).length)
      .map((m) => ({ name: m.name, color: m.color || "#5c554e", points: groups[m.id] }));
    if (series.length < 2) {
      mount.append(el("div", { class: "empty", style: "padding:36px 20px" },
        series.length ? `Only ${series[0].name} has ${t.name} results so far. Add results for other family members to compare.` : "No results yet."));
      return;
    }
    const wrap = el("div", { class: "chart-wrap" });
    wrap.append(multiTrendChart(series, { unit: displayUnit, refLow: t.ref_low, refHigh: t.ref_high, convert }));
    mount.append(wrap);
    mount.append(el("div", { class: "legend" }, [
      ...series.map((s) => legendItem(s.color, s.name)),
      (t.ref_low != null || t.ref_high != null) ? legendItem("var(--good)", `Reference range${refText(t, displayUnit, convert)}`) : null,
    ].filter(Boolean)));
  }).catch((e) => { mount.innerHTML = ""; mount.append(el("div", { class: "warn" }, "Couldn't load family data: " + e.message)); });
  return card;
}

function multiTrendChart(series, opts) {
  const narrow = isNarrow();
  const W = narrow ? 330 : 720, H = narrow ? 260 : 320;
  const m = narrow ? { t: 14, r: 16, b: 30, l: 44 } : { t: 16, r: 20, b: 34, l: 52 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const conv = opts.convert;
  const all = series.flatMap((s) => s.points);
  const vals = all.map((p) => conv(p.value_canonical));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (opts.refLow != null) lo = Math.min(lo, conv(opts.refLow));
  if (opts.refHigh != null) hi = Math.max(hi, conv(opts.refHigh));
  const vpad = (hi - lo) * 0.12 || Math.abs(hi) * 0.12 || 1;
  lo -= vpad; hi += vpad;
  // Round the scale to a nice step so ticks read 30/32/34, not 30.6/32.44/34.28.
  const vstep = niceStep(hi - lo, 4);
  lo = Math.floor(lo / vstep) * vstep;
  hi = Math.ceil(hi / vstep) * vstep;
  if (Math.min(...vals) >= 0 && lo < 0) lo = 0;
  const vdec = decimalsFor(vstep);
  const span = hi - lo || 1;
  const times = all.map((p) => new Date(p.taken_at).getTime());
  const tmin = Math.min(...times), tmax = Math.max(...times);
  const tspan = tmax - tmin || 1;
  const xs = (t) => m.l + (tspan === 1 && tmax === tmin ? iw / 2 : ((t - tmin) / tspan) * iw);
  const ys = (v) => m.t + ih - ((v - lo) / span) * ih;

  const svg = svgNode("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, style: "max-width:100%;height:auto;display:block" });

  if (opts.refLow != null || opts.refHigh != null) {
    const yTop = ys(opts.refHigh != null ? conv(opts.refHigh) : hi);
    const yBot = ys(opts.refLow != null ? conv(opts.refLow) : lo);
    svg.append(svgNode("rect", { x: m.l, y: yTop, width: iw, height: Math.max(0, yBot - yTop), class: "ref-band" }));
    if (opts.refHigh != null) svg.append(svgNode("line", { x1: m.l, x2: m.l + iw, y1: yTop, y2: yTop, class: "ref-line" }));
    if (opts.refLow != null) svg.append(svgNode("line", { x1: m.l, x2: m.l + iw, y1: yBot, y2: yBot, class: "ref-line" }));
  }

  for (let v = lo; v <= hi + vstep * 1e-9; v += vstep) {
    const y = ys(v);
    svg.append(svgNode("line", { x1: m.l, x2: m.l + iw, y1: y, y2: y, class: "grid-line" }));
    const tx = svgNode("text", { x: m.l - 8, y: y + 4, "text-anchor": "end", class: "tick" });
    tx.textContent = fmtTick(v, vdec);
    svg.append(tx);
  }
  svg.append(svgNode("line", { x1: m.l, x2: m.l + iw, y1: m.t + ih, y2: m.t + ih, class: "axis-line" }));

  const nx = Math.min(all.length, 5);
  for (let i = 0; i < nx; i++) {
    const t = nx === 1 ? tmin : tmin + (tspan * i) / (nx - 1);
    const lbl = svgNode("text", { x: xs(t), y: H - 12, "text-anchor": "middle", class: "tick" });
    lbl.textContent = new Date(t).toLocaleDateString(undefined, { month: "short", year: "2-digit" });
    svg.append(lbl);
  }

  for (const s of series) {
    const pts = s.points.map((p) => [xs(new Date(p.taken_at).getTime()), ys(conv(p.value_canonical))]);
    if (pts.length > 1) {
      const d = "M" + pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" L");
      svg.append(svgNode("path", { d, fill: "none", stroke: s.color, "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    }
    s.points.forEach((p, i) => {
      const c = svgNode("circle", { cx: pts[i][0], cy: pts[i][1], r: 4.5, fill: s.color, stroke: "var(--panel)", "stroke-width": 2 });
      const title = svgNode("title");
      title.textContent = `${s.name} · ${fmtDate(p.taken_at)}: ${fmtNum(conv(p.value_canonical))} ${opts.unit}${p.flag ? " (" + (p.flag === "H" ? "high" : "low") + ")" : ""}`;
      c.append(title);
      svg.append(c);
    });
  }
  return svg;
}

// Quick manual entry of a single result from the biomarker detail page — for
// home readings (glucose meter) or a value phoned in by the clinic.
function openQuickAdd(member, t) {
  const dateInput = el("input", { type: "date", value: today() });
  const valInput = el("input", { type: "number", step: "any", placeholder: "Value" });
  const unitSel = el("select", {}, unitOptions(t).map((u) => el("option", { value: u }, u)));
  const note = el("input", { type: "text", placeholder: "Optional note, e.g. fasting, home meter" });
  openModal(`Add ${t.name} result for ${member.name}`, [
    el("div", { class: "row" }, [
      el("div", { class: "field" }, [el("label", {}, "Date"), dateInput]),
      el("div", { class: "field" }, [el("label", {}, "Value"), valInput]),
      el("div", { class: "field" }, [el("label", {}, "Unit"), unitSel]),
    ]),
    el("div", { class: "field" }, [el("label", {}, "Note"), note]),
  ], [
    el("button", { class: "btn", onclick: closeModal }, "Cancel"),
    el("button", { class: "btn btn-primary", onclick: async () => {
      const v = Number(valInput.value);
      if (valInput.value.trim() === "" || isNaN(v)) return toast("Enter a numeric value");
      const res = await commitResults({
        member_id: member.id, taken_at: dateInput.value,
        items: [{ test_type_id: t.id, value: v, unit: unitSel.value, note: note.value.trim() || null }],
      });
      if (res.cancelled) return toast("Cancelled — nothing saved");
      if (!res.created) return toast("Couldn't save: " + (res.skipped[0]?.reason || "unknown error"));
      toast("Result saved");
      closeModal(); render();
    } }, "Save"),
  ]);
}

function refText(t, unit, conv) {
  const parts = [];
  if (t.ref_low != null) parts.push(`≥ ${fmtNum(conv(t.ref_low))}`);
  if (t.ref_high != null) parts.push(`≤ ${fmtNum(conv(t.ref_high))}`);
  return parts.length ? ` (${parts.join(", ")} ${unit})` : "";
}
function legendItem(color, label) {
  const box = el("span", { class: "legend-item" });
  box.append(el("span", { style: `width:12px;height:3px;border-radius:2px;background:${color};display:inline-block` }), label);
  return box;
}
function unitToggle(t) {
  const opts = unitOptions(t);
  if (opts.length <= 1) return el("div");
  const sel = el("select", { onchange: (e) => { state._detail.unit = e.target.value; render(); } });
  for (const u of opts) sel.append(el("option", { value: u, ...(u === state._detail.unit ? { selected: "" } : {}) }, u));
  return el("div", { class: "field", style: "flex:none;margin:0" }, [el("label", {}, "Display unit"), sel]);
}

// ---------------- upload / extract / review ----------------
// Shown once files are safely uploaded. Written for someone who is not sure
// whether the app is working: says the job is done, says what happens next
// without them, and gives one thing to do (leave). No spinner — nothing here
// is still running in this tab.
function renderUploadDone(mount, docs, getMemberId) {
  mount.innerHTML = "";
  const n = docs.length;
  const member = (state.members || []).find((m) => m.id === getMemberId());
  mount.append(el("div", { class: "upload-done" }, [
    el("div", { class: "upload-done-tick" }, "✓"),
    el("h3", { class: "upload-done-title" },
      n === 1 ? "Report uploaded" : `${n} reports uploaded`),
    el("p", { class: "upload-done-body" },
      `Saved${member ? " to " + member.name : ""}. We're reading ${n === 1 ? "it" : "them"} now — this usually takes a few minutes, ` +
      "and it keeps going even if you close the app."),
    el("p", { class: "upload-done-body" },
      "Come back in about 5 minutes and the results will be waiting under Documents. " +
      "Nothing else is needed from you right now."),
    el("div", { class: "upload-done-actions" }, [
      el("button", { class: "btn btn-primary btn-lg", onclick: () => navigateTo("documents") }, "See my reports"),
      el("button", { class: "btn btn-lg", onclick: () => renderUpload(mount.closest(".main") || document.getElementById("main")) },
        "Upload another"),
    ]),
  ]));
}

function renderUpload(main) {
  document.querySelectorAll('[data-view="upload"]').forEach((b) => b.classList.add("active"));
  main.append(el("div", { class: "page-head" }, el("div", {}, [
    el("h1", { class: "page-title" }, "Add results"),
    el("p", { class: "page-sub" }, "Upload a lab report, paste raw data from any portal or table (multiple dates supported), or enter values manually."),
  ])));

  const mode = state._addMode || "upload";
  main.append(el("div", { class: "tabs", style: "max-width:560px;margin-bottom:20px" }, [
    ["upload", "📄 Upload report"], ["paste", "📋 Paste raw data"], ["manual", "✍️ Manual entry"],
  ].map(([k, l]) => el("button", { class: "tab" + (mode === k ? " active" : ""), onclick: () => { state._addMode = k; render(); } }, l))));

  if (mode === "paste") return renderPasteImport(main);
  if (mode === "manual") return renderManualEntry(main);

  const memberSel = el("select");
  for (const m of state.members) memberSel.append(el("option", { value: m.id, ...(m.id === state.activeMember ? { selected: "" } : {}) }, m.name));
  memberSel.addEventListener("change", () => {
    const summarySpan = document.getElementById("summary-member-name");
    if (summarySpan) {
      const mid = Number(memberSel.value);
      const m = state.members.find(x => x.id === mid);
      summarySpan.textContent = m ? m.name : "Unknown Profile";
    }
  });

  let selectedFiles = [];

  const fileInput = el("input", { 
    type: "file", 
    accept: "image/*,application/pdf",
    multiple: "",
    style: "display:none;"
  });
  const fileStatusText = el("span", { style: "font-size: 14px; color: var(--muted); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px;" }, "No files selected");
  const browseBtn = el("button", {
    type: "button",
    class: "btn btn-secondary",
    style: "display: inline-flex; align-items: center; gap: 8px; justify-content: center; height: 38px; padding: 0 16px; flex-shrink: 0;",
    onclick: () => fileInput.click()
  }, "📁 Browse Files");

  const status = el("div", { style: "margin-top:12px" });
  const reviewMount = el("div", { style: "margin-top:20px" });

  const ios = isIOS();
  const pasteInput = el("input", {
    type: "text",
    placeholder: ios ? "Tap here to paste photo(s) or screenshot(s)…" : "Tap here to paste copied file(s)…",
    style: "width: 100%; padding: 12px 16px; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--panel); text-align: center; font-size: 15px; font-weight: 500; caret-color: transparent;"
  });

  function updateFilesList() {
    if (selectedFiles.length === 0) {
      fileStatusText.textContent = "No files selected";
      pasteInput.value = "";
    } else if (selectedFiles.length === 1) {
      fileStatusText.textContent = `📄 Attached: ${selectedFiles[0].name}`;
      pasteInput.value = `📄 Attached: ${selectedFiles[0].name}`;
    } else {
      fileStatusText.textContent = `📁 Attached: ${selectedFiles.length} files`;
      pasteInput.value = `📁 Attached: ${selectedFiles.length} files`;
    }
  }

  pasteInput.addEventListener("paste", async (e) => {
    e.preventDefault();
    let files = [];

    if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
      files = Array.from(e.clipboardData.files);
    }

    if (files.length === 0 && e.clipboardData?.items) {
      for (const item of e.clipboardData.items) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }

    if (files.length === 0 && navigator.clipboard && navigator.clipboard.read) {
      try {
        const data = await navigator.clipboard.read();
        for (const item of data) {
          const pdfType = ios ? null : item.types.find(t => t === "application/pdf");
          const imgType = item.types.find(t => t.startsWith("image/"));
          const targetType = pdfType || imgType;
          if (targetType) {
            const blob = await item.getType(targetType);
            const ext = targetType.split("/")[1] || "bin";
            const name = `pasted_file_${new Date().toISOString().slice(0, 10)}.${ext}`;
            files.push(new File([blob], name, { type: targetType }));
          }
        }
      } catch (err) {
        console.warn("Async clipboard read failed:", err);
      }
    }

    if (files.length > 0) {
      selectedFiles = files;
      const dt = new DataTransfer();
      selectedFiles.forEach(f => dt.items.add(f));
      fileInput.files = dt.files;
      updateFilesList();
      toast("Files pasted successfully!");
      return;
    }

    if (ios) {
      toast("No photo found in clipboard. iOS can't paste PDFs into an app — in WhatsApp, use Share → Save to Files, then tap Browse Files above.");
    } else {
      let clipDesc = "";
      if (e.clipboardData) {
        const types = Array.from(e.clipboardData.types || []);
        if (types.length > 0) clipDesc = ` (contains: ${types.join(", ")})`;
      }
      toast(`No files found in clipboard${clipDesc}.`);
    }
  });

  fileInput.addEventListener("change", () => {
    selectedFiles = Array.from(fileInput.files);
    updateFilesList();
  });

  const card = el("div", { class: "card" }, [
    el("div", { class: "row" }, [
      el("div", { class: "field" }, [el("label", {}, "Family member"), memberSel]),
      el("div", { class: "field" }, [
        el("label", {}, "Lab report files"),
        el("div", { style: "display: flex; align-items: center; gap: 12px; min-height: 48px;" }, [
          fileInput,
          browseBtn,
          fileStatusText
        ])
      ]),
    ]),
    el("div", { style: "text-align: center; margin: 10px 0 16px; color: var(--muted); font-size: 13.5px; font-weight: 600;" }, "— OR —"),
    el("div", { class: "field", style: "margin-bottom: 20px;" }, [
      el("label", {}, ios ? "Paste photo(s) or screenshot(s)" : "Paste copied file(s) (Mac/Windows)"),
      pasteInput,
      ios ? el("p", { class: "modal-lead", style: "margin:8px 2px 0; font-size:13.5px" },
        "For a PDF from WhatsApp: tap Share → Save to Files, then use Browse Files above. Pasting only works for photos on iPhone/iPad.") : null,
    ].filter(Boolean)),
    el("button", { class: "btn btn-primary", onclick: async () => {
      if (selectedFiles.length === 0) return toast("Choose, drop or paste file(s) first");
      if (!memberSel.value) return toast("Add a family member first");
      status.innerHTML = ""; reviewMount.innerHTML = "";

      if (selectedFiles.length === 1) {
        // Direct single file flow for maximum speed and inline editing
        status.append(el("span", {}, [el("span", { class: "spinner" }), " Uploading…"]));
        const fd = new FormData();
        fd.append("file", selectedFiles[0]);
        fd.append("member_id", memberSel.value);
        try {
          let doc;
          try {
            doc = await api("/documents", { method: "POST", body: fd });
          } catch (e) {
            if (e.status === 409) {
              if (confirm(e.message + "\n\nDo you want to upload it anyway?")) {
                status.innerHTML = "";
                status.append(el("span", {}, [el("span", { class: "spinner" }), " Uploading (forced)…"]));
                doc = await api("/documents?force=true", { method: "POST", body: fd });
              } else {
                status.innerHTML = "";
                return;
              }
            } else {
              throw e;
            }
          }
          // Reading the report happens in the background now, so the upload is
          // finished the moment the file is saved. Say so plainly and let them
          // leave — waiting on a multi-minute AI call was the old behaviour and
          // it looked like the app had frozen.
          status.innerHTML = "";
          selectedFiles = [];
          renderUploadDone(status, [doc], () => Number(memberSel.value));
        } catch (e) {
          status.innerHTML = ""; status.append(el("div", { class: "warn" }, "Error: " + e.message));
        }
      } else {
        // Multi-file batch queue processing flow
        const statusItems = selectedFiles.map(f => {
          const label = el("span", { style: "font-weight:600; font-size:14px;" }, f.name);
          const stat = el("span", { style: "color:var(--muted); font-size:13.5px; font-weight:600;" }, "Pending");
          const row = el("div", { style: "display:flex; justify-content:space-between; align-items:center; padding: 10px 16px; border-bottom:1px solid var(--border);" }, [label, stat]);
          return { file: f, row, stat };
        });
        status.append(el("div", { class: "card", style: "margin-top:12px; padding:0; border:1px solid var(--border); border-bottom:none;" }, statusItems.map(item => item.row)));
        const uploaded = [];

        for (const item of statusItems) {
          item.stat.innerHTML = `<span class="spinner" style="margin-right:6px"></span> Uploading…`;
          const fd = new FormData();
          fd.append("file", item.file);
          fd.append("member_id", memberSel.value);
          
          let doc;
          try {
            doc = await api("/documents", { method: "POST", body: fd });
          } catch (e) {
            if (e.status === 409) {
              if (confirm(`${item.file.name}\n\nThis file has already been uploaded.\n\nDo you want to upload it anyway?`)) {
                item.stat.innerHTML = `<span class="spinner" style="margin-right:6px"></span> Uploading (forced)…`;
                try {
                  doc = await api("/documents?force=true", { method: "POST", body: fd });
                } catch (err2) {
                  item.stat.innerHTML = `❌ Error: ${err2.message}`;
                  item.stat.style.color = "var(--high)";
                  continue;
                }
              } else {
                item.stat.innerHTML = `⚠️ Skipped (duplicate)`;
                item.stat.style.color = "var(--muted)";
                continue;
              }
            } else {
              item.stat.innerHTML = `❌ Error: ${e.message}`;
              item.stat.style.color = "var(--high)";
              continue;
            }
          }
          
          // Uploaded. Reading it is the background's job — don't hold the
          // queue open waiting for an AI call per file.
          item.stat.textContent = "\u2713 Uploaded";
          item.stat.style.color = "var(--good)";
          uploaded.push(doc);
        }

        renderUploadDone(status, uploaded, () => Number(memberSel.value));
        selectedFiles = [];
      }
    } }, "Upload & extract"),
    status,
  ]);

  card.addEventListener("dragover", (e) => {
    e.preventDefault();
    card.classList.add("dragover");
  });
  card.addEventListener("dragleave", () => {
    card.classList.remove("dragover");
  });
  card.addEventListener("drop", (e) => {
    e.preventDefault();
    card.classList.remove("dragover");
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      selectedFiles = Array.from(e.dataTransfer.files);
      const dt = new DataTransfer();
      selectedFiles.forEach(f => dt.items.add(f));
      fileInput.files = dt.files;
      updateFilesList();
      toast("Files dropped successfully!");
    }
  });

  main.append(card, reviewMount);
}

// ---------------- paste raw data (auto validate, clean & import) ----------------
function renderPasteImport(main) {
  const memberSel = el("select");
  for (const m of state.members) {
    memberSel.append(el("option", { value: m.id, ...(m.id === state.activeMember ? { selected: "" } : {}) }, m.name));
  }

  const fallbackDateInput = el("input", { type: "date", value: "" });
  const rawInput = el("textarea", {
    rows: 10,
    class: "paste-raw-textarea",
    placeholder:
      "Paste any raw lab data here — single or multiple dates, portal copy-paste (MyChart, Quest, LabCorp), CSV/TSV, spreadsheets, emails, or notes.\n\n" +
      "Example (multi-date table):\n" +
      "Test              2024-03-12   2025-02-18   2026-01-10   Unit\n" +
      "Glucose           94           98           102 H        mg/dL\n" +
      "HbA1c             5.4          5.5          5.7          %\n" +
      "LDL Cholesterol   118          105          96           mg/dL",
  });

  const statusMount = el("div", { style: "margin-top: 14px;" });
  const resultMount = el("div", { style: "margin-top: 16px;" });

  const clearBtn = el("button", {
    type: "button",
    class: "btn btn-quiet",
    onclick: () => {
      rawInput.value = "";
      statusMount.innerHTML = "";
      resultMount.innerHTML = "";
      rawInput.focus();
    },
  }, "Clear");

  const importBtn = el("button", {
    type: "button",
    class: "btn btn-primary",
    onclick: async () => {
      const rawText = rawInput.value.trim();
      if (!rawText) return toast("Paste some raw lab data first");
      if (!memberSel.value) return toast("Add a family member first");

      importBtn.disabled = true;
      clearBtn.disabled = true;
      resultMount.innerHTML = "";
      statusMount.innerHTML = "";
      statusMount.append(el("div", { class: "paste-progress" }, [
        el("span", { class: "spinner" }),
        el("span", {}, " Cleaning, validating & importing data across all detected dates…"),
      ]));

      try {
        const res = await api("/paste-import", {
          method: "POST",
          body: {
            member_id: Number(memberSel.value),
            raw_text: rawText,
            default_date: fallbackDateInput.value || null,
          },
        });
        statusMount.innerHTML = "";
        renderPasteImportResult(resultMount, res, () => {
          rawInput.value = "";
          resultMount.innerHTML = "";
          rawInput.focus();
        });
        if (res.counts.imported > 0) {
          toast(`Imported ${res.counts.imported} result${res.counts.imported === 1 ? "" : "s"}`);
        } else if (res.counts.duplicates > 0 && res.counts.needs_review === 0) {
          toast("All pasted results were already on file");
        }
      } catch (e) {
        statusMount.innerHTML = "";
        statusMount.append(el("div", { class: "warn", style: "margin-top: 8px;" }, "Error: " + (e.message || "Failed to import pasted data")));
      } finally {
        importBtn.disabled = false;
        clearBtn.disabled = false;
      }
    },
  }, "✨ Validate, clean & import");

  const card = el("div", { class: "card" }, [
    el("div", { class: "row" }, [
      el("div", { class: "field" }, [el("label", {}, "Family member"), memberSel]),
      el("div", { class: "field" }, [
        el("label", {}, "Fallback date (optional)"),
        fallbackDateInput,
        el("div", { class: "field-hint" }, "Only used for rows where no date appears in the pasted text."),
      ]),
    ]),
    el("div", { class: "field", style: "margin-top: 8px;" }, [
      el("label", {}, "Raw lab data"),
      rawInput,
      el("div", { class: "field-hint" }, "Automatically unpivots multi-date tables, strips portal clutter, normalizes units, skips duplicates, and imports verified results."),
    ]),
    el("div", { class: "paste-actions" }, [importBtn, clearBtn]),
    statusMount,
  ]);

  main.append(card, resultMount);
}

function renderPasteImportResult(mount, res, onReset) {
  mount.innerHTML = "";
  const c = res.counts || { total: 0, imported: 0, duplicates: 0, needs_review: 0 };

  const pills = [
    res.member_name
      ? el("span", {
          class: "pill",
          style: "background: var(--accent-soft); color: var(--text-primary); border: 1px solid var(--border); text-transform: none; letter-spacing: normal; font-weight: 600;",
        }, `👤 ${res.member_name}`)
      : null,
    el("span", { class: "pill " + (c.imported > 0 ? "pill-green" : "pill-grey") }, `✓ ${c.imported} imported`),
    c.duplicates > 0 ? el("span", { class: "pill pill-grey" }, `↷ ${c.duplicates} duplicate${c.duplicates === 1 ? "" : "s"} skipped`) : null,
    c.needs_review > 0 ? el("span", { class: "pill pill-warn" }, `⚠️ ${c.needs_review} need review`) : null,
    res.dates_found?.length
      ? el("span", { class: "pill pill-grey", style: "text-transform: none; letter-spacing: normal;" }, `📅 ${res.dates_found.length} date${res.dates_found.length === 1 ? "" : "s"}: ${res.dates_found.map(fmtDate).join(", ")}`)
      : null,
  ].filter(Boolean);

  const summaryCard = el("div", { class: "card paste-summary-card" }, [
    el("div", { class: "paste-summary-head" }, [
      el("h3", { style: "margin: 0; font-size: 16px;" },
        c.imported > 0
          ? `Import complete for ${res.member_name}`
          : (c.needs_review > 0 ? `Cleaned ${c.total} rows — review needed` : "Already up to date")),
      el("div", { class: "paste-summary-pills" }, pills),
    ]),
    res.cleaning_notes?.length
      ? el("div", { class: "paste-cleaning-notes" }, [
          el("span", { class: "paste-cleaning-label" }, "Cleaned:"),
          ...res.cleaning_notes.map((n) => el("span", { class: "paste-note-chip" }, n)),
        ])
      : null,
    res.name_mismatch
      ? el("div", { class: "settings-warn", style: "margin-top: 10px;" },
          "The pasted text appears to name a different patient than the selected profile, so rows were held for review.")
      : null,
  ].filter(Boolean));

  const formatVal = (it) => {
    if (it.value == null && it.value_text) return it.value_text;
    const q = it.qualifier || "";
    const base = `${q}${it.value}${it.unit ? " " + it.unit : ""}`;
    if (it.value_canonical != null && it.canonical_unit && it.unit && it.unit.toLowerCase() !== it.canonical_unit.toLowerCase()) {
      return `${base} → ${Number(it.value_canonical.toFixed(2))} ${it.canonical_unit}`;
    }
    return base;
  };

  // Imported results table
  if (res.imported?.length) {
    const tableRows = res.imported.map((it) => {
      const flagPill = it.flag === "H"
        ? el("span", { class: "status-badge high" }, "High")
        : it.flag === "L"
          ? el("span", { class: "status-badge low" }, "Low")
          : el("span", { class: "status-badge good" }, "In range");
      return el("tr", {}, [
        el("td", {}, [
          el("strong", {}, it.matched_name || it.test_name),
          it.matched_name && it.matched_name.toLowerCase() !== it.test_name.toLowerCase()
            ? el("span", { class: "muted-inline", style: "margin-left: 6px; font-size: 12px;" }, `(${it.test_name})`)
            : null,
        ].filter(Boolean)),
        el("td", { style: "white-space: nowrap;" }, it.taken_at ? fmtDate(it.taken_at) : "—"),
        el("td", { style: "font-variant-numeric: tabular-nums;" }, formatVal(it)),
        el("td", {}, flagPill),
      ]);
    });

    summaryCard.append(el("div", { class: "paste-table-section" }, [
      el("div", { class: "paste-section-title" },
        res.member_name
          ? `Imported into ${res.member_name}'s profile (${res.imported.length})`
          : `Imported (${res.imported.length})`
      ),
      el("div", { class: "md-table-wrap" }, [
        el("table", { class: "md-table paste-result-table" }, [
          el("thead", {}, el("tr", {}, [
            el("th", {}, "Biomarker"),
            el("th", {}, "Date"),
            el("th", {}, "Value"),
            el("th", {}, "Status"),
          ])),
          el("tbody", {}, tableRows),
        ]),
      ]),
    ]));
  }

  // Needs review table
  if (res.needs_review?.length) {
    const revRows = res.needs_review.map((it) => el("tr", {}, [
      el("td", {}, el("strong", {}, it.test_name)),
      el("td", { style: "white-space: nowrap;" }, it.taken_at ? fmtDate(it.taken_at) : "Missing"),
      el("td", { style: "font-variant-numeric: tabular-nums;" }, formatVal(it)),
      el("td", { style: "color: var(--low); font-size: 12.5px;" }, it.error_reason || "Needs review"),
    ]));

    summaryCard.append(el("div", { class: "paste-table-section" }, [
      el("div", { class: "paste-section-title", style: "color: var(--low);" }, `Held for review (${res.needs_review.length})`),
      el("div", { class: "md-table-wrap" }, [
        el("table", { class: "md-table paste-result-table" }, [
          el("thead", {}, el("tr", {}, [
            el("th", {}, "Raw Test"),
            el("th", {}, "Date"),
            el("th", {}, "Value"),
            el("th", {}, "Reason"),
          ])),
          el("tbody", {}, revRows),
        ]),
      ]),
    ]));
  }

  // Skipped duplicates (compact list)
  if (res.duplicates?.length) {
    const dupContent = el("div", { class: "md-table-wrap" }, [
      el("table", { class: "md-table paste-result-table" }, [
        el("thead", {}, el("tr", {}, [
          el("th", {}, "Biomarker"),
          el("th", {}, "Date"),
          el("th", {}, "Value"),
        ])),
        el("tbody", {}, res.duplicates.map((it) => el("tr", {}, [
          el("td", {}, it.matched_name || it.test_name),
          el("td", { style: "white-space: nowrap;" }, it.taken_at ? fmtDate(it.taken_at) : "—"),
          el("td", { style: "font-variant-numeric: tabular-nums;" }, formatVal(it)),
        ]))),
      ]),
    ]);
    summaryCard.append(el("div", { style: "margin-top: 12px;" }, createCollapsible(
      "Skipped duplicates (already on file)",
      `${res.duplicates.length}`,
      dupContent,
      false,
    )));
  }

  // Bottom action buttons
  const actions = el("div", { class: "paste-actions", style: "margin-top: 16px;" }, [
    c.needs_review > 0
      ? el("button", {
          type: "button",
          class: "btn btn-primary",
          onclick: () => openReview({
            id: res.document_id,
            member_id: res.member_id,
            filename: `Pasted Data (${res.dates_found?.length ? res.dates_found[res.dates_found.length - 1] : "Raw"})`,
          }),
        }, `Review ${c.needs_review} remaining item${c.needs_review === 1 ? "" : "s"}`)
      : null,
    el("button", {
      type: "button",
      class: c.needs_review > 0 ? "btn" : "btn btn-primary",
      onclick: () => navigateTo("overview", { activeMember: res.member_id }),
    }, `View ${res.member_name}'s results`),
    el("button", {
      type: "button",
      class: "btn btn-quiet",
      onclick: onReset,
    }, "Paste more data"),
  ].filter(Boolean));

  summaryCard.append(actions);
  mount.append(summaryCard);
}

// ---------------- manual entry (no AI, no document) ----------------
function renderManualEntry(main) {
  const memberSel = el("select");
  for (const m of state.members) memberSel.append(el("option", { value: m.id, ...(m.id === state.activeMember ? { selected: "" } : {}) }, m.name));
  const dateInput = el("input", { type: "date", value: today() });

  const sorted = [...state.testTypes].sort((a, b) => a.name.localeCompare(b.name));
  const rowsMount = el("div");
  const rows = [];

  function addRow() {
    const typeSel = el("select");
    typeSel.append(el("option", { value: "" }, "— choose test —"));
    for (const t of sorted) typeSel.append(el("option", { value: t.id }, t.name + (t.canonical_unit ? ` (${t.canonical_unit})` : "")));
    typeSel.append(el("option", { value: "__new__" }, "➕ New test…"));
    const nameInput = el("input", { type: "text", placeholder: "New test name", style: "display:none;margin-top:6px" });
    const valInput = el("input", { type: "number", step: "any", placeholder: "Value" });
    const unitMount = el("div");
    let unitField = el("input", { type: "text", placeholder: "Unit" });
    unitMount.append(unitField);
    typeSel.addEventListener("change", () => {
      const isNew = typeSel.value === "__new__";
      nameInput.style.display = isNew ? "" : "none";
      unitMount.innerHTML = "";
      const t = state.testTypes.find((x) => String(x.id) === typeSel.value);
      if (t && unitOptions(t).filter(Boolean).length) {
        unitField = el("select", {}, unitOptions(t).map((u) => el("option", { value: u }, u || "—")));
      } else {
        unitField = el("input", { type: "text", placeholder: "Unit" });
      }
      unitMount.append(unitField);
    });
    const row = { typeSel, nameInput, valInput, unit: () => unitField.value, rowEl: null };
    row.rowEl = el("div", { class: "manual-row" }, [
      el("div", {}, [typeSel, nameInput]),
      valInput, unitMount,
      el("button", { class: "btn btn-sm btn-danger", onclick: () => {
        rows.splice(rows.indexOf(row), 1);
        row.rowEl.remove();
      } }, "✕"),
    ]);
    rows.push(row);
    rowsMount.append(row.rowEl);
  }
  addRow();

  const saveBtn = el("button", { class: "btn btn-primary", onclick: async () => {
    if (!memberSel.value) return toast("Add a family member first");
    const active = rows.filter((r) => r.typeSel.value);
    if (!active.length) return toast("Choose at least one test");
    saveBtn.disabled = true;
    try {
      const items = [];
      for (const r of active) {
        const v = Number(r.valInput.value);
        if (r.valInput.value.trim() === "" || isNaN(v)) throw new Error("Every row needs a numeric value");
        let typeId;
        if (r.typeSel.value === "__new__") {
          const nm = r.nameInput.value.trim();
          if (!nm) throw new Error("New tests need a name");
          const created = await api("/test-types", { method: "POST", body: { name: nm, canonical_unit: r.unit().trim() } });
          typeId = created.id;
        } else {
          typeId = Number(r.typeSel.value);
        }
        items.push({ test_type_id: typeId, value: v, unit: r.unit().trim(), note: null });
      }
      const res = await commitResults({
        member_id: Number(memberSel.value), taken_at: dateInput.value, items,
      });
      if (res.cancelled) { toast("Cancelled — nothing saved"); return; }
      let msg = `Saved ${res.created} result${res.created !== 1 ? "s" : ""}`;
      if (res.skipped?.length) msg += ` · skipped ${res.skipped.length} (${res.skipped[0].reason})`;
      toast(msg);
      if (res.created) {
        await loadCore();
        navigateTo("overview", { activeMember: Number(memberSel.value) });
      }
    } catch (e) {
      toast("Error: " + e.message);
    } finally {
      saveBtn.disabled = false;
    }
  } }, "Save results");

  main.append(el("div", { class: "card" }, [
    el("div", { class: "row" }, [
      el("div", { class: "field" }, [el("label", {}, "Family member"), memberSel]),
      el("div", { class: "field" }, [el("label", {}, "Collection date"), dateInput]),
    ]),
    el("div", { class: "manual-row manual-head" }, [el("div", {}, "Test"), el("div", {}, "Value"), el("div", {}, "Unit"), el("div", {}, "")]),
    rowsMount,
    el("div", { style: "margin-top:12px" }, el("button", { class: "ghost-btn", style: "width:auto", onclick: addRow }, "＋ Add another test")),
    el("div", { style: "margin-top:16px" }, saveBtn),
  ]));
}

function createCollapsible(title, count, contentEl, defaultOpen = false) {
  const arrow = el("span", { style: "transition: transform 0.2s ease; margin-right: 8px; display: inline-block;" }, defaultOpen ? "▼" : "▶");
  // No badge rather than an empty pill: a section whose state needs no summary
  // (0, "", null) should show nothing at all.
  const countBadge = (count === 0 || count === "" || count == null)
    ? null
    : el("span", { class: "pill", style: "background: var(--page-tint); color: var(--text-secondary); margin-left: auto;" }, String(count));
  
  const header = el("div", { 
    class: "card-header", 
    style: "display: flex; align-items: center; cursor: pointer; padding: 12px 16px; font-weight: bold; background: var(--panel-2); border-radius: var(--radius-sm);" 
  }, [
    arrow,
    el("span", { style: "font-family: var(--sans-display);" }, title),
    countBadge
  ]);
  
  contentEl.style.display = defaultOpen ? "block" : "none";
  
  const wrapper = el("div", { class: "card", style: "margin-bottom: 16px; overflow: hidden;" }, [
    header,
    contentEl
  ]);
  
  header.onclick = () => {
    const isVisible = contentEl.style.display !== "none";
    contentEl.style.display = isVisible ? "none" : "block";
    arrow.textContent = isVisible ? "▶" : "▼";
  };

  // Let a caller open the section directly — the "Show them" link in the
  // auto-import summary needs this and shouldn't have to synthesise a click.
  wrapper.expand = () => {
    contentEl.style.display = "block";
    arrow.textContent = "▼";
  };

  return wrapper;
}

function renderReview(mount, doc, memberId, result, main, errorMsg, isLegacy) {
  mount.innerHTML = "";
  
  if (errorMsg) {
    const bannerStatus = el("span", { style: "margin-left: 12px; vertical-align: middle;" });
    const extractBtn = el("button", { 
      class: "btn btn-primary", 
      style: "margin: 0;",
      onclick: async () => {
        extractBtn.disabled = true;
        bannerStatus.innerHTML = ""; 
        bannerStatus.append(el("span", {}, [el("span", { class: "spinner" }), " Reading the report… this can take a few minutes"]));
        try {
          await api(`/documents/${doc.id}/extract`, { method: "POST", body: {} });
          const newResult = await api(`/documents/${doc.id}/extraction`);
          toast("Extraction complete!");
          // Re-render the review page with the fresh extraction results
          renderReview(mount, doc, memberId, newResult, main);
        } catch (err) {
          toast("Extraction failed: " + err.message);
          extractBtn.disabled = false;
          bannerStatus.innerHTML = "";
          bannerStatus.append(el("span", { class: "warn", style: "margin-left: 8px; color: var(--high);" }, "Error: " + err.message));
        }
      } 
    }, isLegacy ? "Extract with AI" : "🔄 Retry extraction");

    const errorCard = el("div", { 
      class: "card", 
      style: "padding: 16px; margin-bottom: 16px; border-left: 4px solid var(--accent); background: var(--page-tint);" 
    }, [
      el("h4", { style: "margin: 0 0 8px; color: var(--accent); font-size: 15px;" }, isLegacy ? "Ready for AI Extraction" : "Extraction Issue"),
      el("p", { class: "page-sub", style: "margin: 0 0 12px; font-size: 13.5px;" }, errorMsg),
      el("div", {}, [
        extractBtn,
        bannerStatus
      ])
    ]);
    mount.append(errorCard);
  }
  
  const reportDate = (result.report_date || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
  
  // Categorize items
  const needsReviewItems = result.items.filter(it => it.status === "needs_review" || !it.status);
  const importedItems = result.items.filter(it => it.status === "imported");
  const skippedItems = result.items.filter(it => it.status === "skipped" || it.status === "failed");
  
  // 1. Needs Review Section
  const needsReviewContent = el("div");
  const rows = [];
  
  if (needsReviewItems.length === 0) {
    needsReviewContent.append(el("div", { class: "empty", style: "padding: 16px 0;" }, "No items remaining to review."));
  } else {
    const selectAllCb = el("input", { type: "checkbox", checked: "" });
    selectAllCb.addEventListener("change", () => {
      rows.forEach(r => {
        r.importCb.checked = selectAllCb.checked;
      });
    });

    const head = el("div", { class: "review-row review-head" }, [
      el("div", { style: "display: flex; align-items: center; justify-content: center;" }, selectAllCb),
      el("div", {}, "Test"), el("div", {}, "Value"), el("div", {}, "Unit"), el("div", {}, "Flag"),
    ]);
    const body = el("div");
    
    needsReviewItems.forEach((item) => {
      const matchSel = el("select", { style: "width:100%" });
      matchSel.append(el("option", { value: "__new__" }, `➕ Track as new: ${item.test_name}`));
      for (const t of state.testTypes) matchSel.append(el("option", { value: String(t.id) }, `Merge into: ${t.name}`));
      matchSel.append(el("option", { value: "" }, "— skip (don't save) —"));
      matchSel.value = item.matched_test_type_id ? String(item.matched_test_type_id) : "__new__";
      
      const isQual = item.value == null && item.value_text != null;
      const valInput = isQual
        ? el("input", { type: "text", value: item.value_text, style: "width:100%" })
        : el("input", { type: "number", step: "any", value: item.value, style: "width:100%" });
      const unitInput = el("input", { type: "text", value: item.unit, style: "width:100%", ...(isQual ? { placeholder: "—", disabled: "" } : {}) });
      const flagInput = el("input", { type: "text", value: item.flag || "", placeholder: "—", style: "width:100%" });
      const warn = el("div", { class: "warn", style: "grid-column:1/-1; display:none; margin-bottom:8px;" });
      
      // Page link helper
      const pageLink = item.page_number 
        ? el("a", { 
          href: "#",
          onclick: (e) => { e.preventDefault(); openDocumentFile(doc.id, item.page_number); },
          class: "pill pill-ok",
          style: "font-size: 11px; padding: 2px 6px; margin-left: 8px; text-decoration: none; display: inline-block;" 
        }, `Page ${item.page_number}`)
        : null;
        
      const datePill = item.taken_at
        ? el("span", {
            class: "pill pill-grey",
            style: "font-size: 11px; padding: 2px 6px; margin-left: 6px; display: inline-block;",
          }, fmtDate(item.taken_at))
        : null;

      const rowLabel = el("div", {}, [
        el("div", { style: "font-size:13px;color:var(--muted); display:flex; align-items:center; flex-wrap:wrap; margin-bottom:4px;" }, [
          el("span", {}, item.test_name),
          datePill,
          pageLink
        ]),
        matchSel
      ]);
      
      const importCb = el("input", { type: "checkbox", checked: "" });
      
      const rowEl = el("div", { class: "review-row", style: "align-items: center;" }, [
        el("div", { style: "display: flex; align-items: center; justify-content: center;" }, importCb),
        rowLabel,
        valInput, unitInput, flagInput,
      ]);
      
      body.append(rowEl, warn);
      rows.push({ importCb, matchSel, valInput, unitInput, flagInput, warn, item, isQual });
    });
    
    const commitBtn = el("button", { class: "btn btn-primary", onclick: async () => {
      commitBtn.disabled = true;
      const original = commitBtn.textContent;
      commitBtn.textContent = "Saving…";
      try {
        const items = [];
        for (const r of rows) {
          if (!r.importCb.checked) continue; // user deselected this row
          const sel = r.matchSel.value;
          if (sel === "") continue; // explicitly skipped
          let typeId;
          if (sel === "__new__") {
            const created = await api("/test-types", { method: "POST", body: {
              name: r.item.test_name,
              canonical_unit: r.unitInput.value.trim(),
              ref_low: r.item.ref_low ?? null,
              ref_high: r.item.ref_high ?? null,
            } });
            typeId = created.id;
          } else {
            typeId = Number(sel);
          }
          items.push(r.isQual ? {
            test_type_id: typeId,
            value: null,
            value_text: r.valInput.value.trim(),
            unit: "",
            flag: r.flagInput.value.trim() || null,
            note: null,
            document_item_id: r.item.id,
            taken_at: r.item.taken_at || undefined,
          } : {
            test_type_id: typeId,
            value: Number(r.valInput.value),
            unit: r.unitInput.value.trim(),
            qualifier: r.item.qualifier ?? null,
            ref_low: r.item.ref_low ?? null,
            ref_high: r.item.ref_high ?? null,
            note: null,
            document_item_id: r.item.id,
            taken_at: r.item.taken_at || undefined,
          });
        }
        if (!items.length) { toast("No items selected for import"); commitBtn.disabled = false; commitBtn.textContent = original; return; }
        const mid = typeof memberId === "function" ? memberId() : memberId;
        if (!mid) { toast("Choose a family member first"); commitBtn.disabled = false; commitBtn.textContent = original; return; }
        const res = await commitResults({
          member_id: mid, taken_at: reportDate, document_id: doc.id, items,
        });
        if (res.cancelled) { toast("Cancelled — nothing saved"); commitBtn.disabled = false; commitBtn.textContent = original; return; }
        const nSkip = (res.skipped || []).length;
        let msg = `Saved ${res.created} result${res.created !== 1 ? "s" : ""}`;
        if (nSkip) msg += ` · skipped ${nSkip} (${res.skipped[0].reason})`;
        toast(msg);
        await loadCore();
        navigateTo("overview", { activeMember: mid });
      } catch (e) {
        toast("Error: " + e.message);
        commitBtn.disabled = false; commitBtn.textContent = original;
      }
    } }, "Save remaining results");
    
    needsReviewContent.append(head, body, el("div", { style: "margin-top:16px" }, commitBtn));
  }
  
  // Resolve destination / imported profile names
  const mid = typeof memberId === "function" ? memberId() : memberId;
  const member = state.members.find(m => m.id === mid);
  const memberName = member ? member.name : (result.member_name || doc.member_name || "Unknown Profile");
  const distinctImportedNames = [...new Set(
    importedItems
      .map(it => (it.imported_member_name || "").trim())
      .filter(Boolean)
  )];
  const importedTargetName = distinctImportedNames.length > 0
    ? distinctImportedNames.join(" & ")
    : (result.member_name || memberName);

  // 2. Imported Results Section
  const importedContent = el("div");
  if (importedItems.length === 0) {
    importedContent.append(el("div", { class: "empty", style: "padding: 16px 0;" }, "No items have been imported yet."));
  } else {
    const list = el("div", { style: "display: flex; flex-direction: column; gap: 8px;" });
    importedItems.forEach(it => {
      const canonName = it.matched_name || it.test_name;
      const showRawName = Boolean(
        it.matched_name && it.test_name && it.matched_name.trim().toLowerCase() !== it.test_name.trim().toLowerCase()
      );
      const rowProfile = it.imported_member_name || result.member_name || memberName;
      let displayVal;
      if (it.value != null) {
        const q = it.qualifier || "";
        const u = it.unit ? ` ${it.unit}` : "";
        displayVal = `${q}${it.value}${u}`;
        if (it.value_canonical != null && it.canonical_unit && it.unit && it.unit.toLowerCase() !== it.canonical_unit.toLowerCase()) {
          displayVal += ` → ${Number(it.value_canonical.toFixed(2))} ${it.canonical_unit}`;
        }
      } else {
        displayVal = it.value_text || "—";
      }
      const statusPill = it.flag === "H"
        ? el("span", { class: "pill pill-H" }, "High")
        : it.flag === "L"
          ? el("span", { class: "pill pill-L" }, "Low")
          : el("span", { class: "pill pill-ok" }, "In range");

      list.append(el("div", {
        style: "display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 12px; background: var(--page-tint); border-radius: var(--radius-sm);"
      }, [
        el("div", { style: "display: flex; align-items: center; gap: 6px; flex-wrap: wrap;" }, [
          el("span", { style: "font-weight: 600;" }, canonName),
          showRawName
            ? el("span", { class: "muted-inline", style: "font-size: 12px; color: var(--muted);" }, `(${it.test_name})`)
            : null,
          it.taken_at
            ? el("span", {
                class: "pill pill-grey",
                style: "font-size: 11px; padding: 2px 8px; text-transform: none; letter-spacing: normal;",
              }, fmtDate(it.taken_at))
            : null,
          rowProfile && rowProfile !== "Unknown Profile"
            ? el("span", {
                class: "pill",
                style: "font-size: 11px; padding: 2px 8px; background: var(--accent-soft); color: var(--text-primary); border: 1px solid var(--border); text-transform: none; letter-spacing: normal; font-weight: 600;",
              }, `👤 ${rowProfile}`)
            : null,
        ].filter(Boolean)),
        el("div", { style: "display: flex; align-items: center; gap: 8px; font-variant-numeric: tabular-nums;" }, [
          el("span", {}, displayVal),
          statusPill,
        ])
      ]));
    });
    importedContent.append(list);
  }

  // 3. Skipped / Failed Section
  const skippedContent = el("div");
  if (skippedItems.length === 0) {
    skippedContent.append(el("div", { class: "empty", style: "padding: 16px 0;" }, "No skipped or failed items."));
  } else {
    const list = el("div", { style: "display: flex; flex-direction: column; gap: 8px;" });
    skippedItems.forEach(it => {
      list.append(el("div", { 
        style: "display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; background: var(--page-tint); border-radius: var(--radius-sm);" 
      }, [
        el("span", { style: "font-weight: 600; text-decoration: line-through; color: var(--muted);" }, it.test_name),
        el("span", { style: "font-size: 13px; color: var(--muted);" }, it.error_reason || "User skipped")
      ]));
    });
    skippedContent.append(list);
  }

  const importedSectionTitle = (importedItems.length > 0 && importedTargetName && importedTargetName !== "Unknown Profile")
    ? `Successfully imported into ${importedTargetName}'s profile`
    : "Successfully imported results";

  const colNeedsReview = createCollapsible("Items needing review", needsReviewItems.length, needsReviewContent, true);
  const colImported = createCollapsible(importedSectionTitle, importedItems.length, importedContent, false);
  const colSkipped = createCollapsible("Skipped or failed items", skippedItems.length, skippedContent, false);

  // What the importer already settled, so the page can lead with the short list
  // that actually needs a person instead of the whole report.
  const auto = result.auto || {};
  const autoDone = (auto.imported || 0) + (auto.duplicates || 0);
  const autoParts = [];
  if (auto.imported) {
    autoParts.push(
      importedTargetName && importedTargetName !== "Unknown Profile"
        ? `${auto.imported} imported into ${importedTargetName}'s profile`
        : `${auto.imported} imported`
    );
  }
  if (auto.duplicates) autoParts.push(`${auto.duplicates} already on file, skipped`);

  const headerKids = [
    el("h3", { style: "margin-top:0" }, needsReviewItems.length ? "A few results need you" : "Review extracted results"),
    el("p", { class: "page-sub", style: "margin-bottom:6px" }, `From ${result.lab_name || doc.filename}${result.patient_name ? " · patient: " + result.patient_name : ""} · extracted by ${result.provider}/${result.model}`),
  ];
  if (autoDone) {
    headerKids.push(el("div", { class: "auto-summary" }, [
      el("span", { class: "auto-summary-check" }, "✓"),
      el("span", {}, `${autoParts.join(" · ")} — nothing to decide on ${autoDone === 1 ? "that one" : "those"}.`),
      el("button", {
        class: "linkish",
        onclick: () => {
          const targetCol = importedItems.length ? colImported : colSkipped;
          targetCol.expand();
          targetCol.scrollIntoView({ behavior: "smooth", block: "start" });
        },
      }, "Show them"),
    ]));
  }
  headerKids.push(
    el("p", { class: "page-sub", style: "margin: 10px 0 0 0;" },
      needsReviewItems.length
        ? "These are the rows the importer would not decide on its own — a new test it hasn't seen, a missing unit, or a value that clashes with one already on file."
        : "Every test is tracked by default. Use a row's dropdown to merge it into an existing test (so units line up on one chart) or skip it.")
  );
  mount.append(el("div", { class: "card", style: "padding: 16px; margin-bottom: 16px;" }, headerKids));

  // Summary Section
  const profileSpan = el("strong", { id: "summary-member-name" }, memberName);

  const summaryCard = el("div", { class: "summary-card" }, [
    el("div", {}, [
      el("div", { class: "summary-label" }, "Detected Patient Name"),
      el("div", { class: "summary-val" }, result.patient_name || "Unknown")
    ]),
    el("div", {}, [
      el("div", { class: "summary-label" }, "Lab"),
      el("div", { class: "summary-val" }, result.lab_name || "Unknown")
    ]),
    el("div", {}, [
      el("div", { class: "summary-label" }, "Collection Date"),
      el("div", { class: "summary-val" }, fmtDate(result.report_date))
    ]),
    el("div", {}, [
      el("div", { class: "summary-label" }, "Destination Profile"),
      el("div", { class: "summary-val" }, [
        "Importing into ",
        profileSpan,
        "'s profile"
      ])
    ])
  ]);
  mount.append(summaryCard);
  
  mount.append(colNeedsReview, colImported, colSkipped);
}

// Move a whole import (report + its saved results) to another member — for a
// report uploaded under the wrong person.
function openReassignDoc(doc) {
  const sel = el("select");
  for (const m of state.members) sel.append(el("option", { value: m.id, ...(m.id === doc.member_id ? { selected: "" } : {}) }, m.name));
  const n = doc.result_count;
  openModal(`Move "${doc.filename}"`, [
    el("p", { class: "page-sub", style: "margin:0 0 14px" },
      `Reassigns this report${n ? ` and its ${n} saved result${n !== 1 ? "s" : ""}` : ""} to another family member.`),
    el("div", { class: "field" }, [el("label", {}, "Move to"), sel]),
  ], [
    el("button", { class: "btn", onclick: closeModal }, "Cancel"),
    el("button", { class: "btn btn-primary", onclick: async () => {
      const res = await api(`/documents/${doc.id}/reassign`, { method: "POST", body: { member_id: Number(sel.value) } });
      const to = state.members.find((m) => m.id === Number(sel.value));
      toast(`Moved ${res.moved} result${res.moved !== 1 ? "s" : ""} to ${to ? to.name : "member"}`);
      closeModal();
      await loadCore(); render();
    } }, "Move"),
  ]);
}

// Delete an entire import: the report and every result saved from it.
async function deleteImport(doc) {
  const n = doc.result_count;
  const msg = n
    ? `Delete "${doc.filename}" and the ${n} result${n !== 1 ? "s" : ""} saved from it? This can't be undone.`
    : `Delete "${doc.filename}"? This can't be undone.`;
  if (!confirm(msg)) return;
  const res = await api(`/documents/${doc.id}`, { method: "DELETE" });
  toast(`Import deleted · ${res.deleted_results} result${res.deleted_results !== 1 ? "s" : ""} removed`);
  await loadCore(); render();
}

function renderDocList(container, docs) {
  // Deprecated by new timeline system. Removed to keep codebase clean.
}

async function renderDocuments(main) {
  main.innerHTML = "";
  document.querySelectorAll('[data-view="documents"]').forEach((b) => b.classList.add("active"));
  
  if (!state.docFilter || state.docFilter.patient !== undefined) {
    // Overwrite legacy filter schema with new global filter model
    state.docFilter = {
      search: "",
      memberId: "",      // "" = Everyone, "unassigned", or member ID (string)
      statusGroup: "all", // "all", "needs_attention", "done"
      limit: 15,
      offset: 0
    };
  }

  main.append(el("div", { class: "page-head" }, el("div", {}, [
    el("h1", { class: "page-title" }, "Documents"),
    el("p", { class: "page-sub" }, "Every uploaded report is kept locally as a backup you can reopen anytime."),
  ])));

  // 1. Pinned Needs Attention Strip
  const attentionContainer = el("div");
  main.append(attentionContainer);
  
  const loadAttentionStrip = async () => {
    try {
      const attentionDocs = await api("/documents?status_group=needs_attention");
      if (attentionDocs.length > 0) {
        const expandBtn = el("button", { 
          class: "btn btn-sm ghost-btn", 
          style: "margin: 0; padding: 2px 8px; font-size: 11px;" 
        });
        let expanded = false;
        const cardsContainer = el("div", { class: "attention-cards-container" });
        
        const renderAttentionCards = () => {
          cardsContainer.innerHTML = "";
          const visibleDocs = expanded ? attentionDocs : attentionDocs.slice(0, 5);
          visibleDocs.forEach(d => {
            const initialsStr = d.member_name ? d.member_name.trim().slice(0, 1).toUpperCase() : "?";
            const colorStr = d.member_name ? (state.members.find(m => m.id === d.member_id)?.color || "#5c554e") : "#a0a0a0";
            const statusTextMap = {
              "processing": "Reading it now",
              "needs_review": "Needs review",
              "partially_imported": "Partially imported",
              "failed": "Couldn't read it"
            };
            // A report still being read needs nothing from anyone yet, so it
            // gets a neutral pill and no call to action.
            const pillClass = d.status === "failed" ? "pill-red"
                            : d.status === "processing" ? "pill-grey" : "pill-amber";
            const buttonText = d.status === "failed" ? "Retry"
                             : d.status === "processing" ? "Check progress" : "Review →";
            
            const card = el("div", { class: "attention-card", onclick: () => openReview(d) }, [
              el("div", { class: "attention-card-title" }, d.filename),
              el("div", { class: "attention-card-meta" }, `${d.lab_name || "Unknown Lab"} · ${fmtDate(d.report_date || d.created_at)}`),
              el("div", { class: "attention-card-footer" }, [
                el("div", { style: "display: flex; align-items: center; gap: 6px;" }, [
                  el("span", { class: "avatar", style: `background:${colorStr}; width: 18px; height: 18px; font-size: 9px; line-height: 18px;` }, initialsStr),
                  el("span", { style: "font-size: 12px; font-weight: 500;" }, d.member_name || "Unassigned")
                ]),
                el("button", { 
                  class: "btn btn-sm btn-primary", 
                  style: "margin: 0; padding: 2px 8px; font-size: 11px;",
                  onclick: (e) => { e.stopPropagation(); openReview(d); }
                }, buttonText),
                el("span", { class: "pill " + pillClass, style: "font-size: 11px; padding: 2px 8px; margin-left: 8px;" }, statusTextMap[d.status] || d.status)
              ])
            ]);
            cardsContainer.append(card);
          });
          
          if (attentionDocs.length > 5) {
            expandBtn.textContent = expanded ? "Show less" : `+${attentionDocs.length - 5} more`;
          }
        };
        
        expandBtn.onclick = (e) => {
          e.stopPropagation();
          expanded = !expanded;
          renderAttentionCards();
        };
        
        renderAttentionCards();
        
        attentionContainer.innerHTML = "";
        attentionContainer.append(el("div", { class: "needs-attention-strip" }, [
          el("div", { class: "needs-attention-title", style: "display: flex; justify-content: space-between; align-items: center;" }, [
            el("span", {}, "⚠️ Needs Attention"),
            attentionDocs.length > 5 ? expandBtn : null
          ].filter(Boolean)),
          cardsContainer
        ]));
      }
    } catch (e) {
      console.error("Failed to load attention strip", e);
    }
  };
  
  loadAttentionStrip();

  // 2. Fetch overall document metadata once to calculate chip counts
  const allDocs = await api("/documents");
  
  // Patient Selector chips
  const patientPills = el("div", { class: "status-tallies", style: "margin-bottom: 12px; flex-wrap: wrap; gap: 8px;" });
  
  patientPills.append(el("button", {
    class: "status-tally-btn" + (state.docFilter.memberId === "" ? " active" : ""),
    onclick: () => { state.docFilter.memberId = ""; state.docFilter.offset = 0; refreshTimeline(); }
  }, ["Everyone", el("span", { class: "status-tally-count" }, String(allDocs.length))]));
  
  const unassignedCount = allDocs.filter(d => !d.member_name).length;
  if (unassignedCount > 0) {
    patientPills.append(el("button", {
      class: "status-tally-btn" + (state.docFilter.memberId === "unassigned" ? " active" : ""),
      onclick: () => { state.docFilter.memberId = "unassigned"; state.docFilter.offset = 0; refreshTimeline(); }
    }, ["Unassigned", el("span", { class: "status-tally-count" }, String(unassignedCount))]));
  }
  
  state.members.forEach(m => {
    const count = allDocs.filter(d => d.member_id === m.id).length;
    patientPills.append(el("button", {
      class: "status-tally-btn" + (state.docFilter.memberId === String(m.id) ? " active" : ""),
      onclick: () => { state.docFilter.memberId = String(m.id); state.docFilter.offset = 0; refreshTimeline(); }
    }, [m.name, el("span", { class: "status-tally-count" }, String(count))]));
  });

  // Status Selector chips
  const statusPills = el("div", { class: "status-tallies", style: "margin-bottom: 16px; flex-wrap: wrap; gap: 8px;" });
  
  statusPills.append(el("button", {
    class: "status-tally-btn" + (state.docFilter.statusGroup === "all" ? " active" : ""),
    onclick: () => { state.docFilter.statusGroup = "all"; state.docFilter.offset = 0; refreshTimeline(); }
  }, ["All", el("span", { class: "status-tally-count" }, String(allDocs.length))]));
  
  const needsCount = allDocs.filter(d => ["needs_review", "partially_imported", "failed"].includes(d.status)).length;
  statusPills.append(el("button", {
    class: "status-tally-btn" + (state.docFilter.statusGroup === "needs_attention" ? " active" : ""),
    onclick: () => { state.docFilter.statusGroup = "needs_attention"; state.docFilter.offset = 0; refreshTimeline(); }
  }, ["Needs Attention", el("span", { class: "status-tally-count" }, String(needsCount))]));
  
  const doneCount = allDocs.filter(d => ["fully_imported", "reviewed"].includes(d.status)).length;
  statusPills.append(el("button", {
    class: "status-tally-btn" + (state.docFilter.statusGroup === "done" ? " active" : ""),
    onclick: () => { state.docFilter.statusGroup = "done"; state.docFilter.offset = 0; refreshTimeline(); }
  }, ["Done", el("span", { class: "status-tally-count" }, String(doneCount))]));

  // Search Box
  const searchInput = el("input", {
    type: "search",
    placeholder: "Search by file name or lab...",
    class: "doc-search-input",
    style: "flex: 1; margin: 0;",
    value: state.docFilter.search,
    oninput: (e) => {
      state.docFilter.search = e.target.value;
      state.docFilter.offset = 0;
      refreshTimeline();
    }
  });

  const filterRow = el("div", { 
    style: "display: flex; flex-direction: column; gap: 12px; margin-bottom: 24px;" 
  }, [
    el("div", { style: "display: flex; gap: 12px; align-items: center;" }, [
      el("div", { class: "doc-search-box", style: "flex: 1; margin: 0;" }, searchInput)
    ]),
    patientPills,
    statusPills
  ]);
  main.append(filterRow);

  // 3. Timeline Layout
  const timelineContent = el("div", { class: "timeline-main-content" });
  const yearRail = el("div", { class: "year-jump-rail" });
  
  const layoutContainer = el("div", { class: "timeline-layout-container" }, [
    timelineContent,
    yearRail
  ]);
  main.append(layoutContainer);

  let loadedDocs = [];

  const refreshTimeline = async () => {
    timelineContent.innerHTML = "";
    yearRail.innerHTML = "";
    loadedDocs = [];
    state.docFilter.offset = 0;
    
    patientPills.querySelectorAll(".status-tally-btn").forEach(btn => btn.classList.remove("active"));
    const activePatientBtn = Array.from(patientPills.children).find(btn => {
      const text = btn.textContent.toLowerCase();
      if (state.docFilter.memberId === "") return text.includes("everyone");
      if (state.docFilter.memberId === "unassigned") return text.includes("unassigned");
      const member = state.members.find(m => m.id === Number(state.docFilter.memberId));
      return member && text.includes(member.name.toLowerCase());
    });
    if (activePatientBtn) activePatientBtn.classList.add("active");
    
    statusPills.querySelectorAll(".status-tally-btn").forEach(btn => btn.classList.remove("active"));
    const activeStatusBtn = Array.from(statusPills.children).find(btn => {
      const text = btn.textContent.toLowerCase();
      if (state.docFilter.statusGroup === "all") return text.includes("all");
      if (state.docFilter.statusGroup === "needs_attention") return text.includes("needs attention");
      if (state.docFilter.statusGroup === "done") return text.includes("done");
    });
    if (activeStatusBtn) activeStatusBtn.classList.add("active");
    
    await loadNextPage();
  };

  const loadNextPage = async () => {
    const spinner = el("div", { class: "empty", style: "padding: 20px 0;" }, [el("span", { class: "spinner" }), " Loading history…"]);
    timelineContent.append(spinner);
    
    try {
      const params = new URLSearchParams({
        limit: state.docFilter.limit,
        offset: state.docFilter.offset,
        search: state.docFilter.search,
        status_group: state.docFilter.statusGroup
      });
      if (state.docFilter.memberId) {
        params.append("member_id", state.docFilter.memberId);
      }
      
      const newDocs = await api(`/documents?${params.toString()}`);
      spinner.remove();
      
      if (newDocs.length === 0 && loadedDocs.length === 0) {
        timelineContent.append(el("div", { class: "empty" }, "No documents match the active filters."));
        return;
      }
      
      const existingBtn = timelineContent.querySelector(".btn-load-more");
      if (existingBtn) existingBtn.remove();
      
      loadedDocs.push(...newDocs);
      renderTimelineList();
      
      if (newDocs.length === state.docFilter.limit) {
        const loadMoreBtn = el("button", {
          class: "btn btn-primary btn-sm btn-load-more",
          style: "display: block; margin: 24px auto 0 auto;",
          onclick: () => {
            state.docFilter.offset += state.docFilter.limit;
            loadNextPage();
          }
        }, "Load More");
        timelineContent.append(loadMoreBtn);
      }
    } catch (e) {
      spinner.remove();
      timelineContent.append(el("div", { class: "warn" }, "Error loading documents: " + e.message));
    }
  };

  const renderTimelineList = () => {
    timelineContent.innerHTML = "";
    yearRail.innerHTML = "";
    
    const monthGroups = {};
    const yearsSet = new Set();
    
    loadedDocs.forEach(d => {
      const dateStr = d.report_date || d.created_at || "";
      let monthLabel = "Unknown Month";
      let yearLabel = "Unknown Year";
      
      if (dateStr) {
        try {
          const dateObj = new Date(dateStr);
          if (!isNaN(dateObj.getTime())) {
            monthLabel = dateObj.toLocaleString("default", { month: "long", year: "numeric" });
            yearLabel = String(dateObj.getFullYear());
            yearsSet.add(yearLabel);
          }
        } catch (e) {}
      }
      
      if (!monthGroups[monthLabel]) {
        monthGroups[monthLabel] = {
          label: monthLabel,
          year: yearLabel,
          docs: []
        };
      }
      monthGroups[monthLabel].docs.push(d);
    });
    
    const monthKeys = Object.keys(monthGroups).sort((a, b) => {
      if (a.includes("Unknown")) return 1;
      if (b.includes("Unknown")) return -1;
      const dateA = new Date(a);
      const dateB = new Date(b);
      return dateB.getTime() - dateA.getTime();
    });
    
    monthKeys.forEach(monthKey => {
      const group = monthGroups[monthKey];
      const monthId = `month-${group.label.replace(/\s+/g, "-")}`;
      
      timelineContent.append(el("div", { class: "timeline-month-header", id: monthId }, group.label));
      
      const cardsDiv = el("div", { class: "doc-timeline-cards" });
      group.docs.forEach(d => {
        const initialsStr = d.member_name ? d.member_name.trim().slice(0, 1).toUpperCase() : "?";
        const colorStr = d.member_name ? (state.members.find(m => m.id === d.member_id)?.color || "#5c554e") : "#a0a0a0";
        
        const statusTextMap = {
          "processing": "Reading it now",
          "needs_review": "Needs review",
          "fully_imported": "Done",
          "partially_imported": "Needs review",
          "reviewed": "Reviewed",
          "failed": "Couldn't read it"
        };
        const pillClass = {
          "processing": "pill-grey",
          "needs_review": "pill-amber",
          "partially_imported": "pill-amber",
          "failed": "pill-red",
          "fully_imported": "pill-green",
          "reviewed": "pill-grey"
        }[d.status] || "pill-amber";
        
        // Everything the card can answer, it answers here. The row used to be a
        // link into a detail page, so seeing a lab name or removing a stray
        // upload meant a round trip; now the counts and the actions live on the
        // card and the click-through is gone.
        const needs = d.needs_review_count || 0;
        const autoN = d.auto_imported_count || 0;

        const uploadDateStr = fmtDate(d.created_at);

        const totalExtracted = d.extracted_count || d.result_count || 0;
        const duplicates = d.duplicate_count || 0;
        const imported = d.imported_count !== undefined ? d.imported_count : (d.result_count || 0);

        let summaryText = `Uploaded on: ${uploadDateStr} : ${totalExtracted} results uploaded`;
        if (totalExtracted > 0 && duplicates > 0) {
          summaryText = `Uploaded on: ${uploadDateStr} : ${totalExtracted} results (${duplicates} duplicate${duplicates !== 1 ? "s" : ""}, ${imported} added)`;
        }

        const countBits = [el("span", { class: "doc-card-count" }, summaryText)];
        if (autoN && !duplicates) countBits.push(el("span", { class: "doc-stat" }, `${autoN} auto-imported`));
        if (needs) countBits.push(el("span", { class: "doc-stat doc-stat-attn" }, `${needs} need${needs === 1 ? "s" : ""} review`));

        const docActions = [
          // Opens in its own tab instead of downloading, so reading a report
          // doesn't leave a file to clean up afterwards.
          el("button", { class: "btn btn-sm",
                         onclick: () => openDocumentFile(d.id) }, "Open PDF"),
          el("button", { class: "btn btn-sm", onclick: () => openReview(d) },
             needs ? `Review ${needs}` : "Results"),
          el("button", { class: "btn btn-sm", onclick: () => openReassignDoc(d) }, "Reassign"),
          el("button", { class: "btn btn-sm btn-danger", onclick: () => deleteImport(d) }, "Delete"),
        ];

        const card = el("div", { class: "doc-timeline-card" }, [
          el("div", { class: "doc-card-info" }, [
            el("div", { class: "doc-card-title" }, d.filename),
            el("div", { class: "doc-card-meta" }, [
              el("div", { class: "doc-card-meta-item" }, [
                el("span", { class: "avatar", style: `background:${colorStr}; width: 18px; height: 18px; font-size: 9px; line-height: 18px;` }, initialsStr),
                el("span", { style: "font-weight: 500;" }, d.member_name || "Unassigned")
              ]),
              el("div", { class: "doc-card-meta-item" }, [
                el("span", {}, "🧪"),
                el("span", {}, d.lab_name || "Unknown Lab")
              ]),
              el("div", { class: "doc-card-meta-item" }, [
                el("span", { style: "font-weight: 500; color: var(--text-secondary);" }, "Tested on:"),
                el("span", {}, fmtDate(d.report_date || d.created_at))
              ])
            ]),
            el("div", { class: "doc-card-stats" }, countBits),
            el("div", { class: "doc-card-buttons" }, docActions),
          ]),
          el("div", { class: "doc-card-actions" }, [
            el("span", { class: "pill " + pillClass }, statusTextMap[d.status] || d.status)
          ])
        ]);
        
        cardsDiv.append(card);
      });
      timelineContent.append(cardsDiv);
    });
    
    const sortedYears = Array.from(yearsSet).sort((a, b) => b.localeCompare(a));
    if (sortedYears.length > 1) {
      sortedYears.forEach(year => {
        const matchingMonthKey = monthKeys.find(k => monthGroups[k].year === year);
        if (matchingMonthKey) {
          const monthId = `month-${matchingMonthKey.replace(/\s+/g, "-")}`;
          const yearBtn = el("button", {
            class: "year-jump-btn",
            onclick: () => {
              const targetHeader = document.getElementById(monthId);
              if (targetHeader) {
                targetHeader.scrollIntoView({ behavior: "smooth", block: "start" });
                yearRail.querySelectorAll(".year-jump-btn").forEach(btn => btn.classList.remove("active"));
                yearBtn.classList.add("active");
              }
            }
          }, year);
          yearRail.append(yearBtn);
        }
      });
    }
  };

  refreshTimeline();
}

// Resume a document that was uploaded/extracted but never committed. Uses the
// saved extraction when present (free, instant); otherwise runs extraction.
function openReview(doc) {
  navigateTo("review-doc", { _reviewDoc: doc });
}

async function renderReviewDoc(main) {
  const doc = state._reviewDoc;
  main.append(el("div", { class: "detail-head" }, [
    el("button", { class: "back", onclick: () => { navigateBack(); } }, "← Back to documents"),
  ]));
  main.append(el("div", { class: "page-head" }, el("div", {}, [
    el("h1", { class: "page-title" }, "Review results"),
    el("p", { class: "page-sub" }, doc.filename),
  ])));

  // Document Actions Panel
  const memberSel = el("select", { style: "width:auto; margin: 0;" });
  for (const m of state.members) {
    memberSel.append(el("option", { value: m.id, ...(m.id === (doc.member_id || state.activeMember) ? { selected: "" } : {}) }, m.name));
  }
  memberSel.addEventListener("change", () => {
    const summarySpan = document.getElementById("summary-member-name");
    if (summarySpan) {
      const mid = Number(memberSel.value);
      const m = state.members.find(x => x.id === mid);
      summarySpan.textContent = m ? m.name : "Unknown Profile";
    }
  });
  
  const mount = el("div");
  let result = null;
  let errorMsg = null;
  let isLegacy = false;

  const reassignBtn = el("button", { 
    class: "btn btn-sm btn-primary", 
    style: "margin: 0;",
    onclick: async () => {
      const selectedId = Number(memberSel.value);
      if (selectedId === doc.member_id) return;
      reassignBtn.disabled = true;
      try {
        const res = await api(`/documents/${doc.id}/reassign`, { method: "POST", body: { member_id: selectedId } });
        const to = state.members.find(m => m.id === selectedId);
        toast(`Moved ${res.moved} result${res.moved !== 1 ? "s" : ""} to ${to ? to.name : "member"}`);
        await loadCore();
        doc.member_id = selectedId;
        doc.member_name = to ? to.name : "";
        try {
          const freshResult = await api(`/documents/${doc.id}/extraction`);
          result = freshResult;
          errorMsg = (freshResult && freshResult.error) ? freshResult.error : null;
          isLegacy = false;
        } catch (_err) {
          if (result) {
            result.member_id = selectedId;
            result.member_name = to ? to.name : "";
          }
        }
        renderReview(mount, doc, () => Number(memberSel.value), result, main, errorMsg, isLegacy);
      } catch (err) {
        toast("Reassign failed: " + (err.message || err));
      } finally {
        reassignBtn.disabled = false;
      }
    }
  }, "Reassign");
  
  const openFileBtn = el("button", {
    class: "btn btn-sm",
    onclick: () => openDocumentFile(doc.id),
    style: "display: inline-flex; align-items: center; gap: 4px;"
  }, [el("span", {}, "📄"), "Open Original File"]);
  
  const deleteBtn = el("button", { 
    class: "btn btn-sm btn-danger", 
    style: "display: inline-flex; align-items: center; gap: 4px; margin-left: auto;",
    onclick: async () => {
      const n = doc.result_count;
      const msg = n
        ? `Delete "${doc.filename}" and the ${n} result${n !== 1 ? "s" : ""} saved from it? This can't be undone.`
        : `Delete "${doc.filename}"? This can't be undone.`;
      if (!confirm(msg)) return;
      const res = await api(`/documents/${doc.id}`, { method: "DELETE" });
      toast(`Import deleted · ${res.deleted_results} result${res.deleted_results !== 1 ? "s" : ""} removed`);
      await loadCore();
      navigateTo("documents");
    }
  }, [el("span", {}, "🗑"), "Delete"]);
  
  const actionsPanel = el("div", { class: "document-actions-card" }, [
    el("div", { style: "display: flex; align-items: center; gap: 8px; flex-wrap: wrap;" }, [
      el("span", { style: "font-weight: 600; font-size: 13.5px; color: var(--text-secondary);" }, "Family member:"),
      memberSel,
      reassignBtn
    ]),
    openFileBtn,
    deleteBtn
  ]);
  main.append(actionsPanel);

  const status = el("div", { style: "margin-bottom:14px" }, [el("span", { class: "spinner" }), " Loading extracted results…"]);
  main.append(status, mount);

  try {
    result = await api(`/documents/${doc.id}/extraction`);
    status.innerHTML = "";
    if (result && result.error) {
      errorMsg = result.error;
    }
  } catch (e) {
    status.innerHTML = "";
    isLegacy = true;
    errorMsg = "This report hasn't been read by AI yet.";
  }

  if (!result) {
    result = {
      document_id: doc.id,
      report_date: doc.report_date,
      lab_name: doc.lab_name,
      patient_name: null,
      status: doc.status,
      provider: null,
      model: null,
      items: []
    };
  }

  renderReview(mount, doc, () => Number(memberSel.value), result, main, errorMsg, isLegacy);
}

// ---------------- doctor-visit report (printable) ----------------
function refRangeText(s) {
  const lo = rangeLow(s), hi = rangeHigh(s);
  if (lo == null && hi == null) return "—";
  if (lo != null && hi != null) return `${fmtNum(lo)} – ${fmtNum(hi)}`;
  return hi != null ? `≤ ${fmtNum(hi)}` : `≥ ${fmtNum(lo)}`;
}
function statusCellOf(s) {
  const v = s.latest?.value_canonical;
  const zones = effectiveZones(s);
  if (v == null || !zones) return el("span", { class: "status-badge na" }, "No range");
  const z = zoneOf(v, zones);
  return el("span", { class: "status-badge " + BADGE_CLASS[z.c] }, z.label);
}

async function renderReport(main) {
  const { member } = state._report;
  const summary = await api(`/members/${member.id}/summary`);

  const downloadCsv = async () => {
    try {
      const headers = {};
      const tok = localStorage.getItem("unlock_token");
      if (tok) headers["X-Unlock"] = tok;
      const resp = await fetch(`/api/members/${member.id}/export.csv`, { headers });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(member.name || "member").replace(/[^a-z0-9_-]/gi, "_")}_labs.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast("CSV export failed: " + e.message);
    }
  };

  main.append(el("div", { class: "no-print", style: "display:flex;gap:10px;margin-bottom:20px;align-items:center;flex-wrap:wrap" }, [
    el("button", { class: "back", style: "padding:0", onclick: () => { navigateBack(); } }, "← Back"),
    el("span", { class: "spacer" }),
    el("button", { class: "btn", onclick: downloadCsv }, "⬇ Export CSV"),
    el("button", { class: "btn btn-primary", onclick: () => window.print() }, "🖨 Print / Save PDF"),
  ]));

  const rep = el("div", { class: "card report" });
  const meta = [
    member.dob ? `Born ${fmtDate(member.dob)} (${ageOf(member.dob)} yrs)` : null,
    member.sex || null,
    `Generated ${fmtDate(new Date().toISOString())}`,
    `${summary.length} biomarkers on file`,
  ].filter(Boolean).join(" · ");
  rep.append(
    el("div", { class: "report-brand" }, "🩸 Rakta Charitra · Health summary"),
    el("h1", { class: "page-title", style: "font-size:26px" }, member.name),
    el("p", { class: "page-sub", style: "margin-bottom:8px" }, meta),
  );

  const attention = summary.filter((s) => ["red", "amber"].includes(statusOf(s)));
  const mkTable = (items, withPrev) => {
    const table = el("table");
    const cg = el("colgroup", {}, [
      el("col", { style: "width:28%" }),
      el("col", { style: "width:16%" }),
      withPrev ? el("col", { style: "width:12%" }) : null,
      el("col", { style: "width:16%" }),
      el("col", { style: "width:14%" }),
      el("col", { style: "width:14%" }),
    ].filter(Boolean));
    table.append(cg);
    table.append(el("thead", {}, el("tr", {}, [
      el("th", {}, "Biomarker"), el("th", {}, "Latest"), withPrev ? el("th", {}, "Previous") : null,
      el("th", {}, "Reference"), el("th", {}, "Status"), el("th", {}, "Last tested"),
    ].filter(Boolean))));
    const tb = el("tbody");
    for (const s of items) {
      const prev = s.spark && s.spark.length > 1 ? s.spark[s.spark.length - 2] : null;
      tb.append(el("tr", {}, [
        el("td", {}, s.name),
        el("td", { class: "num" }, `${fmtVal(s.latest?.value_canonical, s.latest?.qualifier)} ${s.canonical_unit || ""}`),
        withPrev ? el("td", { class: "num" }, prev != null ? fmtNum(prev) : "—") : null,
        el("td", {}, refRangeText(s)),
        el("td", {}, statusCellOf(s)),
        el("td", {}, fmtDate(s.latest_at)),
      ].filter(Boolean)));
    }
    table.append(tb);
    return el("div", { class: "table-scroll-wrap" }, table);
  };

  if (attention.length) {
    rep.append(el("div", { class: "category-label", style: "margin-top:22px" }, "Needs attention"));
    rep.append(mkTable(attention, true));
  }

  const byCat = {};
  for (const s of summary) (byCat[s.category || "Other"] ||= []).push(s);
  const cats = Object.keys(byCat).sort((a, b) => (a === "Other") - (b === "Other") || a.localeCompare(b));
  for (const cat of cats) {
    rep.append(el("div", { class: "category-label", style: "margin-top:22px" }, cat));
    rep.append(mkTable(byCat[cat].sort((a, b) => a.name.localeCompare(b.name)), true));
  }

  rep.append(el("div", { class: "report-footer" },
    "Values shown in each biomarker's canonical unit; reference ranges are from the most recent lab report when available, otherwise catalog defaults. Personal record only — not medical advice."));
  main.append(rep);
}

// ---------------- privacy: PIN + which profiles are private ----------------
async function renderPrivacyCard() {
  const card = el("div", { class: "card", style: "max-width:560px; margin-top:20px" });
  card.append(
    el("h3", { style: "margin-top:0" }, "Privacy"),
    el("p", { class: "modal-lead" },
      "Profiles are visible to everyone using this app by default — no PIN, no sign-in. " +
      "Mark a profile Private below to hide it until the PIN is entered on a device."),
  );

  const pinFields = (labelText, showConfirm) => {
    const pin = el("input", { type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "8", placeholder: "New PIN (4–8 digits)" });
    const confirm = showConfirm ? el("input", { type: "password", inputmode: "numeric", pattern: "[0-9]*", maxlength: "8", placeholder: "Confirm PIN" }) : null;
    const wrap = el("div", { class: "field" }, [el("label", {}, labelText), pin, confirm].filter(Boolean));
    return { wrap, pin, confirm };
  };

  if (!state.access.has_pin) {
    const { wrap, pin, confirm } = pinFields("Set a PIN to enable private profiles", true);
    card.append(wrap, el("button", { class: "btn btn-primary", onclick: async () => {
      if (pin.value !== confirm.value) return toast("PINs don't match");
      try {
        await api("/access/pin", { method: "PUT", body: { new_pin: pin.value } });
        // Set it, then unlock immediately with the same PIN so the person who
        // just created it isn't asked to retype it a second later.
        const res = await api("/unlock", { method: "POST", body: { pin: pin.value } });
        setUnlockToken(res.token);
        await loadCore(); render();
        toast("PIN set — you're unlocked on this device");
      } catch (e) { toast(e.message); }
    } }, "Set PIN"));
    return card;
  }

  if (!state.access.unlocked) {
    card.append(
      el("p", { class: "modal-lead" }, "Enter the PIN to change privacy settings on this device."),
      el("button", { class: "btn btn-primary", onclick: () => openUnlockModal() }, "Enter PIN"),
    );
    return card;
  }

  // Unlocked: manage who's private, and change or remove the PIN.
  const list = el("div", { style: "display:flex; flex-direction:column; gap:2px; margin:14px 0 20px" });
  for (const m of state.members) {
    const cb = el("input", { type: "checkbox", ...(m.private ? { checked: "" } : {}) });
    cb.addEventListener("change", async () => {
      cb.disabled = true;
      try {
        await api(`/members/${m.id}`, { method: "PUT", body: {
          name: m.name, dob: m.dob, sex: m.sex, color: m.color, private: cb.checked,
        } });
        await loadCore();
        toast(cb.checked ? `${m.name} is now private` : `${m.name} is now visible to everyone`);
      } catch (e) { cb.checked = !cb.checked; toast(e.message); }
      cb.disabled = false;
    });
    list.append(el("label", { class: "check-row", style: "padding:6px 2px" }, [cb, m.name]));
  }
  card.append(el("div", { class: "category-label", style: "margin-top:20px" }, "Private profiles"), list);

  const { wrap, pin, confirm } = pinFields("Change PIN", true);
  card.append(wrap, el("div", { class: "row", style: "gap:10px" }, [
    el("button", { class: "btn btn-primary", onclick: async () => {
      if (pin.value !== confirm.value) return toast("PINs don't match");
      try {
        await api("/access/pin", { method: "PUT", body: { new_pin: pin.value } });
        const res = await api("/unlock", { method: "POST", body: { pin: pin.value } });
        setUnlockToken(res.token);
        await loadCore(); render();
        toast("PIN changed");
      } catch (e) { toast(e.message); }
    } }, "Change PIN"),
    el("button", { class: "btn btn-quiet", onclick: async () => {
      // window.confirm, not the local `confirm` PIN-confirmation input above.
      if (!window.confirm("Remove the PIN? Every profile becomes visible to everyone, on every device.")) return;
      await api("/access/pin", { method: "PUT", body: { new_pin: "" } });
      setUnlockToken(null);
      await loadCore(); render();
      toast("PIN removed — everyone is public again");
    } }, "Remove PIN"),
  ]));
  return card;
}

// ---------------- settings ----------------
// Persistent categorization work queue: every test still sitting in "Other",
// each assignable by hand from a dropdown or via an AI suggestion the user
// accepts. Unlike the old modal, this stays on the page and shrinks as you
// resolve rows, so there's an obvious place to "review these".
function buildCategorizationQueue(categories, onChange) {
  const wrap = el("div");
  const pending = state.testTypes
    .filter((t) => !t.category || t.category === "Other")
    .sort((a, b) => a.name.localeCompare(b.name));

  if (!pending.length) {
    wrap.append(el("p", { class: "page-sub" }, "✓ Every test is assigned to a panel — nothing to review."));
    return wrap;
  }

  wrap.append(el("p", { class: "page-sub", style: "margin-bottom:14px" },
    `${pending.length} test${pending.length !== 1 ? "s" : ""} still in “Other”. Assign each to a panel, or let AI suggest — then accept.`));

  const rows = [];
  const tbody = el("tbody");

  const removeRow = (r) => {
    r.tr.remove();
    rows.splice(rows.indexOf(r), 1);
    if (!rows.length) wrap.querySelector(".cq-table")?.replaceWith(
      el("p", { class: "page-sub" }, "✓ All done — every test is now assigned."));
    onChange && onChange();
  };

  for (const t of pending) {
    const sel = el("select", { style: "min-width:150px" });
    for (const c of categories) sel.append(el("option", { value: c, ...(c === "Other" ? { selected: "" } : {}) }, c));

    const saveBtn = el("button", { class: "btn btn-sm btn-primary", onclick: async () => {
      if (sel.value === "Other") return toast("Pick a panel other than Other");
      saveBtn.disabled = true;
      try {
        await api("/test-types/override-category", { method: "POST", body: { test_type_id: t.id, category: sel.value } });
        const local = state.testTypes.find((x) => x.id === t.id); if (local) local.category = sel.value;
        toast(`${t.name} → ${sel.value}`);
        removeRow(r);
      } catch (e) { toast("Failed: " + e.message); saveBtn.disabled = false; }
    } }, "Save");

    const suggestedTag = el("span", { class: "pill pill-muted", style: "display:none" });
    const tr = el("tr", {}, [
      el("td", {}, [el("div", { style: "font-weight:600" }, t.name), suggestedTag]),
      el("td", {}, sel),
      el("td", { style: "text-align:right" }, saveBtn),
    ]);
    tbody.append(tr);
    const r = { t, sel, tr, suggestedTag };
    rows.push(r);
  }

  const table = el("table", { class: "diff-table cq-table" }, [
    el("thead", {}, el("tr", {}, [el("th", {}, "Test"), el("th", {}, "Panel"), el("th", {}, "")])),
    tbody,
  ]);

  // AI suggest-all: fills each dropdown with a suggestion and flags it, so the
  // human still confirms every row (per the "no silent reclassify" rule).
  const suggestBtn = el("button", { class: "btn", style: "margin-bottom:14px", onclick: async () => {
    suggestBtn.disabled = true; suggestBtn.textContent = "Asking AI…";
    try {
      const res = await api("/test-types/batch-categorize", { method: "POST", body: { test_names: rows.map((r) => r.t.name) } });
      let n = 0;
      for (const s of (res.suggestions || [])) {
        const r = rows.find((x) => x.t.name === s.test_name);
        if (r && categories.includes(s.category) && s.category !== "Other") {
          r.sel.value = s.category;
          r.suggestedTag.textContent = "AI suggests " + s.category;
          r.suggestedTag.style.display = "";
          r.tr.style.background = "var(--accent-soft)";
          n++;
        }
      }
      toast(n ? `AI suggested ${n} — review and Save each, or Accept all` : "AI had no suggestions");
      if (n) acceptAllBtn.style.display = "";
    } catch (e) { toast("AI categorization failed: " + e.message); }
    suggestBtn.disabled = false; suggestBtn.textContent = "🤖 Suggest all with AI";
  } }, "🤖 Suggest all with AI");

  const acceptAllBtn = el("button", { class: "btn btn-primary", style: "margin:14px 0 0; display:none", onclick: async () => {
    acceptAllBtn.disabled = true;
    const toApply = rows.filter((r) => r.sel.value !== "Other");
    for (const r of [...toApply]) {
      try {
        await api("/test-types/override-category", { method: "POST", body: { test_type_id: r.t.id, category: r.sel.value } });
        const local = state.testTypes.find((x) => x.id === r.t.id); if (local) local.category = r.sel.value;
        removeRow(r);
      } catch (e) { toast("Failed on " + r.t.name + ": " + e.message); }
    }
    toast(`Categorized ${toApply.length} test${toApply.length !== 1 ? "s" : ""}`);
    acceptAllBtn.disabled = false;
  } }, "Accept all suggestions");

  wrap.append(suggestBtn, table, acceptAllBtn);
  return wrap;
}

async function buildModelEvaluationPanel(container) {
  container.innerHTML = `<div style="text-align: center; padding: 24px;"><span class="spinner"></span> Loading Evaluation Suite...</div>`;
  try {
    const cases = await api("/eval/cases");
    const runs = await api("/eval/runs");
    container.innerHTML = "";

    let currentTab = "runs";
    let selectedRunId = runs.length > 0 ? runs[0].id : null;
    let selectedRunDetails = null;

    if (selectedRunId) {
      try {
        selectedRunDetails = await api("/eval/runs/" + selectedRunId);
      } catch (err) {
        console.error("Failed to load run details:", err);
      }
    }

    const mainWrap = el("div", { style: "display: flex; flex-direction: column; gap: 16px;" });
    const tabContainer = el("div", { style: "display: flex; gap: 8px; margin-bottom: 8px; border-bottom: 1px solid var(--border); padding-bottom: 8px;" });

    const runsTabBtn = el("button", { class: "btn " + (currentTab === "runs" ? "btn-primary" : "btn-quiet"), onclick: () => switchTab("runs") }, "Runs Dashboard");
    const datasetTabBtn = el("button", { class: "btn " + (currentTab === "dataset" ? "btn-primary" : "btn-quiet"), onclick: () => switchTab("dataset") }, "Manage Dataset");
    tabContainer.append(runsTabBtn, datasetTabBtn);

    const contentArea = el("div");

    mainWrap.append(tabContainer, contentArea);
    container.append(mainWrap);

    const switchTab = (tab) => {
      currentTab = tab;
      runsTabBtn.className = "btn " + (currentTab === "runs" ? "btn-primary" : "btn-quiet");
      datasetTabBtn.className = "btn " + (currentTab === "dataset" ? "btn-primary" : "btn-quiet");
      renderTabContent();
    };

    const renderTabContent = async () => {
      contentArea.innerHTML = "";
      if (currentTab === "runs") {
        contentArea.append(await buildRunsView());
      } else {
        contentArea.append(buildDatasetView());
      }
    };

    const buildRunsView = async () => {
      const runViewWrap = el("div", { style: "display: flex; flex-direction: column; gap: 16px;" });

      const runTriggerCard = el("div", { class: "card", style: "background: var(--panel-2); padding: 16px; display: flex; flex-direction: column; gap: 12px;" }, [
        el("h4", { style: "margin: 0; font-size: 16px; font-weight: 600;" }, "🚀 Start New Evaluation"),
        el("div", { style: "display: flex; flex-wrap: wrap; gap: 16px;" }, [
          el("div", { style: "flex: 1; min-width: 200px;" }, [
            el("label", { style: "display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px;" }, "Baseline Model"),
            el("div", { style: "display: flex; gap: 8px;" }, [
              el("select", { id: "eval-b-provider", style: "flex: 1;", onchange: (e) => updateModelOpts("b", e.target.value) }, [
                el("option", { value: "gemini" }, "Gemini"),
                el("option", { value: "openai" }, "OpenAI"),
                el("option", { value: "anthropic" }, "Anthropic")
              ]),
              el("input", { id: "eval-b-model", type: "text", value: "gemini-3.7-flash", style: "flex: 1.5;", placeholder: "model ID" })
            ])
          ]),
          el("div", { style: "flex: 1; min-width: 200px;" }, [
            el("label", { style: "display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px;" }, "Candidate Model"),
            el("div", { style: "display: flex; gap: 8px;" }, [
              el("select", { id: "eval-c-provider", style: "flex: 1;", onchange: (e) => updateModelOpts("c", e.target.value) }, [
                el("option", { value: "openai" }, "OpenAI"),
                el("option", { value: "gemini" }, "Gemini"),
                el("option", { value: "anthropic" }, "Anthropic")
              ]),
              el("input", { id: "eval-c-model", type: "text", value: "gpt-4o", style: "flex: 1.5;", placeholder: "model ID" })
            ])
          ])
        ]),
        el("div", { style: "display: flex; justify-content: flex-end;" }, [
          el("button", { class: "btn btn-primary", onclick: async (e) => {
            const btn = e.target;
            btn.disabled = true;
            try {
              const bp = document.getElementById("eval-b-provider").value;
              const bm = document.getElementById("eval-b-model").value;
              const cp = document.getElementById("eval-c-provider").value;
              const cm = document.getElementById("eval-c-model").value;
              const res = await api("/eval/runs", { method: "POST", body: { baseline_provider: bp, baseline_model: bm, candidate_provider: cp, candidate_model: cm } });
              toast("Evaluation started!");
              pollRunStatus(res.run_id);
            } catch (err) {
              toast("Failed to start run: " + err.message);
              btn.disabled = false;
            }
          } }, "Start Evaluation")
        ])
      ]);

      const updateModelOpts = (prefix, provider) => {
        const input = document.getElementById(`eval-${prefix}-model`);
        if (provider === "gemini") input.value = "gemini-3.7-flash";
        if (provider === "openai") input.value = "gpt-4o";
        if (provider === "anthropic") input.value = "claude-3-5-sonnet-latest";
      };

      const pastRunsSelect = el("select", { style: "width: 100%;", onchange: async (e) => {
        selectedRunId = parseInt(e.target.value);
        selectedRunDetails = await api("/eval/runs/" + selectedRunId);
        renderTabContent();
      } });
      
      runs.forEach(r => {
        pastRunsSelect.append(el("option", { value: r.id, ...(r.id === selectedRunId ? { selected: "" } : {}) }, 
          `Run #${r.id} (${r.created_at}) - Baseline: ${r.baseline_model} vs Candidate: ${r.candidate_model} [${r.status}]`
        ));
      });

      const selectorContainer = el("div", { style: "display: flex; flex-direction: column; gap: 6px;" }, [
        el("label", { style: "font-weight: 600; font-size: 13px;" }, "Select Evaluation Run to View Details:"),
        runs.length > 0 ? pastRunsSelect : el("p", { class: "page-sub" }, "No evaluation runs recorded yet.")
      ]);

      runViewWrap.append(runTriggerCard, selectorContainer);

      if (selectedRunDetails) {
        runViewWrap.append(buildReportCard(selectedRunDetails));
      }

      return runViewWrap;
    };

    const pollRunStatus = (runId) => {
      const pollBox = el("div", { class: "card", style: "padding: 16px; border-left: 5px solid var(--accent); margin-top: 12px; display: flex; align-items: center; gap: 12px;" }, [
        el("span", { class: "spinner" }),
        el("span", {}, "Evaluation run in progress... polling results.")
      ]);
      contentArea.prepend(pollBox);

      const interval = setInterval(async () => {
        try {
          const data = await api("/eval/runs/" + runId);
          if (data.run.status !== "running") {
            clearInterval(interval);
            selectedRunId = runId;
            selectedRunDetails = data;
            const updatedRuns = await api("/eval/runs");
            runs.length = 0;
            runs.push(...updatedRuns);
            renderTabContent();
          }
        } catch (err) {
          clearInterval(interval);
          toast("Polling failed: " + err.message);
        }
      }, 3000);
    };

    const buildReportCard = (data) => {
      const s = data.summary;
      const r = data.run;
      const detailsWrap = el("div", { style: "display: flex; flex-direction: column; gap: 16px; margin-top: 12px;" });

      if (r.status === "failed") {
        detailsWrap.append(el("div", { class: "warn", style: "padding:16px; background: rgba(227, 73, 72, 0.08); border-radius: var(--radius-sm);" }, [
          el("h5", { style: "margin:0 0 8px; font-weight:700;" }, "Run Failed"),
          el("p", { style: "margin:0; font-family:monospace; font-size:12px; white-space:pre-wrap;" }, r.error_message)
        ]));
        return detailsWrap;
      }

      const statGrid = el("div", { style: "display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin-bottom: 8px;" }, [
        el("div", { class: "card", style: "padding:12px; text-align:center; background: var(--panel-2);" }, [
          el("div", { style: "font-size:12px; color:var(--text-secondary);" }, "Avg Score"),
          el("div", { style: "font-size:20px; font-weight:700; color:var(--accent); margin:4px 0;" }, `${s.baseline_avg_score} ➔ ${s.candidate_avg_score}`),
          el("div", { style: "font-size:11px; color:" + (s.candidate_avg_score >= s.baseline_avg_score ? "var(--accent)" : "var(--high)") }, 
            (s.candidate_avg_score >= s.baseline_avg_score ? "▲ +" : "▼ ") + (s.candidate_avg_score - s.baseline_avg_score).toFixed(2)
          )
        ]),
        el("div", { class: "card", style: "padding:12px; text-align:center; background: var(--panel-2);" }, [
          el("div", { style: "font-size:12px; color:var(--text-secondary);" }, "Total Tokens"),
          el("div", { style: "font-size:18px; font-weight:700; margin:4px 0;" }, `${s.baseline_total_tokens} ➔ ${s.candidate_total_tokens}`),
          el("div", { style: "font-size:11px;" }, (() => {
            const diff = s.candidate_total_tokens - s.baseline_total_tokens;
            const pct = s.baseline_total_tokens > 0 ? (diff / s.baseline_total_tokens * 100).toFixed(1) : "0";
            return (diff >= 0 ? "+" : "") + diff + ` (${pct}%)`;
          })())
        ]),
        el("div", { class: "card", style: "padding:12px; text-align:center; background: var(--panel-2);" }, [
          el("div", { style: "font-size:12px; color:var(--text-secondary);" }, "Avg Latency"),
          el("div", { style: "font-size:20px; font-weight:700; margin:4px 0;" }, `${s.baseline_avg_latency_ms}ms ➔ ${s.candidate_avg_latency_ms}ms`),
          el("div", { style: "font-size:11px;" }, (() => {
            const diff = s.candidate_avg_latency_ms - s.baseline_avg_latency_ms;
            const pct = s.baseline_avg_latency_ms > 0 ? (diff / s.baseline_avg_latency_ms * 100).toFixed(1) : "0";
            return (diff >= 0 ? "+" : "") + diff + `ms (${pct}%)`;
          })())
        ])
      ]);

      detailsWrap.append(statGrid);

      const casesContainer = el("div", { style: "display:flex; flex-direction:column; gap:12px;" });
      
      data.results.forEach(res => {
        const itemHeader = el("div", { style: "padding: 12px; background: var(--panel); border:1px solid var(--border); border-radius: var(--radius-sm); cursor:pointer; display:flex; justify-content:space-between; align-items:center;" }, [
          el("div", {}, [
            el("span", { class: "pill pill-muted", style: "font-size:10px; margin-right:8px; text-transform:uppercase;" }, res.task_type),
            el("span", { style: "font-weight:600;" }, res.case_name)
          ]),
          el("div", { style: "font-weight:700; font-size:14px;" }, 
            res.baseline_error || res.candidate_error ? "❌ Error" : `Score: ${res.baseline_score} ➔ ${res.candidate_score}`
          )
        ]);

        const detailedPanel = el("div", { style: "padding: 16px; border:1px solid var(--border); border-top:none; border-radius: 0 0 var(--radius-sm) var(--radius-sm); display:none; flex-direction:column; gap:12px; background:var(--page);" });

        const drawDetails = () => {
          detailedPanel.innerHTML = "";
          
          let gtFormatted = res.ground_truth;
          try {
            gtFormatted = JSON.stringify(JSON.parse(res.ground_truth), null, 2);
          } catch {}

          let bFormatted = res.baseline_output;
          try {
            bFormatted = JSON.stringify(JSON.parse(res.baseline_output), null, 2);
          } catch {}

          let cFormatted = res.candidate_output;
          try {
            cFormatted = JSON.stringify(JSON.parse(res.candidate_output), null, 2);
          } catch {}

          detailedPanel.append(
            el("div", { style: "display:grid; grid-template-columns: 1fr 1fr; gap:12px;" }, [
              el("div", {}, [
                el("label", { style: "font-weight:700; font-size:11px;" }, "Expected Ground Truth"),
                el("pre", { style: "max-height:200px; overflow-y:auto; font-size:12px; background:var(--panel-2); padding:8px; border-radius:4px;" }, gtFormatted)
              ]),
              el("div", {}, [
                el("label", { style: "font-weight:700; font-size:11px;" }, "Judge Feedback"),
                el("div", { style: "font-size:12px; background:var(--panel-2); padding:8px; border-radius:4px; min-height:80px; white-space:pre-wrap;" }, res.judge_explanation || "N/A")
              ])
            ]),
            el("div", { style: "display:grid; grid-template-columns: 1fr 1fr; gap:12px;" }, [
              el("div", { style: "border-top:1px solid var(--border); padding-top:8px;" }, [
                el("label", { style: "font-weight:700; font-size:11px; display:block;" }, "Baseline Output"),
                el("div", { style: "font-size:10px; color:var(--text-secondary); margin-bottom:4px;" }, 
                  `Score: ${res.baseline_score} | Tokens: ${(res.baseline_tokens_in || 0) + (res.baseline_tokens_out || 0)} | Latency: ${res.baseline_latency_ms}ms`
                ),
                res.baseline_error 
                  ? el("div", { class: "warn", style: "font-size:12px;" }, res.baseline_error)
                  : el("pre", { style: "max-height:240px; overflow-y:auto; font-size:12px; background:var(--panel-2); padding:8px; border-radius:4px;" }, bFormatted)
              ]),
              el("div", { style: "border-top:1px solid var(--border); padding-top:8px;" }, [
                el("label", { style: "font-weight:700; font-size:11px; display:block;" }, "Candidate Output"),
                el("div", { style: "font-size:10px; color:var(--text-secondary); margin-bottom:4px;" }, 
                  `Score: ${res.candidate_score} | Tokens: ${(res.candidate_tokens_in || 0) + (res.candidate_tokens_out || 0)} | Latency: ${res.candidate_latency_ms}ms`
                ),
                res.candidate_error
                  ? el("div", { class: "warn", style: "font-size:12px;" }, res.candidate_error)
                  : el("pre", { style: "max-height:240px; overflow-y:auto; font-size:12px; background:var(--panel-2); padding:8px; border-radius:4px;" }, cFormatted)
              ])
            ])
          );
        };

        itemHeader.onclick = () => {
          const isOpen = detailedPanel.style.display === "flex";
          detailedPanel.style.display = isOpen ? "none" : "flex";
          itemHeader.style.borderRadius = isOpen ? "var(--radius-sm)" : "var(--radius-sm) var(--radius-sm) 0 0";
          if (!isOpen) {
            drawDetails();
          }
        };

        casesContainer.append(el("div", {}, [itemHeader, detailedPanel]));
      });

      detailsWrap.append(el("h4", { style: "margin:8px 0 4px; font-size:14px; font-weight:600;" }, "Detailed Comparison Report"), casesContainer);
      return detailsWrap;
    };

    const buildDatasetView = () => {
      const dataViewWrap = el("div", { style: "display: flex; flex-direction: column; gap: 16px;" });

      const addBtn = el("button", { class: "btn btn-primary", style: "align-self: flex-end;", onclick: () => openAddTestCaseModal() }, "+ Add Test Case");
      const listTitle = el("h4", { style: "margin: 0; font-size: 15px; font-weight: 600;" }, `Dataset List (${cases.length} cases)`);

      const header = el("div", { style: "display: flex; justify-content: space-between; align-items: center;" }, [listTitle, addBtn]);
      dataViewWrap.append(header);

      const table = el("table", { style: "width: 100%; border-collapse: collapse; font-size: 14px;" }, [
        el("thead", {}, el("tr", { style: "border-bottom: 2px solid var(--border); text-align: left;" }, [
          el("th", { style: "padding: 8px 4px;" }, "Name"),
          el("th", { style: "padding: 8px 4px;" }, "Type"),
          el("th", { style: "padding: 8px 4px;" }, "Expected Ground Truth"),
          el("th", { style: "padding: 8px 4px; text-align: right;" }, "Actions")
        ]))
      ]);

      const tbody = el("tbody");
      if (cases.length === 0) {
        tbody.append(el("tr", {}, el("td", { colspan: 4, style: "padding:16px; text-align:center;", class: "page-sub" }, "No test cases configured. Add some from document or Q&A history!")));
      } else {
        cases.forEach(c => {
          let gtStr = c.ground_truth;
          try {
            gtStr = JSON.stringify(JSON.parse(c.ground_truth));
          } catch {}
          if (gtStr.length > 50) gtStr = gtStr.substring(0, 50) + "...";

          const deleteBtn = el("button", { class: "btn btn-quiet", style: "color: var(--high); font-size: 12px; padding: 4px 8px;", onclick: async () => {
            if (!confirm(`Delete test case "${c.name}"?`)) return;
            try {
              await api("/eval/cases/" + c.id, { method: "DELETE" });
              toast("Deleted test case");
              const updated = await api("/eval/cases");
              cases.length = 0;
              cases.push(...updated);
              renderTabContent();
            } catch (err) {
              toast("Failed to delete case: " + err.message);
            }
          } }, "Delete");

          tbody.append(el("tr", { style: "border-bottom: 1px solid var(--border);" }, [
            el("td", { style: "padding: 8px 4px; font-weight: 500;" }, c.name),
            el("td", { style: "padding: 8px 4px;" }, el("span", { class: "pill pill-muted", style: "font-size:10px; text-transform:uppercase;" }, c.task_type)),
            el("td", { style: "padding: 8px 4px; font-family: monospace; font-size: 11px; color: var(--text-secondary);" }, gtStr),
            el("td", { style: "padding: 8px 4px; text-align: right;" }, deleteBtn)
          ]));
        });
      }

      table.append(tbody);
      dataViewWrap.append(table);

      return dataViewWrap;
    };

    const openAddTestCaseModal = async () => {
      toast("Loading history...");
      let historyData = null;
      try {
        historyData = await api("/eval/cases/history");
      } catch (err) {
        toast("Failed to load history: " + err.message);
        return;
      }

      const typeSelect = el("select", { style: "width:100%; margin-bottom:12px;" }, [
        el("option", { value: "extraction" }, "PDF / Image Extraction"),
        el("option", { value: "qa" }, "Q&A Assistant Query")
      ]);

      const sourceSelect = el("select", { style: "width:100%; margin-bottom:12px;" });
      const nameInput = el("input", { type: "text", placeholder: "Case Name (e.g. Lalitha CBC report)", style: "width:100%; margin-bottom:12px;" });
      const gtArea = el("textarea", { rows: 6, placeholder: "Expected Ground Truth details/facts/JSON (optional for documents, auto-populates)", style: "width:100%; font-family:monospace; font-size:12px;" });

      const rebuildSources = () => {
        sourceSelect.innerHTML = "";
        const type = typeSelect.value;
        if (type === "extraction") {
          sourceSelect.append(el("option", { value: "" }, "— Select Document —"));
          historyData.documents.forEach(doc => {
            sourceSelect.append(el("option", { value: doc.id }, `${doc.filename} (${doc.report_date || 'No Date'}) [${doc.has_extraction ? 'Has AI data' : 'No AI data'}]`));
          });
        } else {
          sourceSelect.append(el("option", { value: "" }, "— Select Q&A Query —"));
          historyData.qas.forEach(qa => {
            sourceSelect.append(el("option", { value: qa.id }, `[${qa.member_name}] ${qa.question.substring(0, 45)}...`));
          });
        }
      };

      typeSelect.onchange = () => {
        rebuildSources();
        gtArea.value = "";
        nameInput.value = "";
      };
      
      sourceSelect.onchange = () => {
        const type = typeSelect.value;
        const id = parseInt(sourceSelect.value);
        if (!id) return;
        if (type === "extraction") {
          const doc = historyData.documents.find(d => d.id === id);
          nameInput.value = doc ? doc.filename : "";
          gtArea.placeholder = "Committed results will be loaded as ground truth automatically. (Leave blank)";
          gtArea.value = "";
        } else {
          const qa = historyData.qas.find(q => q.id === id);
          nameInput.value = qa ? `QA: ${qa.question.substring(0, 25)}` : "";
          gtArea.value = qa ? qa.answer : "";
        }
      };

      rebuildSources();

      openModal("Add Case from History", [
        el("div", { class: "field" }, [el("label", {}, "Task Type"), typeSelect]),
        el("div", { class: "field" }, [el("label", {}, "Select Logged History Item"), sourceSelect]),
        el("div", { class: "field" }, [el("label", {}, "Test Case Name"), nameInput]),
        el("div", { class: "field" }, [el("label", {}, "Expected Ground Truth"), gtArea])
      ], [
        el("button", { class: "btn", onclick: closeModal }, "Cancel"),
        el("button", { class: "btn btn-primary", onclick: async () => {
          const type = typeSelect.value;
          const id = parseInt(sourceSelect.value);
          const name = nameInput.value.trim();
          const gt = gtArea.value.trim();

          if (!id) return toast("Select a history item");
          if (!name) return toast("Name required");

          try {
            await api("/eval/cases", {
              method: "POST",
              body: {
                name,
                task_type: type,
                input_id: id,
                ground_truth: gt
              }
            });
            toast("Test case added successfully!");
            closeModal();
            const updated = await api("/eval/cases");
            cases.length = 0;
            cases.push(...updated);
            renderTabContent();
          } catch (err) {
            toast("Failed to add case: " + err.message);
          }
        } }, "Add Case")
      ]);
    };

    renderTabContent();

  } catch (err) {
    container.innerHTML = `<div class="warn" style="padding: 16px;">Failed to load evaluation dashboard: ${err.message}</div>`;
  }
}

// ---------------- appearance settings builder ----------------
function buildAppearanceSection() {
  const content = el("div", { class: "appearance-settings-wrap" });

  // 1. Theme Style (Material You, Liquid Glass, Woodland)
  const styleWrap = el("div", { class: "setting-group" }, [
    el("label", { class: "setting-group-title" }, "Theme Style"),
    el("div", { class: "setting-group-sub" }, "Visual style, card surfaces, borders, and ambient gradients matching Nivas.")
  ]);

  const styleGrid = el("div", { class: "theme-style-grid" });
  THEME_STYLES.forEach((ts) => {
    const isCurrent = getStoredThemeStyle() === ts.id;
    const btn = el("button", {
      type: "button",
      class: `theme-card-choice ${ts.id} ${isCurrent ? "active" : ""}`,
      onclick: () => {
        setThemeStyle(ts.id);
        render();
        toast(`Applied ${ts.label} theme`);
      }
    }, [
      el("div", { class: "theme-card-head" }, [
        el("span", { class: "theme-card-icon" }, ts.icon),
        el("strong", { class: "theme-card-title" }, ts.label),
        isCurrent ? el("span", { class: "theme-card-badge" }, "Active") : null
      ]),
      el("div", { class: "theme-card-desc" }, ts.desc),
      el("div", { class: "theme-preview-palette" }, [
        el("span", { class: "palette-dot p-bg" }),
        el("span", { class: "palette-dot p-card" }),
        el("span", { class: "palette-dot p-accent" }),
      ])
    ]);
    styleGrid.append(btn);
  });
  styleWrap.append(styleGrid);

  // 2. Mode / Appearance (Auto 6 AM – 7 PM, Light, Dark)
  const modeWrap = el("div", { class: "setting-group" }, [
    el("label", { class: "setting-group-title" }, "Appearance Mode"),
    el("div", { class: "setting-group-sub" }, "Auto mode dynamically switches to Light mode (6 AM – 7 PM) and Dark mode (7 PM – 6 AM).")
  ]);

  const modeRow = el("div", { class: "choice-pill-row" });
  APPEARANCES.forEach((app) => {
    const isCurrent = getStoredAppearance() === app.id;
    const btn = el("button", {
      type: "button",
      class: `choice-pill-btn ${isCurrent ? "active" : ""}`,
      onclick: () => {
        setAppearance(app.id);
        render();
        toast(`Appearance: ${app.label}`);
      }
    }, [
      el("span", { class: "choice-pill-icon" }, app.icon),
      el("span", {}, app.label)
    ]);
    modeRow.append(btn);
  });
  modeWrap.append(modeRow);

  // 3. Font Family (Outfit, Roboto, Nunito, Quicksand, Inter, Arial)
  const fontWrap = el("div", { class: "setting-group" }, [
    el("label", { class: "setting-group-title" }, "Typography & Font"),
    el("div", { class: "setting-group-sub" }, "Self-hosted & Google variable font options across all cards and tables.")
  ]);

  const fontGrid = el("div", { class: "font-choice-grid" });
  FONTS.forEach((f) => {
    const isCurrent = getStoredFont() === f.id;
    const btn = el("button", {
      type: "button",
      class: `font-choice-card ${isCurrent ? "active" : ""}`,
      style: `font-family: ${f.stack};`,
      onclick: () => {
        setFont(f.id);
        render();
        toast(`Font set to ${f.label}`);
      }
    }, [
      el("div", { class: "font-choice-head" }, [
        el("span", { class: "font-choice-name" }, f.label),
        isCurrent ? el("span", { class: "font-choice-check" }, "✓") : null
      ]),
      el("div", { class: "font-choice-sample" }, "Cholesterol 185 mg/dL · In Range")
    ]);
    fontGrid.append(btn);
  });
  fontWrap.append(fontGrid);

  // 4. Accent Color (Custom or Theme Default)
  const accentWrap = el("div", { class: "setting-group" }, [
    el("label", { class: "setting-group-title" }, "Primary Accent Tint"),
    el("div", { class: "setting-group-sub" }, "Custom brand tint for buttons, active navigation, and chart highlights. Clinical indicators (good, warn, high) remain strictly standard.")
  ]);

  const accentRow = el("div", { class: "accent-swatch-row" });
  const curAccent = getStoredAccent();

  ACCENT_PRESETS.forEach((ac) => {
    const isCur = (!curAccent && ac.value === null) || (curAccent && curAccent.toLowerCase() === ac.value?.toLowerCase());
    const swatch = el("button", {
      type: "button",
      class: `accent-swatch ${isCur ? "active" : ""}`,
      title: ac.label,
      style: ac.value ? `background-color: ${ac.value};` : `background: linear-gradient(135deg, var(--accent), var(--accent-2));`,
      onclick: () => {
        setAccentColor(ac.value);
        render();
        toast(`Accent: ${ac.label}`);
      }
    }, [
      isCur ? el("span", { class: "swatch-check" }, "✓") : null
    ]);
    accentRow.append(swatch);
  });

  const customColorInput = el("input", {
    type: "color",
    class: "accent-custom-color",
    value: curAccent || "#00796b",
    title: "Custom Accent Color",
    onchange: (e) => {
      setAccentColor(e.target.value);
      render();
      toast(`Custom accent: ${e.target.value}`);
    }
  });
  accentRow.append(customColorInput);
  accentWrap.append(accentRow);

  content.append(styleWrap, modeWrap, fontWrap, accentWrap);
  return content;
}

async function renderSettings(main) {
  main.innerHTML = "";
  document.querySelectorAll('[data-view="settings"]').forEach((b) => b.classList.add("active"));
  try {
    const s = await api("/settings");
    const categories = (await api("/categories").catch(() => ({ categories: [] }))).categories || [];

    main.append(el("div", { class: "page-head" }, el("div", {}, [
      el("h1", { class: "page-title" }, "Settings"),
      el("p", { class: "page-sub" }, "Admin for this install — AI provider, privacy, and the categorisation queue."),
    ])));

  // ---- 1. Work that needs a person -------------------------------------
  // Top of the page, and open when there is a backlog: it is the only section
  // that represents a task rather than configuration.
  const pendingCount = state.testTypes.filter((t) => !t.category || t.category === "Other").length;
  const queueContent = buildCategorizationQueue(categories);
  const queueSection = createCollapsible(
    "Uncategorised tests",
    pendingCount === 0 ? "All sorted" : `${pendingCount} waiting`,
    queueContent,
    pendingCount > 0,
  );

  // ---- 2. AI provider ---------------------------------------------------
  // Only the ACTIVE provider's key and model are shown up front. This page used
  // to list all three providers' keys and models at once — six fields when two
  // apply — so the setting actually in use was buried among four that weren't.
  const aiContent = el("div");
  const fields = {};
  const PROVIDERS = {
    anthropic: { label: "Anthropic", keyPh: "sk-ant-...", modelPh: "claude-opus-4-8" },
    openai:    { label: "OpenAI",    keyPh: "sk-...",     modelPh: "gpt-4o" },
    gemini:    { label: "Gemini",    keyPh: "AIza...",    modelPh: "gemini-3.7-flash" },
  };
  const activeProvider = s.ai_provider
    || (s.has_key_gemini ? "gemini" : (s.has_key_openai ? "openai" : "anthropic"));

  const providerSel = el("select");
  for (const p of Object.keys(PROVIDERS)) {
    providerSel.append(el("option", { value: p, ...(activeProvider === p ? { selected: "" } : {}) },
      PROVIDERS[p].label));
  }

  // One provider's two fields. Every provider's inputs stay registered in
  // `fields`, so switching provider and pasting a key in the same visit still
  // saves both.
  const providerFields = (p, active) => {
    const cfg = PROVIDERS[p];
    const hasKey = s["has_key_" + p];
    const keyInput = el("input", {
      type: "password", autocomplete: "off",
      placeholder: hasKey ? "•••••• saved — leave blank to keep" : cfg.keyPh,
    });
    fields["ai_key_" + p] = keyInput;
    const modelInput = el("input", { type: "text", value: s["ai_model_" + p] || "", placeholder: cfg.modelPh });
    fields["ai_model_" + p] = modelInput;
    return el("div", { class: active ? "provider-block provider-active" : "provider-block" }, [
      el("div", { class: "provider-head" }, [
        el("span", { class: "provider-name" }, cfg.label),
        el("span", { class: "pill " + (hasKey ? "pill-green" : "pill-grey") }, hasKey ? "Key saved" : "No key"),
      ]),
      el("div", { class: "field" }, [el("label", {}, "API key"), keyInput]),
      el("div", { class: "field" }, [
        el("label", {}, "Model"),
        modelInput,
        el("div", { class: "field-hint" }, "Leave blank to use the default (" + cfg.modelPh + ")."),
      ]),
    ]);
  };

  const activeBlock = el("div");
  const otherBlocks = el("div");
  const paintProviders = () => {
    activeBlock.innerHTML = "";
    otherBlocks.innerHTML = "";
    const chosen = providerSel.value;
    activeBlock.append(providerFields(chosen, true));
    for (const p of Object.keys(PROVIDERS)) {
      if (p !== chosen) otherBlocks.append(providerFields(p, false));
    }
  };
  providerSel.addEventListener("change", paintProviders);
  paintProviders();

  const saveAiBtn = el("button", { class: "btn btn-primary", onclick: async () => {
    saveAiBtn.disabled = true;
    try {
      const body = { ai_provider: providerSel.value };
      for (const [k, inp] of Object.entries(fields)) if (inp.value.trim()) body[k] = inp.value.trim();
      await api("/settings", { method: "PUT", body });
      toast("AI settings saved");
      render();
    } catch (e) { toast(e.message); } finally { saveAiBtn.disabled = false; }
  } }, "Save AI settings");

  aiContent.append(
    el("div", { class: "field" }, [
      el("label", {}, "Provider in use"),
      providerSel,
      el("div", { class: "field-hint" }, "Every extraction and analysis runs through this provider."),
    ]),
    activeBlock,
    createCollapsible("Other providers", "not in use", otherBlocks, false),
    el("div", { class: "settings-actions" }, saveAiBtn),
  );

  const aiSection = createCollapsible("AI provider", PROVIDERS[activeProvider].label, aiContent, true);

  // ---- 3. Privacy -------------------------------------------------------
  const privacyContent = el("div");
  const privacyCard = await renderPrivacyCard();
  while (privacyCard.firstChild) privacyContent.appendChild(privacyCard.firstChild);
  const privacySection = createCollapsible(
    "Privacy & security", state.access.has_pin ? "PIN set" : "No PIN", privacyContent, false);

  // ---- 4. Advanced ------------------------------------------------------
  // Prompts and the evaluation suite are expert tools that can quietly degrade
  // every AI feature in the app. Grouped and closed behind a plain warning,
  // rather than sitting at the same level as "which provider am I using".
  const advancedContent = el("div");
  advancedContent.append(el("p", { class: "settings-note" },
    "These change how the AI behaves across the whole app. The defaults are tuned — you can leave this section alone."));

  const customised = Array.isArray(s.prompts_customised) ? s.prompts_customised : [];
  const promptsContent = el("div");
  if (customised.length) {
    // The consequence people don't expect: a saved prompt wins over the one in
    // code permanently, so later improvements never reach it.
    promptsContent.append(el("div", { class: "settings-warn" },
      customised.length + " prompt" + (customised.length === 1 ? " is" : "s are") +
      " customised and stored in the database. A stored prompt overrides the one shipped in the app, " +
      "so improvements from future updates will not apply to it. Reset it to defaults to follow the app again."));
  }

  const promptsFields = {};
  const PROMPT_META = {
    prompt_extraction_system:      ["Reading lab reports", "Turns an uploaded PDF into structured results."],
    prompt_health_analysis:        ["Full health analysis", "The whole-history summary, concerns and cross-panel patterns."],
    prompt_biomarker_personalized: ["Marker explanation (personalised)", "Explains one marker using this person's history."],
    prompt_biomarker_standard:     ["Marker explanation (general)", "Explains one marker with no personal data."],
    prompt_qa_system:              ["Ask-a-question assistant", "Answers free-text questions about results."],
  };
  for (const [key, meta] of Object.entries(PROMPT_META)) {
    const ta = el("textarea", { class: "prompt-textarea", placeholder: "System prompt..." });
    ta.value = s[key] || "";
    promptsFields[key] = ta;
    // Each prompt collapses individually: five 160px monospace boxes open at
    // once was most of what made this page feel like a wall of text.
    const body = el("div", {}, [el("p", { class: "settings-note" }, meta[1]), ta]);
    promptsContent.append(createCollapsible(
      meta[0], customised.includes(key) ? "customised" : "default", body, false));
  }

  const savePromptsBtn = el("button", { class: "btn btn-primary", onclick: async () => {
    savePromptsBtn.disabled = true;
    try {
      const body = {};
      for (const [k, ta] of Object.entries(promptsFields)) body[k] = ta.value;
      await api("/settings", { method: "PUT", body });
      toast("Prompts saved");
      render();
    } catch (e) { toast(e.message); } finally { savePromptsBtn.disabled = false; }
  } }, "Save prompts");

  const resetPromptsBtn = el("button", { class: "btn btn-quiet", onclick: async () => {
    if (!window.confirm("Reset all prompts to the app's defaults? Any custom wording will be lost.")) return;
    resetPromptsBtn.disabled = true;
    try {
      const defaults = await api("/settings/defaults");
      for (const [k, value] of Object.entries(defaults)) {
        if (promptsFields[k]) promptsFields[k].value = value;
      }
      toast("Defaults loaded — press Save prompts to apply");
    } catch (e) { toast("Couldn't reset: " + e.message); } finally { resetPromptsBtn.disabled = false; }
  } }, "Reset to defaults");

  promptsContent.append(el("div", { class: "settings-actions" }, [savePromptsBtn, resetPromptsBtn]));
  advancedContent.append(createCollapsible(
    "AI prompts", customised.length ? customised.length + " customised" : "all default", promptsContent, false));

  const evalContent = el("div");
  buildModelEvaluationPanel(evalContent);
  advancedContent.append(createCollapsible("Model evaluation suite", "", evalContent, false));

  const advancedSection = createCollapsible("Advanced", "", advancedContent, false);

  // ---- 3. Appearance & Themes (Nivas synced) ----------------------------
  const appearanceContent = buildAppearanceSection();
  const currentThemeObj = THEME_STYLES.find((t) => t.id === getStoredThemeStyle());
  const currentAppObj = APPEARANCES.find((a) => a.id === getStoredAppearance());
  const appearanceBadge = `${currentThemeObj ? currentThemeObj.label : "Theme"} · ${currentAppObj ? currentAppObj.label : "Mode"}`;
  const appearanceSection = createCollapsible(
    "Appearance & Themes",
    appearanceBadge,
    appearanceContent,
    true
  );

  main.append(queueSection, aiSection, appearanceSection, privacySection, advancedSection);

  // ---- About ------------------------------------------------------------
  // Was buried at the bottom of the AI section, which it has nothing to do with.
  if (s.commit_sha) {
    main.append(el("div", { class: "settings-about" }, [
      "Running build ",
      el("a", {
        href: "https://github.com/kdvlr/labtracker/commit/" + s.commit_sha,
        target: "_blank", rel: "noopener", class: "settings-sha",
      }, s.commit_sha.slice(0, 7)),
    ]));
  }

  if (window.deferredPrompt) {
    main.append(el("div", { class: "card install-card" }, [
      el("div", { class: "hh-name" }, "Install Rakta Charitra"),
      el("p", { class: "settings-note" }, "Add it to your home screen for faster access and better offline support."),
      el("button", { class: "btn btn-primary", onclick: async () => {
        const promptEvent = window.deferredPrompt;
        if (!promptEvent) return;
        promptEvent.prompt();
        await promptEvent.userChoice;
        window.deferredPrompt = null;
        render();
      } }, "Add to Home Screen"),
    ]));
  }
  } catch (err) {
    console.error("Failed to render settings:", err);
    main.innerHTML = "";
    main.append(el("div", { class: "page-head" }, el("div", {}, [
      el("h1", { class: "page-title" }, "Settings"),
      el("p", { class: "page-sub" }, "Admin for this install — AI provider, privacy, and the categorisation queue."),
    ])));
    if (err.status === 403 || err.status === 401 || err.message?.includes("PIN")) {
      main.append(el("div", { class: "card", style: "padding: 24px; margin-top: 16px; max-width: 560px;" }, [
        el("div", { style: "font-size: 28px; margin-bottom: 8px;" }, "🔒"),
        el("h3", { style: "margin: 0 0 8px;" }, "Settings Locked"),
        el("p", { class: "modal-lead" }, "Enter the PIN to view and change settings on this device."),
        el("button", { class: "btn btn-primary", onclick: () => openUnlockModal(() => renderSettings(main)) }, "Enter PIN")
      ]));
    } else {
      main.append(el("div", { class: "card warn", style: "padding: 20px; margin-top: 16px;" }, [
        el("strong", {}, "Failed to load settings"),
        el("p", { style: "margin: 8px 0;" }, err.message || String(err)),
        el("button", { class: "btn btn-primary", style: "margin-top: 10px;", onclick: () => renderSettings(main) }, "Retry")
      ]));
    }
  }
}



// ---------------- markdown renderer ----------------
function renderMarkdown(md) {
  if (!md) return "";
  let html = md
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  // Code blocks ```
  html = html.replace(/```([\s\S]*?)```/g, (match, p1) => {
    return `<pre class="md-pre"><code>${p1.trim()}</code></pre>`;
  });

  // Inline code `code`
  html = html.replace(/`([^`]+)`/g, '<code class="md-code">$1</code>');

  // Headers ###, ##, #
  html = html.replace(/^### (.*$)/gim, '<h4 class="md-h4">$1</h4>');
  html = html.replace(/^## (.*$)/gim, '<h3 class="md-h3">$1</h3>');
  html = html.replace(/^# (.*$)/gim, '<h2 class="md-h2">$1</h2>');

  // Bold & Italic
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  html = html.replace(/_([^_]+)_/g, '<em>$1</em>');

  // Blockquotes (match HTML-escaped &gt;)
  html = html.replace(/^&gt; (.*$)/gim, '<blockquote class="md-quote">$1</blockquote>');

  // Unordered lists
  html = html.replace(/(?:^[ \t]*[\*\-][ \t]+(.+)$)+/gim, (match) => {
    const items = match.split(/\n/).map((line) => {
      const m = line.match(/^[ \t]*[\*\-][ \t]+(.+)$/);
      return m ? `<li>${m[1]}</li>` : line;
    }).join("");
    return `<ul class="md-ul">${items}</ul>`;
  });

  // Ordered lists
  html = html.replace(/(?:^[ \t]*\d+\.[ \t]+(.+)$)+/gim, (match) => {
    const items = match.split(/\n/).map((line) => {
      const m = line.match(/^[ \t]*\d+\.[ \t]+(.+)$/);
      return m ? `<li>${m[1]}</li>` : line;
    }).join("");
    return `<ol class="md-ol">${items}</ol>`;
  });

  // Tables
  html = html.replace(/((?:\|[^\n]+\|\n?)+)/g, (match) => {
    const rows = match.trim().split("\n");
    if (rows.length >= 2) {
      let isHeader = true;
      let tableHtml = '<div class="md-table-wrap"><table class="md-table">';
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i].trim();
        if (/^\|[-:\s|]+\|$/.test(row)) {
          isHeader = false;
          continue;
        }
        const cells = row.split("|").slice(1, -1).map((c) => c.trim());
        const tag = isHeader ? "th" : "td";
        tableHtml += "<tr>" + cells.map((c) => `<${tag}>${c}</${tag}>`).join("") + "</tr>";
      }
      tableHtml += "</table></div>";
      return tableHtml;
    }
    return match;
  });

  // Paragraphs
  const blocks = html.split(/\n\n+/);
  html = blocks.map((b) => {
    b = b.trim();
    if (!b) return "";
    if (b.startsWith("<h") || b.startsWith("<ul") || b.startsWith("<ol") || b.startsWith("<pre") || b.startsWith("<blockquote") || b.startsWith("<div class=\"md-table")) {
      return b;
    }
    return `<p class="md-p">${b.replace(/\n/g, "<br>")}</p>`;
  }).join("\n");

  return html;
}

// ---------------- ask AI sidebar drawer ----------------
async function openAsk(member) {
  const summary = await api(`/members/${member.id}/summary`);
  if (!summary.length) { toast("No results to ask about yet"); return; }

  // Compute date range of summary items for context line
  const dates = summary.map((s) => s.latest_at).filter(Boolean).sort();
  let contextText = `Including ${summary.length} biomarker${summary.length > 1 ? "s" : ""} from the past year`;
  if (dates.length) {
    const minD = fmtDate(dates[0]);
    const maxD = fmtDate(dates[dates.length - 1]);
    contextText = `Including tests from ${minD === maxD ? minD : minD + " – " + maxD} (${summary.length} biomarkers)`;
  }

  const desktopDock = window.innerWidth > 860;
  // Remove any previously docked drawer first
  const existing = document.querySelector(".drawer-backdrop");
  if (existing) existing.remove();
  document.body.classList.remove("ask-ai-docked");

  const backdrop = el("div", { class: "drawer-backdrop" + (desktopDock ? " docked" : "") });
  const drawer = el("div", { class: "drawer" + (desktopDock ? " docked" : "") });

  const closeDrawer = () => {
    drawer.classList.remove("open");
    backdrop.classList.remove("open");
    document.body.classList.remove("ask-ai-docked");
    setTimeout(() => { backdrop.remove(); }, desktopDock ? 50 : 280);
    document.removeEventListener("keydown", onKeyDown);
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") closeDrawer();
  };
  document.addEventListener("keydown", onKeyDown);

  if (!desktopDock) {
    backdrop.onclick = (e) => { if (e.target === backdrop) closeDrawer(); };
  }

  const head = el("div", { class: "drawer-head" }, [
    el("h3", { class: "drawer-title" }, [
      el("span", {}, "✨"),
      el("span", {}, `Ask AI · ${member.name}`)
    ]),
    el("button", { class: "drawer-close", onclick: closeDrawer, "aria-label": "Close" }, "✕"),
  ]);

  const contextBar = el("div", { class: "drawer-context" }, [
    el("span", {}, "📋"),
    el("span", {}, contextText),
  ]);

  const body = el("div", { class: "drawer-body" });

  const emptyState = el("div", { class: "drawer-empty" }, [
    el("div", { style: "font-size: 26px; margin-bottom: 6px;" }, "💬"),
    el("div", { style: "font-weight: 500;" }, `Ask anything about ${member.name}'s lab results`),
    el("div", { class: "drawer-suggestions" }, [
      "Any concerning trends?",
      "Explain out of range markers",
      "Summary of lipid profile",
      "Questions for my doctor",
    ].map((prompt) => el("button", {
      class: "drawer-chip",
      onclick: () => { textarea.value = prompt; askQuestion(); }
    }, prompt)))
  ]);
  body.append(emptyState);

  const textarea = el("textarea", {
    rows: 2,
    placeholder: "Ask a question… (Enter to send, Shift+Enter for newline)",
  });

  const sendBtn = el("button", { class: "btn btn-primary", style: "min-height: 36px;", onclick: () => askQuestion() }, "Ask");

  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      askQuestion();
    }
  });

  const footer = el("div", { class: "drawer-footer" }, [
    el("div", { class: "drawer-input-row" }, [textarea, sendBtn])
  ]);

  drawer.append(head, contextBar, body, footer);
  backdrop.append(drawer);
  if (desktopDock) {
    document.body.classList.add("ask-ai-docked");
    document.body.append(backdrop);
  } else {
    $("#modal-root").append(backdrop);
  }

  requestAnimationFrame(() => {
    backdrop.classList.add("open");
    drawer.classList.add("open");
    textarea.focus();
  });

  async function askQuestion() {
    const qText = textarea.value.trim();
    if (!qText) return;
    if (emptyState.parentNode) emptyState.remove();

    const qBubble = el("div", { class: "chat-bubble" }, [
      el("div", { class: "chat-q" }, qText)
    ]);
    body.append(qBubble);

    const aContent = el("div", { class: "chat-a md-content" }, [
      el("span", { class: "spinner" }), " Thinking…"
    ]);
    const aBubble = el("div", { class: "chat-bubble" }, [aContent]);
    body.append(aBubble);

    textarea.value = "";
    sendBtn.disabled = true;
    body.scrollTop = body.scrollHeight;

    try {
      const res = await api("/ask", { method: "POST", body: { member_id: member.id, question: qText } });
      aContent.innerHTML = renderMarkdown(res.answer);
    } catch (e) {
      aContent.className = "chat-a warn md-content";
      aContent.innerHTML = "Error: " + (e.message || "Failed to get AI answer") + "\n\nCheck your AI provider & key in Settings.";
    } finally {
      sendBtn.disabled = false;
      body.scrollTop = body.scrollHeight;
      textarea.focus();
    }
  }
}

// ---------------- modal + member creation ----------------
let _modalEscHandler = null;
function openModal(title, bodyChildren, actions) {
  closeModal();
  const backdrop = el("div", { class: "modal-backdrop", onclick: (e) => { if (e.target === backdrop) closeModal(); } });
  const head = el("div", { class: "modal-head-sticky" }, [
    el("h3", {}, title),
    el("button", { class: "modal-close-btn", "aria-label": "Close dialog", onclick: closeModal }, "✕"),
  ]);
  const bodyWrap = el("div", { class: "modal-body-scroll" }, bodyChildren);
  const foot = actions && actions.length
    ? el("div", { class: "modal-actions modal-actions-sticky" }, actions)
    : null;
  const modal = el("div", { class: "modal", role: "dialog", "aria-modal": "true" }, [head, bodyWrap, foot].filter(Boolean));
  backdrop.append(modal);
  $("#modal-root").append(backdrop);
  _modalEscHandler = (e) => { if (e.key === "Escape") closeModal(); };
  document.addEventListener("keydown", _modalEscHandler);
  return modal;
}
function closeModal() {
  if (_modalEscHandler) {
    document.removeEventListener("keydown", _modalEscHandler);
    _modalEscHandler = null;
  }
  $("#modal-root").innerHTML = "";
}

function openAddMember() {
  const name = el("input", { type: "text", placeholder: "e.g. Priya" });
  const dob = el("input", { type: "date" });
  const sex = el("select", {}, [el("option", { value: "" }, "—"), el("option", { value: "female" }, "Female"), el("option", { value: "male" }, "Male"), el("option", { value: "other" }, "Other")]);
  const medicalInfo = el("textarea", { placeholder: "Relevant medical history, allergies, chronic conditions, etc.", style: "width:100%; height:60px;" });
  const medications = el("textarea", { placeholder: "Medication names, dosages, frequencies, etc.", style: "width:100%; height:60px;" });
  const color = MEMBER_PALETTE[state.members.length % MEMBER_PALETTE.length];
  openModal("Add family member", [
    el("div", { class: "field" }, [el("label", {}, "Name"), name]),
    el("div", { class: "row" }, [
      el("div", { class: "field" }, [el("label", {}, "Date of birth"), dob]),
      el("div", { class: "field" }, [el("label", {}, "Sex"), sex]),
    ]),
    el("div", { class: "field" }, [el("label", {}, "Relevant Medical Information"), medicalInfo]),
    el("div", { class: "field" }, [el("label", {}, "Current Medications"), medications]),
  ], [
    el("button", { class: "btn", onclick: closeModal }, "Cancel"),
    el("button", { class: "btn btn-primary", onclick: async () => {
      if (!name.value.trim()) return toast("Name required");
      const m = await api("/members", { method: "POST", body: {
        name: name.value.trim(), dob: dob.value || null, sex: sex.value || null, color,
        medical_info: medicalInfo.value.trim() || null, medications: medications.value.trim() || null
      } });
      await loadCore(); closeModal(); navigateTo("overview", { activeMember: m.id });
    } }, "Add"),
  ]);
}

// ---------------- boot ----------------
document.querySelectorAll(".nav-btn").forEach((b) => b.addEventListener("click", () => { if (b.dataset.view) navigateTo(b.dataset.view); }));
$("#add-member").addEventListener("click", openAddMember);

const brand = document.querySelector(".brand");
if (brand) {
  brand.addEventListener("click", () => { navigateTo("household"); });
}

const themeQuickBtn = document.getElementById("theme-quick-btn");
if (themeQuickBtn) {
  themeQuickBtn.addEventListener("click", () => {
    cycleAppearance();
  });
  updateSidebarThemeBtn();
}

// PWA Install Prompts
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  window.deferredPrompt = e;
  if (state.view === "settings") {
    render();
  }
});
window.addEventListener("appinstalled", () => {
  window.deferredPrompt = null;
  toast("Rakta Charitra added to Home Screen successfully!");
  if (state.view === "settings") {
    render();
  }
});

// Service Worker Registration
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js")
      .then((reg) => console.log("ServiceWorker registered: ", reg.scope))
      .catch((err) => console.error("ServiceWorker registration failed: ", err));
  });
}

loadCore().then(() => {
  handleInitialHash();
  render();
}).catch((e) => {
  $("#main").append(el("div", { class: "empty" }, "Failed to load: " + e.message));
});
