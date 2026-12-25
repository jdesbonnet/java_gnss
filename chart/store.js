/*
 * store.js
 *
 * GnssStore turns a stream of NMEA lines into the state the charts draw:
 * the satellites currently in view, and bounded time series of position,
 * DOP, error estimates, velocity and satellite statistics.
 *
 * Usage:
 *   const store = new GnssStore();
 *   store.addEventListener('update', () => chart.update(store));
 *   store.ingest('$GNGGA,...');
 *
 * Time base: the UTC time carried by GGA/RMC/GST/GLL (plus the RMC date when
 * there is one). Until such a sentence arrives, the time passed to ingest()
 * is used, or the wall clock.
 */

import { parseSentence, CONSTELLATIONS, KNOTS_TO_MS } from './nmea.js';

const DAY_MS = 86400000;
const MAX_SAMPLES = 20000;
const GROUP_STALE_MS = 15000;

const schedule = globalThis.requestAnimationFrame
  ? (fn) => globalThis.requestAnimationFrame(fn)
  : (fn) => setTimeout(fn, 0);

/** Index of the first sample with t >= t0 (samples are in time order). */
function lowerBound(arr, t0) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].t < t0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The samples of a time series from t0 onwards. */
export function since(arr, t0) {
  const i = lowerBound(arr, t0);
  return i === 0 ? arr : arr.slice(i);
}

