import {
  KINDS, kindOf, kindImg, isCragDay, isClimbing, hasPitches, PITCH_STYLES, hasGrade, STYLES, stylesFor, styleLabel, SENT, newActivity, newIdea, yearOf, coverOf, titleOf, placeLine,
  fmtKm, fmtM, fmtDur, fmtDate, summary, gradeScore, gradeLabel, topGrade, parseRoutes, parseCragList, esc, uuid, normName, sectorsOf, setSectors, pitchGroups,
} from "./model.js";
import { parseGPX, gpxStats, profile, latlngs } from "./gpx.js";
import { backend, isDemo, PROVIDERS, providerKey, chooseProvider, data, loadCached, refresh, saveActivity, deleteActivity, saveIdea, deleteIdea, crags, loadCrags, saveSectorRoutes, mutateCrags, cragEntry, sectorKey, updateActivities,
  queueActivity, syncOutbox, isOfflineError, fetchBlob, keepCragOffline, dropCragOffline, offlineKey } from "./store.js";
import { outbox, setOutbox, isQueued, offlineCrags, releaseFile, getFile, usage } from "./local.js";

const $ = (s, el = document) => el.querySelector(s);
const main = $("#main"), sheet = $("#sheet");
const ui = { year: "", kind: "", q: "", statsYear: "", area: "", season: "", cq: "" };
let charts = [], maps = [];

// ------------------------------------------------------------------ boot
async function boot() {
  if ("serviceWorker" in navigator && !isDemo) navigator.serviceWorker.register("sw.js").catch(() => {});
  let signedIn = false;
  try { signedIn = await backend.init(); }
  catch (e) {
    if (e.message === "not-configured") return showSignIn();
    if (e.message === "redirecting") return;
    return fatal(e);
  }
  if (!signedIn) return showSignIn();
  $("#who").textContent = backend.user;
  if (loadCached()) route();
  else main.innerHTML = `<div class="empty">Loading your logbook…</div>`;
  try { await refresh(); route(); loadCrags().then(cragsArrived).then(refreshOffline); }
  catch (e) { if (e.message !== "redirecting") toast(isOfflineError(e) ? "Offline — showing the copy on this device" : e.message); }
  sendOutbox();
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "visible") { try { await sendOutbox(); await refresh(); if (!sheet.open) route(); loadCrags().then(cragsArrived).then(refreshOffline); } catch {} }
  });
  addEventListener("online", () => sendOutbox());
}

/** Upload outings saved without a connection; tell the user when they've gone up. */
async function sendOutbox() {
  if (!outbox().length || !navigator.onLine) return;
  const n = await syncOutbox().catch(() => 0);
  if (n) { toast(`${n} outing${n > 1 ? "s" : ""} saved offline ${n > 1 ? "are" : "is"} now uploaded`); if (!sheet.open) route(); }
}

/** Crags kept offline: fetch any new topos added since (only when online). */
async function refreshOffline() {
  if (!navigator.onLine) return;
  for (const e of Object.values(offlineCrags())) {
    const files = cragFiles(e.loc, e.sec);
    if (files.join() !== e.files.join()) await keepCragOffline(e.loc, e.sec, files).catch(() => {});
  }
}

function showSetup() {
  document.body.classList.add("bare");
  main.innerHTML = `<div class="hero-msg"><h1>Logbook</h1>
    <p>This copy of the app isn't connected to OneDrive yet: paste your app's <b>client ID</b> into <code>config.js</code>.</p>
    <p><a class="btn" href="?demo">Try it with sample data</a></p></div>`;
}
function showSignIn() {
  document.body.classList.add("bare");
  main.innerHTML = `<div class="hero-msg"><img class="logo" src="icons/icon-192.png" alt=""><h1>Logbook</h1>
    <p>Your climbs, hikes and trip ideas — kept in your own cloud storage. Choose where:</p>
    <div class="providers">${Object.entries(PROVIDERS).map(([k, p]) => `
      <button class="btn ${p.cls.configured ? "primary" : ""}" data-p="${k}" ${p.cls.configured ? "" : "disabled"}>
        ${esc(p.name)}${p.cls.configured ? "" : " <small>(coming soon)</small>"}</button>`).join("")}</div>
    <p class="hint">Your data never goes anywhere else: the app reads and writes a Logbook folder in your storage.</p>
    <p><a href="?demo">Try it with sample data</a></p></div>`;
  main.querySelectorAll("[data-p]").forEach((b) => (b.onclick = async () => {
    b.disabled = true; b.textContent = "Opening sign-in…";
    const be = chooseProvider(b.dataset.p);
    try { await be.init(); } catch {}
    be.signIn();
  }));
}
function fatal(e) { main.innerHTML = `<div class="hero-msg"><h1>Something went wrong</h1><p>${esc(e.message || e)}</p></div>`; }

export function toast(msg, ms = 3500) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), ms);
}

// ------------------------------------------------------------------ routing (#/log, #/map, #/stats, #/ideas, #/a/<id>, #/edit/<id|new>, #/idea/<id|new>)
window.addEventListener("hashchange", route);
const wideQuery = matchMedia("(min-width: 1000px)");
const isWide = () => wideQuery.matches;
wideQuery.addEventListener("change", () => { if (sheet.open) { const h = sheet.innerHTML; sheet.close(); sheet.innerHTML = h; route(); } });

function markSelected() {
  const h = location.hash;
  document.querySelectorAll("#main .item").forEach((a) => a.classList.toggle("sel", a.getAttribute("href") === h ||
    (h.startsWith("#/edit/") && a.getAttribute("href") === "#/a/" + h.slice(7)) ||
    (h.startsWith("#/idea/") && a.getAttribute("href") === "#/i/" + h.slice(7))));
}

function route() {
  document.body.classList.remove("bare");
  const [, view = "log", id] = location.hash.split("/");
  const tabView = ["log", "map", "stats", "crags", "ideas"].includes(view) ? view : view === "c" ? "crags" : (sessionStorage.getItem("tab") || "log");
  if (["log", "map", "stats", "crags", "ideas"].includes(view)) sessionStorage.setItem("tab", view);
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tabView));
  document.body.dataset.tab = tabView;
  $("#pane-empty p").textContent = tabView === "ideas" ? "Select a trip idea" : tabView === "crags" ? "Select a crag or sector" : "Select an outing";
  if (!sheet.open || ["log", "map", "stats", "crags", "ideas"].includes(view)) renderTab(tabView);
  if (view === "a") openRecord(id);
  else if (view === "edit") openEditor(id);
  else if (view === "idea") openIdea(id);
  else if (view === "i") openIdeaRecord(id);
  else if (view === "settings") openSettings();
  else if (view === "c") openCrag(id);
  else if (sheet.open) closeSheet(false);
  markSelected();
}
const go = (h) => { location.hash = h; };
const back = () => (history.length > 1 ? history.back() : go("#/" + (sessionStorage.getItem("tab") || "log")));

function cleanup() { charts.forEach((c) => c.destroy()); charts = []; maps.forEach((m) => m.remove()); maps = []; }

function renderTab(tab) {
  cleanup();
  if (renderTab.last !== tab) { window.scrollTo(0, 0); main.scrollTop = 0; }
  renderTab.last = tab;
  ({ log: renderLog, map: renderMap, stats: renderStats, ideas: renderIdeas, crags: renderCrags }[tab])();
  $("#add").onclick = () => go(tab === "ideas" ? "#/idea/new" : tab === "crags" ? "#/c/new" : "#/edit/new");
}

// ------------------------------------------------------------------ helpers
const years = () => [...new Set(data.activities.map(yearOf))].sort((a, b) => b - a);
const kindsUsed = () => Object.keys(KINDS).filter((k) => data.activities.some((a) => a.kind === k));
function filtered({ year = ui.year, kind = ui.kind, q = ui.q } = {}) {
  const ql = q.trim().toLowerCase();
  return data.activities.filter((a) =>
    (!year || yearOf(a) === +year) && (!kind || (kind === "_review" ? !!a.review : a.kind === kind)) &&
    (!ql || [a.title, a.place, a.country, a.notes, a.grade, a.partners, ...(a.routes || []).map((r) => r.name)]
      .some((s) => (s || "").toLowerCase().includes(ql))));
}
const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(v) === String(cur) ? "selected" : ""}>${esc(label)}</option>`;
const yearSelect = (cur, id = "f-year") =>
  `<select id="${id}">${opt("", "All years", cur)}${years().map((y) => opt(y, y, cur)).join("")}</select>`;
const kindSelect = (cur) =>
  `<select id="f-kind">${opt("", "All kinds", cur)}${data.activities.some((a) => a.review) ? opt("_review", `⚠︎ To review (${data.activities.filter((a) => a.review).length})`, cur) : ""}${kindsUsed().map((k) => opt(k, kindOf(k).label, cur)).join("")}</select>`;
const badge = (k) => `<span class="kb" style="--c:${kindOf(k).color}">${kindOf(k).icon}</span>`;

/** Fill <img data-thumb="path"> elements as they come into view. */
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    io.unobserve(e.target);
    const el = e.target;
    backend.thumb(el.dataset.thumb, el.dataset.size || "medium").then((u) => {
      if (u) { el.src = u; el.classList.add("ok"); }
      // banners: swap the preview for the full-resolution photo once it has downloaded
      if (el.dataset.full) backend.downloadURL(el.dataset.thumb).then((f) => {
        if (!f || f === u) return;
        const img = new Image(); img.onload = () => { el.src = f; el.classList.add("ok"); }; img.src = f;
      }).catch(() => {});
    });
  }
}, { rootMargin: "300px" });
const hydrate = (root) => root.querySelectorAll("img[data-thumb]").forEach((i) => io.observe(i));

// ------------------------------------------------------------------ LOG
function renderLog() {
  const list = filtered();
  const groups = {};
  list.forEach((a) => (groups[yearOf(a)] ||= []).push(a));
  main.innerHTML = `
    <header class="bar"><h1>Logbook</h1><a href="#/settings" class="icon-btn" aria-label="Settings">⚙︎</a></header>
    <div class="filters">
      <input type="search" id="f-q" placeholder="Search places, routes, notes" value="${esc(ui.q)}">
      <div class="row">${yearSelect(ui.year)}${kindSelect(ui.kind)}</div>
    </div>
    ${list.length ? "" : `<div class="empty">${data.activities.length ? "Nothing matches." : "No outings yet — tap + to add one."}</div>`}
    ${Object.keys(groups).sort((a, b) => b - a).map((y) => {
      const items = groups[y], km = items.reduce((s, a) => s + (a.distanceKm || 0), 0);
      return `<section><h2 class="yh"><span>${y}</span><small>${items.length} outing${items.length === 1 ? "" : "s"}${km ? " · " + fmtKm(km) : ""}</small></h2>
        <ul class="list">${items.map(row).join("")}</ul></section>`;
    }).join("")}`;
  $("#f-q").oninput = (e) => { ui.q = e.target.value; const pos = e.target.selectionStart; renderLog(); const q = $("#f-q"); q.focus(); q.setSelectionRange(pos, pos); };
  $("#f-year").onchange = (e) => { ui.year = e.target.value; renderLog(); };
  $("#f-kind").onchange = (e) => { ui.kind = e.target.value; renderLog(); };
  hydrate(main);
}
function row(a) {
  const k = kindOf(a.kind), n = a.photos?.length || 0;
  const marks = (n ? ` <span class="mk">📷${n > 1 ? n : ""}</span>` : "") + (a.gpxFile ? ' <span class="mk">〰︎</span>' : "") + (a.review ? ' <em class="warn">⚠︎</em>' : "") + (isQueued(a.id) ? ' <em class="warn" title="Saved on this device, waiting to upload">⏳</em>' : "");
  const third = [placeLine(a), summary(a)].filter(Boolean).join(" · ");
  return `<li><a href="#/a/${a.id}" class="item">
    <span class="thumb">${kindImg(a.kind)}</span>
    <span class="txt"><b>${esc(titleOf(a))}</b><small>${esc(fmtDate(a.date))} · ${esc(k.label)}${marks}</small>${third ? `<small class="third">${esc(third)}</small>` : ""}</span></a></li>`;
}

// ------------------------------------------------------------------ RECORD
function openSheet(html) {
  maps = maps.filter((m) => { if (sheet.contains(m.getContainer())) { m.remove(); return false; } return true; });
  sheet.innerHTML = html;
  if (isWide()) spread(sheet);
  // On a wide screen the record opens in a side panel and the list stays usable
  if (!sheet.open) { if (isWide()) sheet.show(); else sheet.showModal(); }
  sheet.scrollTop = 0;
}
/** Computer: the parts of a page after each <!--col--> mark sit side by side when there's room, so wide screens are used. */
function spread(root) {
  for (const box of root.querySelectorAll(".pad, .form")) {
    const nodes = [...box.childNodes], first = nodes.findIndex((n) => n.nodeType === 8 && n.data === "col");
    if (first < 0) continue;
    const cols = document.createElement("div"); cols.className = "cols";
    let col = null;
    for (const n of nodes.slice(first)) {
      if (n.nodeType === 8 && n.data === "col") { n.remove(); col = document.createElement("div"); col.className = "col"; cols.append(col); }
      else col.append(n);
    }
    cols.querySelectorAll(":scope > .col").forEach((c) => { if (!c.children.length) c.remove(); });
    if (cols.children.length) box.append(cols);
  }
}

// ---- draggable column dividers (computer). Widths are remembered on this device; CSS keeps them within the window.
function bindDividers() {
  const root = document.documentElement, W = { side: [150, 420], list: [300, 1600] };
  const px = (k) => (k === "side" ? $("#tabs").offsetWidth : main.offsetWidth);
  const set = (k, v) => {
    if (v == null) { root.style.removeProperty(`--${k}-u`); localStorage.removeItem(`logbook.w.${k}`); }
    else { v = Math.round(Math.max(W[k][0], Math.min(W[k][1], v))); root.style.setProperty(`--${k}-u`, v + "px"); localStorage.setItem(`logbook.w.${k}`, v); }
    maps.forEach((m) => m.invalidateSize({ pan: false }));
  };
  for (const k of ["side", "list"]) {
    const el = $(`#rz-${k}`), saved = +localStorage.getItem(`logbook.w.${k}`);
    if (saved) set(k, saved);
    el.onpointerdown = (e) => {
      if (e.button) return;
      e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add("on");
      const x0 = e.clientX, w0 = px(k);
      el.onpointermove = (m) => set(k, w0 + m.clientX - x0);
      el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; el.classList.remove("on"); set(k, px(k)); };
    };
    el.ondblclick = () => set(k, null);
    el.onkeydown = (e) => { const d = { ArrowLeft: -20, ArrowRight: 20 }[e.key]; if (d) { e.preventDefault(); set(k, px(k) + d); } };
  }
}
bindDividers();

function closeSheet(nav = true) {
  maps = maps.filter((m) => { if (sheet.contains(m.getContainer())) { m.remove(); return false; } return true; });
  if (sheet.open) sheet.close();
  sheet.innerHTML = "";
  if (nav) back();
}
sheet.addEventListener("cancel", (e) => { e.preventDefault(); back(); });

