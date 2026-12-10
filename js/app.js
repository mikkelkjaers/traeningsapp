import { Trainer, HeartRate, SimTrainer, SimHeartRate } from './devices.js';
import { parseWorkout, totalSeconds, stepWatts, describeStep, fmtTime, powerStats, EXAMPLES } from './workout.js';
import { buildFit, rideSummary } from './fit.js';
import { settings, workouts, rides } from './store.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- state ----------
const simMode = new URLSearchParams(location.search).has('sim') || sessionStorage.getItem('ta.sim') === '1';
let trainer, hrm;
const live = { power: null, cad: null, speed: null, hr: null, hrAt: 0, trainerAt: 0 };
let list = workouts.all();
if (!list) { list = EXAMPLES.map((e, i) => ({ id: 'ex' + i, ...e })); workouts.save(list); }
let editing = null;      // workout being edited
let ride = null;         // active ride
let viewing = null;      // ride shown in summary

// ---------- helpers ----------
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms);
}
function ask(text, yes = 'OK') {
  const d = $('#dlg'); $('#dlg-text').textContent = text; $('#dlg-yes').textContent = yes;
  d.returnValue = '';
  d.showModal();
  return new Promise(res => d.addEventListener('close', () => res(d.returnValue === 'yes'), { once: true }));
}
const zoneColor = pct => {
  const v = getComputedStyle(document.documentElement);
  const z = pct < 55 ? 1 : pct < 76 ? 2 : pct < 91 ? 3 : pct < 106 ? 4 : pct < 121 ? 5 : 6;
  return v.getPropertyValue('--z' + z).trim();
};
const ftp = () => settings.ftp;

// Draw a workout profile; optional progress position and actual power trace.
function drawProfile(canvas, steps, opts = {}) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (!W || !H) return;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const c = canvas.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, W, H);
  const f = ftp();
  const total = Math.max(totalSeconds(steps), opts.trace?.length || 0, 1);
  const maxW = Math.max(f * 1.3, ...steps.map(s => Math.max(stepWatts(s, 0, f), stepWatts(s, s.dur, f))), ...(opts.trace || [0])) * 1.05;
  const x = t => t / total * W, y = w => H - Math.min(w, maxW) / maxW * (H - 4);
  let t = 0;
  for (const s of steps) {
    const a = stepWatts(s, 0, f), b = stepWatts(s, s.dur, f);
    c.fillStyle = zoneColor((a + b) / 2 / f * 100);
    c.globalAlpha = opts.pos != null && t + s.dur <= opts.pos ? 0.45 : 0.9;
    c.beginPath(); c.moveTo(x(t), H); c.lineTo(x(t), y(a)); c.lineTo(x(t + s.dur), y(b)); c.lineTo(x(t + s.dur), H); c.closePath(); c.fill();
    t += s.dur;
  }
  c.globalAlpha = 1;
  if (opts.trace?.length) {
    c.strokeStyle = '#ffffff'; c.lineWidth = 1.5; c.beginPath();
    opts.trace.forEach((p, i) => i ? c.lineTo(x(i), y(p)) : c.moveTo(x(i), y(p)));
    c.stroke();
  }
  if (opts.hr?.some(v => v)) {
    const yh = v => H - (Math.min(Math.max(v, 60), 200) - 60) / 140 * (H - 4);
    c.strokeStyle = '#ff4d6d'; c.lineWidth = 1.5; c.beginPath();
    let started = false;
    opts.hr.forEach((v, i) => { if (!v) { started = false; return; } started ? c.lineTo(x(i), yh(v)) : c.moveTo(x(i), yh(v)); started = true; });
    c.stroke();
  }
  if (opts.pos != null) {
    c.fillStyle = '#fff'; c.fillRect(Math.min(x(opts.pos), W - 2), 0, 2, H);
  }
}

// ---------- navigation ----------
function show(view) {
  $$('.view').forEach(v => { v.hidden = v.id !== 'v-' + view; });
  const tab = { train: 'train', workouts: 'workouts', editor: 'workouts', history: 'history', summary: 'history' }[view];
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  window.scrollTo(0, 0);
  if (view === 'train') renderQuick();
  if (view === 'workouts') renderWorkouts();
  if (view === 'history') renderHistory();
}

