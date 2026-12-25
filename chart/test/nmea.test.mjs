// Run with: node --test chart/test/nmea.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseSentence, checksumOk, resolveSat } from '../nmea.js';
import { GnssStore, enuAboutMean, since } from '../store.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const here = (p) => fileURLToPath(new URL(p, import.meta.url));

test('GGA', () => {
  const s = parseSentence('$GNGGA,191447.80,5317.00284908,N,00858.95928489,W,1,28,0.6,29.6977,M,57.9853,M,,*5B');
  assert.equal(s.type, 'GGA');
  assert.equal(s.talker, 'GN');
  assert.equal(s.checksum, true);
  near(s.tod, 19 * 3600 + 14 * 60 + 47.8);
  near(s.lat, 53 + 17.00284908 / 60);
  near(s.lon, -(8 + 58.95928489 / 60));
  assert.equal(s.quality, 1);
  assert.equal(s.numSats, 28);
  assert.equal(s.hdop, 0.6);
  assert.equal(s.alt, 29.6977);
  assert.equal(s.diffAge, null);
});

test('RMC carries the date', () => {
  const s = parseSentence('$GNRMC,191448.00,A,5317.00284895,N,00858.95927440,W,0.001,184.5,100725,2.9,W,A,C*49');
  assert.equal(s.checksum, true);
  assert.equal(s.date, Date.UTC(2025, 6, 10));
  assert.equal(s.speedKn, 0.001);
  assert.equal(s.course, 184.5);
});

test('GSV with a signal ID', () => {
  const s = parseSentence('$GPGSV,3,3,11,20,24,174,31,23,18,316,44,30,40,064,39,1*53');
  assert.equal(s.checksum, true);
  assert.deepEqual([s.total, s.index, s.inView, s.signalId], [3, 3, 11, '1']);
  assert.equal(s.sats.length, 3);
  assert.deepEqual(
    { id: s.sats[0].id, cons: s.sats[0].cons, el: s.sats[0].el, az: s.sats[0].az, snr: s.sats[0].snr, signal: s.sats[0].signal },
    { id: 'G20', cons: 'GPS', el: 24, az: 174, snr: 31, signal: 'L1 C/A' }
  );
});

test('GSV without a signal ID, and with an untracked satellite', () => {
  const s = parseSentence('$GPGSV,2,1,08,02,51,140,42,05,35,300,,12,28,060,30,15,15,250,20');
  assert.equal(s.checksum, null);
  assert.equal(s.signalId, null);
  assert.equal(s.sats.length, 4);
  assert.equal(s.sats[1].snr, null);
  assert.equal(s.sats[3].snr, 20);
});

test('GSV constellations and satellite numbering', () => {
  assert.equal(parseSentence('$GBGSV,1,1,01,20,37,130,12,1').sats[0].id, 'C20');
  assert.equal(parseSentence('$GBGSV,1,1,01,20,37,130,12,1').sats[0].signal, 'B1I');
  assert.equal(parseSentence('$GLGSV,1,1,01,66,34,113,41,1').sats[0].id, 'R02');
  assert.equal(parseSentence('$GAGSV,1,1,01,02,84,288,44,7').sats[0].signal, 'L1-BC');
  assert.equal(parseSentence('$GPGSV,1,1,01,36,30,150,38').sats[0].id, 'S123');
  assert.equal(resolveSat(null, 70).id, 'R06');
  assert.equal(resolveSat(null, 0), null);
});

test('GSA with a system ID', () => {
  const s = parseSentence('$GNGSA,A,3,66,67,68,76,77,82,,,,,,,1.2,0.6,1.1,2*33');
  assert.equal(s.checksum, true);
  assert.deepEqual([s.fixType, s.pdop, s.hdop, s.vdop, s.systemId], [3, 1.2, 0.6, 1.1, 2]);
  assert.deepEqual(s.sats.map((x) => x.id), ['R02', 'R03', 'R04', 'R12', 'R13', 'R18']);
});

test('GST and VTG', () => {
  const g = parseSentence('$GNGST,191440.00,0.720,0.660,0.480,40.0,0.600,0.540,1.020*79');
  assert.deepEqual([g.rms, g.sigLat, g.sigLon, g.sigAlt], [0.72, 0.6, 0.54, 1.02]);
  const v = parseSentence('$GNVTG,180.5,T,,M,0.039,N,0.071,K,A*13');
  assert.deepEqual([v.course, v.speedKn, v.speedKmh], [180.5, 0.039, 0.071]);
});