function median(values) {
  if (!values.length) return null;
  const v = Float64Array.from(values).sort();
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/**
 * East/north/up offsets in metres of a set of fixes about their mean, with
 * the usual scatter statistics.
 */
export function enuAboutMean(fixes) {
  const pts = fixes.filter((f) => f.lat != null && f.lon != null);
  if (!pts.length) return { points: [], mean: null, stats: null };

  const n = pts.length;
  let lat0 = 0;
  let lon0 = 0;
  let alt0 = 0;
  let nAlt = 0;
  for (const p of pts) {
    lat0 += p.lat;
    lon0 += p.lon;
    if (p.alt != null) { alt0 += p.alt; nAlt++; }
  }
  lat0 /= n;
  lon0 /= n;
  alt0 = nAlt ? alt0 / nAlt : null;

  // WGS84 radii of curvature at the mean latitude.
  const a = 6378137;
  const e2 = 6.69437999014e-3;
  const phi = (lat0 * Math.PI) / 180;
  const w = Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const mPerDegLat = ((a * (1 - e2)) / w ** 3) * (Math.PI / 180);
  const mPerDegLon = (a / w) * Math.cos(phi) * (Math.PI / 180);

  let se = 0;
  let sn = 0;
  let su = 0;
  const points = pts.map((p) => {
    const e = (p.lon - lon0) * mPerDegLon;
    const nn = (p.lat - lat0) * mPerDegLat;
    const u = p.alt != null && alt0 != null ? p.alt - alt0 : null;
    se += e * e;
    sn += nn * nn;
    if (u != null) su += u * u;
    return { t: p.t, e, n: nn, u, quality: p.quality };
  });
  const sigE = Math.sqrt(se / n);
  const sigN = Math.sqrt(sn / n);
  return {
    points,
    mean: { lat: lat0, lon: lon0, alt: alt0 },
    stats: {
      n,
      sigE,
      sigN,
      sigU: nAlt ? Math.sqrt(su / nAlt) : null,
      cep50: median(points.map((p) => Math.hypot(p.e, p.n))),
      drms2: 2 * Math.hypot(sigE, sigN)
    }
  };
}

export class GnssStore extends EventTarget {
  /**
   * @param {Object} [options]
   * @param {number} [options.historyMs=3600000] how much history to keep
   */
  constructor({ historyMs = 3600000 } = {}) {
    super();
    this.historyMs = historyMs;
    this.reset();
  }

  /** Drop all state, e.g. when the input source changes. */
  reset() {
    /** Current data time, ms since the Unix epoch (null until data arrives). */
    this.t = null;
    this.hasNmeaTime = false;
    this._day = null;
    this._dayFromRmc = false;
    this._lastTod = null;

    /** GGA samples: { t, lat, lon, alt, quality, numSats, hdop, diffAge } */
    this.fix = [];
    /** GSA samples: { t, pdop, hdop, vdop } */
    this.dop = [];
    /** GST samples: { t, rms, sigLat, sigLon, sigAlt } */
    this.gst = [];
    /** RMC/VTG samples: { t, speed (m/s), course (deg) } */
    this.vel = [];
    /** One sample per GSV cycle: { t, total, tracked, used, inView:{}, cn0:{} } */
    this.satHistory = [];
    /** Sky tracks: satellite id -> [{ t, el, az }] */
    this.trails = new Map();

    /** Ids of satellites used in the fix (from GSA). */
    this.used = new Set();
    this.hasGsa = false;
    this.fixType = null;
    this._usedPending = null;

    this._groups = new Map();
    this._pending = new Map();
    this._completed = new Set();
    this._satsDirty = false;
    this._satCache = null;
    this._enuCache = null;
    this._lastType = null;
    this._pushes = 0;

    /** Sentence counts by type, and totals. */
    this.counts = {};
    this.total = 0;
    this.checksumErrors = 0;
    this.ignored = 0;

    this._notify();
  }

  /**
   * Feed one line of receiver output.
   *
   * @param {string} line
   * @param {number} [timeHint] ms since the epoch, used as the data time
   *   while the stream itself carries no UTC time (e.g. a GSV-only feed)
   */
  ingest(line, timeHint) {
    const s = parseSentence(line);
    if (!s) {
      if (line.trim()) this.ignored++;
      return;
    }
    this.total++;
    if (s.checksum === false) {
      this.checksumErrors++;
      this._notify();
      return;
    }
    this.counts[s.type] = (this.counts[s.type] ?? 0) + 1;

    if (this._lastType === 'GSA' && s.type !== 'GSA') this._publishUsed();

    if (!this.hasNmeaTime) {
      if (timeHint != null) {
        if (this.t != null && timeHint !== this.t && this._satsDirty) this._commitSats();
        this.t = timeHint;
      } else {
        this.t = Date.now();
      }
    }
    if (s.type === 'RMC' && s.date != null) this._setDay(s.date);
    if (s.tod != null) this._advance(s.tod);

    switch (s.type) {
      case 'GGA': this._gga(s); break;
      case 'RMC': this._velocity(s); break;
      case 'VTG': this._velocity(s); break;
      case 'GSA': this._gsa(s); break;
      case 'GSV': this._gsv(s); break;
      case 'GST': this._gst(s); break;
      default: break;
    }
    this._lastType = s.type;
    this._notify();
  }

  /** Feed a block of text containing any number of lines. */
  ingestText(text, timeHint) {
    for (const line of text.split(/\r?\n/)) {
      if (line) this.ingest(line, timeHint);
    }
  }

  /**
   * Satellites currently in view, merged across signals and sorted by
   * constellation then number:
   * { id, cons, prn, el, az, snr (strongest signal), signals: [{ name, snr }], used }
   */
  satellites() {
    if (this._satCache) return this._satCache;
    const byId = new Map();
    for (const [key, g] of this._groups) {
      if (this.t != null && g.t < this.t - GROUP_STALE_MS) {
        this._groups.delete(key);
        continue;
      }
      for (const s of g.sats) {
        let sat = byId.get(s.id);
        if (!sat) {
          sat = { id: s.id, cons: s.cons, prn: s.prn, order: s.order, el: null, az: null, snr: null, signals: [] };
          byId.set(s.id, sat);
        }
        if (s.el != null) sat.el = s.el;
        if (s.az != null) sat.az = s.az;
        if (s.snr != null && (sat.snr == null || s.snr > sat.snr)) sat.snr = s.snr;
        sat.signals.push({ name: s.signal ?? 'C/N0', snr: s.snr });
      }
    }
    const sats = [...byId.values()].sort((a, b) => a.order - b.order);
    for (const sat of sats) {
      sat.used = this.used.has(sat.id);
      sat.signals.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    }
    this._satCache = sats;
    return sats;
  }

  /** ENU scatter of the fixes in the last windowMs (cached per update). */
  enu(windowMs) {
    const c = this._enuCache;
    if (c && c.windowMs === windowMs && c.n === this.fix.length && c.t === this.t) return c.value;
    const value = enuAboutMean(since(this.fix, (this.t ?? 0) - windowMs));
    this._enuCache = { windowMs, n: this.fix.length, t: this.t, value };
    return value;
  }

  /** The most recent sample of a series, or null. */
  last(series) {
    const arr = this[series];
    return arr.length ? arr[arr.length - 1] : null;
  }

  // --- time ---------------------------------------------------------------

  _setDay(day) {
    if (this._day != null && day !== this._day && !this._dayFromRmc) {
      // Samples so far were stamped against a guessed date; move them.
      this._rebase(day - this._day);
    }
    if (!this._dayFromRmc || day > this._day) this._day = day;
    this._dayFromRmc = true;
  }

  _rebase(delta) {
    for (const arr of [this.fix, this.dop, this.gst, this.vel, this.satHistory]) {
      for (const p of arr) p.t += delta;
    }
    for (const trail of this.trails.values()) for (const p of trail) p.t += delta;
    for (const g of this._groups.values()) g.t += delta;
    if (this.t != null) this.t += delta;
  }

  _advance(tod) {
    if (this._day == null) this._day = Math.floor((this.t ?? Date.now()) / DAY_MS) * DAY_MS;
    if (this._lastTod != null && tod < this._lastTod - DAY_MS / 2000) this._day += DAY_MS;
    this._lastTod = tod;
    const t = this._day + Math.round(tod * 1000);
    if (!this.hasNmeaTime) {
      // Anything stamped so far used the wall clock or a hint; restart cleanly.
      this.hasNmeaTime = true;
      for (const g of this._groups.values()) g.t = t;
      this.satHistory.length = 0;
      this.dop.length = 0;
      this.vel.length = 0;
      this.trails.clear();
      this.t = t;
      return;
    }
    if (t > this.t) {
      if (this._satsDirty) this._commitSats();
      this.t = t;
    }
  }

  // --- sentences ----------------------------------------------------------

  _gga(s) {
    this._push(this.fix, {
      t: this.t,
      lat: s.lat,
      lon: s.lon,
      alt: s.alt,
      quality: s.quality,
      numSats: s.numSats,
      hdop: s.hdop,
      diffAge: s.diffAge
    });
  }

  _velocity(s) {
    if (s.speedKn == null && s.course == null) return;
    const sample = {
      t: this.t,
      speed: s.speedKn != null ? s.speedKn * KNOTS_TO_MS : null,
      course: s.course
    };
    this._upsert(this.vel, sample);
  }

  _gst(s) {
    this._upsert(this.gst, { t: this.t, rms: s.rms, sigLat: s.sigLat, sigLon: s.sigLon, sigAlt: s.sigAlt });
  }

  _gsa(s) {
    if (this._lastType !== 'GSA' || !this._usedPending) this._usedPending = new Set();
    for (const sat of s.sats) this._usedPending.add(sat.id);
    this.fixType = s.fixType;
    if (s.pdop != null || s.hdop != null || s.vdop != null) {
      this._upsert(this.dop, { t: this.t, pdop: s.pdop, hdop: s.hdop, vdop: s.vdop });
    }
  }

  _publishUsed() {
    if (!this._usedPending) return;
    this.used = this._usedPending;
    this._usedPending = null;
    this.hasGsa = true;
    this._satCache = null;
  }

  _gsv(s) {
    if (s.index == null || s.total == null) return;
    const key = `${s.talker}:${s.signalId ?? ''}`;
    if (s.index === 1) {
      // The same talker/signal starting again means a new cycle has begun.
      if (this._completed.has(key)) this._commitSats();
      this._pending.set(key, []);
    }
    const pending = this._pending.get(key);
    if (!pending) return;
    pending.push(...s.sats);
    if (s.index >= s.total) {
      this._pending.delete(key);
      this._groups.set(key, { t: this.t, sats: pending });
      this._completed.add(key);
      this._satsDirty = true;
      this._satCache = null;
    }
  }

  /** Record one satellite-statistics sample for the cycle just finished. */
  _commitSats() {
    const sats = this.satellites();
    const sample = { t: this.t, total: sats.length, tracked: 0, used: null, inView: {}, cn0: {} };
    const acc = {};
    for (const sat of sats) {
      sample.inView[sat.cons] = (sample.inView[sat.cons] ?? 0) + 1;
      if (sat.snr != null) {
        sample.tracked++;
        const a = (acc[sat.cons] ??= { sum: 0, n: 0, max: 0 });
        a.sum += sat.snr;
        a.n++;
        if (sat.snr > a.max) a.max = sat.snr;
      }
      if (sat.el != null && sat.az != null) {
        let trail = this.trails.get(sat.id);
        if (!trail) this.trails.set(sat.id, (trail = []));
        const lastPt = trail[trail.length - 1];
        if (!lastPt || lastPt.el !== sat.el || lastPt.az !== sat.az) {
          trail.push({ t: this.t, el: sat.el, az: sat.az });
          if (trail.length > 2000) trail.splice(0, trail.length - 2000);
        }
      }
    }
    for (const [cons, a] of Object.entries(acc)) sample.cn0[cons] = { mean: a.sum / a.n, max: a.max };
    if (this.hasGsa) sample.used = this.used.size;
    else {
      const gga = this.last('fix');
      if (gga && gga.numSats != null && this.t - gga.t < 5000) sample.used = gga.numSats;
    }
    this._push(this.satHistory, sample);
    this._completed.clear();
    this._satsDirty = false;
  }

  // --- storage ------------------------------------------------------------

  _push(arr, sample) {
    arr.push(sample);
    if (++this._pushes % 512 === 0) this._trim();
  }

  /** Replace the last sample if it has (almost) the same time, else append. */
  _upsert(arr, sample) {
    const prev = arr[arr.length - 1];
    if (prev && Math.abs(prev.t - sample.t) < 50) {
      for (const [k, v] of Object.entries(sample)) if (v != null) prev[k] = v;
    } else {
      this._push(arr, sample);
    }
  }

  _trim() {
    const cutoff = this.t - this.historyMs;
    for (const arr of [this.fix, this.dop, this.gst, this.vel, this.satHistory]) {
      let i = lowerBound(arr, cutoff);
      if (arr.length - i > MAX_SAMPLES) i = arr.length - MAX_SAMPLES;
      if (i > 0) arr.splice(0, i);
    }
    for (const [id, trail] of this.trails) {
      const i = lowerBound(trail, cutoff);
      if (i >= trail.length) this.trails.delete(id);
      else if (i > 0) trail.splice(0, i);
    }
  }

  _notify() {
    if (this._scheduled) return;
    this._scheduled = true;
    schedule(() => {
      this._scheduled = false;
      this.dispatchEvent(new Event('update'));
    });
  }
}

export { CONSTELLATIONS };
