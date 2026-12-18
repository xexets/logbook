// Storage: the Logbook folder in OneDrive (via Microsoft Graph), or ./demo/ in demo mode.
import { CONFIG } from "../config.js";
import { Dropbox, GoogleDrive } from "./providers.js";
import { localURL, putFile, getFile, releaseFile, outbox, setOutbox, offlineCrags, setOfflineCrags, keepStorage } from "./local.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const SCOPES = ["Files.ReadWrite"];

const encPath = (p) => p.split("/").filter(Boolean).map(encodeURIComponent).join("/");

// ------------------------------------------------------------------ OneDrive backend
class OneDrive {
  constructor() {
    this.root = localStorage.getItem("logbook.folder") || CONFIG.folder || "Logbook";
    this.thumbs = new Map();      // path -> {medium, large}
    this.urls = new Map();        // path -> download url
    this.queue = [];
    this.timer = null;
  }

  static get configured() { return !!CONFIG.clientId && !CONFIG.clientId.startsWith("PASTE"); }

  async init() {
    if (!OneDrive.configured) throw new Error("not-configured");
    this.msal = new msal.PublicClientApplication({
      auth: {
        clientId: CONFIG.clientId,
        authority: "https://login.microsoftonline.com/consumers",
        redirectUri: location.origin + location.pathname,
      },
      cache: { cacheLocation: "localStorage" },
    });
    await this.msal.initialize();
    const res = await this.msal.handleRedirectPromise();
    this.account = res?.account || this.msal.getAllAccounts()[0] || null;
    return !!this.account;
  }

  signIn() { return this.msal.loginRedirect({ scopes: SCOPES, prompt: "select_account" }); }
  signOut() { localStorage.removeItem("logbook.cache"); localStorage.removeItem("logbook.provider"); return this.msal.logoutRedirect({ account: this.account }); }
  get user() { return this.account?.username || ""; }

  async token() {
    try {
      return (await this.msal.acquireTokenSilent({ scopes: SCOPES, account: this.account })).accessToken;
    } catch (e) {
      // offline: fail quietly (the outbox keeps the work) instead of sending the page to the sign-in screen
      if (!navigator.onLine || /network|connectivity|timed_out|fetch/i.test(`${e.errorCode || ""} ${e.message || ""}`)) throw new Error("offline");
      await this.msal.acquireTokenRedirect({ scopes: SCOPES, account: this.account });
      throw new Error("redirecting");
    }
  }

  async api(path, opts = {}) {
    const url = path.startsWith("http") ? path : GRAPH + path;
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${await this.token()}`, ...(opts.headers || {}) } });
      if (r.status === 429 || r.status >= 500) { await new Promise((ok) => setTimeout(ok, 1500 * (attempt + 1))); continue; }
      return r;
    }
    throw new Error("OneDrive is not responding, try again later");
  }

  item(path) { return `/me/drive/root:/${encPath(this.root + "/" + path)}`; }

  async readJSON(name) {
    const r = await this.api(this.item(name) + ":/content");
    if (r.status === 404) return { data: null, etag: null };
    if (!r.ok) throw new Error(`Couldn't read ${name} (${r.status})`);
    const meta = await this.api(this.item(name) + "?$select=eTag");
    return { data: await r.json(), etag: meta.ok ? (await meta.json()).eTag : null };
  }

