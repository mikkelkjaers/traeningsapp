// Workout text format, one step per line or separated by commas:
//   10m 50%          10 minutes at 50% of FTP
//   30s 300w         30 seconds at 300 watt
//   8m 50-75%        ramp from 50% to 75%
//   5x(3m 110%, 2m 55%)   repeat block
// Durations: 1h, 10m, 30s, 1m30s, 1:30.

const DUR = /^(?:(\d+(?:[.,]\d+)?)h)?(?:(\d+(?:[.,]\d+)?)(?:m|min))?(?:(\d+)(?:s|sek|sec))?$/i;

function parseDur(tok) {
  const clock = tok.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (clock) {
    return clock[3] != null ? (+clock[1]) * 3600 + (+clock[2]) * 60 + (+clock[3]) : (+clock[1]) * 60 + (+clock[2]);
  }
  const m = tok.match(DUR);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const n = s => s ? parseFloat(s.replace(',', '.')) : 0;
  return Math.round(n(m[1]) * 3600 + n(m[2]) * 60 + n(m[3]));
}

function parseTarget(tok) {
  const m = tok.match(/^(\d+(?:[.,]\d+)?)(%|w)?(?:-(\d+(?:[.,]\d+)?)(%|w)?)?$/i);
  if (!m) return null;
  const unit = (m[2] || m[4] || '').toLowerCase();
  if (!unit) return null;
  if (m[2] && m[4] && m[2].toLowerCase() !== m[4].toLowerCase()) return null;
  const from = parseFloat(m[1].replace(',', '.'));
  const to = m[3] ? parseFloat(m[3].replace(',', '.')) : from;
  return { unit: unit === '%' ? '%' : 'w', from, to };
}

function parseStep(text) {
  const toks = text.trim().replace(/\s*-\s*/g, '-').replace(/(\d)\s+(%|w\b)/gi, '$1$2').split(/\s+/).filter(Boolean);
  let dur = null, target = null;
  for (const t of toks) {
    const d = parseDur(t);
    if (d != null && dur == null) { dur = d; continue; }
    const g = parseTarget(t);
    if (g && !target) { target = g; continue; }
    throw new Error(`Forstår ikke "${t}"`);
  }
  if (dur == null) throw new Error(`Mangler tid i "${text.trim()}"`);
  if (!target) throw new Error(`Mangler watt eller % i "${text.trim()}"`);
  if (dur <= 0) throw new Error(`Tiden skal være over 0 i "${text.trim()}"`);
  return { dur, ...target };
}

// Split on commas/newlines/semicolons that are not inside parentheses.
function splitTop(text) {
  const parts = []; let depth = 0, cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (depth < 0) throw new Error('For mange ")"');
    if (depth === 0 && /[,;\n]/.test(ch)) { parts.push(cur); cur = ''; } else cur += ch;
  }
  if (depth !== 0) throw new Error('Mangler ")"');
  parts.push(cur);
  return parts.map(p => p.trim()).filter(Boolean);
}

export function parseWorkout(text) {
  const steps = [];
  for (const part of splitTop(text || '')) {
    const rep = part.match(/^(\d+)\s*x\s*\((.*)\)$/is);
    if (rep) {
      const inner = parseWorkout(rep[2]);
      const n = +rep[1];
      if (n < 1 || n > 100) throw new Error('Antal gentagelser skal være 1-100');
      for (let i = 0; i < n; i++) inner.forEach(s => steps.push({ ...s }));
    } else {
      steps.push(parseStep(part));
    }
  }
  return steps;
}

export function totalSeconds(steps) { return steps.reduce((a, s) => a + s.dur, 0); }

// Target watt for a step at `t` seconds into it.
export function stepWatts(step, t, ftp) {
  const f = step.dur > 0 ? Math.min(1, Math.max(0, t / step.dur)) : 0;
  const v = step.from + (step.to - step.from) * f;
  return Math.round(step.unit === '%' ? v * ftp / 100 : v);
}

export function describeStep(s) {
  const u = s.unit === '%' ? '%' : ' W';
  return s.from === s.to ? `${s.from}${u}` : `${s.from}–${s.to}${u}`;
}

export function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  const p = n => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

// Normalized power, intensity factor and TSS from 1 s power samples.
export function powerStats(powers, ftp) {
  if (!powers.length) return { np: 0, if: 0, tss: 0 };
  const roll = [];
  let sum = 0;
  for (let i = 0; i < powers.length; i++) {
    sum += powers[i];
    if (i >= 30) sum -= powers[i - 30];
    if (i >= 29) roll.push(sum / 30);
  }
  const src = roll.length ? roll : [powers.reduce((a, b) => a + b, 0) / powers.length];
  const np = Math.pow(src.reduce((a, v) => a + v ** 4, 0) / src.length, 0.25);
  const intf = ftp ? np / ftp : 0;
  const tss = ftp ? (powers.length * np * intf) / (ftp * 3600) * 100 : 0;
  return { np: Math.round(np), if: Math.round(intf * 100) / 100, tss: Math.round(tss) };
}

export const EXAMPLES = [
  { name: 'Sweet spot 3x10', text: '10m 45-65%\n3x(10m 90%, 5m 55%)\n5m 50%' },
  { name: 'VO2 max 5x3', text: '12m 45-70%\n5x(3m 115%, 3m 50%)\n8m 50%' },
  { name: 'Tempo 45 min', text: '10m 50-70%\n30m 80%\n5m 50%' },
];
