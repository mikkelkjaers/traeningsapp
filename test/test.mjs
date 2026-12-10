// Run: node test/test.mjs [path-to-node_modules-with-@garmin/fitsdk]
import assert from 'node:assert/strict';
import { parseWorkout, totalSeconds, stepWatts, powerStats } from '../js/workout.js';
import { buildFit } from '../js/fit.js';
import { parseIndoorBikeData, parseHeartRate, parseFecMessage, fecTargetPower, parseCyclingPower } from '../js/devices.js';

// Workout parser
let s = parseWorkout('10m 50%\n5x(3m 110%, 2m 55%), 30s 300w; 8m 50-75%');
assert.equal(s.length, 1 + 10 + 1 + 1);
assert.equal(totalSeconds(s), 600 + 5 * 300 + 30 + 480);
assert.deepEqual(s[11], { dur: 30, unit: 'w', from: 300, to: 300 });
assert.equal(stepWatts(s[0], 0, 250), 125);
assert.equal(stepWatts(s[12], 240, 200), 125);           // ramp midpoint 62.5% of 200
assert.equal(parseWorkout('1:30 200W')[0].dur, 90);
assert.equal(parseWorkout('1m30s 200w')[0].dur, 90);
assert.equal(parseWorkout('200w 1h')[0].dur, 3600);
assert.equal(parseWorkout('5 x (1m 120 %, 1m 50%)').length, 10);
assert.equal(parseWorkout('2m 150 - 250w')[0].to, 250);
for (const bad of ['10m', '200w', '10m 50', '3x(1m 50%', 'hej']) assert.throws(() => parseWorkout(bad), bad);

// Power stats: constant 200 W for an hour at FTP 200 => NP 200, IF 1, TSS 100
const ps = powerStats(Array(3600).fill(200), 200);
assert.deepEqual(ps, { np: 200, if: 1, tss: 100 });

// FTMS parsing: flags = cadence(0x04) + power(0x40), speed present (bit0 = 0)
const b = new DataView(new Uint8Array([0x44, 0x00, 0x10, 0x0e, 0xb4, 0x00, 0xfa, 0x00]).buffer);
assert.deepEqual(parseIndoorBikeData(b), { speed: 36, cadence: 90, power: 250 });
assert.equal(parseHeartRate(new DataView(new Uint8Array([0x00, 142]).buffer)), 142);
assert.equal(parseHeartRate(new DataView(new Uint8Array([0x01, 0x2c, 0x01]).buffer)), 300);

// Tacx FE-C over BLE
const fec = (page) => { const m = [0xa4, 0x09, 0x4e, 0x05, ...page]; m.push(m.reduce((a, b) => a ^ b, 0)); return new DataView(new Uint8Array(m).buffer); };
assert.deepEqual(parseFecMessage(fec([0x19, 1, 92, 0, 0, 0x2c, 0x01, 0])), { power: 300, cadence: 92 });
assert.deepEqual(parseFecMessage(fec([0x10, 25, 0, 0, 0x10, 0x27, 140, 0])), { speed: 36, hr: 140 });
assert.deepEqual([...fecTargetPower(250)], [0xa4, 0x09, 0x4f, 0x05, 0x31, 0xff, 0xff, 0xff, 0xff, 0xff, 0xe8, 0x03, 0xa4 ^ 0x09 ^ 0x4f ^ 0x05 ^ 0x31 ^ 0xff ^ 0xe8 ^ 0x03]);
// Cycling power with crank data: 2 revs in 1.333 s => 90 rpm
const st = {};
const cp = (p, revs, t) => new DataView(new Uint8Array([0x20, 0, p & 255, p >> 8, revs & 255, revs >> 8, t & 255, t >> 8]).buffer);
assert.deepEqual(parseCyclingPower(cp(200, 10, 1024), st), { power: 200 });
assert.deepEqual(parseCyclingPower(cp(210, 12, 1024 + 1365), st), { power: 210, cadence: 90 });

// FIT file
const start = Date.UTC(2026, 11, 10, 17, 0, 0);
const samples = [];
let dist = 0;
for (let i = 0; i < 1200; i++) {
  const speed = 30 + (i % 10);
  dist += speed / 3.6;
  samples.push({ t: start + i * 1000, power: 150 + (i % 60), hr: 120 + (i % 30), cad: 85 + (i % 10), speed, dist });
}
const fit = buildFit({ start, samples, laps: [300, 900], ftp: 250, np: 190, if: 0.76, tss: 19 });

const sdkPath = process.argv[2];
if (sdkPath) {
  const { Decoder, Stream } = await import(sdkPath + '/@garmin/fitsdk/src/index.js');
  const dec = new Decoder(Stream.fromByteArray(Array.from(fit)));
  assert.ok(dec.isFIT(), 'isFIT');
  assert.ok(dec.checkIntegrity(), 'CRC integrity');
  const { messages, errors } = dec.read();
  assert.equal(errors.length, 0, JSON.stringify(errors));
  const ses = messages.sessionMesgs[0];
  console.log('session', JSON.stringify(ses));
  console.log('laps', messages.lapMesgs.length, 'records', messages.recordMesgs.length);
  assert.equal(messages.recordMesgs.length, 1200);
  assert.equal(messages.lapMesgs.length, 3);
  assert.equal(ses.sport, 'cycling');
  assert.equal(ses.subSport, 'indoorCycling');
  assert.equal(ses.maxHeartRate, 149);
  assert.equal(ses.maxPower, 209);
  assert.equal(ses.totalTimerTime, 1200);
  assert.equal(messages.recordMesgs[10].power, 160);
  assert.equal(messages.activityMesgs.length, 1);
}
console.log('all tests passed');