async function openRecord(id) {
  const a = data.activities.find((x) => x.id === id);
  if (!a) return go("#/log");
  const c = coverOf(a);
  const facts = [
    ["Distance", a.distanceKm != null && fmtKm(a.distanceKm)], ["Height gain", a.elevationGainM != null && fmtM(a.elevationGainM)],
    ["Duration", a.durationMinutes != null && fmtDur(a.durationMinutes)], ["Highest point", a.maxAltitudeM != null && fmtM(a.maxAltitudeM)],
    ["Grade", isCragDay(a.kind) ? topGrade(a)?.label : a.grade], [hasPitches(a.kind) ? "Pitches" : "Routes", a.routes?.length ? a.routes.length : ""],
  ].filter(([, v]) => v);
  openSheet(`
    <div class="sheet-bar"><button class="link" data-back>‹ Back</button><a class="link" href="#/edit/${a.id}">Edit</a></div>
    ${c ? `<button class="cover" data-photo="${esc(c)}"><img data-thumb="${esc(c)}" data-size="large" data-full="1" alt=""></button>` : ""}
    <div class="pad">
      <div class="kind" style="color:${kindOf(a.kind).color}">${kindImg(a.kind, "kimg-s")} ${esc(kindOf(a.kind).label)}</div>
      <h1>${esc(titleOf(a))}</h1>
      <p class="sub">${esc([fmtDate(a.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" }), placeLine(a)].filter(Boolean).join(" · "))}</p>
      ${isQueued(a.id) ? `<div class="review queued"><b>⏳ Waiting to upload</b><span>Saved on this device. It goes up to your storage next time the app is open with a connection.</span></div>` : ""}
      ${a.review ? `<div class="review"><b>⚠︎ To review</b><span>${esc(a.review)}</span><div class="row"><a class="btn small" href="#/edit/${a.id}">Fix it</a><button class="btn small primary" id="reviewed">Looks right</button></div></div>` : ""}
      <!--col-->
      ${facts.length ? `<div class="facts">${facts.map(([k, v]) => `<div><small>${k}</small><b>${esc(v)}</b></div>`).join("")}</div>` : ""}
      ${a.gpxFile || a.latitude != null ? `<div class="map" id="rec-map"></div>` : ""}
      ${a.gpxFile ? `<div class="profile"><canvas id="rec-prof"></canvas></div>
        <div class="row gpx"><span>〰︎ ${esc(a.gpxFile.split("/").pop())}</span><button class="btn small" id="dl">Download GPX</button></div>` : ""}
      <!--col-->
      ${a.routes?.length ? recordRoutes(a) : ""}
      ${a.partners ? `<p><small class="dim">Partners</small><br>${esc(a.partners)}</p>` : ""}
      ${a.notes ? `<div class="notes">${linkify(a.notes)}</div>` : ""}
      <!--col-->
      ${a.photos?.length ? `<div class="grid">${a.photos.map((p) => `<button class="ph" data-photo="${esc(p)}"><img data-thumb="${esc(p)}" data-size="large" alt=""></button>`).join("")}</div>` : ""}
    </div>`);
  hydrate(sheet);
  sheet.querySelector("[data-back]").onclick = back;
  sheet.querySelectorAll("[data-photo]").forEach((b) => (b.onclick = () => openPhoto(b.dataset.photo, a.photos?.length ? a.photos : [b.dataset.photo])));
  if ($("#dl", sheet)) $("#dl", sheet).onclick = (e) => downloadFile(a.gpxFile, e.currentTarget);
  $("#reviewed", sheet)?.addEventListener("click", async () => {
    const b = structuredClone(a); delete b.review;
    try { await saveActivity(b); toast("Marked as reviewed"); openRecord(a.id); } catch (e) { toast(e.message); }
  });
  if (a.gpxFile || a.latitude != null) drawRecordMap(a);
}

function recordRoutes(a) {
  const pitch = hasPitches(a.kind), secs = sectorsOf(a);
  const row = (r, i) => `<tr>${pitch ? `<td class="dim">P${i + 1}</td>` : ""}<td><b>${esc(r.grade || "–")}</b></td><td>${esc(r.name || "—")}</td><td class="${SENT.includes(r.style) ? "" : "dim"}">${esc(styleLabel(a.kind, r.style, pitch))}</td></tr>`;
  const head = (t) => `<tr class="grp"><td colspan="${pitch ? 4 : 3}">${t}</td></tr>`;
  if (pitch) {
    const groups = pitchGroups(a), named = groups.length > 1 || groups[0]?.route || (secs.length > 1);
    return `<h3>${groups.length > 1 ? `Routes (${groups.length})` : "Pitches"}</h3><table class="routes">${groups.map((g) =>
      (named ? head(`${esc(g.route || "Route")}${secs.length > 1 && g.sector ? ` <span class="dim">· ${esc(g.sector)}</span>` : ""} <span class="dim">· ${g.pitches.length} pitch${g.pitches.length > 1 ? "es" : ""}</span>`) : "") + g.pitches.map(row).join("")).join("")}</table>`;
  }
  if (secs.length > 1) {
    const idx = (r) => Math.max(0, secs.findIndex((x) => normName(x) === normName(r.sector)));
    return `<h3>Routes</h3><table class="routes">${secs.map((sec, gi) => {
      const rs = a.routes.filter((r) => idx(r) === gi);
      return rs.length ? head(esc(sec)) + rs.map(row).join("") : "";
    }).join("")}</table>`;
  }
  return `<h3>Routes</h3><table class="routes">${a.routes.map(row).join("")}</table>`;
}

/** Full-screen photo viewer; with a list it browses them (arrows, swipe, ← → keys). */
async function openPhoto(path, list = [path]) {
  let i = Math.max(0, list.indexOf(path)), token = 0;
  const v = document.createElement("dialog");
  v.className = "viewer";
  v.innerHTML = `<div class="vwrap"><img alt=""></div><button class="close" aria-label="Close">✕</button>
    ${list.length > 1 ? `<button class="nav prev" aria-label="Previous photo">‹</button><button class="nav next" aria-label="Next photo">›</button>` : ""}
    <div class="acts"><button class="btn small full" aria-label="Open original">Original</button><button class="btn small" data-save-file>Download</button></div><span class="px"></span>`;
  document.body.append(v); v.showModal();
  const shown = v.querySelector(".vwrap img"), pxEl = v.querySelector(".px");
  const px = () => { if (shown.naturalWidth) pxEl.textContent = `${list.length > 1 ? `${i + 1} / ${list.length} · ` : ""}${shown.naturalWidth} × ${shown.naturalHeight} px`; };
  shown.addEventListener("load", px);
  const z = zoomable(v, v.querySelector(".vwrap"), shown);
  async function show(n) {
    i = (n + list.length) % list.length; const t = ++token, p = list[i];
    z.reset(); pxEl.textContent = list.length > 1 ? `${i + 1} / ${list.length}` : "";
    // the quick preview straight away, then the full-resolution original
    const u = (await backend.thumb(p, "large")) || (await backend.downloadURL(p));
    if (t !== token) return;
    shown.src = u || "";
    const full = await backend.downloadURL(p).catch(() => null);
    if (!full || full === u || t !== token) return;
    const img = new Image();
    img.onload = () => { if (t === token) shown.src = full; };
    img.src = full;
    // warm up the neighbours so browsing is quick
    if (list.length > 1) [list[(i + 1) % list.length], list[(i - 1 + list.length) % list.length]].forEach((q) => backend.thumb(q, "large"));
  }
  const close = () => { document.removeEventListener("keydown", key); v.close(); v.remove(); };
  const key = (e) => { if (e.key === "ArrowRight") show(i + 1); else if (e.key === "ArrowLeft") show(i - 1); };
  if (list.length > 1) {
    document.addEventListener("keydown", key);
    v.querySelector(".prev").onclick = () => show(i - 1);
    v.querySelector(".next").onclick = () => show(i + 1);
    z.onSwipe = (dir) => show(i + dir);
  }
  v.addEventListener("cancel", close);
  v.querySelector(".close").onclick = close;
  v.querySelector("[data-save-file]").onclick = (e) => downloadFile(list[i], e.currentTarget);
  v.querySelector(".full").onclick = () => {
    const w = window.open("", "_blank");   // open now, so the browser doesn't block it as a pop-up
    openFile(list[i], w);
  };
  show(i);
}

/** Save a stored file (GPX, photo, topo, PDF): the share sheet on phones, an ordinary download on computers. */
const readyFiles = new Map();
async function downloadFile(path, btn) {
  const label = btn && (btn.dataset.label ||= btn.textContent), say = (t) => { if (btn) btn.textContent = t; };
  try {
    let file = readyFiles.get(path);
    if (!file) {
      say("Preparing…");
      const b = [...pending, ...ideaPending].find((x) => x.path === path)?.blob || (await getFile(path).catch(() => null)) || (await fetchBlob(path));
      file = new File([b], /\.gpx$/i.test(path) ? path.split("/").pop() : fileName(path), { type: /\.gpx$/i.test(path) ? "application/gpx+xml" : b.type || "application/octet-stream" });
    }
    if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); readyFiles.delete(path); }
      catch (e) {
        if (e.name === "NotAllowedError") {   // a slow download used up the tap: the file is ready, ask for one more
          readyFiles.set(path, file); say("Tap to save"); return;
        }
        if (e.name !== "AbortError") throw e;
      }
    } else {
      const l = document.createElement("a"), u = URL.createObjectURL(file);
      l.href = u; l.download = file.name; document.body.append(l); l.click(); l.remove();
      setTimeout(() => URL.revokeObjectURL(u), 60000);
    }
    say(label);
  } catch (e) {
    say(label);
    toast(isOfflineError(e) ? "Downloading needs a connection" : e.message || "Couldn't download the file");
  }
}

// "Download" buttons in edit mode (GPX and photos)
sheet.addEventListener("click", (e) => {
  const b = e.target.closest("[data-dlp]"); if (!b) return;
  e.preventDefault(); e.stopPropagation(); downloadFile(b.dataset.dlp, b);
});

/** Show a stored file (original photo, PDF) in a tab opened beforehand by the click. */
async function openFile(path, w) {
  if (w) w.document.title = "Loading…";
  const u = await (backend.viewURL ? backend.viewURL(path) : backend.downloadURL(path)).catch(() => null);
  if (!u) { w?.close(); return toast("Couldn't load the file"); }
  if (w) w.location = u;
  else toast("Allow pop-ups for this site to open files");
}

/** Pinch (touch), ctrl/trackpad wheel and tap to zoom an image inside a scrolling wrapper. */
function zoomable(v, wrap, im) {
  let s = 1, pinch = null, moved = false, start = null;
  const api = { reset: () => { s = 1; v.classList.remove("zoom"); im.style.width = ""; }, onSwipe: null };
  const fitW = () => Math.min(wrap.clientWidth, wrap.clientHeight * (im.naturalWidth || 1) / (im.naturalHeight || 1));
  const at = (x, y) => { const r = wrap.getBoundingClientRect(); return [x - r.left, y - r.top]; };
  function setScale(ns, cx = wrap.clientWidth / 2, cy = wrap.clientHeight / 2) {
    ns = Math.max(1, Math.min(ns, 10));
    const ox = (wrap.scrollLeft + cx) / wrap.scrollWidth, oy = (wrap.scrollTop + cy) / wrap.scrollHeight;
    s = ns; v.classList.toggle("zoom", s > 1.01);
    im.style.width = s > 1.01 ? Math.round(fitW() * s) + "px" : "";
    wrap.scrollLeft = ox * wrap.scrollWidth - cx; wrap.scrollTop = oy * wrap.scrollHeight - cy;
  }
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  wrap.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) { e.preventDefault(); pinch = { d: dist(e.touches), s }; moved = true; start = null; }
    else { moved = false; start = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }
  }, { passive: false });
  wrap.addEventListener("touchmove", (e) => {
    if (pinch && e.touches.length === 2) {
      e.preventDefault();
      const t = e.touches, [cx, cy] = at((t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);
      setScale(pinch.s * dist(t) / pinch.d, cx, cy);
    } else moved = true;
  }, { passive: false });
  wrap.addEventListener("touchend", (e) => {
    if (e.touches.length < 2) pinch = null;
    // one-finger horizontal swipe on an unzoomed photo: next / previous
    const t = e.changedTouches[0];
    if (start && s <= 1.01 && api.onSwipe && t && !e.touches.length) {
      const dx = t.clientX - start.x, dy = t.clientY - start.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) api.onSwipe(dx < 0 ? 1 : -1);
    }
    start = null;
  });
  wrap.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;   // trackpad pinch / ctrl+scroll
    e.preventDefault();
    const [cx, cy] = at(e.clientX, e.clientY);
    setScale(s * Math.exp(-e.deltaY / 100), cx, cy);
  }, { passive: false });
  im.onclick = (e) => {
    if (moved) { moved = false; return; }
    const [cx, cy] = at(e.clientX, e.clientY);
    setScale(s > 1.01 ? 1 : 3, cx, cy);
  };
  return api;
}

const linkify = (t) => esc(t).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');

function baseLayers() {
  const topo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", { maxZoom: 17, attribution: "© OpenStreetMap, SRTM | © OpenTopoMap (CC-BY-SA)" });
  const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" });
  const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "© Esri" });
  return { Topo: topo, Streets: osm, Satellite: sat };
}
function makeMap(el) {
  const layers = baseLayers();
  const m = L.map(el, { zoomControl: false, attributionControl: true, layers: [layers.Topo] });
  L.control.layers(layers, null, { position: "topright" }).addTo(m);
  maps.push(m);
  return m;
}

const kindIcon = (k) => KINDS[k]?.noImg
  ? L.divIcon({ html: `<span class="kemoji kpin" style="--c:${KINDS[k].color}">${KINDS[k].icon}</span>`, iconSize: [28, 28], iconAnchor: [14, 14], className: "" })
  : L.icon({ iconUrl: `icons/kinds/${KINDS[k] ? k : "other"}.png`, iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -12], className: "kmarker" });

const tracks = new Map();
async function loadTrack(path) {
  if (!tracks.has(path)) tracks.set(path, getFile(path).catch(() => null).then((b) => (b ? b.text() : backend.readText(path))).then(parseGPX).catch(() => null));
  return tracks.get(path);
}

