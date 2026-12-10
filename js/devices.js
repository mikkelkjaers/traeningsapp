// Bluetooth devices: Tacx Neo 2 via FTMS, heart rate belt via the standard
// Heart Rate service, and a simulator that behaves like both.

const FTMS = 0x1826;
const BIKE_DATA = 0x2ad2;
const CONTROL_POINT = 0x2ad9;
const CPS = 0x1818;           // Cycling Power service (read-only fallback)
const CPS_MEASURE = 0x2a63;
const FEC = '6e40fec1-b5a3-f393-e0a9-e50e24dcca9e';     // Tacx FE-C over Bluetooth
const FEC_RX = '6e40fec2-b5a3-f393-e0a9-e50e24dcca9e';  // notifications from trainer
const FEC_TX = '6e40fec3-b5a3-f393-e0a9-e50e24dcca9e';  // writes to trainer
const TRAINER_SERVICES = [FTMS, CPS, FEC, 'device_information'];

// FE-C message from Tacx (A4 len 4E chan page[8] checksum). Exported for tests.
export function parseFecMessage(dv) {
  if (dv.byteLength < 13 || dv.getUint8(0) !== 0xa4) return null;
  const p = o => dv.getUint8(4 + o);
  const page = p(0);
  if (page === 0x10) {                                   // general FE data
    const speed = (p(4) | (p(5) << 8)) * 0.0036;          // 0.001 m/s -> km/h
    const out = { speed: Math.round(speed * 100) / 100 };
    if (p(6) !== 0xff && p(6) > 0) out.hr = p(6);
    return out;
  }
  if (page === 0x19) {                                   // trainer data
    const out = { power: p(5) | ((p(6) & 0x0f) << 8) };
    if (p(2) !== 0xff) out.cadence = p(2);
    return out;
  }
  return null;
}

export function fecTargetPower(watts) {
  const q = Math.round(watts * 4);
  const msg = [0xa4, 0x09, 0x4f, 0x05, 0x31, 0xff, 0xff, 0xff, 0xff, 0xff, q & 0xff, (q >> 8) & 0xff];
  msg.push(msg.reduce((a, b) => a ^ b, 0));
  return new Uint8Array(msg);
}

// Cycling Power Measurement: flags(16) + instantaneous power(sint16), crank data for cadence.
export function parseCyclingPower(dv, state) {
  const flags = dv.getUint16(0, true);
  const out = { power: dv.getInt16(2, true) };
  let o = 4;
  if (flags & 0x01) o += 1;            // pedal power balance
  if (flags & 0x04) o += 2;            // accumulated torque
  if (flags & 0x10) o += 6;            // wheel revolution data
  if (flags & 0x20) {                  // crank revolution data
    const revs = dv.getUint16(o, true), time = dv.getUint16(o + 2, true);
    if (state.revs != null && time !== state.time) {
      const dr = (revs - state.revs + 65536) % 65536, dt = ((time - state.time + 65536) % 65536) / 1024;
      if (dt > 0 && dr < 10) out.cadence = Math.round(dr / dt * 60);
    } else if (state.revs != null && Date.now() - state.at > 3000) out.cadence = 0;
    if (time !== state.time) { state.revs = revs; state.time = time; state.at = Date.now(); }
  }
  return out;
}

// Parse an FTMS "Indoor Bike Data" notification. Exported for tests.
export function parseIndoorBikeData(dv) {
  const flags = dv.getUint16(0, true);
  let o = 2;
  const out = {};
  if (!(flags & 0x0001)) { out.speed = dv.getUint16(o, true) / 100; o += 2; } // km/h
  if (flags & 0x0002) o += 2;                                                  // avg speed
  if (flags & 0x0004) { out.cadence = dv.getUint16(o, true) / 2; o += 2; }     // rpm
  if (flags & 0x0008) o += 2;                                                  // avg cadence
  if (flags & 0x0010) o += 3;                                                  // total distance
  if (flags & 0x0020) o += 2;                                                  // resistance
  if (flags & 0x0040) { out.power = dv.getInt16(o, true); o += 2; }            // W
  if (flags & 0x0080) o += 2;                                                  // avg power
  if (flags & 0x0100) o += 5;                                                  // energy
  if (flags & 0x0200) { out.hr = dv.getUint8(o); o += 1; }
  return out;
}