  /** Writes JSON; returns false on an edit conflict (someone else saved first). */
  async writeJSON(name, data, etag) {
    const r = await this.api(this.item(name) + ":/content", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...(etag ? { "If-Match": etag } : {}) },
      body: JSON.stringify(data, null, 2),
    });
    if (r.status === 412 || r.status === 409) return false;
    if (!r.ok) throw new Error(`Couldn't save ${name} (${r.status})`);
    return (await r.json()).eTag || true;
  }

  async readText(path) {
    const r = await this.api(this.item(path) + ":/content");
    if (!r.ok) throw new Error(`Couldn't read ${path} (${r.status})`);
    return r.text();
  }

  async downloadURL(path) {
    if (this.urls.has(path)) return this.urls.get(path);
    let u = null;
    try {
      const r = await this.api(this.item(path));
      if (r.ok) u = (await r.json())["@microsoft.graph.downloadUrl"] || null;
    } catch {}
    if (!u) {
      // no pre-signed link (it isn't always returned): download the file itself
      const r = await this.api(this.item(path) + ":/content");
      if (!r.ok) return null;
      u = URL.createObjectURL(await r.blob());
    }
    this.urls.set(path, u);
    return u;
  }

  async blob(path) {
    const r = await this.api(this.item(path) + ":/content");
    if (!r.ok) throw new Error(`Couldn't download ${path} (${r.status})`);
    return r.blob();
  }

  /** A same-origin link to view a file in the browser (OneDrive's own links force a download). */
  async viewURL(path) {
    const key = "view:" + path;
    if (this.urls.has(key)) return this.urls.get(key);
    const r = await this.api(this.item(path) + ":/content");
    if (!r.ok) return null;
    const u = URL.createObjectURL(await r.blob());
    this.urls.set(key, u);
    return u;
  }

  /** Thumbnail URL for a photo; requests are batched 20 at a time. */
  thumb(path, size = "medium") {
    const hit = this.thumbs.get(path);
    if (hit) return Promise.resolve(hit[size] || hit.medium || null);
    return new Promise((resolve) => {
      this.queue.push({ path, size, resolve });
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), 30);
    });
  }

  async flush() {
    while (this.queue.length) {
      const batch = this.queue.splice(0, 20);
      const body = { requests: batch.map((q, i) => ({ id: String(i), method: "GET",
        url: this.item(q.path) + "?$select=id&$expand=thumbnails($select=medium,large)" })) };
      try {
        const r = await this.api("/$batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const res = r.ok ? (await r.json()).responses : [];
        for (const q of batch) {
          const resp = res.find((x) => x.id === String(batch.indexOf(q)));
          const t = resp?.body?.thumbnails?.[0];
          const v = { medium: t?.medium?.url || null, large: t?.large?.url || null };
          this.thumbs.set(q.path, v);
          q.resolve(v[q.size] || v.medium);
        }
      } catch { batch.forEach((q) => q.resolve(null)); }
    }
  }

  async upload(path, blob, type) {
    const r = await this.api(this.item(path) + ":/content?@microsoft.graph.conflictBehavior=rename", {
      method: "PUT", headers: { "Content-Type": type || blob.type || "application/octet-stream" }, body: blob,
    });
    if (!r.ok) throw new Error(`Upload failed (${r.status})`);
    const j = await r.json();
    // OneDrive may have renamed it to avoid a clash: return the stored path
    return path.split("/").slice(0, -1).concat(j.name).join("/");
  }

  async remove(path) { await this.api(this.item(path), { method: "DELETE" }); }
}

// ------------------------------------------------------------------ Demo backend (sample data, read-only-ish)
class Demo {
  constructor() { this.files = new Map(); this.root = "demo"; }
  async init() { return true; }
  get user() { return "Demo data"; }
  signIn() {} signOut() { location.search = ""; }
  async readJSON(name) {
    if (this.files.has(name)) return { data: this.files.get(name), etag: "x" };
    const r = await fetch(`demo/${name}`);
    return { data: r.ok ? await r.json() : null, etag: "x" };
  }
  async writeJSON(name, data) { this.files.set(name, structuredClone(data)); return "x"; }
  async readText(path) { return (await fetch(`demo/${encPath(path)}`)).text(); }
  async downloadURL(path) { return this.files.get(path) || `demo/${encPath(path)}`; }
  async thumb(path) { return this.downloadURL(path); }
  async upload(path, blob) { this.files.set(path, URL.createObjectURL(blob)); return path; }
  async remove() {}
}

// Where the logbook lives: chosen on the sign-in screen, remembered on this device.
export const PROVIDERS = {
  onedrive: { name: "Microsoft OneDrive", cls: OneDrive },
  dropbox: { name: "Dropbox", cls: Dropbox },
  google: { name: "Google Drive", cls: GoogleDrive },
};
export const isDemo = new URLSearchParams(location.search).has("demo");
export let providerKey = PROVIDERS[localStorage.getItem("logbook.provider")] ? localStorage.getItem("logbook.provider") : "onedrive";
/** Files kept on this device (offline crags, outbox photos) are shown from there, before asking the cloud. */
function withLocal(b) {
  for (const m of ["thumb", "downloadURL", "viewURL"]) {
    const orig = b[m]?.bind(b); if (!orig) continue;
    b[m] = async (path, ...rest) => (await localURL(path).catch(() => null)) || orig(path, ...rest);
  }
  return b;
}
export let backend = withLocal(isDemo ? new Demo() : new PROVIDERS[providerKey].cls());

export function chooseProvider(key) {
  localStorage.setItem("logbook.provider", key);
  localStorage.removeItem("logbook.cache");
  providerKey = key;
  backend = withLocal(new PROVIDERS[key].cls());
  return backend;
}

// ------------------------------------------------------------------ data layer
export const data = { activities: [], ideas: [], etags: {} };

function sortActs() { data.activities.sort((a, b) => (a.date < b.date ? 1 : -1)); }