// ---------- devices ----------
function initDevices() {
  trainer = simMode ? new SimTrainer() : new Trainer();
  hrm = simMode ? new SimHeartRate(trainer) : new HeartRate();
  $('.sim-badge').hidden = !simMode;
  $('[data-act=toggle-sim]').textContent = simMode ? 'Slå simulator fra' : 'Prøv med simulator (uden hometrainer)';
  bindDevice(trainer, '#dev-trainer');
  bindDevice(hrm, '#dev-hr');
  trainer.on('data', d => {
    if (d.power != null) live.power = d.power;
    if (d.cadence != null) live.cad = d.cadence;
    if (d.speed != null) live.speed = d.speed;
    if (d.hr && !hrm.connected) { live.hr = d.hr; live.hrAt = Date.now(); }
    live.trainerAt = Date.now();
    renderLive();
  });
  hrm.on('data', d => { live.hr = d.hr; live.hrAt = Date.now(); renderLive(); });
  trainer.on('warn', m => toast(m));
}

function bindDevice(dev, sel) {
  const el = $(sel), state = el.querySelector('.dev-state'), btn = el.querySelector('button');
  dev.on('status', s => {
    el.classList.toggle('on', s === 'connected');
    el.classList.toggle('wait', s === 'connecting' || s === 'disconnected');
    state.textContent = {
      connecting: 'Forbinder…', connected: dev.name || 'Forbundet',
      disconnected: 'Forbindelsen røg, prøver igen…', off: 'Ikke forbundet',
    }[s];
    btn.textContent = s === 'off' ? 'Forbind' : 'Afbryd';
    if (s === 'connected') { $('#dev-error').hidden = true; if (dev.mode) state.textContent += { ftms: ' · styring OK', fec: ' · styring OK (Tacx)', cps: ' · kun måling' }[dev.mode] || ''; }
    if (s === 'disconnected' && ride) toast('Mistede forbindelsen, prøver igen');
  });
}

async function toggleDevice(dev, all = false) {
  if (dev.connected || dev.wanted) { dev.disconnect(); return; }
  try { await dev.pick(all); }
  catch (e) {
    dev.emit?.('status', 'off');
    const isTrainer = dev === trainer;
    let msg;
    if (e.name === 'NotFoundError') {
      // The picker was closed without choosing (or nothing was found).
      if (!isTrainer) return;
      msg = all ? '' : 'Kunne du ikke se Neo 2 på listen? Træd i pedalerne, så den vågner, og prøv "Vis alle enheder".';
    } else if (e.name === 'NetworkError' || /GATT|connect/i.test(e.message)) {
      msg = 'Kunne ikke oprette forbindelse. Er hometraineren forbundet til noget andet (Garmin-ur, Edge, Zwift, Tacx-app)? Afbryd det og prøv igen.';
    } else if (e.name === 'SecurityError' || e.name === 'NotAllowedError') {
      msg = 'Chrome har ikke lov til at bruge Bluetooth. Giv Chrome adgang til "Enheder i nærheden" i telefonens indstillinger.';
    } else {
      msg = e.message || 'Kunne ikke forbinde';
    }
    if (msg) showDevError(isTrainer ? '#dev-trainer' : '#dev-hr', msg + (e.name && e.name !== 'NotFoundError' ? ` (${e.name})` : ''));
  }
}
function showDevError(sel, msg) {
  const el = $('#dev-error');
  el.textContent = msg; el.hidden = !msg;
}

