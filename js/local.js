// On-device storage (IndexedDB): files kept offline (crag guides) and files waiting to upload (the outbox).
// Small bookkeeping lives in localStorage so the rest of the app can read it synchronously.

const DB = "logbook-local", STORE = "files";
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(STORE, mode), s = t.objectStore(STORE);
    let out; const r = fn(s);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => ok(out);
    t.onerror = t.onabort = () => no(t.error);
  });
}

const prefix = () => (new URLSearchParams(location.search).has("demo") ? "demo:" : "");
const k = (path) => prefix() + path;

/** Store a file under its logbook path. `why` is "offline" (kept for a crag) or "outbox" (waiting to upload). */
export async function putFile(path, blob, why) {
  const cur = await getRec(path);
  const tags = [...new Set([...(cur?.tags || []), why])];
  await tx("readwrite", (s) => s.put({ blob, type: blob.type, tags, size: blob.size, saved: Date.now() }, k(path)));
  urls.delete(path);
}
const getRec = (path) => tx("readonly", (s) => s.get(k(path))).catch(() => null);
export async function getFile(path) { return (await getRec(path))?.blob || null; }
export const hasFile = async (path) => !!(await getRec(path));
/** Drop one reason for keeping a file; the file goes when nothing needs it any more. */
export async function releaseFile(path, why) {
  const cur = await getRec(path); if (!cur) return;
  const tags = cur.tags.filter((t) => t !== why);
  await tx("readwrite", (s) => (tags.length ? s.put({ ...cur, tags }, k(path)) : s.delete(k(path))));
  if (!tags.length) { const u = urls.get(path); if (u) URL.revokeObjectURL(u); urls.delete(path); }
}

// object URLs for files on the device (shown instead of the cloud copy, also when offline)
const urls = new Map();
export async function localURL(path) {
  if (!path) return null;
  if (urls.has(path)) return urls.get(path);
  const b = await getFile(path).catch(() => null);
  if (!b) return null;
  const u = URL.createObjectURL(b);
  urls.set(path, u);
  return u;
}

/** Ask iOS / the browser not to clear our storage when space runs low. */
export async function keepStorage() {
  try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch {}
}
export async function usage() {
  try { return await navigator.storage.estimate(); } catch { return null; }
}

// ---- crags kept offline: { "<loc>|<sec>": { loc, sec, files: [paths], bytes, saved } }
const OFF = () => (prefix() ? "logbook.demo.offline" : "logbook.offline");
export const offlineCrags = () => { try { return JSON.parse(localStorage.getItem(OFF()) || "{}"); } catch { return {}; } };
export const setOfflineCrags = (o) => localStorage.setItem(OFF(), JSON.stringify(o));

// ---- outbox: outings saved without a connection. [{ id, item, files: [{path, type}], time }]
const OUT = () => (prefix() ? "logbook.demo.outbox" : "logbook.outbox");
export const outbox = () => { try { return JSON.parse(localStorage.getItem(OUT()) || "[]"); } catch { return []; } };
export const setOutbox = (l) => localStorage.setItem(OUT(), JSON.stringify(l));
export const isQueued = (id) => outbox().some((e) => e.id === id);
