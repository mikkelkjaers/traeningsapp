// Minimal FIT activity file writer (indoor cycling).
// Messages: file_id, event start, records, laps, event stop, session, activity.

const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z in unix seconds

const T = { enum: [0x00, 1], u8: [0x02, 1], u16: [0x84, 2], u32: [0x86, 4], u32z: [0x8c, 4] };
const INVALID = { enum: 0xff, u8: 0xff, u16: 0xffff, u32: 0xffffffff, u32z: 0 };

const CRC_TABLE = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];

export function crc16(bytes, crc = 0) {
  for (const b of bytes) {
    let tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[b & 0xf];
    tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf];
  }
  return crc;
}

// Message layouts: [globalNum, [[fieldNum, type, key], ...]]
const MSG = {
  file_id: [0, [[0, 'enum', 'type'], [1, 'u16', 'manufacturer'], [2, 'u16', 'product'], [3, 'u32z', 'serial'], [4, 'u32', 'time']]],
  event: [21, [[253, 'u32', 'ts'], [0, 'enum', 'event'], [1, 'enum', 'type']]],
  record: [20, [[253, 'u32', 'ts'], [3, 'u8', 'hr'], [4, 'u8', 'cad'], [7, 'u16', 'power'], [5, 'u32', 'dist'], [6, 'u16', 'speed']]],
  lap: [19, [[253, 'u32', 'ts'], [254, 'u16', 'index'], [0, 'enum', 'event'], [1, 'enum', 'type'], [2, 'u32', 'start'],
    [7, 'u32', 'elapsed'], [8, 'u32', 'timer'], [9, 'u32', 'dist'], [11, 'u16', 'kcal'], [13, 'u16', 'avgSpeed'], [14, 'u16', 'maxSpeed'],
    [15, 'u8', 'avgHr'], [16, 'u8', 'maxHr'], [17, 'u8', 'avgCad'], [18, 'u8', 'maxCad'], [19, 'u16', 'avgPower'], [20, 'u16', 'maxPower'],
    [24, 'enum', 'trigger'], [25, 'enum', 'sport'], [39, 'enum', 'subSport']]],
  session: [18, [[253, 'u32', 'ts'], [254, 'u16', 'index'], [0, 'enum', 'event'], [1, 'enum', 'type'], [2, 'u32', 'start'],
    [5, 'enum', 'sport'], [6, 'enum', 'subSport'], [7, 'u32', 'elapsed'], [8, 'u32', 'timer'], [9, 'u32', 'dist'], [11, 'u16', 'kcal'],
    [14, 'u16', 'avgSpeed'], [15, 'u16', 'maxSpeed'], [16, 'u8', 'avgHr'], [17, 'u8', 'maxHr'], [18, 'u8', 'avgCad'], [19, 'u8', 'maxCad'],
    [20, 'u16', 'avgPower'], [21, 'u16', 'maxPower'], [25, 'u16', 'firstLap'], [26, 'u16', 'numLaps'],
    [34, 'u16', 'np'], [35, 'u16', 'tss'], [36, 'u16', 'if'], [45, 'u16', 'ftp']]],
  activity: [34, [[253, 'u32', 'ts'], [0, 'u32', 'timer'], [1, 'u16', 'numSessions'], [2, 'enum', 'type'], [3, 'enum', 'event'], [4, 'enum', 'eventType'], [5, 'u32', 'local']]],
};

class Writer {
  constructor() { this.buf = new Uint8Array(1 << 16); this.len = 0; this.local = {}; this.nextLocal = 0; }
  grow(n) {
    if (this.len + n <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.len + n));
    b.set(this.buf.subarray(0, this.len)); this.buf = b;
  }
  byte(v) { this.grow(1); this.buf[this.len++] = v & 0xff; }
  val(type, v) {
    const size = T[type][1];
    if (v == null || Number.isNaN(v)) v = INVALID[type];
    v = Math.max(0, Math.round(v));
    for (let i = 0; i < size; i++) this.byte(Math.floor(v / 2 ** (8 * i)));
  }
  write(name, data) {
    const [num, fields] = MSG[name];
    if (this.local[name] == null) {
      const l = this.local[name] = this.nextLocal++;
      this.byte(0x40 | l); this.byte(0); this.byte(0);
      this.byte(num & 0xff); this.byte(num >> 8);
      this.byte(fields.length);
      for (const [f, t] of fields) { this.byte(f); this.byte(T[t][1]); this.byte(T[t][0]); }
    }
    this.byte(this.local[name]);
    for (const [, t, k] of fields) this.val(t, data[k]);
  }
}

