// Everything is stored on the phone: settings and workouts in localStorage,
// rides (with 1 s samples) in IndexedDB.

const KEY = { ftp: 'ta.ftp', workouts: 'ta.workouts' };

function readJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function writeJSON(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { console.warn('save failed', e); }
}

export const settings = {
  get ftp() { return readJSON(KEY.ftp, 200); },
  set ftp(v) { writeJSON(KEY.ftp, Math.round(v)); },
};

export const workouts = {
  all() { return readJSON(KEY.workouts, null); },
  save(list) { writeJSON(KEY.workouts, list); },
};

let dbp = null;
function db() {
  dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('traeningsapp', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('rides', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
function tx(mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction('rides', mode);
    const out = fn(t.objectStore('rides'));
    t.oncomplete = () => res(out?.result ?? out);
    t.onerror = () => rej(t.error);
  }));
}

export const rides = {
  put: ride => tx('readwrite', s => s.put(ride)),
  get: id => tx('readonly', s => s.get(id)),
  del: id => tx('readwrite', s => s.delete(id)),
  async list() {
    const all = await tx('readonly', s => s.getAll());
    return all.sort((a, b) => b.start - a.start);
  },
};
