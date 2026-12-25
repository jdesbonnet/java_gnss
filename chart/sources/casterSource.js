/*
 * Polls the NTRIP caster's station status endpoint (GET /stations) and feeds
 * the NMEA carried by each new status update for one mountpoint.
 *
 * Each station object has a `mountpoint` and a `statusUpdates` list; each
 * update has a `timestamp` and NMEA text in `nmeaSentences` and/or the older
 * `gsvSentences` field.
 */

import { Source } from './lines.js';

export class CasterSource extends Source {
  /** Called with the mountpoint names found in each response. */
  onStations = () => {};

  /**
   * @param {Object} options
   * @param {string} options.url        the /stations URL
   * @param {string} [options.mountpoint] blank selects the first station
   * @param {number} [options.intervalMs=5000]
   */
  constructor({ url, mountpoint = '', intervalMs = 5000 }) {
    super();
    this.url = url;
    this.mountpoint = mountpoint.trim();
    this.intervalMs = intervalMs;
    this.lastTimestamp = -Infinity;
    this.timer = null;
    this.abort = null;
  }

  async start() {
    this.abort = new AbortController();
    this.status('connecting', this.url);
    await this.#poll();
    if (this.abort) this.timer = setInterval(() => this.#poll(), this.intervalMs);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.abort?.abort();
    this.abort = null;
    this.status('idle');
  }

  async #poll() {
    const signal = this.abort?.signal;
    if (!signal) return;
    try {
      const res = await fetch(this.url, { signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const stations = await res.json();
      if (!Array.isArray(stations)) throw new Error('Response is not a list of stations');
      this.onStations(stations.map((s) => String(s.mountpoint ?? '')).filter(Boolean));

      const station = this.mountpoint
        ? stations.find((s) => s.mountpoint === this.mountpoint)
        : stations[0];
      if (!station) {
        // Not fatal: the station may connect later, so keep polling.
        this.status('connecting', this.mountpoint ? `No station "${this.mountpoint}" yet` : 'No stations connected yet');
        return;
      }

      let fresh = 0;
      for (const update of station.statusUpdates ?? []) {
        const ts = Number(update.timestamp);
        if (!(ts > this.lastTimestamp)) continue;
        this.lastTimestamp = ts;
        fresh++;
        // Timestamps may be in seconds or milliseconds.
        const hint = ts > 0 ? (ts < 1e11 ? ts * 1000 : ts) : undefined;
        for (const text of [update.nmeaSentences, update.gsvSentences]) {
          if (typeof text !== 'string') continue;
          for (const line of text.split(/\r?\n/)) if (line) this.onLine(line, hint);
        }
      }
      this.status('live', `${station.mountpoint}${fresh ? '' : ' (no new status)'}`);
    } catch (err) {
      if (err.name === 'AbortError') return;
      this.status('connecting', `${err.message}; retrying every ${Math.round(this.intervalMs / 1000)} s`);
    }
  }
}