test('checksum failures and non-NMEA lines', () => {
  const bad = parseSentence('$GNGGA,191447.80,5317.00284908,N,00858.95928489,W,1,28,0.6,29.6977,M,57.9853,M,,*5C');
  assert.equal(bad.checksum, false);
  assert.equal(bad.lat, undefined);
  assert.equal(checksumOk('$GNVTG,180.5,T,,M,0.039,N,0.071,K,A*13'), true);
  assert.equal(parseSentence('$command,CONFIG SIGNALGROUP 2,response: OK*27'), null);
  assert.equal(parseSentence('#SATSINFOA,92,GPS,FINE,2374'), null);
  assert.equal(parseSentence('$PUBX,00,1'), null);
  assert.equal(parseSentence('INVALID_LINE'), null);
  assert.equal(parseSentence(''), null);
});

test('store: sample log fills every series', () => {
  const store = new GnssStore();
  store.ingestText(readFileSync(here('../sample.nmea'), 'utf8'));
  assert.equal(store.checksumErrors, 0);
  assert.equal(store.fix.length, 150);
  assert.equal(store.gst.length, 150);
  assert.equal(store.vel.length, 150);
  assert.equal(store.dop.length, 150);
  assert.equal(store.satHistory.length, 149); // the last cycle is still open
  assert.equal(store.fix[0].t, Date.UTC(2025, 6, 10, 19, 14, 40));
  assert.equal(store.t, Date.UTC(2025, 6, 10, 19, 17, 9));
  const sats = store.satellites();
  assert.equal(sats.length, 31);
  assert.equal(sats[0].id, 'G02');
  assert.equal(sats[0].signals.length, 2);
  assert.ok(store.hasGsa);
  assert.ok(store.used.size > 20 && sats.some((s) => s.used));
  const h = store.last('satHistory');
  assert.deepEqual(h.inView, { GPS: 10, GLO: 6, GAL: 7, BDS: 8 });
  assert.equal(h.used, store.used.size);
  assert.ok(store.trails.size > 0);
  const { stats } = store.enu(60000);
  assert.ok(stats.n === 61 || stats.n === 60, `n=${stats.n}`);
  assert.ok(stats.cep50 < 0.05, `cep50=${stats.cep50}`);
});

test('store: GSV-only feed uses the supplied time', () => {
  const store = new GnssStore();
  const gsv = '$GPGSV,1,1,02,02,51,140,42,05,35,300,38';
  store.ingest(gsv, 1000000);
  store.ingest(gsv, 1005000);
  store.ingest(gsv, 1010000);
  assert.equal(store.hasNmeaTime, false);
  assert.deepEqual(store.satHistory.map((s) => s.t), [1000000, 1005000]);
  assert.equal(store.satellites().length, 2);
});

test('store: midnight rollover', () => {
  const store = new GnssStore();
  store.ingest('$GNRMC,235959.00,A,5317.0,N,00858.9,W,0.0,0.0,100725,,,A');
  store.ingest('$GNGGA,235959.00,5317.0,N,00858.9,W,1,10,0.6,29.0,M,57.9,M,,');
  store.ingest('$GNGGA,000000.00,5317.0,N,00858.9,W,1,10,0.6,29.0,M,57.9,M,,');
  assert.equal(store.fix[1].t - store.fix[0].t, 1000);
  assert.equal(store.t, Date.UTC(2025, 6, 11));
});

test('enuAboutMean', () => {
  const r = enuAboutMean([
    { t: 0, lat: 53, lon: -9, alt: 10 },
    { t: 1, lat: 53.00001, lon: -9, alt: 12 }
  ]);
  near(r.points[1].n - r.points[0].n, 1.1128, 1e-3);
  near(r.points[0].e, 0);
  near(r.stats.sigU, 1);
  assert.equal(since([{ t: 1 }, { t: 2 }, { t: 3 }], 2).length, 2);
});

test('receiver logs in the repo root parse with matching counts', (t) => {
  const root = here('../../');
  const logs = existsSync(root) ? readdirSync(root).filter((f) => /^gnss_.*\.txt$/.test(f)) : [];
  if (!logs.length) return t.skip('no gnss_*.txt logs present');
  const text = readFileSync(root + logs[0], 'latin1');
  const expected = {};
  for (const m of text.matchAll(/^\$[A-Z]{2}([A-Z]{3}),/gm)) expected[m[1]] = (expected[m[1]] ?? 0) + 1;
  const store = new GnssStore({ historyMs: 1e12 });
  store.ingestText(text);
  const counted = { ...store.counts };
  const total = Object.values(expected).reduce((a, b) => a + b, 0);
  assert.equal(store.total, total);
  assert.ok(store.checksumErrors < total * 0.01, `checksum errors: ${store.checksumErrors}`);
  for (const [type, n] of Object.entries(expected)) {
    assert.ok((counted[type] ?? 0) <= n && (counted[type] ?? 0) >= n - store.checksumErrors, `${type}: ${counted[type]} of ${n}`);
  }
  assert.ok(store.fix.length > 0 && store.satHistory.length > 0);
  console.log(logs[0], store.counts, 'checksum errors', store.checksumErrors, 'sats', store.satellites().length);
});