const fitTime = ms => Math.floor(ms / 1000) - FIT_EPOCH;

function stats(samples) {
  const pick = k => samples.map(s => s[k]).filter(v => v != null && v > 0);
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const max = a => a.length ? Math.max(...a) : null;
  const p = samples.map(s => s.power || 0), hr = pick('hr'), cad = pick('cad'), sp = pick('speed');
  return {
    avgPower: avg(p), maxPower: max(p), avgHr: avg(hr), maxHr: max(hr),
    avgCad: avg(cad), maxCad: max(cad), avgSpeed: avg(sp), maxSpeed: max(sp),
    kj: p.reduce((a, b) => a + b, 0) / 1000,
  };
}

// ride: { start: ms, samples: [{t: ms, power, hr, cad, speed(km/h), dist(m)}], laps: [sampleIndex...], ftp, np, if, tss }
export function buildFit(ride) {
  const s = ride.samples;
  if (!s.length) throw new Error('Ingen data at gemme');
  const w = new Writer();
  const start = fitTime(ride.start);
  const end = fitTime(s[s.length - 1].t);
  const scaled = st => ({
    avgPower: st.avgPower, maxPower: st.maxPower, avgHr: st.avgHr, maxHr: st.maxHr, avgCad: st.avgCad, maxCad: st.maxCad,
    avgSpeed: st.avgSpeed != null ? st.avgSpeed / 3.6 * 1000 : null, maxSpeed: st.maxSpeed != null ? st.maxSpeed / 3.6 * 1000 : null,
    kcal: st.kj, // cycling: kJ of work is roughly kcal burned
  });

  w.write('file_id', { type: 4, manufacturer: 255, product: 1, serial: (ride.start / 1000) >>> 0, time: start });
  w.write('event', { ts: start, event: 0, type: 0 });

  for (const r of s) {
    w.write('record', {
      ts: fitTime(r.t), hr: r.hr || null, cad: r.cad ?? null, power: r.power ?? null,
      dist: r.dist != null ? r.dist * 100 : null, speed: r.speed != null ? r.speed / 3.6 * 1000 : null,
    });
  }

  // Laps: boundaries are sample indexes where a new lap starts.
  const bounds = [0, ...(ride.laps || []).filter(i => i > 0 && i < s.length), s.length];
  const uniq = [...new Set(bounds)].sort((a, b) => a - b);
  let lapCount = 0;
  for (let i = 0; i < uniq.length - 1; i++) {
    const part = s.slice(uniq[i], uniq[i + 1]);
    if (!part.length) continue;
    const st = scaled(stats(part));
    const ls = fitTime(part[0].t), le = fitTime(part[part.length - 1].t);
    const d0 = uniq[i] > 0 ? (s[uniq[i] - 1].dist || 0) : 0;
    const secs = part.length;
    w.write('lap', {
      ts: le, index: lapCount++, event: 9, type: 1, start: ls, elapsed: (le - ls + 1) * 1000, timer: secs * 1000,
      dist: ((part[part.length - 1].dist || 0) - d0) * 100, trigger: i === uniq.length - 2 ? 7 : 0, sport: 2, subSport: 6, ...st,
    });
  }

  w.write('event', { ts: end, event: 0, type: 4 });

  const all = scaled(stats(s));
  const timer = s.length * 1000;
  w.write('session', {
    ts: end, index: 0, event: 8, type: 1, start, sport: 2, subSport: 6, elapsed: (end - start + 1) * 1000, timer,
    dist: (s[s.length - 1].dist || 0) * 100, firstLap: 0, numLaps: lapCount, ...all,
    np: ride.np || null, tss: ride.tss != null ? ride.tss * 10 : null, if: ride.if ? ride.if * 1000 : null, ftp: ride.ftp || null,
  });
  const tzOffset = -new Date(ride.start).getTimezoneOffset() * 60;
  w.write('activity', { ts: end, timer, numSessions: 1, type: 0, event: 26, eventType: 1, local: end + tzOffset });

  // Header + data + CRC
  const data = w.buf.subarray(0, w.len);
  const out = new Uint8Array(14 + data.length + 2);
  const dv = new DataView(out.buffer);
  out[0] = 14; out[1] = 0x20;
  dv.setUint16(2, 2132, true);
  dv.setUint32(4, data.length, true);
  out.set([0x2e, 0x46, 0x49, 0x54], 8); // ".FIT"
  dv.setUint16(12, crc16(out.subarray(0, 12)), true);
  out.set(data, 14);
  dv.setUint16(14 + data.length, crc16(out.subarray(0, 14 + data.length)), true);
  return out;
}

export function rideSummary(samples) { return stats(samples); }
