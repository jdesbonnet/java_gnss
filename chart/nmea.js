/*
 * nmea.js
 *
 * Dependency-free NMEA-0183 parser for the sentence types the dashboard charts
 * use: GGA, RMC, GSA, GSV, GST, VTG and GLL. Understands the NMEA 4.10/4.11
 * system ID and signal ID fields, so GN talkers and multi-band GSV resolve to
 * the right constellation and signal.
 *
 * Usage:
 *   import { parseSentence } from './nmea.js';
 *   const s = parseSentence('$GNGGA,...*5B');   // null if not a standard sentence
 */

/** Constellations in their fixed display (and colour) order. */
export const CONSTELLATIONS = [
  { key: 'GPS', name: 'GPS', letter: 'G' },
  { key: 'GLO', name: 'GLONASS', letter: 'R' },
  { key: 'GAL', name: 'Galileo', letter: 'E' },
  { key: 'BDS', name: 'BeiDou', letter: 'C' },
  { key: 'QZS', name: 'QZSS', letter: 'J' },
  { key: 'NAV', name: 'NavIC', letter: 'I' },
  { key: 'SBS', name: 'SBAS', letter: 'S' }
];

const CONS_BY_KEY = Object.fromEntries(CONSTELLATIONS.map((c, i) => [c.key, { ...c, order: i }]));

const TALKER_CONS = { GP: 'GPS', GL: 'GLO', GA: 'GAL', GB: 'BDS', BD: 'BDS', GQ: 'QZS', QZ: 'QZS', GI: 'NAV' };
const SYSTEM_ID_CONS = { 1: 'GPS', 2: 'GLO', 3: 'GAL', 4: 'BDS', 5: 'QZS', 6: 'NAV' };

/** NMEA 4.11 signal ID tables, per constellation. */
const SIGNALS = {
  GPS: { 1: 'L1 C/A', 2: 'L1 P(Y)', 3: 'L1 M', 4: 'L2 P(Y)', 5: 'L2C-M', 6: 'L2C-L', 7: 'L5-I', 8: 'L5-Q' },
  SBS: { 1: 'L1 C/A', 7: 'L5-I', 8: 'L5-Q' },
  GLO: { 1: 'G1 C/A', 2: 'G1 P', 3: 'G2 C/A', 4: 'G2 P' },
  GAL: { 1: 'E5a', 2: 'E5b', 3: 'E5a+b', 4: 'E6-A', 5: 'E6-BC', 6: 'L1-A', 7: 'L1-BC' },
  BDS: { 1: 'B1I', 2: 'B1Q', 3: 'B1C', 4: 'B1A', 5: 'B2a', 6: 'B2b', 7: 'B2a+b', 8: 'B3I', 9: 'B3Q', A: 'B3A', B: 'B2I', C: 'B2Q' },
  QZS: { 1: 'L1 C/A', 2: 'L1C-D', 3: 'L1C-P', 4: 'LIS', 5: 'L2C-M', 6: 'L2C-L', 7: 'L5-I', 8: 'L5-Q', 9: 'L6D', A: 'L6E' },
  NAV: { 1: 'L5 SPS', 2: 'S SPS', 3: 'L5 RS', 4: 'S RS', 5: 'L1 SPS' }
};

/** GGA fix quality indicator labels. */
export const FIX_QUALITY = {
  0: 'No fix',
  1: 'Autonomous',
  2: 'DGPS',
  3: 'PPS',
  4: 'RTK fixed',
  5: 'RTK float',
  6: 'Dead reckoning',
  7: 'Manual',
  8: 'Simulator'
};

export const KNOTS_TO_MS = 0.514444;

export function constellation(key) {
  return CONS_BY_KEY[key] ?? null;
}

export function signalName(cons, signalId) {
  if (signalId == null) return null;
  return SIGNALS[cons]?.[signalId] ?? `Signal ${signalId}`;
}