export function loadCached() {
  try {
    const c = JSON.parse(localStorage.getItem(isDemo ? "x" : "logbook.cache") || "null");
    if (c) { data.activities = c.activities || []; data.ideas = c.ideas || []; overlayOutbox(); sortActs(); return true; }
  } catch {}
  return false;
}
function saveCache() {
  if (isDemo) return;
  try { localStorage.setItem("logbook.cache", JSON.stringify({ activities: data.activities, ideas: data.ideas })); } catch {}
}

export async function refresh() {
  const [a, i] = await Promise.all([backend.readJSON("logbook.json"), backend.readJSON("ideas.json")]);
  data.activities = a.data?.activities || [];
  data.ideas = i.data?.ideas || [];
  for (const x of [...data.activities, ...data.ideas]) if (!x.id) x.id = crypto.randomUUID().toUpperCase();
  for (const x of [...data.activities, ...data.ideas]) if (x.kind === "alpineClimb") x.kind = "mountaineering";
  data.etags = { "logbook.json": a.etag, "ideas.json": i.etag };
  saveCache();
  overlayOutbox();
  sortActs();
}
/** Outings saved offline show in the log straight away, on top of the last copy from the cloud. */
function overlayOutbox() { for (const e of outbox()) upsertIn(data.activities, e.item); }

/** Read-modify-write with retry, so edits from the Mac app are never overwritten. */
async function mutate(name, key, fn) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = await backend.readJSON(name);
    const doc = cur.data || { version: 1, [key]: [] };
    doc[key] = doc[key] || [];
    fn(doc[key]);
    const ok = await backend.writeJSON(name, doc, cur.etag);
    if (ok) {
      data.etags[name] = ok;
      if (key === "activities") { data.activities = doc[key]; } else data.ideas = doc[key];
      saveCache();
      if (key === "activities") { overlayOutbox(); sortActs(); }
      return;
    }
  }
  throw new Error("The logbook changed elsewhere while saving — please try again.");
}

const upsertIn = (list, item) => { const i = list.findIndex((x) => x.id === item.id); if (i >= 0) list[i] = item; else list.push(item); };
export const saveActivity = (a) => mutate("logbook.json", "activities", (l) => upsertIn(l, a));
export const deleteActivity = (id) => mutate("logbook.json", "activities", (l) => { const i = l.findIndex((x) => x.id === id); if (i >= 0) l.splice(i, 1); });
export const saveIdea = (x) => mutate("ideas.json", "ideas", (l) => upsertIn(l, x));
export const deleteIdea = (id) => mutate("ideas.json", "ideas", (l) => { const i = l.findIndex((x) => x.id === id); if (i >= 0) l.splice(i, 1); });

// ------------------------------------------------------------------ crag route lists (routes.json, collected from theCrag)
// { version, crags: { "<Location>": { url, fetched, aliases: {mySector: cragSector}, sectors: { "<Sector>": [{name, grade, style, pitches}] } } } }
export const crags = { data: null };
try { crags.data = JSON.parse(localStorage.getItem(isDemo ? "x" : "logbook.crags") || "null"); } catch {}
export async function loadCrags() {
  try {
    const r = await backend.readJSON("routes.json");
    if (r.data) { crags.data = r.data; if (!isDemo) try { localStorage.setItem("logbook.crags", JSON.stringify(r.data)); } catch {} }
  } catch {}
  return crags.data;
}

/** Read-modify-write routes.json (crag route lists, notes and files). */
export async function mutateCrags(fn) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = await backend.readJSON("routes.json");
    const doc = cur.data || { version: 1, crags: {} };
    doc.crags = doc.crags || {};
    fn(doc);
    for (const [k, c] of Object.entries(doc.crags)) {
      for (const f of ["sectors", "dates", "info"]) if (c[f] && !Object.keys(c[f]).length) delete c[f];
      if (!c.sectors && !c.info) delete doc.crags[k];
    }
    if (await backend.writeJSON("routes.json", doc, cur.etag)) {
      crags.data = doc;
      if (!isDemo) try { localStorage.setItem("logbook.crags", JSON.stringify(doc)); } catch {}
      return doc;
    }
  }
  throw new Error("The route lists changed elsewhere while saving — please try again.");
}
const findKey = (obj, name) => Object.keys(obj || {}).find((k) => k.toLowerCase() === (name || "").toLowerCase());
export function cragEntry(doc, place, create = true) {
  const k = findKey(doc.crags, place) || place;
  if (!doc.crags[k] && !create) return null;
  const c = (doc.crags[k] = doc.crags[k] || {});
  c.sectors = c.sectors || {}; c.dates = c.dates || {}; c.info = c.info || {};
  return { key: k, c };
}
/** Key of a sector inside a crag entry; the whole crag uses the crag's own name. */
export const sectorKey = (c, crKey, sector) => findKey({ ...c.sectors, ...c.info }, sector || crKey) || sector || crKey;