function fresh(at) { return Date.now() - at < 5000; }
function renderLive() {
  const tOk = fresh(live.trainerAt), hOk = fresh(live.hrAt);
  const v = (x, ok) => ok && x != null ? Math.round(x) : '–';
  $('#l-power').textContent = v(live.power, tOk);
  $('#l-cad').textContent = v(live.cad, tOk);
  $('#l-speed').textContent = tOk && live.speed != null ? live.speed.toFixed(1) : '–';
  $('#l-hr').textContent = v(live.hr, hOk);
  if (ride) {
    $('#r-power').textContent = v(live.power, tOk);
    $('#r-cad').textContent = v(live.cad, tOk);
    $('#r-hr').textContent = v(live.hr, hOk);
  }
}
setInterval(renderLive, 2000);

// ---------- FTP ----------
function setFtp(v) {
  v = Math.max(50, Math.min(600, Math.round(+v || 0)));
  settings.ftp = v; $('#ftp').value = v;
  renderQuick();
}

// ---------- workouts list / editor ----------
function workoutRow(w, i, btn) {
  let steps = [], meta;
  try { steps = parseWorkout(w.text); meta = fmtTime(totalSeconds(steps)); } catch { meta = 'fejl i program'; }
  return `<button class="item" data-i="${i}" data-kind="${btn}">
    <b>${esc(w.name || 'Uden navn')}</b><span class="meta">${meta}</span>
    <canvas data-steps="${i}"></canvas></button>`;
}
function paintRows(container) {
  container.querySelectorAll('canvas[data-steps]').forEach(c => {
    try { drawProfile(c, parseWorkout(list[+c.dataset.steps].text)); } catch { /* skip */ }
  });
}
function renderQuick() {
  const el = $('#quick-list');
  el.innerHTML = list.length ? list.map((w, i) => workoutRow(w, i, 'start')).join('') : '<p class="empty">Ingen programmer endnu. Opret et under Programmer.</p>';
  paintRows(el);
}
function renderWorkouts() {
  const el = $('#workout-list');
  el.innerHTML = list.length ? list.map((w, i) => workoutRow(w, i, 'edit')).join('') : '<p class="empty">Tryk + Nyt for at lave dit første program.</p>';
  paintRows(el);
}

function openEditor(w) {
  editing = w ? { ...w } : { id: 'w' + Date.now(), name: '', text: '' };
  $('#ed-name').value = editing.name;
  $('#ed-text').value = editing.text;
  $('[data-act=delete-workout]').hidden = !w;
  show('editor');
  updatePreview();
}
function updatePreview() {
  const text = $('#ed-text').value;
  try {
    const steps = parseWorkout(text);
    $('#ed-error').textContent = '';
    $('#ed-total').textContent = steps.length ? `${fmtTime(totalSeconds(steps))} · ${steps.length} trin` : 'Tomt program';
    drawProfile($('#ed-chart'), steps);
    return steps;
  } catch (e) {
    $('#ed-error').textContent = e.message;
    return null;
  }
}
function saveWorkout() {
  editing.name = $('#ed-name').value.trim() || 'Uden navn';
  editing.text = $('#ed-text').value.trim();
  const steps = updatePreview();
  if (!steps || !steps.length) { toast('Programmet har en fejl eller er tomt'); return null; }
  const i = list.findIndex(w => w.id === editing.id);
  if (i >= 0) list[i] = editing; else list.unshift(editing);
  workouts.save(list);
  toast('Gemt');
  return editing;
}
function insertChip(txt) {
  const ta = $('#ed-text');
  const v = ta.value.replace(/\s+$/, '');
  ta.value = (v ? v + '\n' : '') + txt;
  updatePreview();
}

// ---------- ride ----------
async function startRide(workout, freeWatt) {
  if (!trainer.connected) {
    const go = await ask('Hometraineren er ikke forbundet. Vil du forbinde nu?', 'Forbind');
    if (!go) return;
    await toggleDevice(trainer);
    if (!trainer.connected) return;
  }
  const steps = workout ? parseWorkout(workout.text) : [];
  ride = {
    id: 'r' + Date.now(), name: workout ? workout.name : 'Fri kørsel', start: Date.now(), ftp: ftp(),
    steps, free: !workout, freeWatt: Math.round(freeWatt || 150), offset: 0,
    pos: 0, samples: [], laps: [], dist: 0, paused: false, lastStep: -1, done: false, finished: false,
  };
  document.body.classList.add('riding');
  show('run');
  $('#r-skip').hidden = ride.free;
  $('#r-banner').hidden = true;
  $('#r-pause').textContent = 'Pause';
  keepAwake();
  ride.last = Date.now();
  ride.timer = setInterval(rideLoop, 250);
  applyTarget();
  renderRun();
}