function num(s) {
  if (s === undefined || s === '') return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

/** hhmmss.ss -> seconds of day, or null. */
function parseTod(s) {
  if (!s || !/^\d{6}(\.\d+)?$/.test(s)) return null;
  const hh = +s.slice(0, 2);
  const mm = +s.slice(2, 4);
  const ss = +s.slice(4);
  if (hh > 23 || mm > 59 || ss >= 61) return null;
  return hh * 3600 + mm * 60 + ss;
}

/** ddmm.mmmm / dddmm.mmmm + hemisphere -> signed decimal degrees, or null. */
function parseLatLon(s, hemi) {
  const v = num(s);
  if (v == null || !hemi) return null;
  const deg = Math.floor(v / 100);
  const dec = deg + (v - deg * 100) / 60;
  return hemi === 'S' || hemi === 'W' ? -dec : dec;
}

/**
 * Resolve an NMEA satellite number to a constellation and a RINEX-style id
 * (G13, R07, E24, C19, J02, I05, S123). `cons` may be null when the sentence
 * does not say (GN talker without a system ID); the number range decides.
 */
export function resolveSat(cons, n) {
  if (!Number.isInteger(n) || n <= 0) return null;
  if (cons == null || cons === 'GPS') {
    if (n <= 32) cons = 'GPS';
    else if (n <= 64) { cons = 'SBS'; n += 87; }
    else if (n <= 96) { cons = 'GLO'; n -= 64; }
    else if (n >= 120 && n <= 158) cons = 'SBS';
    else if (n >= 193 && n <= 202) { cons = 'QZS'; n -= 192; }
    else if (n >= 301 && n <= 336) { cons = 'GAL'; n -= 300; }
    else if (n >= 401 && n <= 463) { cons = 'BDS'; n -= 400; }
    else return null;
  } else if (cons === 'GLO') {
    if (n >= 65 && n <= 96) n -= 64;
  } else if (cons === 'GAL') {
    if (n > 300) n -= 300;
  } else if (cons === 'BDS') {
    if (n > 400) n -= 400;
    else if (n > 200) n -= 200;
  } else if (cons === 'QZS') {
    if (n >= 193) n -= 192;
  }
  const c = CONS_BY_KEY[cons];
  return { cons, prn: n, id: c.letter + String(n).padStart(2, '0'), order: c.order * 1000 + n };
}

/** True if the sentence carries a checksum and it matches. */
export function checksumOk(line) {
  const star = line.lastIndexOf('*');
  if (line[0] !== '$' || star < 0) return false;
  let c = 0;
  for (let i = 1; i < star; i++) c ^= line.charCodeAt(i);
  return c === parseInt(line.slice(star + 1, star + 3), 16);
}

/**
 * Parse one NMEA sentence.
 *
 * @param {string} raw
 * @returns {object|null} null for anything that is not a standard
 *   talker+type sentence (blank lines, proprietary $P..., receiver logs).
 *   Otherwise { talker, type, checksum, ... } where checksum is true, false
 *   or null (absent). Sentences with a failed checksum carry no other fields.
 */
export function parseSentence(raw) {
  const line = raw.trim();
  if (line[0] !== '$') return null;
  const star = line.lastIndexOf('*');
  const body = star > 0 ? line.slice(1, star) : line.slice(1);
  const f = body.split(',');
  const head = f[0];
  if (!/^[A-Z]{5}$/.test(head) || head[0] === 'P') return null;

  const talker = head.slice(0, 2);
  const type = head.slice(2);
  const checksum = star > 0 ? checksumOk(line) : null;
  const s = { talker, type, checksum };
  if (checksum === false) return s;

  switch (type) {
    case 'GGA':
      s.tod = parseTod(f[1]);
      s.lat = parseLatLon(f[2], f[3]);
      s.lon = parseLatLon(f[4], f[5]);
      s.quality = num(f[6]);
      s.numSats = num(f[7]);
      s.hdop = num(f[8]);
      s.alt = num(f[9]);
      s.geoidSep = num(f[11]);
      s.diffAge = num(f[13]);
      s.diffStation = f[14] || null;
      break;

    case 'RMC': {
      s.tod = parseTod(f[1]);
      s.status = f[2] || null;
      s.lat = parseLatLon(f[3], f[4]);
      s.lon = parseLatLon(f[5], f[6]);
      s.speedKn = num(f[7]);
      s.course = num(f[8]);
      s.date = null;
      if (/^\d{6}$/.test(f[9] ?? '')) {
        const d = +f[9].slice(0, 2);
        const m = +f[9].slice(2, 4);
        const y = 2000 + +f[9].slice(4, 6);
        if (d >= 1 && d <= 31 && m >= 1 && m <= 12) s.date = Date.UTC(y, m - 1, d);
      }
      break;
    }

    case 'GSA': {
      s.mode = f[1] || null;
      s.fixType = num(f[2]);
      s.pdop = num(f[15]);
      s.hdop = num(f[16]);
      s.vdop = num(f[17]);
      s.systemId = num(f[18]);
      const cons = SYSTEM_ID_CONS[s.systemId] ?? TALKER_CONS[talker] ?? null;
      s.sats = [];
      for (let i = 3; i <= 14; i++) {
        const sat = resolveSat(cons, parseInt(f[i], 10));
        if (sat) s.sats.push(sat);
      }
      break;
    }

    case 'GSV': {
      s.total = num(f[1]);
      s.index = num(f[2]);
      s.inView = num(f[3]);
      let n = f.length - 4;
      let signalId = null;
      if (n % 4 === 1) {
        const id = f[f.length - 1].toUpperCase();
        if (/^[0-9A-F]$/.test(id)) signalId = id;
        n -= 1;
      }
      s.signalId = signalId;
      const cons = TALKER_CONS[talker] ?? null;
      s.sats = [];
      for (let i = 4; i + 3 < 4 + n; i += 4) {
        const sat = resolveSat(cons, parseInt(f[i], 10));
        if (!sat) continue;
        sat.el = num(f[i + 1]);
        sat.az = num(f[i + 2]);
        sat.snr = num(f[i + 3]);
        sat.signal = signalName(sat.cons, signalId);
        s.sats.push(sat);
      }
      break;
    }

    case 'GST':
      s.tod = parseTod(f[1]);
      s.rms = num(f[2]);
      s.sigMajor = num(f[3]);
      s.sigMinor = num(f[4]);
      s.orient = num(f[5]);
      s.sigLat = num(f[6]);
      s.sigLon = num(f[7]);
      s.sigAlt = num(f[8]);
      break;

    case 'VTG':
      s.course = num(f[1]);
      s.speedKn = num(f[5]);
      s.speedKmh = num(f[7]);
      break;

    case 'GLL':
      s.lat = parseLatLon(f[1], f[2]);
      s.lon = parseLatLon(f[3], f[4]);
      s.tod = parseTod(f[5]);
      s.status = f[6] || null;
      break;

    default:
      break;
  }
  return s;
}