export function parseHeartRate(dv) {
  const flags = dv.getUint8(0);
  return flags & 0x01 ? dv.getUint16(1, true) : dv.getUint8(1);
}

class Emitter {
  constructor() { this.handlers = {}; }
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
  emit(ev, data) { (this.handlers[ev] || []).forEach(fn => fn(data)); }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Shared reconnect logic for real devices.
class BleDevice extends Emitter {
  constructor() { super(); this.device = null; this.connected = false; this.wanted = false; }
  get name() { return this.device?.name || ''; }

  async pick(options) {
    if (!navigator.bluetooth) throw new Error('Bluetooth findes ikke i denne browser. Brug Chrome på Android.');
    if (navigator.bluetooth.getAvailability && !(await navigator.bluetooth.getAvailability())) {
      throw new Error('Bluetooth er slået fra på telefonen. Slå det til og prøv igen.');
    }
    this.device = await navigator.bluetooth.requestDevice(options);
    this.device.addEventListener('gattserverdisconnected', () => this.onDrop());
    this.wanted = true;
    try { await this.connect(); }
    catch (e) {
      this.wanted = false;
      try { this.device.gatt.disconnect(); } catch { /* already closed */ }
      this.emit('status', 'off');
      throw e;
    }
  }

  async connect() {
    this.emit('status', 'connecting');
    const server = await this.device.gatt.connect();
    await this.setup(server);
    this.connected = true;
    this.emit('status', 'connected');
  }

  async onDrop() {
    this.connected = false;
    if (!this.wanted) { this.emit('status', 'off'); return; }
    this.emit('status', 'disconnected');
    for (let i = 0; i < 10 && this.wanted && !this.connected; i++) {
      await sleep(1500 + i * 1000);
      if (!this.wanted || this.connected) return;
      try { await this.connect(); } catch (e) { /* try again */ }
    }
  }

  disconnect() {
    this.wanted = false;
    if (this.device?.gatt.connected) this.device.gatt.disconnect();
    this.connected = false;
    this.emit('status', 'off');
  }
}

export class Trainer extends BleDevice {
  constructor() { super(); this.cp = null; this.fec = null; this.mode = null; this.target = null; this.queue = Promise.resolve(); this.cpReply = null; }

  // all = true shows every Bluetooth device nearby (fallback if Neo 2 is not found).
  pick(all = false) {
    const opts = all
      ? { acceptAllDevices: true, optionalServices: TRAINER_SERVICES }
      : {
        filters: [{ services: [FTMS] }, { services: [FEC] }, { services: [CPS] },
          { namePrefix: 'Tacx' }, { namePrefix: 'NEO' }, { namePrefix: 'Neo' }],
        optionalServices: TRAINER_SERVICES,
      };
    return super.pick(opts);
  }

  async setup(server) {
    const services = await server.getPrimaryServices().catch(() => []);
    const has = uuid => services.some(x => x.uuid === uuid);
    const uuid16 = n => BluetoothUUID.getService(n);
    this.cp = null; this.fec = null;
    if (has(uuid16(FTMS))) {
      this.mode = 'ftms';
      await this.setupFtms(await server.getPrimaryService(FTMS));
    } else if (has(FEC)) {
      this.mode = 'fec';
      await this.setupFec(await server.getPrimaryService(FEC));
    } else if (has(uuid16(CPS))) {
      this.mode = 'cps';
      await this.setupCps(await server.getPrimaryService(CPS));
      this.emit('warn', 'Forbundet, men enheden kan kun måle watt. Den kan ikke styres.');
    } else {
      const names = services.map(x => x.uuid.slice(4, 8)).join(', ') || 'ingen';
      throw new Error(`Enheden har ingen tjeneste til hometrainer-styring (fandt: ${names}). Har du valgt den rigtige enhed?`);
    }
    if (this.target != null) await this.sendTarget(this.target);
  }

  async setupFtms(svc) {
    const data = await svc.getCharacteristic(BIKE_DATA);
    data.addEventListener('characteristicvaluechanged', e => this.emit('data', parseIndoorBikeData(e.target.value)));
    await data.startNotifications();
    this.cp = await svc.getCharacteristic(CONTROL_POINT);
    this.cp.addEventListener('characteristicvaluechanged', e => {
      const v = e.target.value;
      if (v.getUint8(0) === 0x80 && this.cpReply) this.cpReply(v.getUint8(2));
    });
    await this.cp.startNotifications();
    await this.command([0x00]);          // request control
    await this.command([0x07]);          // start / resume
  }