async function drawRecordMap(a) {
  const el = $("#rec-map", sheet);
  const m = makeMap(el);
  if (a.latitude != null) m.setView([a.latitude, a.longitude], 12);
  if (!a.gpxFile) { L.marker([a.latitude, a.longitude], { icon: kindIcon(a.kind) }).addTo(m); return; }
  const t = await loadTrack(a.gpxFile);
  if (!t || !t.points.length || !document.contains(el)) return;
  const line = L.polyline(latlngs(t), { color: kindOf(a.kind).color, weight: 4 }).addTo(m);
  m.fitBounds(line.getBounds(), { padding: [20, 20], animate: false });
  const prof = profile(t);
  if (prof.length > 1 && $("#rec-prof", sheet)) {
    const col = kindOf(a.kind).color;
    charts.push(new Chart($("#rec-prof", sheet), {
      type: "line",
      data: { datasets: [{ data: prof, borderColor: col, backgroundColor: col + "33", fill: true, pointRadius: 0, borderWidth: 2, tension: 0.2 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: { x: { type: "linear", ticks: { callback: (v) => `${v} km`, maxTicksLimit: 6 } }, y: { ticks: { callback: (v) => `${v} m`, maxTicksLimit: 4 } } } },
    }));
  }
}

// ------------------------------------------------------------------ EDITOR
let draft = null, pending = [];   // pending: [{path, blob, type}]

function openEditor(id) {
  const existing = id !== "new" && data.activities.find((x) => x.id === id);
  if (!draft || draft.id !== (existing?.id || draft.id) || (id === "new" && draft._saved)) {
    draft = existing ? structuredClone(existing) : (sessionStorage.getItem("fromIdea") ? ideaToActivity() : newActivity());
    pending = [];
  }
  renderEditor(!existing);
}

function ideaToActivity() {
  const idea = data.ideas.find((x) => x.id === sessionStorage.getItem("fromIdea"));
  const a = newActivity(idea?.kind || "hike");
  if (idea) Object.assign(a, { title: idea.title, place: idea.area, country: idea.country || "", grade: idea.grade || "",
    notes: [idea.notes, idea.links].filter(Boolean).join("\n\n"), gpxFile: idea.gpxFile, photos: [...(idea.photos || [])],
    coverPhoto: idea.coverPhoto, latitude: idea.latitude, longitude: idea.longitude });
  return a;
}

function renderEditor(isNew) {
  const a = draft, crag = isCragDay(a.kind);
  const d = new Date(a.date), dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const dur = a.durationMinutes != null ? a.durationMinutes : null;
  openSheet(`
    <div class="sheet-bar"><button class="link" data-cancel>Cancel</button><b>${isNew ? "New outing" : "Edit"}</b><button class="link strong" data-save>Save</button></div>
    <form class="form" onsubmit="return false">
      <!--col-->
      <label>Title<input name="title" value="${esc(a.title)}" placeholder="e.g. An Teallach traverse"></label>
      <div class="row2">
        <label>Date<input type="date" name="date" value="${dateStr}"></label>
        <label>Kind<select name="kind">${Object.entries(KINDS).map(([k, v]) => opt(k, `${v.icon} ${v.label}`, a.kind)).join("")}</select></label>
      </div>
      ${isClimbing(a.kind) ? `
      <div class="row2">
        <label>Location<input name="place" value="${esc(a.place)}" placeholder="e.g. Napoleonica" list="dl-loc" autocomplete="off"></label>
        <label>Sector<input name="sector" class="sec" value="${esc(secSlots(a)[0])}" placeholder="e.g. Calabroni" list="dl-sec" autocomplete="off"></label>
      </div>
      ${secSlots(a).slice(1).map((x, i) => `<div class="row sec-x"><input class="sec" aria-label="Sector ${i + 2}" value="${esc(x)}" placeholder="Another sector" list="dl-sec" autocomplete="off"><button class="x" data-rmsec="${i + 1}" aria-label="Remove sector">✕</button></div>`).join("")}
      <button class="link left" data-addsec>+ Another sector</button>
      <datalist id="dl-loc">${knownLocations().map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
      <datalist id="dl-sec">${knownSectors(a.place).map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
      <label>Country<input name="country" value="${esc(a.country)}"></label>` : `
      <div class="row2">
        <label>Place<input name="place" value="${esc(a.place)}" placeholder="e.g. Glencoe"></label>
        <label>Country<input name="country" value="${esc(a.country)}"></label>
      </div>`}
      <fieldset><legend>${isClimbing(a.kind) ? "Sector position" : "Position"}</legend>
        <div class="row"><input type="search" id="pos-q" placeholder="Search a crag, village, summit…"><button class="btn small" data-possearch>Search</button></div>
        <div id="pos-res" class="pos-res"></div>
        <div class="map small" id="pos-map"></div>
        <p class="hint" id="pos-note">${a.latitude != null ? `${(+a.latitude).toFixed(5)}, ${(+a.longitude).toFixed(5)} — tap the map to move it` : "Search, or tap the map to set the position"}</p>
      </fieldset>
      <!--col-->
      ${crag ? `
        <fieldset><legend>Routes</legend>
          <div id="routes">${cragGroupsHTML(a)}</div>
          ${routeDatalists(a)}
          <p class="hint" id="routes-note">${routesNote(a.place, sectorsOf(a)[0])}</p>
          <details id="crag-list"><summary>Route list for this sector, from theCrag</summary>
            <p class="hint">Open the sector on theCrag (<a id="crag-link" target="_blank" rel="noopener" href="${cragSearchURL(a)}">search it</a>), select the routes from the first to the last, copy, and paste them here. Saving replaces this sector's list, so paste again whenever you want it up to date.</p>
            ${sectorsOf(a).length > 1 ? `<label>For sector<select id="crag-target">${sectorsOf(a).map((x) => opt(x, x, "")).join("")}</select></label>` : ""}
            <textarea id="crag-paste" rows="4" placeholder="6c★★ Malaka Sport 18m"></textarea>
            <button class="btn small" data-cragsave>Save route list</button></details>
          <details><summary>Paste a list (one route per line, OneNote style)</summary>
            <textarea id="paste" rows="4" placeholder="6a+ - Slalom - da secondo"></textarea>
            <button class="btn small" data-paste>Add these routes</button></details>
        </fieldset>` : `
        <fieldset><legend>Track</legend>
          <div class="row gpx"><span>${a.gpxFile ? "〰︎ " + esc(a.gpxFile.split("/").pop()) : "No GPX track"}</span>
            <label class="btn small">${a.gpxFile ? "Replace" : "Import GPX"}<input type="file" id="gpx-in" hidden></label>
            ${a.gpxFile ? `<button class="btn small" data-dlp="${esc(a.gpxFile)}">Download</button><button class="btn small" data-rmgpx>Remove</button>` : ""}</div>
          <p class="hint" id="gpx-note"></p>
          <div class="row3">
            <label>Distance (km)<input name="distanceKm" inputmode="decimal" value="${a.distanceKm ?? ""}"></label>
            <label>Height gain (m)<input name="elevationGainM" inputmode="numeric" value="${a.elevationGainM ?? ""}"></label>
          </div>
          <div class="row3">
            <label>Hours<input name="h" inputmode="numeric" value="${dur != null ? Math.floor(dur / 60) : ""}"></label>
            <label>Minutes<input name="m" inputmode="numeric" value="${dur != null ? Math.round(dur % 60) : ""}"></label>
            ${hasGrade(a.kind) ? `<label>Grade<input name="grade" value="${esc(a.grade)}" placeholder="${a.kind === "ferrata" ? "C/D" : "AD+ / 6a"}"></label>` : ""}
          </div>
        </fieldset>
        ${hasPitches(a.kind) ? `<fieldset><legend>Routes and pitches</legend>
          <div id="routes" class="pitches">${pitchGroupsHTML(a)}</div>
          <button class="btn small" data-addgroup>+ Add another route</button>
          ${routeDatalists(a)}
        </fieldset>` : ""}`}
      <label>Partners<input name="partners" value="${esc(a.partners)}"></label>
      <label>Notes<textarea name="notes" rows="6">${esc(a.notes)}</textarea></label>
      <!--col-->
      <fieldset><legend>Photos</legend>
        <div class="grid edit">${(a.photos || []).map((p) => photoTile(p, a)).join("")}</div>
        <label class="btn small">+ Add photos<input type="file" id="ph-in" accept="image/*" multiple hidden></label>
        ${a.photos?.length > 1 ? `<p class="hint">Tap ☆ to choose the cover photo.</p>` : ""}
      </fieldset>
      ${isNew ? "" : `<button class="btn danger" data-delete>Delete outing</button>`}
    </form>`);
  hydrate(sheet);
  bindEditor(isNew);
}

const routeRow = (r, i = 0, pitch = false, dl = "dl-r-0") => `<div class="route${pitch ? " pitch" : ""}" data-id="${r.id}">
  ${pitch ? `<span class="pn">P${i + 1}</span>` : ""}<input class="g" value="${esc(r.grade)}" placeholder="${pitch ? "5b" : "6a"}"><input class="n" value="${esc(r.name)}" placeholder="${pitch ? "Pitch notes" : "Route"}"${pitch ? "" : ` list="${dl}" autocomplete="off"`}>
  <select class="s">${Object.entries({ ...stylesFor(draft?.kind, pitch), ...(r.style && !stylesFor(draft?.kind, pitch)[r.style] ? { [r.style]: styleLabel(draft?.kind, r.style) } : {}) }).map(([k, v]) => opt(k, v, r.style)).join("")}</select>
  <button class="x" aria-label="Remove">✕</button></div>`;

// ---- sectors and route groups in the editor
const secSlots = (a) => { const l = [...sectorsOf(a)]; while (l.length < Math.max(1, a._secSlots || 0)) l.push(""); return l; };
const secIndex = (a, name) => Math.max(0, sectorsOf(a).findIndex((x) => normName(x) === normName(name)));
const routeDatalists = (a) => (sectorsOf(a).length ? sectorsOf(a) : [""]).map((x, i) => `<datalist id="dl-r-${i}">${routeOptions(a.place, x)}</datalist>`).join("");
function cragGroupsHTML(a) {
  const secs = sectorsOf(a);
  if (secs.length < 2) return `<div class="rgroup" data-g="0">${(a.routes || []).map((r) => routeRow(r)).join("")}
    <button class="btn small" data-addroute="0">+ Add route</button></div>`;
  return secs.map((sec, gi) => {
    const rs = (a.routes || []).filter((r) => secIndex(a, r.sector) === gi);
    return `<div class="rgroup" data-g="${gi}"><h4 class="rgh">${esc(sec)}</h4>${rs.map((r) => routeRow(r, 0, false, `dl-r-${gi}`)).join("")}
      <button class="btn small" data-addroute="${gi}">+ Add route at ${esc(sec)}</button></div>`;
  }).join("");
}
function pitchGroupsHTML(a) {
  const secs = sectorsOf(a);
  let groups = pitchGroups(a);
  if (!groups.length) groups = [{ route: "", sector: "", pitches: [] }];
  return groups.map((g, gi) => `<div class="rgroup mp" data-g="${gi}">
    <div class="rhead"><input class="rn" value="${esc(g.route)}" placeholder="${groups.length > 1 ? `Route ${gi + 1} name` : "Route name (optional)"}" list="dl-r-${secIndex(a, g.sector)}" autocomplete="off">
      ${secs.length > 1 ? `<select class="sc" aria-label="Sector">${secs.map((x) => opt(x, x, secs[secIndex(a, g.sector)])).join("")}</select>` : ""}
      ${groups.length > 1 ? `<button class="x" data-rmgroup="${gi}" aria-label="Remove route">✕</button>` : ""}</div>
    ${g.pitches.map((r, i) => routeRow(r, i, true)).join("")}
    <button class="btn small" data-addroute="${gi}">+ Add pitch</button></div>`).join("");
}

function photoTile(p, a) {
  const pend = pending.find((x) => x.path === p);
  const isCover = (a.coverPhoto && a.photos.includes(a.coverPhoto) ? a.coverPhoto : a.photos[0]) === p;
  return `<div class="ph ${isCover ? "cover-on" : ""}" data-p="${esc(p)}">
    <img ${pend ? `src="${pend.preview}"` : `data-thumb="${esc(p)}"`} alt="">
    <button class="star" aria-label="Use as cover">${isCover ? "★" : "☆"}</button>${pend ? "" : `<button class="dlf low" data-dlp="${esc(p)}" aria-label="Download">⤓</button>`}<button class="x" aria-label="Remove">✕</button></div>`;
}

function readForm() {
  const f = sheet.querySelector("form"), v = (n) => f.elements[n]?.value;
  const a = draft;
  a.title = v("title").trim();
  const [y, mo, d] = v("date").split("-").map(Number);
  const old = new Date(a.date);
  a.date = new Date(Date.UTC(y, mo - 1, d, old.getUTCHours() || 9, old.getUTCMinutes())).toISOString().replace(/\.\d+Z$/, "Z");
  a.kind = v("kind"); a.place = v("place").trim(); a.country = v("country").trim();
  const oldSecs = sectorsOf(a);
  let mapSec = (x) => x;
  if (f.elements.sector) {
    const slots = [...f.querySelectorAll("input.sec")].map((i) => i.value.trim());
    a._secSlots = slots.length;
    const newSecs = slots.filter(Boolean);
    mapSec = (x) => { const i = oldSecs.findIndex((o) => normName(o) === normName(x)); return i >= 0 && slots[i] ? slots[i] : newSecs.find((n) => normName(n) === normName(x)) || newSecs[0] || ""; };
    setSectors(a, newSecs);
  }
  a.partners = v("partners").trim(); a.notes = v("notes");
  if (f.elements.distanceKm) {
    const num = (s) => (s && s.trim() !== "" && !Number.isNaN(+s.replace(",", ".")) ? +s.replace(",", ".") : null);
    a.distanceKm = num(v("distanceKm")); a.elevationGainM = num(v("elevationGainM"));
    const h = num(v("h")) || 0, m = num(v("m")) || 0;
    a.durationMinutes = h || m ? h * 60 + m : null;
    for (const k of ["distanceKm", "elevationGainM", "durationMinutes"]) if (a[k] == null) delete a[k];
  }
  if (f.elements.grade) a.grade = v("grade").trim();
  if (sheet.querySelector("#routes")) {
    const secs = sectorsOf(a), multi = secs.length > 1, pitches = hasPitches(a.kind), out = [];
    sheet.querySelectorAll("#routes .rgroup").forEach((g) => {
      const gi = +g.dataset.g;
      const route = $(".rn", g)?.value.trim() || "";
      const sector = $(".sc", g) ? mapSec($(".sc", g).value) : pitches ? secs[0] : mapSec(oldSecs[gi] ?? secs[gi] ?? "");
      g.querySelectorAll(".route").forEach((row) => {
        const r = { id: row.dataset.id, grade: $(".g", row).value.trim(), name: $(".n", row).value.trim(), style: $(".s", row).value };
        if (route) r.route = route;
        if (multi && sector) r.sector = sector;
        if (pitches) r._g = gi;
        if (pitches || r.grade || r.name) out.push(r);
      });
    });
    a.routes = out;
  }
}

let editorIsNew = false;
/** "Sistiana – Pilastro del Mitra": the title a new outing gets from its location and sector(s). */
function autoTitle(f) {
  const place = f.elements.place?.value.trim() || "";
  const secs = [...f.querySelectorAll("input.sec")].map((i) => i.value.trim()).filter(Boolean);
  return [place, secs.join(" / ")].filter(Boolean).join(" – ");
}
/** New outings: keep the title in step with location and sector until you type your own. */
function bindAutoTitle(s, isNew) {
  const f = s.querySelector("form"), t = f?.elements.title; if (!t) return;
  if (draft._autoTitle === undefined) draft._autoTitle = isNew && !draft.title;
  const sync = () => { if (draft._autoTitle) t.value = autoTitle(f); };
  t.addEventListener("input", () => { draft._autoTitle = !t.value.trim(); if (draft._autoTitle) sync(); });
  f.addEventListener("input", (e) => { if (e.target !== t) sync(); });
  f.addEventListener("change", (e) => { if (e.target !== t) sync(); });
  sync();
}

function bindEditor(isNew) {
  const s = sheet;
  editorIsNew = isNew;
  s.querySelector("[data-cancel]").onclick = () => { draft = null; pending = []; sessionStorage.removeItem("fromIdea"); back(); };
  s.querySelector("[name=kind]").onchange = () => { readForm(); renderEditor(isNew); };
  s.querySelector("[data-save]").onclick = () => saveDraft(isNew);
  bindAutoTitle(s, isNew);
  s.querySelector("[data-delete]")?.addEventListener("click", async () => {
    if (!confirm("Delete this outing? Its GPX and photos stay in OneDrive.")) return;
    const q = outbox().find((e) => e.id === draft.id);
    if (q) {   // never uploaded? just drop it from the device
      setOutbox(outbox().filter((e) => e.id !== draft.id)); for (const f of q.files) await releaseFile(f.path, "outbox");
      data.activities = data.activities.filter((x) => x.id !== draft.id);
    }
    try { await deleteActivity(draft.id); }
    catch (e) { if (!q) return toast(isOfflineError(e) ? "Deleting needs a connection — try again when online" : e.message); }
    draft = null; toast("Deleted"); go("#/log");
  });
  s.querySelectorAll("[data-addroute]").forEach((b) => b.addEventListener("click", (e) => {
    e.preventDefault(); readForm();
    const gi = +b.dataset.addroute, secs = sectorsOf(draft);
    if (hasPitches(draft.kind)) {
      const groups = pitchGroups(draft);
      const g = groups[gi] || { route: "", sector: "", pitches: [] };
      if (!groups[gi]) groups.push(g);
      g.pitches.push({ id: uuid(), name: "", grade: "", style: "redpoint", ...(g.route ? { route: g.route } : {}), ...(secs.length > 1 ? { sector: g.sector || secs[0] } : {}), _g: gi });
      draft.routes = groups.flatMap((x) => x.pitches);
    } else {
      draft.routes.push({ id: uuid(), name: "", grade: "", style: "redpoint", ...(secs.length > 1 ? { sector: secs[gi] } : {}) });
    }
    renderEditor(isNew);
    const grp = sheet.querySelectorAll("#routes .rgroup")[gi]; const rows = grp?.querySelectorAll(".route .g"); rows?.[rows.length - 1]?.focus();
  }));
  s.querySelector("[data-addgroup]")?.addEventListener("click", (e) => {
    e.preventDefault(); readForm();
    const n = pitchGroups(draft).length, secs = sectorsOf(draft);
    draft.routes.push({ id: uuid(), name: "", grade: "", style: "redpoint", ...(secs.length > 1 ? { sector: secs[0] } : {}), _g: n + (draft.routes.length ? 0 : 1) });
    renderEditor(isNew);
  });
  s.querySelectorAll("[data-rmgroup]").forEach((b) => b.addEventListener("click", (e) => {
    e.preventDefault(); readForm();
    const gi = +b.dataset.rmgroup;
    draft.routes = pitchGroups(draft).filter((_, i) => i !== gi).flatMap((g, i) => g.pitches.map((p) => ({ ...p, _g: i })));
    renderEditor(isNew);
  }));
  s.querySelector("[data-addsec]")?.addEventListener("click", (e) => {
    e.preventDefault(); readForm(); draft._secSlots = secSlots(draft).length + 1; renderEditor(isNew);
    const ins = sheet.querySelectorAll("input.sec"); ins[ins.length - 1]?.focus();
  });
  s.querySelectorAll("[data-rmsec]").forEach((b) => b.addEventListener("click", (e) => {
    e.preventDefault(); readForm();
    const slots = secSlots(draft), gone = slots[+b.dataset.rmsec];
    slots.splice(+b.dataset.rmsec, 1);
    for (const r of draft.routes || []) if (normName(r.sector) === normName(gone)) delete r.sector;
    setSectors(draft, slots); draft._secSlots = slots.length;
    if (sectorsOf(draft).length < 2) for (const r of draft.routes || []) delete r.sector;
    renderEditor(isNew);
  }));
  s.querySelectorAll("input.sec").forEach((i) => i.addEventListener("change", () => {
    const n = [...s.querySelectorAll("input.sec")].filter((x) => x.value.trim()).length;
    if (n !== sectorsOf(draft).length && (n > 1 || sectorsOf(draft).length > 1)) { readForm(); renderEditor(isNew); }
  }));
  s.querySelector("[data-paste]")?.addEventListener("click", () => {
    readForm(); draft.routes.push(...parseRoutes($("#paste", s).value)); renderEditor(isNew);
  });
  s.querySelectorAll(".route .x").forEach((b) => (b.onclick = () => { b.closest(".route").remove(); }));
  bindRouteSuggest(s);
  s.querySelector("[data-rmgpx]")?.addEventListener("click", () => { readForm(); delete draft.gpxFile; renderEditor(isNew); });
  s.querySelector("#gpx-in")?.addEventListener("change", (e) => importGPX(e.target.files[0], isNew));
  s.querySelector("#ph-in").onchange = (e) => addPhotos([...e.target.files], isNew);
  bindPosition(isNew);
  s.querySelectorAll(".grid.edit .ph").forEach((t) => {
    t.querySelector(".star").onclick = () => { readForm(); draft.coverPhoto = t.dataset.p; renderEditor(isNew); };
    t.querySelector(".x").onclick = () => {
      readForm(); draft.photos = draft.photos.filter((p) => p !== t.dataset.p);
      pending = pending.filter((x) => x.path !== t.dataset.p);
      if (draft.coverPhoto === t.dataset.p) delete draft.coverPhoto;
      renderEditor(isNew);
    };
  });
}

// ------------------------------------------------------------------ crags tab: locations, sectors, route lists, notes and files
const cragHref = (loc, sec) => `#/c/${encodeURIComponent(loc)}&${encodeURIComponent(sec || "")}`;
// crag days and multipitch; mountaineering too when it names a sector (an alpine route on a crag, e.g. Vipava / Sv. Nikolaj)
const isCragOuting = (a) => (isCragDay(a.kind) || a.kind === "multipitch" || (a.kind === "mountaineering" && sectorsOf(a).length)) && a.place;
function cragIndex() {
  const idx = new Map();
  const locOf = (name, country) => {
    const k = normName(name);
    if (!idx.has(k)) idx.set(k, { name, country: country || "", outings: 0, sectors: new Map() });
    const l = idx.get(k); if (!l.country && country) l.country = country; return l;
  };
  const secOf = (l, name) => {
    const k = normName(name);
    if (!l.sectors.has(k)) l.sectors.set(k, { name, outings: [], routes: null, info: null });
    return l.sectors.get(k);
  };
  for (const a of data.activities) {
    if (!isCragOuting(a)) continue;
    const l = locOf(a.place, a.country); l.outings++;
    const ss = sectorsOf(a);
    (ss.length ? ss : [""]).forEach((x) => secOf(l, x).outings.push(a));
  }
  for (const [k, c] of Object.entries(crags.data?.crags || {})) {
    const l = locOf(k, c.country);
    const sk = (x) => (normName(x) === normName(k) ? "" : x);
    for (const [x, list] of Object.entries(c.sectors || {})) secOf(l, sk(x)).routes = list;
    for (const [x, info] of Object.entries(c.info || {})) secOf(l, sk(x)).info = info;
  }
  return idx;
}
function cragSaved(loc, sec) {
  const c = cragFor(loc); if (!c) return {};
  const want = normName(sec || c.name);
  const find = (o) => Object.keys(o || {}).find((x) => normName(x) === want);
  const k = find(c.sectors), ik = find(c.info);
  return { routes: k ? c.sectors[k] : null, date: k ? c.dates?.[k] : null, info: ik ? c.info[ik] : null };
}
const atSector = (a, loc, sec) => normName(a.place) === normName(loc) &&
  (sec ? sectorsOf(a).some((x) => normName(x) === normName(sec)) : true);

function renderCrags() {
  const ql = (ui.cq || "").trim().toLowerCase();
  const locs = [...cragIndex().values()]
    .filter((l) => !ql || l.name.toLowerCase().includes(ql) || l.country.toLowerCase().includes(ql) || [...l.sectors.values()].some((s) => s.name.toLowerCase().includes(ql)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const nRoutes = (l) => [...l.sectors.values()].reduce((t, s) => t + (s.routes?.length || 0), 0);
  const off = offlineCrags();
  const extra = (x, loc) => (x.info?.notes || x.info?.files?.length ? " · 📝" : "") + (off[offlineKey(loc, x.name)] ? " · 📥" : "");
  main.innerHTML = `
    <header class="bar"><h1>Crags</h1></header>
    <div class="filters"><input type="search" id="c-q" placeholder="Search crags and sectors" value="${esc(ui.cq || "")}"></div>
    ${locs.length ? "" : `<div class="empty">No crags yet — tap + to add one.</div>`}
    ${locs.map((l) => {
      const secs = [...l.sectors.values()].filter((x) => x.name).sort((a, b) => a.name.localeCompare(b.name));
      const whole = l.sectors.get("");
      return `<section><h2 class="yh"><a class="crag-link" href="${cragHref(l.name, "")}">${esc(l.name)} ›</a><small>${esc([l.country, l.outings ? `${l.outings} outing${l.outings > 1 ? "s" : ""}` : "", nRoutes(l) ? `${nRoutes(l)} routes` : ""].filter(Boolean).join(" · "))}</small></h2>
      ${secs.length ? `<ul class="list">${secs.map((sct) => `<li><a class="item" href="${cragHref(l.name, sct.name)}">
        <span class="txt"><b>${esc(sct.name)}</b><small>${esc([sct.outings.length ? `${sct.outings.length} outing${sct.outings.length > 1 ? "s" : ""}` : "", sct.routes ? `${sct.routes.length} routes` : "no route list"].filter(Boolean).join(" · "))}${extra(sct, l.name)}</small></span>
        <span class="cnt">›</span></a></li>`).join("")}</ul>` : `<ul class="list"><li><a class="item" href="${cragHref(l.name, "")}"><span class="txt"><b class="dim">Whole crag — no sectors yet</b><small>${esc([whole?.routes ? `${whole.routes.length} routes` : "no route list"].join(""))}${whole ? extra(whole, l.name) : ""}</small></span><span class="cnt">›</span></a></li></ul>`}</section>`;
    }).join("")}`;
  const q = $("#c-q");
  q.oninput = () => { ui.cq = q.value; const pos = q.selectionStart; renderCrags(); const n = $("#c-q"); n.focus(); n.setSelectionRange(pos, pos); markSelected(); };
}

let cragDraft = null;
const fileName = (p) => p.split("/").pop().replace(/-[a-z0-9]{6,9}(\.\w+)$/, "$1");
const isImagePath = (p) => /\.(jpe?g|png|gif|webp|heic)$/i.test(p);
/** A crag page opened before routes.json had loaded shows an empty draft: rebuild it (unless edited) so saving can't wipe files. */
function cragsArrived() {
  const d = cragDraft;
  if (!d?.empty || d.pending.length || d.pasted || d.routes.length || d.notes || d.files.length) return;
  if (!sheet.open || !location.hash.startsWith("#/c/")) return;
  const [loc, sec] = d.id.split("&").map((x) => decodeURIComponent(x || ""));
  const saved = cragSaved(loc, sec);
  if (!saved.routes?.length && !saved.info) return;
  cragDraft = null; route();
}
/** Every topo / file of a sector, or of the whole crag (all its sectors). */
function cragFiles(loc, sec) {
  const c = cragFor(loc); if (!c) return [];
  if (sec) return [...(cragSaved(loc, sec).info?.files || [])];
  return [...new Set(Object.values(c.info || {}).flatMap((i) => i.files || []))];
}
const fmtMB = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
function offNote(loc, sec) {
  const e = offlineCrags()[offlineKey(loc, sec)];
  return e ? `Saved ${fmtDate(e.saved)} · ${e.files.length} file${e.files.length === 1 ? "" : "s"}, ${fmtMB(e.bytes)} — topos, notes and route list work without signal`
    : `Topos${sec ? "" : " of all sectors"}, notes and route list, for use without signal`;
}

function openCrag(id) {
  if (id === "new") return openNewCrag();
  const [loc, sec] = (id || "").split("&").map((x) => decodeURIComponent(x || ""));
  if (!loc) return go("#/crags");
  const saved = cragSaved(loc, sec);
  if (!cragDraft || cragDraft.id !== id) cragDraft = { id, name: sec || loc, loc, routes: structuredClone(saved.routes || []), notes: saved.info?.notes || "", files: [...(saved.info?.files || [])], pending: [], pasted: false, empty: !saved.routes?.length && !saved.info };
  const D = cragDraft;
  const outs = data.activities.filter((a) => isCragOuting(a) && atSector(a, loc, sec)).sort((x, y) => (x.date < y.date ? 1 : -1));
  const done = new Map();
  for (const a of data.activities) if (normName(a.place) === normName(loc)) for (const r of a.routes || []) done.set(normName(r.route || r.name), (done.get(normName(r.route || r.name)) || 0) + 1);
  const country = outs.find((a) => a.country)?.country || data.activities.find((a) => normName(a.place) === normName(loc) && a.country)?.country || "";
  const secNames = sec ? [] : [...(cragIndex().get(normName(loc))?.sectors.values() || [])].filter((x) => x.name);
  const routes = D.routes;
  openSheet(`
    <div class="sheet-bar"><button class="link" data-back>‹ Crags</button><b>${esc(sec || loc)}</b><button class="link strong" data-csave>Save</button></div>
    <div class="pad crag-hd">
      <div class="kind dim">${sec ? `<a href="${cragHref(loc, "")}">${esc(loc)}</a> › sector` : "Crag"}</div>
      <h1>${esc(sec || loc)}</h1>
      <p class="sub">${esc([country, outs.length ? `${outs.length} outing${outs.length > 1 ? "s" : ""}` : "no outings yet", saved.date ? `route list from theCrag, ${fmtDate(saved.date)}` : ""].filter(Boolean).join(" · "))}</p>
      ${secNames.length ? `<div class="links">${secNames.map((x) => `<a href="${cragHref(loc, x.name)}">${esc(x.name)}</a>`).join("")}</div>` : ""}
      <label class="offline-row"><input type="checkbox" id="c-off" ${offlineCrags()[offlineKey(loc, sec)] ? "checked" : ""}>
        <span><b>📥 Keep on this device</b><small id="c-off-note">${offNote(loc, sec)}</small></span></label>
    </div>
    <form class="form" onsubmit="return false" style="padding-top:0">
      <!--col-->
      <fieldset><legend>Details</legend>
        <label>${sec ? "Sector name" : "Crag name"}<input name="cname" value="${esc(D.name)}"></label>
        ${sec ? `<label>Location<input name="cloc" value="${esc(D.loc)}" list="dl-loc" autocomplete="off"></label>
          <datalist id="dl-loc">${knownLocations().map((x) => `<option value="${esc(x)}">`).join("")}</datalist>` : ""}
        <p class="hint">Renaming also updates ${outs.length ? `the ${outs.length} outing${outs.length > 1 ? "s" : ""} linked to it` : "any outings linked to it"}.</p>
        <label>Notes<textarea name="cnotes" rows="5" placeholder="Approach, parking, best season, gear, topo notes…">${esc(D.notes)}</textarea></label>
      </fieldset>
      <fieldset><legend>Photos and files</legend>
        ${D.files.length ? `<div class="grid edit docs">${D.files.map((p) => {
          const pend = D.pending.find((x) => x.path === p);
          return `<div class="ph whole${isImagePath(p) ? "" : " file"}" data-f="${esc(p)}">${isImagePath(p)
            ? `<img ${pend ? `src="${pend.preview}"` : `data-thumb="${esc(p)}" data-size="large"`} alt="">`
            : `<span class="fname">📄<small>${esc(fileName(p))}</small></span>`}${pend ? "" : `<button class="dlf" aria-label="Download">⤓</button>`}<button class="x" aria-label="Remove">✕</button></div>`;
        }).join("")}</div>` : `<p class="hint">Guidebook scans, topos, screenshots or PDFs.</p>`}
        <label class="btn small">+ Add photos or files<input type="file" id="cf-in" accept="image/*,application/pdf" multiple hidden></label>
      </fieldset>
      <!--col-->
      <fieldset><legend>Routes (${routes.length})</legend>
        ${routes.length ? `<p class="hint">✓ marks routes you have logged here.</p>` : ""}
        <div class="crag-routes">${routes.map((r, i) => `<div class="route" data-i="${i}">
          <span class="done ${done.get(normName(r.name)) ? "" : "no"}" title="Logged ${done.get(normName(r.name)) || 0}×">✓${done.get(normName(r.name)) > 1 ? done.get(normName(r.name)) : ""}</span>
          <input class="g" value="${esc(r.grade)}" placeholder="6a"><input class="n" value="${esc(r.name)}" placeholder="Route name">
          <button class="x" aria-label="Remove">✕</button></div>`).join("")}</div>
        <button class="btn small" data-cadd>+ Add route</button>
        <details ${routes.length ? "" : "open"}><summary>Paste the route list from theCrag</summary>
          <p class="hint">Open the ${sec ? "sector" : "crag"} on theCrag (<a target="_blank" rel="noopener" href="${cragSearchURL({ place: loc, sector: sec })}">search it</a>), select the routes from the first to the last, copy, and paste them here. This replaces the list above.</p>
          <textarea id="crag-paste" rows="5" placeholder="6c★★ Malaka Sport 18m"></textarea>
          <button class="btn small" data-cpaste>Use this list</button></details>
      </fieldset>
      <!--col-->
      ${outs.length ? `<fieldset><legend>Your outings here</legend><ul class="outs">${outs.map((a) => `<li><a href="#/a/${a.id}"><span>${esc(titleOf(a))}</span><small>${fmtDate(a.date)}</small></a></li>`).join("")}</ul></fieldset>` : ""}
      ${saved.routes || saved.info ? `<button class="btn danger" data-cdel>Delete route list, notes and files</button>` : ""}
    </form>`);
  hydrate(sheet);
  const s = sheet, f = s.querySelector("form");
  $("#c-off", s).onchange = async (e) => {
    const box = e.target, note = $("#c-off-note", s);
    box.disabled = true;
    try {
      if (box.checked) {
        const files = cragFiles(loc, sec);
        await keepCragOffline(loc, sec, files, (i, n) => { note.textContent = `Downloading ${i} of ${n}…`; });
        toast(files.length ? "Saved on this device" : "Notes and routes saved — add topos and they'll be kept too");
      } else { await dropCragOffline(loc, sec); toast("Removed from this device"); }
    } catch (err) {
      box.checked = !box.checked;
      toast(isOfflineError(err) ? "Needs a connection to download" : err.message);
    }
    note.textContent = offNote(loc, sec); box.disabled = false;
  };
  const readAll = () => {
    D.routes = [...s.querySelectorAll(".crag-routes .route")].map((row) => ({ ...routes[+row.dataset.i], grade: $(".g", row).value.trim(), name: $(".n", row).value.trim() }));
    D.name = f.elements.cname.value.trim(); if (f.elements.cloc) D.loc = f.elements.cloc.value.trim();
    D.notes = f.elements.cnotes.value;
  };
  s.querySelector("[data-back]").onclick = () => { cragDraft = null; go("#/crags"); };
  s.querySelectorAll(".crag-routes .x").forEach((b) => (b.onclick = () => { readAll(); D.routes.splice(+b.closest(".route").dataset.i, 1); openCrag(id); }));
  s.querySelector("[data-cadd]").onclick = () => { readAll(); D.routes.push({ name: "", grade: "" }); openCrag(id); const ins = sheet.querySelectorAll(".crag-routes .g"); ins[ins.length - 1]?.focus(); };
  s.querySelector("[data-cpaste]").onclick = () => {
    readAll();
    const list = parseCragList($("#crag-paste", s).value);
    if (!list.length) return toast("No routes found in that text — copy the list from the theCrag sector page");
    D.routes = list; D.pasted = true; openCrag(id); toast(`${list.length} routes read — tap Save to keep them`);
  };
  s.querySelectorAll(".grid .ph").forEach((t) => {
    const p = t.dataset.f;
    t.querySelector(".x").onclick = (e) => { e.stopPropagation(); readAll(); D.files = D.files.filter((x) => x !== p); D.pending = D.pending.filter((x) => x.path !== p); openCrag(id); };
    t.querySelector(".dlf")?.addEventListener("click", (e) => { e.stopPropagation(); downloadFile(p, e.currentTarget); });
    t.onclick = () => {
      if (D.pending.some((x) => x.path === p)) return;
      if (isImagePath(p)) return openPhoto(p);
      openFile(p, window.open("", "_blank"));
    };
  });
  $("#cf-in", s).onchange = async (e) => {
    readAll();
    const dir = `crags/${(loc + (sec ? " - " + sec : "")).replace(/[^\w\- ]+/g, "_")}`;
    const sizes = [];
    for (const file of e.target.files) {
      const img = file.type.startsWith("image/");
      // guide scans and topos: keep the original file (sharper lines) unless it is huge or a format browsers can't show
      const keep = img && file.size < 8e6 && /^image\/(jpeg|png|webp|gif)$/.test(file.type);
      const blob = img && !keep ? await shrink(file, 4096) : file;
      const base = (file.name || "file").replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "_") || "file";
      const ext = keep ? ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[file.type]) : img ? "jpg" : (file.name.split(".").pop() || "pdf").toLowerCase();
      const path = `${dir}/${base}-${Date.now().toString(36)}.${ext}`;
      D.pending.push({ path, blob, type: keep ? file.type : img ? "image/jpeg" : file.type || "application/pdf", preview: img ? URL.createObjectURL(blob) : null });
      D.files.push(path);
      if (img) try { const b = await createImageBitmap(blob); sizes.push(`${b.width} × ${b.height}`); } catch {}
    }
    openCrag(id);
    if (sizes.length) toast(`Image${sizes.length > 1 ? "s" : ""} received at ${sizes.join(", ")} px — tap Save to keep`);
  };
  s.querySelector("[data-csave]").onclick = async (e) => {
    readAll();
    const newLoc = sec ? D.loc : D.name, newSec = sec ? D.name : "";
    if (!newLoc || (sec && !newSec)) return toast("The name can't be empty");
    const renamed = normName(newLoc) !== normName(loc) || normName(newSec) !== normName(sec);
    const caseOnly = renamed ? false : newLoc !== loc || newSec !== sec;
    const affected = data.activities.filter((a) => atSector(a, loc, sec)).length;
    if ((renamed || caseOnly) && affected && !confirm(`Rename ${sec ? `sector “${sec}” (${loc})` : `crag “${loc}”`} to ${sec ? `“${newSec}” (${newLoc})` : `“${newLoc}”`}?\n\nThis updates ${affected} outing${affected > 1 ? "s" : ""}.`)) return;
    const btn = e.target; btn.disabled = true; btn.textContent = "Saving…";
    try {
      for (const [i, p] of D.pending.entries()) {
        toast(`Uploading ${i + 1} of ${D.pending.length}…`, 60000);
        const stored = await backend.upload(p.path, p.blob, p.type);
        if (stored !== p.path) D.files = D.files.map((x) => (x === p.path ? stored : x));
      }
      if ((renamed || caseOnly) && affected) await renameInOutings(loc, sec, newLoc, newSec);
      const list = D.routes.filter((r) => r.name);
      await mutateCrags((doc) => {
        // take the old entry out (it may be renamed or moved), then write it back under the new names
        const old = cragEntry(doc, loc, false);
        let moved = null;
        if (old) {
          if (!sec && (renamed || caseOnly)) {
            moved = doc.crags[old.key]; delete doc.crags[old.key];
            const tgt = cragEntry(doc, newLoc);
            for (const f of ["sectors", "dates", "info"]) for (const [k, v] of Object.entries(moved[f] || {})) tgt.c[f][normName(k) === normName(old.key) ? tgt.key : k] = v;
          } else {
            const ok = sectorKey(old.c, old.key, sec);
            for (const f of ["sectors", "dates", "info"]) delete old.c[f]?.[ok];
          }
        }
        const { key, c } = cragEntry(doc, newLoc);
        const sk = sectorKey(c, key, newSec);
        if (list.length) { c.sectors[sk] = list; const d = D.pasted ? new Date().toISOString() : saved.date; if (d) c.dates[sk] = d; else delete c.dates[sk]; }
        else { delete c.sectors[sk]; delete c.dates[sk]; }
        const info = { ...(D.notes.trim() ? { notes: D.notes.trim() } : {}), ...(D.files.length ? { files: D.files } : {}) };
        c.info[sk] = info;   // kept even when empty, so a crag added by hand stays listed
      });
      cragDraft = null; toast("Saved");
      if (offlineCrags()[offlineKey(loc, sec)]) {   // kept offline: follow renames and new files
        if (offlineKey(loc, sec) !== offlineKey(newLoc, newSec)) await dropCragOffline(loc, sec);
        keepCragOffline(newLoc, newSec, cragFiles(newLoc, newSec)).catch(() => {});
      }
      const nh = cragHref(newLoc, newSec);
      renderTab("crags");
      if (location.hash !== nh) location.replace(nh); else openCrag(nh.slice(4));
    } catch (err) { toast(isOfflineError(err) ? "Editing crags needs a connection — your changes are still here, save again when online" : err.message); }
    btn.disabled = false; btn.textContent = "Save";
  };
  s.querySelector("[data-cdel]")?.addEventListener("click", async () => {
    if (!confirm(`Delete the route list, notes and file list of ${sec || loc}? Your outings are not touched.`)) return;
    try {
      await mutateCrags((doc) => { const e = cragEntry(doc, loc, false); if (!e) return; const k = sectorKey(e.c, e.key, sec); for (const f of ["sectors", "dates", "info"]) delete e.c[f]?.[k]; });
      cragDraft = null; toast("Deleted"); renderTab("crags"); go("#/crags");
    } catch (err) { toast(err.message); }
  });
}

/** Rename a crag (sec empty) or a sector in every outing that uses it. */
async function renameInOutings(loc, sec, newLoc, newSec) {
  await updateActivities((a) => {
    if (!atSector(a, loc, sec)) return;
    a.place = newLoc;
    if (!sec) return;
    setSectors(a, sectorsOf(a).map((x) => (normName(x) === normName(sec) ? newSec : x)));
    for (const r of a.routes || []) if (r.sector && normName(r.sector) === normName(sec)) r.sector = newSec;
  });
}

function openNewCrag() {
  openSheet(`
    <div class="sheet-bar"><button class="link" data-back>Cancel</button><b>New crag or sector</b><button class="link strong" data-next>Next</button></div>
    <form class="form" onsubmit="return false">
      <label>Location<input name="place" placeholder="e.g. Napoleonica" list="dl-loc" autocomplete="off"></label>
      <label>Sector<input name="sector" placeholder="leave empty for the whole crag" list="dl-sec" autocomplete="off"></label>
      <datalist id="dl-loc">${[...cragIndex().values()].map((l) => `<option value="${esc(l.name)}">`).join("")}</datalist>
      <datalist id="dl-sec"></datalist>
      <p class="hint">Next you can add notes, guide scans and the route list.</p>
    </form>`);
  const f = sheet.querySelector("form");
  f.elements.place.onchange = () => { $("#dl-sec", sheet).innerHTML = knownSectors(f.elements.place.value).map((x) => `<option value="${esc(x)}">`).join(""); };
  sheet.querySelector("[data-back]").onclick = () => go("#/crags");
  sheet.querySelector("[data-next]").onclick = () => {
    const loc = f.elements.place.value.trim(); if (!loc) return toast("Fill in the location");
    cragDraft = null; location.replace(cragHref(loc, f.elements.sector.value.trim()));
  };
  setTimeout(() => f.elements.place.focus(), 50);
}

// ---- route lists collected from theCrag (routes.json): suggestions while typing a route name
function cragFor(place) {
  const c = crags.data?.crags; if (!c || !place) return null;
  const n = normName(place);
  for (const [k, v] of Object.entries(c)) if (normName(k) === n || (v.aliases || []).some((x) => normName(x) === n)) return { name: k, ...v };
  return null;
}
function sectorRoutes(crag, sector) {
  if (!crag || !sector) return null;
  const n = normName(sector), alias = crag.sectorAliases?.[sector];
  const keys = Object.keys(crag.sectors || {});
  const k = (alias && keys.find((x) => x === alias)) || keys.find((x) => normName(x) === n) || keys.find((x) => normName(x).includes(n) || n.includes(normName(x)));
  return k ? { key: k, routes: crag.sectors[k] } : null;
}
function routeList(place, sector) {
  const crag = cragFor(place); if (!crag) return [];
  const sec = sectorRoutes(crag, sector), out = [];
  if (sec) out.push(...sec.routes.map((r) => ({ ...r, sector: sec.key })));
  for (const [k, list] of Object.entries(crag.sectors || {})) if (!sec || k !== sec.key) out.push(...list.map((r) => ({ ...r, sector: k })));
  return out;
}
function routeOptions(place, sector) {
  const seen = new Set();
  return routeList(place, sector).filter((r) => !seen.has(r.name) && seen.add(r.name)).slice(0, 1500)
    .map((r) => `<option value="${esc(r.name)}" label="${esc([r.grade, r.sector].filter(Boolean).join(" · "))}"></option>`).join("");
}
const cragSearchURL = (a) => `https://www.thecrag.com/en/climbing/world/search?S=${encodeURIComponent([a.sector, a.place].filter(Boolean).join(" ") || "")}`;
function routesNote(place, sector) {
  const crag = cragFor(place); if (!crag) return place ? `No route list for ${esc(place)} yet.` : "";
  const sec = sectorRoutes(crag, sector);
  if (sec) { const d = crag.dates?.[sec.key]; return `${sec.routes.length} routes known at ${esc(sec.key)}${d ? ` (from theCrag, ${fmtDate(d)})` : ""} — start typing a name.`; }
  return `${sector ? `No list for ${esc(sector)} yet; ` : ""}${routeList(place, "").length} routes known elsewhere at ${esc(crag.name)} — start typing a name.`;
}
const plain = (t) => normName(t).normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
/** Was this route led clean at this place in an outing before `date` (other than outing `id`)? */
function sentBefore(place, name, id, date) {
  if (!place || !name) return false;
  const p = plain(place), n = plain(name), d = (date || "9999").slice(0, 10);
  return data.activities.some((a) => a.id !== id && a.date.slice(0, 10) < d && plain(a.place) === p &&
    (a.routes || []).some((r) => plain(r.name) === n && SENT.includes(r.style)));
}

function bindRouteSuggest(s) {
  const f = s.querySelector("form"); if (!f || !s.querySelector("#routes")) return;
  const secVals = () => [...f.querySelectorAll("input.sec")].map((i) => i.value.trim()).filter(Boolean);
  const update = () => {
    const secs = secVals();
    (secs.length ? secs : [""]).forEach((x, i) => { const dl = $(`#dl-r-${i}`, s); if (dl) dl.innerHTML = routeOptions(f.elements.place.value, x); });
    const note = $("#routes-note", s); if (note) note.innerHTML = routesNote(f.elements.place.value, secs[0]);
    const ln = $("#crag-link", s); if (ln) ln.href = cragSearchURL({ place: f.elements.place.value, sector: secs[0] });
  };
  $("[data-cragsave]", s)?.addEventListener("click", async (e) => {
    e.preventDefault();
    const place = f.elements.place.value.trim(), sector = $("#crag-target", s)?.value || secVals()[0] || "";
    if (!place) return toast("Fill in the location first");
    const list = parseCragList($("#crag-paste", s).value);
    if (!list.length) return toast("No routes found in that text — copy the list from the theCrag sector page");
    const b = e.target; b.disabled = true;
    try {
      const sk = await saveSectorRoutes(place, sector, list);
      $("#crag-paste", s).value = ""; $("#crag-list", s).open = false; update();
      toast(`Saved ${list.length} routes for ${sk}`);
    } catch (err) { toast(err.message); }
    b.disabled = false;
  });
  f.elements.place.addEventListener("change", update);
  f.querySelectorAll("input.sec").forEach((i) => i.addEventListener("change", update));
  const groupSector = (g) => { const secs = secVals(); return $(".sc", g)?.value || secs[+g.dataset.g] || secs[0] || ""; };
  const findHit = (g, name) => {
    const list = routeList(f.elements.place.value, groupSector(g));
    return list.find((r) => r.name === name) || list.find((r) => normName(r.name) === normName(name));
  };
  s.querySelectorAll("#routes .route:not(.pitch) .n").forEach((inp) => inp.addEventListener("change", () => {
    const hit = findHit(inp.closest(".rgroup"), inp.value); if (!hit) return;
    inp.value = hit.name;
    const g = inp.closest(".route").querySelector(".g"); if (!g.value) g.value = hit.grade || "";
  }));
  // sport: a route already sent in an earlier outing here defaults to Led-Repeat
  s.querySelectorAll("#routes .route:not(.pitch) .n").forEach((inp) => inp.addEventListener("change", () => {
    const sel = inp.closest(".route").querySelector(".s");
    if (!sel || sel.value !== "redpoint" || !sel.querySelector('option[value="repeat"]')) return;
    if (sentBefore(f.elements.place.value, inp.value, draft?.id, f.elements.date?.value || draft?.date)) sel.value = "repeat";
  }));
  // multipitch: picking a known route names the group and sets out its pitches
  s.querySelectorAll("#routes .rn").forEach((inp) => inp.addEventListener("change", () => {
    const grp = inp.closest(".rgroup"), hit = findHit(grp, inp.value); if (!hit) return;
    inp.value = hit.name;
    const rows = grp.querySelectorAll(".route");
    const empty = [...rows].every((r) => !$(".g", r).value && !$(".n", r).value);
    if (hit.pitches > 1 && empty && rows.length < hit.pitches) {
      readForm();
      const gi = +grp.dataset.g, groups = pitchGroups(draft);
      const g = groups[gi] || (groups[gi] = { pitches: [] });
      while (g.pitches.length < hit.pitches) g.pitches.push({ id: uuid(), name: "", grade: "", style: "redpoint", route: hit.name, ...(g.pitches[0]?.sector ? { sector: g.pitches[0].sector } : {}), _g: gi });
      draft.routes = groups.flatMap((x) => x.pitches);
      if (!draft.grade && hit.grade) draft.grade = hit.grade;
      renderEditor(editorIsNew);
      toast(`${hit.name}: ${hit.pitches} pitches${hit.grade ? `, ${hit.grade}` : ""}`);
    }
  }));
}

// ---- known crags and the position picker
function knownLocations() {
  return [...new Set(data.activities.filter((x) => isClimbing(x.kind) && x.place).map((x) => x.place))].sort();
}
function knownSectors(loc) {
  const l = (loc || "").toLowerCase();
  return [...new Set(data.activities.filter((x) => (x.place || "").toLowerCase() === l).flatMap(sectorsOf))].sort();
}
function knownPosition(loc, sec, id) {
  const l = (loc || "").trim().toLowerCase(), s = (sec || "").trim().toLowerCase();
  if (!l) return null;
  return data.activities.find((x) => x.id !== id && x.latitude != null && (x.place || "").toLowerCase() === l && (s ? sectorsOf(x).some((y) => y.toLowerCase() === s) : !sectorsOf(x).length)) || null;
}

let autoPositioned = false;
function bindPosition(isNew, obj = draft, autoFill = true) {
  const el = $("#pos-map", sheet);
  const m = makeMap(el);
  let marker = null;
  const note = $("#pos-note", sheet);
  const setPos = (lat, lon, msg, zoom) => {
    obj.latitude = +lat.toFixed(6); obj.longitude = +lon.toFixed(6);
    if (marker) marker.setLatLng([lat, lon]);
    else marker = L.marker([lat, lon], { draggable: true }).addTo(m).on("dragend", (e) => { const p = e.target.getLatLng(); setPos(p.lat, p.lng); autoPositioned = false; });
    if (zoom) m.setView([lat, lon], zoom, { animate: false });
    note.textContent = msg || `${obj.latitude.toFixed(5)}, ${obj.longitude.toFixed(5)} — tap the map or drag the pin to move it`;
  };
  if (obj.latitude != null) { setPos(obj.latitude, obj.longitude); m.setView([obj.latitude, obj.longitude], 14, { animate: false }); }
  else m.setView([45.65, 13.78], 9, { animate: false });
  m.on("click", (e) => { setPos(e.latlng.lat, e.latlng.lng); autoPositioned = false; });

  const q = $("#pos-q", sheet), res = $("#pos-res", sheet);
  const search = async () => {
    const term = q.value.trim() || [obj.sector, obj.place || obj.area, obj.country].filter(Boolean).join(", ");
    if (!term) return;
    q.value = term; res.innerHTML = `<p class="hint">Searching…</p>`;
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(term)}`);
      const items = await r.json();
      res.innerHTML = items.length ? items.map((it, i) => `<button class="pos-item" data-i="${i}"><b>${esc(it.name || it.display_name.split(",")[0])}</b><small>${esc(it.display_name)}</small></button>`).join("") : `<p class="hint">Nothing found — try a nearby village, or tap the map.</p>`;
      res.querySelectorAll(".pos-item").forEach((b) => (b.onclick = (ev) => {
        ev.preventDefault(); const it = items[+b.dataset.i];
        setPos(+it.lat, +it.lon, null, 15); res.innerHTML = ""; autoPositioned = false;
      }));
    } catch { res.innerHTML = `<p class="hint">Search isn't available right now — tap the map instead.</p>`; }
  };
  sheet.querySelector("[data-possearch]").onclick = (e) => { e.preventDefault(); search(); };
  q.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); search(); } };

  // known location + sector → reuse the position from earlier outings
  const f = sheet.querySelector("form");
  if (!autoFill) { setTimeout(() => { if (document.contains(el)) m.invalidateSize(); }, 50); return; }
  const auto = () => {
    if (!isClimbing(f.elements.kind.value) || obj.gpxFile || (obj.latitude != null && !autoPositioned)) return;
    const hit = knownPosition(f.elements.place.value, f.elements.sector?.value, obj.id);
    if (!hit) return;
    autoPositioned = true;
    setPos(hit.latitude, hit.longitude, `Position filled in from your earlier outings at ${placeLine(hit)}`, 14);
    if (!f.elements.country.value && hit.country) f.elements.country.value = hit.country;
  };
  f.elements.place.addEventListener("change", () => {
    auto();
    const dl = $("#dl-sec", sheet); if (dl) dl.innerHTML = knownSectors(f.elements.place.value).map((x) => `<option value="${esc(x)}">`).join("");
  });
  f.elements.sector?.addEventListener("change", auto);
  if (isNew) locateHere(obj, f, setPos);
  setTimeout(() => { if (document.contains(el)) m.invalidateSize(); }, 50);
}