function currentStep() {
  let t = 0;
  for (let i = 0; i < ride.steps.length; i++) {
    const s = ride.steps[i];
    if (ride.pos < t + s.dur) return { i, s, into: ride.pos - t, left: t + s.dur - ride.pos };
    t += s.dur;
  }
  return null;
}
function targetNow() {
  if (ride.free || ride.finished) return Math.max(0, ride.freeWatt + ride.offset);
  const cs = currentStep();
  return cs ? Math.max(0, stepWatts(cs.s, cs.into, ride.ftp) + ride.offset) : ride.freeWatt;
}
function applyTarget() { trainer.setTarget(targetNow()); }

function rideLoop() {
  const now = Date.now();
  while (now - ride.last >= 1000) {
    ride.last += 1000;
    if (!ride.paused) tick(ride.last);
  }
}
function tick(t) {
  const sp = fresh(live.trainerAt) ? live.speed : 0;
  ride.dist += (sp || 0) / 3.6;
  ride.samples.push({
    t, power: fresh(live.trainerAt) ? live.power ?? 0 : 0, cad: fresh(live.trainerAt) ? live.cad : null,
    hr: fresh(live.hrAt) ? live.hr : null, speed: sp, dist: Math.round(ride.dist * 100) / 100,
  });
  if (!ride.free && !ride.finished) {
    const cs = currentStep();
    if (cs && cs.i !== ride.lastStep) {
      if (ride.lastStep >= 0) ride.laps.push(ride.samples.length - 1);
      ride.lastStep = cs.i;
    }
    ride.pos += 1;
    if (ride.pos >= totalSeconds(ride.steps)) finishProgram();
  }
  applyTarget();
  renderRun();
  if (ride.samples.length % 30 === 0) saveRide(false);
}
function finishProgram() {
  ride.finished = true;
  const last = ride.steps[ride.steps.length - 1];
  ride.freeWatt = last ? stepWatts(last, last.dur, ride.ftp) : ride.freeWatt;
  ride.laps.push(ride.samples.length);
  const b = $('#r-banner'); b.className = 'run-banner'; b.hidden = false;
  b.textContent = 'Programmet er færdigt. Kør videre frit, eller tryk Stop.';
  $('#r-skip').hidden = true;
  beep();
}
function beep() {
  try {
    const a = new (window.AudioContext || window.webkitAudioContext)();
    const o = a.createOscillator(); o.frequency.value = 880; o.connect(a.destination);
    o.start(); o.stop(a.currentTime + 0.2);
  } catch { /* no audio */ }
  navigator.vibrate?.(200);
}

function renderRun() {
  if (!ride) return;
  const elapsed = ride.samples.length;
  $('#r-total').textContent = fmtTime(elapsed);
  $('#r-target').textContent = targetNow();
  $('#r-offset').textContent = ride.offset ? (ride.offset > 0 ? '+' : '') + ride.offset + ' W' : '';
  if (ride.free || ride.finished) {
    $('#r-step').textContent = ride.free ? 'Fri kørsel' : 'Efter programmet';
    $('#r-left').textContent = fmtTime(elapsed);
    $('#r-left-lbl').textContent = 'samlet tid';
    $('#r-next').textContent = '';
  } else {
    const cs = currentStep();
    if (cs) {
      $('#r-step').textContent = `Trin ${cs.i + 1}/${ride.steps.length} · ${describeStep(cs.s)}`;
      $('#r-left').textContent = fmtTime(cs.left);
      $('#r-left-lbl').textContent = `tilbage af trinnet · ${fmtTime(totalSeconds(ride.steps) - ride.pos)} i alt`;
      const n = ride.steps[cs.i + 1];
      $('#r-next').textContent = n ? `Næste: ${fmtTime(n.dur)} ved ${stepWatts(n, 0, ride.ftp) + ride.offset} W` : 'Sidste trin';
      if (cs.left <= 3 && cs.left > 0) navigator.vibrate?.(60);
    }
  }
  const trace = ride.samples.map(s => s.power);
  drawProfile($('#r-chart'), ride.free ? [{ dur: Math.max(600, elapsed), unit: 'w', from: ride.freeWatt, to: ride.freeWatt }] : ride.steps,
    { pos: ride.free ? elapsed : ride.pos, trace: ride.free ? trace : null });
  renderLive();
}