/** Save (replace) the route list of one sector. */
export async function saveSectorRoutes(place, sector, routes) {
  let sk;
  await mutateCrags((doc) => {
    const { key, c } = cragEntry(doc, place);
    sk = sectorKey(c, key, sector);
    if (routes.length) { c.sectors[sk] = routes; c.dates[sk] = new Date().toISOString(); } else { delete c.sectors[sk]; delete c.dates[sk]; }
  });
  return sk;
}

/** Change many outings at once (renaming a crag or sector). */
export const updateActivities = (fn) => mutate("logbook.json", "activities", (l) => l.forEach(fn));

// ------------------------------------------------------------------ offline: outbox and crags kept on the device
/** Is this error just "no connection"? */
export const isOfflineError = (e) => !navigator.onLine || e?.message === "offline" || e instanceof TypeError;

/** Keep an outing (and its new photos / GPX) on the device until it can be uploaded. */
export async function queueActivity(item, files) {
  for (const f of files) await putFile(f.path, f.blob, "outbox");
  const list = outbox(), prev = list.find((e) => e.id === item.id);
  const used = new Set([...(item.photos || []), item.gpxFile].filter(Boolean));
  const all = [...(prev?.files || []), ...files.map((f) => ({ path: f.path, type: f.type }))].filter((f, i, l) => used.has(f.path) && l.findIndex((x) => x.path === f.path) === i);
  for (const f of prev?.files || []) if (!used.has(f.path)) await releaseFile(f.path, "outbox");
  setOutbox([...list.filter((e) => e.id !== item.id), { id: item.id, item, files: all, time: Date.now() }]);
  upsertIn(data.activities, item); sortActs();
  keepStorage();
}

let syncing = null;
/** Upload whatever is waiting. Returns how many outings went up. */
export function syncOutbox() {
  if (syncing) return syncing;
  syncing = (async () => {
    let done = 0;
    for (const e of outbox()) {
      if (!navigator.onLine) break;
      const item = structuredClone(e.item);
      try {
        for (const f of e.files) {
          const blob = await getFile(f.path);
          if (!blob) continue;   // already uploaded on an earlier try
          const stored = await backend.upload(f.path, blob, f.type);
          if (stored && stored !== f.path) {
            item.photos = (item.photos || []).map((x) => (x === f.path ? stored : x));
            if (item.gpxFile === f.path) item.gpxFile = stored;
            if (item.coverPhoto === f.path) item.coverPhoto = stored;
          }
        }
        // the outing goes in last, so it never points at photos that aren't there yet
        setOutbox(outbox().filter((x) => x.id !== e.id));
        try { await saveActivity(item); }
        catch (err) { setOutbox([...outbox(), e]); throw err; }
        for (const f of e.files) await releaseFile(f.path, "outbox");
        done++;
      } catch (err) {
        if (isOfflineError(err)) break;
        console.warn("outbox", err);
      }
    }
    return done;
  })().finally(() => { syncing = null; });
  return syncing;
}

/** Download a file's bytes from the cloud. */
export async function fetchBlob(path) {
  if (backend.blob) return backend.blob(path);
  const u = await backend.downloadURL(path);
  if (!u) throw new Error(`Couldn't download ${path}`);
  const r = await fetch(u);
  if (!r.ok) throw new Error(`Couldn't download ${path}`);
  return r.blob();
}

export const offlineKey = (loc, sec) => `${(loc || "").toLowerCase()}|${(sec || "").toLowerCase()}`;

/** Keep these files on the device for a crag or sector; downloads what's missing. */
export async function keepCragOffline(loc, sec, files, progress) {
  keepStorage();
  let bytes = 0;
  for (const [i, p] of files.entries()) {
    progress?.(i + 1, files.length);
    let b = await getFile(p);
    if (!b) { b = await fetchBlob(p); }
    await putFile(p, b, "offline");
    bytes += b.size;
  }
  const o = offlineCrags(), key = offlineKey(loc, sec), old = o[key];
  for (const p of old?.files || []) if (!files.includes(p)) await releaseFile(p, "offline");
  o[key] = { loc, sec, files, bytes, saved: new Date().toISOString() };
  setOfflineCrags(o);
  return o[key];
}
export async function dropCragOffline(loc, sec) {
  const o = offlineCrags(), key = offlineKey(loc, sec), e = o[key];
  if (!e) return;
  delete o[key]; setOfflineCrags(o);
  const still = new Set(Object.values(o).flatMap((x) => x.files));
  for (const p of e.files) if (!still.has(p)) await releaseFile(p, "offline");
}