// new climbs (no GPX expected): start from where the phone is now
const geoTried = new Set();
function distKm(a, b, c, d) {
  const r = Math.PI / 180, x = (d - b) * r * Math.cos(((a + c) / 2) * r), y = (c - a) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}
function locateHere(obj, f, setPos) {
  if (!isClimbing(f.elements.kind.value) || obj.gpxFile || obj.latitude != null || geoTried.has(obj.id) || !navigator.geolocation) return;
  geoTried.add(obj.id);
  const note = $("#pos-note", sheet);
  note.textContent = "Finding your current location…";
  navigator.geolocation.getCurrentPosition(async ({ coords }) => {
    if (!document.contains(f) || obj.latitude != null) return;
    const lat = coords.latitude, lon = coords.longitude;
    // nearest crag you have logged before, within 1.5 km
    let best = null, bd = 1.5;
    for (const x of data.activities) {
      if (!isClimbing(x.kind) || x.latitude == null || !x.place) continue;
      const dk = distKm(lat, lon, x.latitude, x.longitude);
      if (dk < bd) { bd = dk; best = x; }
    }
    if (best) {
      if (!f.elements.place.value) f.elements.place.value = best.place;
      if (f.elements.sector && !f.elements.sector.value && sectorsOf(best)[0]) f.elements.sector.value = sectorsOf(best)[0];
      if (!f.elements.country.value && best.country) f.elements.country.value = best.country;
      const dl = $("#dl-sec", sheet); if (dl) dl.innerHTML = knownSectors(f.elements.place.value).map((x) => `<option value="${esc(x)}">`).join("");
      f.elements.place.dispatchEvent(new Event("change"));
      setPos(lat, lon, `Your current location — near ${placeLine(best)}. Edit if needed.`, 15);
      return;
    }
    setPos(lat, lon, "Your current location. Tap the map or drag the pin to change it.", 15);
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&lat=${lat}&lon=${lon}`);
      const ad = (await r.json()).address || {};
      if (!document.contains(f)) return;
      const name = ad.village || ad.town || ad.hamlet || ad.suburb || ad.city || ad.municipality || "";
      if (name && !f.elements.place.value) f.elements.place.value = name;
      if (ad.country && !f.elements.country.value) f.elements.country.value = ad.country;
    } catch {}
  }, () => { if (document.contains(note) && obj.latitude == null) note.textContent = "Location not available — search, or tap the map to set the position"; },
  { enableHighAccuracy: true, timeout: 15000, maximumAge: 120000 });
}

async function importGPX(file, isNew) {
  if (!file) return;
  readForm();
  const text = await file.text();
  const t = parseGPX(text), st = gpxStats(t, draft.kind === "bike" ? 70 : 25);
  if (st && draft.kind === "kayak") st.elevationGainM = null;
  if (!st) { $("#gpx-note", sheet).textContent = "Couldn't find a track in that file."; return; }
  const day = new Date(draft.date).toISOString().slice(0, 10);
  const name = file.name.toLowerCase().endsWith(".gpx") ? file.name : file.name + ".gpx";
  const path = `gpx/${day} ${name}`;
  pending = pending.filter((x) => x.path !== draft.gpxFile);
  pending.push({ path, blob: new Blob([text], { type: "application/gpx+xml" }), type: "application/gpx+xml" });
  tracks.set(path, Promise.resolve(t));
  draft.gpxFile = path;
  for (const k of ["distanceKm", "elevationGainM", "durationMinutes", "maxAltitudeM"]) if (st[k] != null) draft[k] = st[k];
  draft.latitude = st.start.lat; draft.longitude = st.start.lon;
  if (isNew && st.startTime) draft.date = st.startTime.toISOString().replace(/\.\d+Z$/, "Z");
  if (!draft.title && t.name) draft.title = t.name;
  if (!draft.country || !draft.place) {
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=12&lat=${st.start.lat}&lon=${st.start.lon}`);
      const j = await r.json(), ad = j.address || {};
      draft.country ||= ad.country || "";
      draft.place ||= ad.village || ad.town || ad.city || ad.hamlet || ad.county || ad.state || "";
    } catch {}
  }
  renderEditor(isNew);
  $("#gpx-note", sheet).textContent = `${t.points.length} points read — distance, height gain and time filled in from the track.`;
}