  async setupFec(svc) {
    const rx = await svc.getCharacteristic(FEC_RX);
    rx.addEventListener('characteristicvaluechanged', e => { const d = parseFecMessage(e.target.value); if (d) this.emit('data', d); });
    await rx.startNotifications();
    this.fec = await svc.getCharacteristic(FEC_TX);
  }

  async setupCps(svc) {
    const ch = await svc.getCharacteristic(CPS_MEASURE);
    const state = {};
    ch.addEventListener('characteristicvaluechanged', e => this.emit('data', parseCyclingPower(e.target.value, state)));
    await ch.startNotifications();
  }

  // Writes one FTMS control point command and waits (briefly) for the trainer's answer.
  command(bytes) {
    const run = async () => {
      if (!this.cp) return;
      const answer = new Promise(res => { this.cpReply = res; setTimeout(() => res(null), 2000); });
      await this.cp.writeValue(new Uint8Array(bytes));
      const code = await answer;
      this.cpReply = null;
      if (code != null && code !== 0x01) this.emit('warn', `Hometraineren afviste kommando ${bytes[0]} (kode ${code})`);
      return code;
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  sendTarget(watts) {
    const w = Math.max(0, Math.min(2000, Math.round(watts)));
    if (this.mode === 'fec') {
      const run = () => this.fec?.writeValue(fecTargetPower(w));
      this.queue = this.queue.then(run, run);
      return this.queue;
    }
    if (this.mode === 'ftms') return this.command([0x05, w & 0xff, (w >> 8) & 0xff]);
    return Promise.resolve();
  }

  // ERG: ask the trainer to hold this power.
  setTarget(watts) {
    if (watts === this.target) return;
    this.target = watts;
    if (this.connected) this.sendTarget(watts).catch(e => this.emit('warn', e.message));
  }
}

export class HeartRate extends BleDevice {
  pick() {
    return super.pick({ filters: [{ services: ['heart_rate'] }] });
  }
  async setup(server) {
    const svc = await server.getPrimaryService('heart_rate');
    const ch = await svc.getCharacteristic('heart_rate_measurement');
    ch.addEventListener('characteristicvaluechanged', e => this.emit('data', { hr: parseHeartRate(e.target.value) }));
    await ch.startNotifications();
  }
}

// Simulator: same interface as Trainer + HeartRate, for testing without hardware.
export class SimTrainer extends Emitter {
  constructor() { super(); this.connected = false; this.target = null; this.power = 0; this.timer = null; }
  get name() { return 'Simulator (Neo 2)'; }
  async pick() {
    this.connected = true;
    this.emit('status', 'connected');
    this.timer = setInterval(() => this.tick(), 1000);
  }
  tick() {
    const goal = this.target ?? 150;
    this.power += (goal - this.power) * 0.5;
    const p = Math.max(0, Math.round(this.power + (Math.random() - 0.5) * 12));
    const cadence = Math.round(88 + (Math.random() - 0.5) * 6);
    const speed = Math.round(Math.cbrt(p / 0.25) * 3.6 * 100) / 100; // km/h, rough flat-road model
    this.emit('data', { power: p, cadence, speed });
  }
  setTarget(w) { this.target = Math.round(w); }
  disconnect() { clearInterval(this.timer); this.connected = false; this.emit('status', 'off'); }
}

export class SimHeartRate extends Emitter {
  constructor(trainer) { super(); this.trainer = trainer; this.connected = false; this.hr = 70; }
  get name() { return 'Simulator (pulsbælte)'; }
  async pick() {
    this.connected = true;
    this.emit('status', 'connected');
    this.timer = setInterval(() => {
      const goal = 70 + (this.trainer.power || 0) * 0.42;
      this.hr += (goal - this.hr) * 0.08;
      this.emit('data', { hr: Math.round(this.hr) });
    }, 1000);
  }
  disconnect() { clearInterval(this.timer); this.connected = false; this.emit('status', 'off'); }
}