function adjust(d) {
  if (ride.free || ride.finished) ride.freeWatt = Math.max(0, ride.freeWatt + d);
  else ride.offset += d;
  applyTarget(); renderRun();
}
function togglePause() {
  ride.paused = !ride.paused;
  $('#r-pause').textContent = ride.paused ? 'Fortsæt' : 'Pause';
  const b = $('#r-banner');
  if (ride.paused) { b.className = 'run-banner pause'; b.textContent = 'Pause. Tiden står stille.'; b.hidden = false; }
  else { b.hidden = !ride.finished; if (ride.finished) { b.className = 'run-banner'; b.textContent = 'Programmet er færdigt. Kør videre frit, eller tryk Stop.'; } ride.last = Date.now(); }
}
function skipStep() {
  const cs = currentStep();
  if (!cs) return;
  ride.pos += cs.left;
  if (ride.pos >= totalSeconds(ride.steps)) finishProgram();
  applyTarget(); renderRun();
}
async function stopRide() {
  const wasPaused = ride.paused;
  if (!wasPaused) togglePause();
  const ok = await ask('Stop og gem turen?', 'Stop');
  if (!ok) { if (!wasPaused) togglePause(); return; }
  clearInterval(ride.timer);
  trainer.setTarget(Math.round(ride.ftp * 0.4));
  releaseWake();
  document.body.classList.remove('riding');
  const r = ride; ride = null;
  if (r.samples.length < 10) { await rides.del(r.id); toast('For kort tur, ikke gemt'); show('train'); return; }
  const saved = await saveRide(true, r);
  openSummary(saved);
}

function finalize(r) {
  const st = rideSummary(r.samples);
  const ps = powerStats(r.samples.map(s => s.power || 0), r.ftp);
  return {
    id: r.id, name: r.name, start: r.start, ftp: r.ftp, steps: r.steps, free: r.free,
    samples: r.samples, laps: r.laps, done: true,
    summary: { ...st, ...ps, secs: r.samples.length, dist: r.samples[r.samples.length - 1]?.dist || 0 },
    np: ps.np, if: ps.if, tss: ps.tss,
  };
}
async function saveRide(done, r = ride) {
  const rec = done ? finalize(r) : { id: r.id, name: r.name, start: r.start, ftp: r.ftp, steps: r.steps, free: r.free, samples: r.samples, laps: r.laps, done: false };
  try { await rides.put(rec); } catch (e) { toast('Kunne ikke gemme turen: ' + e.message); }
  return rec;
}

// Keep the screen on while riding.
let wakeLock = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed */ } }
function releaseWake() { wakeLock?.release?.(); wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (ride && document.visibilityState === 'visible') keepAwake(); });
window.addEventListener('beforeunload', e => { if (ride) { saveRide(false); e.preventDefault(); e.returnValue = ''; } });