async function shrink(file, max = 2560) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.85));
  } catch { return file; }
}

async function addPhotos(files, isNew) {
  readForm();
  toast(`Preparing ${files.length} photo${files.length === 1 ? "" : "s"}…`);
  for (const f of files) {
    const blob = await shrink(f);
    const base = (f.name || "photo").replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "_") || "photo";
    const path = `photos/${draft.id.slice(0, 8)}/${base}-${Date.now().toString(36)}.jpg`;
    pending.push({ path, blob, type: "image/jpeg", preview: URL.createObjectURL(blob) });
    draft.photos = [...(draft.photos || []), path];
  }
  renderEditor(isNew);
}

async function saveDraft(isNew) {
  readForm();
  delete draft._secSlots;
  for (const r of draft.routes || []) delete r._g;
  const btn = sheet.querySelector("[data-save]");
  btn.disabled = true; btn.textContent = "Saving…";
  if (draft._autoTitle && !draft.title) draft.title = autoTitle(sheet.querySelector("form"));
  delete draft._autoTitle;
  const clean0 = () => { const c = { ...draft }; delete c._saved; delete c.review; return c; };
  const saveOffline = async () => {
    await queueActivity(clean0(), pending);
    pending = []; sessionStorage.removeItem("fromIdea");
    toast("Saved on this device — it uploads when you're back online", 4000);
    const id = draft.id; draft = null;
    location.replace(`#/a/${id}`);
  };
  if (!navigator.onLine || isQueued(draft.id)) {
    try { return await saveOffline(); }
    catch (e) { toast(e.message || "Couldn't save"); btn.disabled = false; btn.textContent = "Save"; return; }
  }
  try {
    for (const [i, p] of pending.entries()) {
      toast(`Uploading ${i + 1} of ${pending.length}…`, 60000);
      const stored = await backend.upload(p.path, p.blob, p.type);
      if (stored !== p.path) {
        draft.photos = draft.photos.map((x) => (x === p.path ? stored : x));
        if (draft.gpxFile === p.path) draft.gpxFile = stored;
        if (draft.coverPhoto === p.path) draft.coverPhoto = stored;
      }
    }
    pending = [];
    const clean = { ...draft }; delete clean._saved; delete clean.review;   // saving an edit counts as reviewed
    await saveActivity(clean);
    const fromIdea = sessionStorage.getItem("fromIdea");
    if (fromIdea) { await deleteIdea(fromIdea); sessionStorage.removeItem("fromIdea"); }
    toast("Saved");
    const id = draft.id; draft = null;
    location.replace(`#/a/${id}`);
  } catch (e) {
    if (isOfflineError(e)) { try { return await saveOffline(); } catch (e2) { e = e2; } }
    toast(e.message || "Couldn't save");
    btn.disabled = false; btn.textContent = "Save";
  }
}

// ------------------------------------------------------------------ MAP
function renderMap() {
  const list = filtered({ q: "" }).filter((a) => a.latitude != null);
  main.innerHTML = `<div class="mapwrap"><div id="bigmap"></div>
    <div class="map-filters">${yearSelect(ui.year)}${kindSelect(ui.kind)}<button class="btn small" id="tracks">Show tracks</button></div></div>`;
  const m = makeMap($("#bigmap"));
  const pts = [];
  for (const a of list) {
    const k = kindOf(a.kind);
    const mk = L.marker([a.latitude, a.longitude], { icon: kindIcon(a.kind) }).addTo(m);
    mk.bindPopup(`<b>${esc(titleOf(a))}</b><br><small>${esc(fmtDate(a.date))} · ${esc(summary(a))}</small><br><a href="#/a/${a.id}">Open ›</a>`);
    pts.push([a.latitude, a.longitude]);
  }
  if (pts.length) m.fitBounds(pts, { padding: [30, 30], maxZoom: 12 }); else m.setView([46, 11], 5);
  $("#f-year").onchange = (e) => { ui.year = e.target.value; renderTab("map"); };
  $("#f-kind").onchange = (e) => { ui.kind = e.target.value; renderTab("map"); };
  $("#tracks").onclick = async () => {
    const withTracks = list.filter((a) => a.gpxFile).slice(0, 60);
    if (!withTracks.length) return toast("No GPX tracks for this selection");
    toast(`Loading ${withTracks.length} track${withTracks.length === 1 ? "" : "s"}${withTracks.length === 60 ? " (first 60 — pick a year for fewer)" : ""}…`);
    await Promise.all(withTracks.map(async (a) => {
      const t = await loadTrack(a.gpxFile);
      if (t?.points.length) L.polyline(latlngs(t), { color: kindOf(a.kind).color, weight: 3, opacity: 0.85 })
        .bindPopup(`<b>${esc(titleOf(a))}</b><br><a href="#/a/${a.id}">Open ›</a>`).addTo(m);
    }));
  };
}