// ---------- history / summary ----------
async function renderHistory() {
  const all = (await rides.list()).filter(r => r.summary);
  const el = $('#ride-list');
  if (!all.length) { el.innerHTML = '<p class="empty">Ingen ture endnu. Når du stopper en tur, lander den her.</p>'; return; }
  const n = v => v != null && v > 0 ? Math.round(v) : '–';
  const day = 86400000, now = Date.now();
  const totals = days => {
    const rs = all.filter(r => r.start > now - days * day);
    return {
      count: rs.length, secs: rs.reduce((a, r) => a + r.summary.secs, 0),
      tss: rs.reduce((a, r) => a + (r.summary.tss || 0), 0), kj: rs.reduce((a, r) => a + (r.summary.kj || 0), 0),
    };
  };
  const box = (title, t) => `<div class="tot"><div class="k">${title}</div>
    <div class="v">${t.count} ${t.count === 1 ? 'tur' : 'ture'}</div>
    <div class="muted">${fmtTime(t.secs)} · ${Math.round(t.tss)} TSS · ${Math.round(t.kj)} kJ</div></div>`;

  // Training time per week, last 8 weeks (weeks start Monday).
  const monday = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x.getTime(); };
  const thisWeek = monday(now);
  const weeks = Array.from({ length: 8 }, (_, i) => {
    const from = new Date(thisWeek); from.setDate(from.getDate() - (7 - i) * 7);
    const f = from.getTime(), to = new Date(from); to.setDate(to.getDate() + 7);
    const rs = all.filter(r => r.start >= f && r.start < to.getTime());
    return { from, secs: rs.reduce((a, r) => a + r.summary.secs, 0), tss: rs.reduce((a, r) => a + (r.summary.tss || 0), 0) };
  });
  const maxS = Math.max(...weeks.map(w => w.secs), 1);
  const weekHtml = `<div class="card weeks"><div class="k">Træningstid pr. uge</div><div class="wbars">${weeks.map(w =>
    `<div class="wb"><span class="wv">${w.secs ? Math.round(w.secs / 60) + 'm' : ''}</span><i style="height:${Math.max(2, w.secs / maxS * 100)}%"></i>
     <span class="wl">${w.from.getDate()}/${w.from.getMonth() + 1}</span></div>`).join('')}</div></div>`;

  let month = '';
  const rows = all.map(r => {
    const s = r.summary, d = new Date(r.start);
    const m = d.toLocaleDateString('da-DK', { month: 'long', year: 'numeric' });
    const head = m !== month ? `<h2 class="month">${m}</h2>` : '';
    month = m;
    return head + `<button class="item ride" data-ride="${esc(r.id)}">
      <b>${esc(r.name)}</b><span class="meta">${fmtTime(s.secs)}</span>
      <span class="meta when">${d.toLocaleDateString('da-DK', { weekday: 'short', day: 'numeric', month: 'short' })} kl. ${d.toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' })}</span>
      <span class="nums"><span><b>${n(s.avgPower)}</b> W</span><span><b>${n(s.np)}</b> NP</span><span><b>${n(s.tss)}</b> TSS</span><span class="hrc"><b>${n(s.avgHr)}</b> puls</span><span><b>${n(s.avgCad)}</b> rpm</span></span>
    </button>`;
  }).join('');
  el.innerHTML = `<div class="tots">${box('Sidste 7 dage', totals(7))}${box('Sidste 30 dage', totals(30))}</div>${weekHtml}${rows}`;
}