// ------------------------------------------------------------------ STATS
function renderStats() {
  const list = filtered({ year: ui.statsYear, kind: "", q: "" });
  const sum = (k) => list.reduce((s, a) => s + (a[k] || 0), 0);
  const days = new Set(list.map((a) => a.date.slice(0, 10))).size;
  const countries = [...new Set(list.map((a) => a.country).filter(Boolean))].sort();
  const routes = list.reduce((s, a) => s + (a.routes?.length || 0), 0);
  main.innerHTML = `
    <header class="bar"><h1>${ui.statsYear ? "Your " + ui.statsYear : "All time"}</h1>${yearSelect(ui.statsYear, "s-year")}</header>
    <div class="tiles">
      ${tile("Outings", list.length, "#34a853")}${tile("Days out", days, "#f08c00")}
      ${tile("Distance", fmtKm(sum("distanceKm")), "#3b82f6")}${tile("Height gain", fmtM(sum("elevationGainM")), "#5b5bd6")}
      ${tile("Time out", Math.round(sum("durationMinutes") / 60) + " h", "#0d9488")}${tile("Routes climbed", routes, "#e5484d")}
      ${tile("Countries", countries.length, "#9d4edd")}
    </div>
    <h2 class="sec">Records</h2><div class="records">${records(list).map((r) =>
      `<a class="rec" href="#/a/${r.a.id}"><small>${r.t}</small><b>${esc(r.v)}</b><span>${esc(titleOf(r.a))} · ${esc(fmtDate(r.a.date))}</span></a>`).join("") || `<p class="dim">Log some outings to see records.</p>`}</div>
    <h2 class="sec">Charts</h2>
    <div class="chart"><h3>Outings per ${ui.statsYear ? "month" : "year"}</h3><canvas id="c-count"></canvas></div>
    <div class="chart"><h3>Distance per ${ui.statsYear ? "month" : "year"} (km)</h3><canvas id="c-dist"></canvas></div>
    <div class="chart"><h3>Height gain per ${ui.statsYear ? "month" : "year"} (m)</h3><canvas id="c-gain"></canvas></div>
    ${["rock", "ferrata", "alpine"].map((s) => `<div class="chart" id="w-${s}"><h3>${{ rock: "Rock grade progression", ferrata: "Via ferrata grades", alpine: "Alpine grades" }[s]}</h3><canvas id="c-${s}"></canvas></div>`).join("")}
    <div class="chart"><h3>Distance of each outing (km)</h3><canvas id="c-each"></canvas></div>
    ${countries.length ? `<h2 class="sec">Countries</h2><div class="chips">${countries.map((c) => `<span>${esc(c)} · ${list.filter((a) => a.country === c).length}</span>`).join("")}</div>` : ""}`;
  $("#s-year").onchange = (e) => { ui.statsYear = e.target.value; renderTab("stats"); };
  if (list.length) drawCharts(list);
}
const tile = (t, v, c) => `<div class="tile" style="--c:${c}"><b>${esc(v)}</b><small>${t}</small></div>`;

function records(list) {
  const out = [];
  const best = (t, items, fmt) => { const m = items.reduce((a, b) => (!a || b[1] > a[1] ? b : a), null); if (m) out.push({ t, v: fmt(m), a: m[0] }); };
  const crag = ["sportClimb", "climbingGym", "bouldering"];
  const hardest = (t, styles) => best(t, list.filter((a) => crag.includes(a.kind)).flatMap((a) => (a.routes || [])
    .filter((r) => styles.includes(r.style)).map((r) => [a, gradeScore(r.grade, a.kind), r.grade]).filter((x) => x[1]?.scale === "rock")
    .map((x) => [x[0], x[1].value, x[2]])), (m) => m[2]);
  const hardestGrade = (t, kinds) => best(t, list.filter((a) => kinds.includes(a.kind)).map((a) => [a, gradeScore(a.grade, a.kind)?.value ?? null]).filter((x) => x[1] != null), (m) => m[0].grade);
  hardest("Hardest onsight", ["onsight", "flash"]);
  hardest("Hardest redpoint", SENT);
  hardestGrade("Hardest multipitch", ["multipitch"]);
  hardestGrade("Hardest mountaineering", ["mountaineering", "winterMountaineering", "winterClimb"]);
  hardestGrade("Hardest via ferrata", ["ferrata"]);
  const f = (k, fmt) => (m) => fmt(m[1]);
  list = list.filter((a) => a.kind !== "other");   // no ski days, road trips, boat trips in records
  best("Longest distance", list.filter((a) => a.distanceKm != null).map((a) => [a, a.distanceKm]), f(0, fmtKm));
  best("Biggest height gain", list.filter((a) => a.elevationGainM != null).map((a) => [a, a.elevationGainM]), f(0, fmtM));
  best("Longest day", list.filter((a) => a.durationMinutes != null).map((a) => [a, a.durationMinutes]), f(0, fmtDur));
  best("Highest point", list.filter((a) => a.maxAltitudeM != null).map((a) => [a, a.maxAltitudeM]), f(0, fmtM));
  return out;
}

function drawCharts(list) {
  const css = getComputedStyle(document.body);
  Chart.defaults.color = css.getPropertyValue("--dim").trim() || "#888";
  Chart.defaults.borderColor = css.getPropertyValue("--line").trim() || "#ddd";
  Chart.defaults.font.family = "-apple-system, system-ui, sans-serif";
  const byMonth = !!ui.statsYear;
  const periods = byMonth ? [...Array(12).keys()] : [...new Set(list.map(yearOf))].sort();
  const label = (p) => (byMonth ? new Date(2000, p, 1).toLocaleString(undefined, { month: "short" }) : String(p));
  const pOf = (a) => (byMonth ? new Date(a.date).getMonth() : yearOf(a));
  const kinds = Object.keys(KINDS).filter((k) => list.some((a) => a.kind === k));
  const stacked = (id, val) => charts.push(new Chart($(id), {
    type: "bar",
    data: { labels: periods.map(label), datasets: kinds.map((k) => ({ label: kindOf(k).label, backgroundColor: kindOf(k).color,
      data: periods.map((p) => list.filter((a) => a.kind === k && pOf(a) === p).reduce((s, a) => s + val(a), 0)) })).filter((d) => d.data.some((v) => v > 0)) },
    options: { responsive: true, maintainAspectRatio: false, animation: false, scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true } },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 11 } } } } },
  }));
  stacked("#c-count", () => 1);
  stacked("#c-dist", (a) => a.distanceKm || 0);
  stacked("#c-gain", (a) => a.elevationGainM || 0);

  for (const scale of ["rock", "ferrata", "alpine"]) {
    const pts = [];
    for (const a of list) {
      const t = +new Date(a.date);
      if (a.routes?.length) for (const r of a.routes) { const s = gradeScore(r.grade, a.kind); if (s?.scale === scale) pts.push({ x: t, y: s.value, style: styleLabel(a.kind, r.style), label: `${r.grade} ${r.name || ""}` }); }
      else { const s = gradeScore(a.grade, a.kind); if (s?.scale === scale) pts.push({ x: t, y: s.value, style: kindOf(a.kind).label, label: `${a.grade} ${titleOf(a)}` }); }
    }
    if (!pts.length) { $(`#w-${scale}`).remove(); continue; }
    pts.sort((a, b) => a.x - b.x);
    let top = -1; const bestLine = pts.map((p) => ({ x: p.x, y: (top = Math.max(top, p.y)) }));
    const styles = [...new Set(pts.map((p) => p.style))];
    const palette = ["#34a853", "#3b82f6", "#f08c00", "#e5484d", "#9d4edd", "#0d9488", "#6b7280"];
    charts.push(new Chart($(`#c-${scale}`), {
      data: { datasets: [
        ...styles.map((s, i) => ({ type: "scatter", label: s, data: pts.filter((p) => p.style === s), backgroundColor: palette[i % palette.length], pointRadius: 4 })),
        { type: "line", label: "Best so far", data: bestLine, stepped: true, borderColor: "#9995", borderDash: [4, 3], pointRadius: 0, borderWidth: 1.5 },
      ] },
      options: { responsive: true, maintainAspectRatio: false, animation: false,
        scales: { x: { type: "linear", ticks: { maxTicksLimit: 6, callback: (v) => new Date(v).toLocaleDateString(undefined, { month: "short", year: "2-digit" }) } },
                  y: { ticks: { stepSize: scale === "rock" ? 2 : 1, callback: (v) => gradeLabel(scale, v) } } },
        plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 11 } } },
          tooltip: { callbacks: { label: (c) => c.raw.label || gradeLabel(scale, c.raw.y) } } } },
    }));
  }
  const each = list.filter((a) => a.distanceKm != null);
  charts.push(new Chart($("#c-each"), {
    type: "scatter",
    data: { datasets: [{ data: each.map((a) => ({ x: +new Date(a.date), y: a.distanceKm, label: titleOf(a) })), backgroundColor: each.map((a) => kindOf(a.kind).color), pointRadius: 4 }] },
    options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${c.raw.label}: ${fmtKm(c.raw.y)}` } } },
      scales: { x: { type: "linear", ticks: { maxTicksLimit: 6, callback: (v) => new Date(v).toLocaleDateString(undefined, { month: "short", year: "2-digit" }) } } } },
  }));
}

// ------------------------------------------------------------------ IDEAS
function renderIdeas() {
  const areas = [...new Set(data.ideas.map((i) => i.area).filter(Boolean))].sort();
  const list = data.ideas.filter((i) => (!ui.area || i.area === ui.area) && (!ui.season || i.season === ui.season || i.season === "any"));
  const groups = {};
  list.forEach((i) => (groups[i.area || "Elsewhere"] ||= []).push(i));
  main.innerHTML = `
    <header class="bar"><h1>Trip ideas</h1></header>
    <div class="filters"><div class="row">
      <select id="i-area">${opt("", "All areas", ui.area)}${areas.map((a) => opt(a, a, ui.area)).join("")}</select>
      <select id="i-season">${opt("", "Any season", ui.season)}${opt("summer", "Summer", ui.season)}${opt("winter", "Winter", ui.season)}</select>
    </div></div>
    ${list.length ? "" : `<div class="empty">No trip ideas yet — tap + to jot one down.</div>`}
    ${Object.keys(groups).sort().map((g) => `<section><h2 class="yh"><span>${esc(g)}</span><small>${groups[g].length}</small></h2>
      <ul class="list">${groups[g].map((i) => `<li><a class="item" href="#/i/${i.id}">
        <span class="thumb">${kindImg(i.kind)}</span>
        <span class="txt"><b>${esc(i.title)}</b><small>${esc([kindOf(i.kind).label, i.grade, i.solo === false ? "with partner" : "solo", i.season !== "any" ? i.season : ""].filter(Boolean).join(" · "))}</small></span></a></li>`).join("")}</ul></section>`).join("")}`;
  $("#i-area").onchange = (e) => { ui.area = e.target.value; renderIdeas(); };
  $("#i-season").onchange = (e) => { ui.season = e.target.value; renderIdeas(); };
}

function openIdeaRecord(id) {
  const i = data.ideas.find((x) => x.id === id);
  if (!i) return go("#/ideas");
  const k = kindOf(i.kind);
  const cover = i.coverPhoto && i.photos?.includes(i.coverPhoto) ? i.coverPhoto : i.photos?.[0];
  const links = (i.links || "").split(/[\s,]+/).filter((u) => /^https?:\/\//.test(u));
  const hasMap = i.gpxFile || i.latitude != null;
  openSheet(`
    <div class="sheet-bar"><button class="link" data-back>‹ Back</button><a class="link" href="#/idea/${i.id}">Edit</a></div>
    ${cover ? `<button class="cover" data-photo="${esc(cover)}"><img data-thumb="${esc(cover)}" data-size="large" data-full="1" alt=""></button>` : ""}
    <div class="pad">
      <div class="kind" style="color:${k.color}">${kindImg(i.kind, "kimg-s")} ${esc(k.label)}</div>
      <h1>${esc(i.title)}</h1>
      <p class="sub">${esc([i.area, i.country].filter(Boolean).join(", "))}</p>
      <div class="chips idea-chips">${[i.grade && "Grade " + i.grade, i.solo === false ? "With partner" : "Solo", i.season && i.season !== "any" ? i.season[0].toUpperCase() + i.season.slice(1) : "Any season"].filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join("")}</div>
      <button class="btn primary wide" id="idea-done">✓ Done it — add to logbook</button>
      <!--col-->
      ${hasMap ? `<div class="map" id="idea-map"></div>` : ""}
      ${i.gpxFile ? `<div class="profile"><canvas id="idea-prof"></canvas></div>
        <div class="row gpx"><span>〰︎ ${esc(i.gpxFile.split("/").pop())}</span><button class="btn small" id="idea-dl">Download GPX</button></div>` : ""}
      <!--col-->
      ${links.length ? `<h3>Links</h3><div class="links">${links.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">↗ ${esc(new URL(u).hostname)}</a>`).join("")}</div>` : ""}
      ${i.notes ? `<div class="notes">${linkify(i.notes)}</div>` : ""}
      <!--col-->
      ${i.photos?.length ? `<div class="grid">${i.photos.map((p) => `<button class="ph" data-photo="${esc(p)}"><img data-thumb="${esc(p)}" data-size="large" alt=""></button>`).join("")}</div>` : ""}
      ${!hasMap && !i.notes && !links.length && !i.photos?.length ? `<p class="hint">Nothing added yet — tap Edit to add notes, links, pictures, a GPX track or a map position.</p>` : ""}
    </div>`);
  hydrate(sheet);
  sheet.querySelector("[data-back]").onclick = back;
  sheet.querySelectorAll("[data-photo]").forEach((b) => (b.onclick = () => openPhoto(b.dataset.photo, i.photos?.length ? i.photos : [b.dataset.photo])));
  $("#idea-done", sheet).onclick = () => { sessionStorage.setItem("fromIdea", i.id); draft = null; location.replace("#/edit/new"); };
  $("#idea-dl", sheet)?.addEventListener("click", async () => {
    downloadFile(i.gpxFile, $("#idea-dl", sheet));
  });
  if (hasMap) drawIdeaMap(i);
}

async function drawIdeaMap(i) {
  const el = $("#idea-map", sheet), m = makeMap(el), col = kindOf(i.kind).color;
  if (i.latitude != null) { m.setView([i.latitude, i.longitude], 13, { animate: false }); L.marker([i.latitude, i.longitude], { icon: kindIcon(i.kind) }).addTo(m); }
  if (!i.gpxFile) return;
  const t = await loadTrack(i.gpxFile);
  if (!t || !t.points.length || !document.contains(el)) return;
  const line = L.polyline(latlngs(t), { color: col, weight: 4 }).addTo(m);
  m.fitBounds(line.getBounds(), { padding: [20, 20], animate: false });
  const prof = profile(t);
  if (prof.length > 1 && $("#idea-prof", sheet)) charts.push(new Chart($("#idea-prof", sheet), {
    type: "line",
    data: { datasets: [{ data: prof, borderColor: col, backgroundColor: col + "33", fill: true, pointRadius: 0, borderWidth: 2, tension: 0.2 }] },
    options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: { x: { type: "linear", ticks: { callback: (v) => `${v} km`, maxTicksLimit: 6 } }, y: { ticks: { callback: (v) => `${v} m`, maxTicksLimit: 4 } } } },
  }));
}

let ideaDraft = null, ideaPending = [];
function openIdea(id) {
  const existing = id !== "new" && data.ideas.find((x) => x.id === id);
  if (!ideaDraft || (existing && ideaDraft.id !== existing.id)) { ideaDraft = existing ? structuredClone(existing) : newIdea(); ideaPending = []; }
  const i = ideaDraft;
  const links = (i.links || "").split(/[\s,]+/).filter((u) => /^https?:\/\//.test(u));
  openSheet(`
    <div class="sheet-bar"><button class="link" data-cancel>Cancel</button><b>${existing ? "Trip idea" : "New trip idea"}</b><button class="link strong" data-save>Save</button></div>
    <form class="form" onsubmit="return false">
      <!--col-->
      <label>Idea<input name="title" value="${esc(i.title)}" placeholder="e.g. Balza della Penna"></label>
      <div class="row2"><label>Area<input name="area" value="${esc(i.area)}" placeholder="Mercatale, Trieste, UK…" list="areas"></label>
        <label>Country<input name="country" value="${esc(i.country)}"></label></div>
      <datalist id="areas">${[...new Set(data.ideas.map((x) => x.area).filter(Boolean))].map((a) => `<option value="${esc(a)}">`).join("")}</datalist>
      <div class="row2"><label>Kind<select name="kind">${Object.entries(KINDS).map(([k, v]) => opt(k, `${v.icon} ${v.label}`, i.kind)).join("")}</select></label>
        <label>Grade<input name="grade" value="${esc(i.grade)}" placeholder="optional"></label></div>
      <div class="seg" data-name="solo">${[["true", "Solo"], ["false", "With partner"]].map(([v, l]) => `<button data-v="${v}" class="${String(i.solo !== false) === v ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="seg" data-name="season">${[["any", "Any season"], ["summer", "Summer"], ["winter", "Winter"]].map(([v, l]) => `<button data-v="${v}" class="${(i.season || "any") === v ? "on" : ""}">${l}</button>`).join("")}</div>
      <label>Links<textarea name="links" rows="2" placeholder="Paste web links">${esc(i.links)}</textarea></label>
      ${links.length ? `<div class="links">${links.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">↗ ${esc(new URL(u).hostname)}</a>`).join("")}</div>` : ""}
      <label>Notes<textarea name="notes" rows="5">${esc(i.notes)}</textarea></label>
      <!--col-->
      <fieldset><legend>Track</legend>
        <div class="row gpx"><span>${i.gpxFile ? "〰︎ " + esc(i.gpxFile.split("/").pop()) : "No GPX track"}</span>
          <label class="btn small">${i.gpxFile ? "Replace" : "Import GPX"}<input type="file" id="igpx-in" hidden></label>
          ${i.gpxFile ? `<button class="btn small" data-dlp="${esc(i.gpxFile)}">Download</button><button class="btn small" data-rmgpx>Remove</button>` : ""}</div>
        <p class="hint" id="igpx-note"></p>
      </fieldset>
      <fieldset><legend>Position</legend>
        <div class="row"><input type="search" id="pos-q" placeholder="Search a crag, village, summit…"><button class="btn small" data-possearch>Search</button></div>
        <div id="pos-res" class="pos-res"></div>
        <div class="map small" id="pos-map"></div>
        <p class="hint" id="pos-note">${i.latitude != null ? `${(+i.latitude).toFixed(5)}, ${(+i.longitude).toFixed(5)}` : "Search, or tap the map to set the position"}</p>
      </fieldset>
      <!--col-->
      <fieldset><legend>Pictures / maps</legend>
        <div class="grid edit">${(i.photos || []).map((p) => { const pend = ideaPending.find((x) => x.path === p);
          const isCover = (i.coverPhoto && i.photos.includes(i.coverPhoto) ? i.coverPhoto : i.photos[0]) === p;
          return `<div class="ph ${isCover ? "cover-on" : ""}" data-p="${esc(p)}"><img ${pend ? `src="${pend.preview}"` : `data-thumb="${esc(p)}"`} alt=""><button class="star" aria-label="Use as cover">${isCover ? "★" : "☆"}</button>${pend ? "" : `<button class="dlf low" data-dlp="${esc(p)}" aria-label="Download">⤓</button>`}<button class="x">✕</button></div>`; }).join("")}</div>
        <label class="btn small">+ Add pictures<input type="file" id="ph-in" accept="image/*" multiple hidden></label>
      </fieldset>
      ${existing ? `<button class="btn primary" data-done>✓ Done it — add to logbook</button><button class="btn danger" data-delete>Delete idea</button>` : ""}
    </form>`);
  hydrate(sheet);
  const s = sheet, f = s.querySelector("form");
  const read = () => {
    for (const k of ["title", "area", "country", "kind", "grade", "links", "notes"]) i[k] = f.elements[k].value.trim();
    i.solo = s.querySelector('[data-name=solo] .on').dataset.v === "true";
    i.season = s.querySelector('[data-name=season] .on').dataset.v;
  };
  s.querySelectorAll(".seg button").forEach((b) => (b.onclick = () => { b.parentElement.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); }));
  s.querySelector("[data-cancel]").onclick = () => { ideaDraft = null; back(); };
  f.elements.links.onchange = () => { read(); openIdea(id); };
  s.querySelector("#ph-in").onchange = async (e) => {
    read();
    for (const file of e.target.files) {
      const blob = await shrink(file), path = `photos/idea-${i.id.slice(0, 8)}/${Date.now().toString(36)}.jpg`;
      ideaPending.push({ path, blob, type: "image/jpeg", preview: URL.createObjectURL(blob) });
      i.photos = [...(i.photos || []), path];
    }
    openIdea(id);
  };
  s.querySelectorAll(".grid.edit .x").forEach((b) => (b.onclick = () => { read(); const p = b.parentElement.dataset.p; i.photos = i.photos.filter((x) => x !== p); if (i.coverPhoto === p) delete i.coverPhoto; openIdea(id); }));
  s.querySelectorAll(".grid.edit .star").forEach((b) => (b.onclick = (e) => { e.preventDefault(); read(); i.coverPhoto = b.parentElement.dataset.p; openIdea(id); }));
  s.querySelector("[data-rmgpx]")?.addEventListener("click", (e) => { e.preventDefault(); read(); delete i.gpxFile; openIdea(id); });
  s.querySelector("#igpx-in").onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    read();
    const text = await file.text(), t = parseGPX(text), st = gpxStats(t);
    if (!st) { $("#igpx-note", s).textContent = "Couldn't find a track in that file."; return; }
    const path = `gpx/idea ${file.name.toLowerCase().endsWith(".gpx") ? file.name : file.name + ".gpx"}`;
    ideaPending.push({ path, blob: new Blob([text], { type: "application/gpx+xml" }), type: "application/gpx+xml" });
    tracks.set(path, Promise.resolve(t));
    i.gpxFile = path;
    if (i.latitude == null) { i.latitude = st.start.lat; i.longitude = st.start.lon; }
    openIdea(id);
    $("#igpx-note", sheet).textContent = `${fmtKm(st.distanceKm)}${st.elevationGainM != null ? " · ↑" + fmtM(st.elevationGainM) : ""}${st.maxAltitudeM != null ? " · top " + fmtM(st.maxAltitudeM) : ""}`;
  };
  bindPosition(false, i, false);
  s.querySelector("[data-save]").onclick = async () => {
    read();
    if (!i.title) return toast("Give the idea a name first");
    try {
      for (const p of ideaPending) {
        if (!i.photos.includes(p.path) && i.gpxFile !== p.path) continue;   // removed before saving
        const st = await backend.upload(p.path, p.blob, p.type);
        i.photos = i.photos.map((x) => (x === p.path ? st : x));
        if (i.gpxFile === p.path) i.gpxFile = st;
        if (i.coverPhoto === p.path) i.coverPhoto = st;
      }
      await saveIdea(i); ideaDraft = null; ideaPending = []; toast("Saved"); location.replace(`#/i/${i.id}`);
    } catch (e) { toast(e.message); }
  };
  s.querySelector("[data-delete]")?.addEventListener("click", async () => {
    if (!confirm("Delete this idea?")) return;
    await deleteIdea(i.id); ideaDraft = null; back();
  });
  s.querySelector("[data-done]")?.addEventListener("click", () => {
    sessionStorage.setItem("fromIdea", i.id); ideaDraft = null; draft = null; location.replace("#/edit/new");
  });
}

// ------------------------------------------------------------------ SETTINGS
function openSettings() {
  openSheet(`<div class="sheet-bar"><button class="link" data-back>‹ Back</button><b>Settings</b><span></span></div>
    <div class="pad">
      <p><small class="dim">${isDemo ? "Demo" : "Storage: " + esc(PROVIDERS[providerKey].name)}</small><br>${esc(backend.user)}</p>
      ${isDemo ? `<p class="hint">You're looking at sample data. Nothing is saved.</p>` : `
      ${providerKey === "dropbox" ? `<p class="hint">Your logbook is in Dropbox ▸ Apps ▸ the Logbook app folder.</p>` : `
      <label class="form">Logbook folder in ${providerKey === "google" ? "Google Drive" : "OneDrive"}<input id="folder" value="${esc(backend.root)}"></label>
      <p class="hint">Must match the folder the Mac app uses (default: Logbook).</p>`}`}
      <h3>On this device</h3>
      <div id="offline-box"><p class="hint">…</p></div>
      <p><button class="btn" id="reload">Reload</button></p>
      <p><button class="btn danger" id="signout">${isDemo ? "Leave demo" : "Sign out / switch storage"}</button></p>
      <p class="hint">Add to your Home Screen: Share ▸ Add to Home Screen.</p>
    </div>`);
  sheet.querySelector("[data-back]").onclick = back;
  $("#folder", sheet)?.addEventListener("change", (e) => { localStorage.setItem("logbook.folder", e.target.value.trim() || "Logbook"); localStorage.removeItem("logbook.cache"); location.reload(); });
  $("#reload", sheet).onclick = async () => { try { await refresh(); toast("Up to date"); } catch (e) { toast(e.message); } };
  $("#signout", sheet).onclick = () => backend.signOut();
  renderOfflineBox();
}

async function renderOfflineBox() {
  const box = $("#offline-box", sheet); if (!box) return;
  const q = outbox(), off = Object.entries(offlineCrags()).sort((a, b) => a[1].loc.localeCompare(b[1].loc)), est = await usage();
  box.innerHTML = `
    ${q.length ? `<div class="review queued"><b>⏳ ${q.length} outing${q.length > 1 ? "s" : ""} waiting to upload</b>
      <span>${q.map((e) => esc(titleOf(e.item))).join(", ")}</span><div class="row"><button class="btn small primary" id="send-now">Upload now</button></div></div>`
      : `<p class="hint">Outings saved without a connection wait here and upload when you're back online.</p>`}
    ${off.length ? `<ul class="list">${off.map(([k, e]) => `<li><div class="item"><span class="txt"><b>📥 ${esc(e.sec ? `${e.loc} › ${e.sec}` : e.loc)}</b><small>${e.files.length} file${e.files.length === 1 ? "" : "s"} · ${fmtMB(e.bytes)} · ${esc(fmtDate(e.saved))}</small></span>
      <button class="btn small" data-unpin="${esc(k)}">Remove</button></div></li>`).join("")}</ul>`
      : `<p class="hint">No crags kept offline yet: open a crag or sector and switch on “Keep on this device”.</p>`}
    ${est?.usage != null ? `<p class="hint">Using ${fmtMB(est.usage)} on this device.</p>` : ""}`;
  $("#send-now", box)?.addEventListener("click", async (e) => {
    if (!navigator.onLine) return toast("Still offline");
    e.target.disabled = true; await sendOutbox();
    if (outbox().length) toast("Couldn't upload yet — try again in a moment");
    renderOfflineBox();
  });
  box.querySelectorAll("[data-unpin]").forEach((b) => (b.onclick = async () => {
    const e = offlineCrags()[b.dataset.unpin]; if (e) await dropCragOffline(e.loc, e.sec);
    renderOfflineBox();
  }));
}

boot();