function openSummary(r) {
  viewing = r;
  const s = r.summary;
  $('#s-title').textContent = r.name;
  $('#s-date').textContent = new Date(r.start).toLocaleString('da-DK', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const n = v => v != null ? Math.round(v) : '–';
  const items = [
    ['Tid', fmtTime(s.secs)], ['Distance', (s.dist / 1000).toFixed(1) + ' km'], ['Arbejde', Math.round(s.kj) + ' kJ'],
    ['Gns watt', n(s.avgPower) + ' W'], ['Maks watt', n(s.maxPower) + ' W'], ['NP', n(s.np) + ' W'],
    ['Gns puls', n(s.avgHr)], ['Maks puls', n(s.maxHr)], ['TSS', n(s.tss)],
    ['Gns kadence', n(s.avgCad)], ['Maks kadence', n(s.maxCad)], ['IF', s.if ? s.if.toFixed(2) : '–'],
  ];
  $('#s-stats').innerHTML = items.map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');
  $('#s-share').hidden = !navigator.canShare;
  show('summary');
  const steps = r.free || !r.steps.length ? [{ dur: s.secs, unit: 'w', from: 0, to: 0 }] : r.steps;
  drawProfile($('#s-chart'), steps, { trace: r.samples.map(x => x.power), hr: r.samples.map(x => x.hr) });
}

function fitFile(r) {
  const bytes = buildFit(r);
  const d = new Date(r.start);
  const p = x => String(x).padStart(2, '0');
  const name = `traening-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.fit`;
  return new File([bytes], name, { type: 'application/octet-stream' });
}
function downloadFit() {
  const f = fitFile(viewing);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(f); a.download = f.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast('FIT-filen er gemt i Downloads');
}
async function shareFit() {
  const f = fitFile(viewing);
  if (navigator.canShare?.({ files: [f] })) {
    try { await navigator.share({ files: [f], title: viewing.name }); } catch (e) { if (e.name !== 'AbortError') toast('Deling fejlede, brug Gem FIT-fil'); }
  } else downloadFit();
}

// Rides left unfinished (app closed mid-ride) get finalized on start.
async function recoverRides() {
  try {
    for (const r of await rides.list()) {
      if (!r.done) {
        if (r.samples.length >= 10) { await rides.put(finalize(r)); toast('En afbrudt tur blev gemt i Historik'); }
        else await rides.del(r.id);
      }
    }
  } catch { /* IndexedDB unavailable */ }
}

// ---------- events ----------
document.addEventListener('click', async e => {
  const tab = e.target.closest('[data-tab]');
  if (tab) return show(tab.dataset.tab);
  const chip = e.target.closest('[data-ins]');
  if (chip) return insertChip(chip.dataset.ins);
  const item = e.target.closest('.item');
  if (item?.dataset.kind === 'start') return startRide(list[+item.dataset.i]);
  if (item?.dataset.kind === 'edit') return openEditor(list[+item.dataset.i]);
  if (item?.dataset.ride) return openSummary(await rides.get(item.dataset.ride));
  const act = e.target.closest('[data-act]')?.dataset.act;
  switch (act) {
    case 'connect-trainer': return toggleDevice(trainer);
    case 'connect-hr': return toggleDevice(hrm);
    case 'connect-trainer-all': if (trainer.connected) trainer.disconnect(); return toggleDevice(trainer, true);
    case 'ftp-': return setFtp(ftp() - 5);
    case 'ftp+': return setFtp(ftp() + 5);
    case 'start-free': return startRide(null, +$('#free-watt').value);
    case 'toggle-sim':
      sessionStorage.setItem('ta.sim', simMode ? '0' : '1');
      location.href = location.pathname; return;
    case 'new-workout': return openEditor(null);
    case 'back-workouts': return show('workouts');
    case 'save-workout': if (saveWorkout()) show('workouts'); return;
    case 'save-start': { const w = saveWorkout(); if (w) startRide(w); return; }
    case 'delete-workout':
      if (await ask(`Slet "${editing.name || 'programmet'}"?`, 'Slet')) {
        list = list.filter(w => w.id !== editing.id); workouts.save(list); show('workouts');
      }
      return;
    case 'minus': return adjust(-10);
    case 'plus': return adjust(10);
    case 'pause': return togglePause();
    case 'skip': return skipStep();
    case 'stop': return stopRide();
    case 'back-history': return show('history');
    case 'download-fit': return downloadFit();
    case 'share-fit': return shareFit();
    case 'delete-ride':
      if (await ask('Slet denne tur?', 'Slet')) { await rides.del(viewing.id); show('history'); }
      return;
  }
});
$('#ftp').addEventListener('change', e => setFtp(e.target.value));
$('#ed-text').addEventListener('input', updatePreview);
window.addEventListener('resize', () => { if (!$('#v-editor').hidden) updatePreview(); if (ride) renderRun(); });

// ---------- start ----------
initDevices();
$('#ftp').value = ftp();
if (!navigator.bluetooth && !simMode) toast('Bluetooth virker kun i Chrome på Android. Simulator kan bruges til at prøve appen.', 6000);
recoverRides();
show('train');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
