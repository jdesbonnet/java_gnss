/*
 * Reads NMEA straight from a GNSS receiver on a serial/USB port using the
 * Web Serial API (Chromium browsers, secure context or localhost only).
 */

import { Source, LineSplitter } from './lines.js';

export class SerialSource extends Source {
  static get supported() {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  /** @param {{ baudRate?: number }} options */
  constructor({ baudRate = 115200 } = {}) {
    super();
    this.baudRate = baudRate;
    this.port = null;
    this.reader = null;
    this.running = false;
  }

  /** Must be called from a user gesture: the browser shows a port picker. */
  async start() {
    if (!SerialSource.supported) {
      this.status('error', 'Web Serial is not available in this browser');
      return;
    }
    try {
      this.port = await navigator.serial.requestPort();
      this.status('connecting', `${this.baudRate} baud`);
      await this.port.open({ baudRate: this.baudRate });
    } catch (err) {
      this.port = null;
      this.status(err.name === 'NotFoundError' ? 'idle' : 'error', err.name === 'NotFoundError' ? '' : err.message);
      return;
    }
    this.running = true;
    this.status('live', `Serial port, ${this.baudRate} baud`);
    this.#readLoop();
  }

  async stop() {
    this.running = false;
    try {
      await this.reader?.cancel();
    } catch { /* already closed */ }
    this.status('idle');
  }

  async #readLoop() {
    const splitter = new LineSplitter();
    const decoder = new TextDecoder('latin1');
    let failure = null;
    try {
      while (this.running && this.port.readable) {
        this.reader = this.port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await this.reader.read();
            if (done) break;
            for (const line of splitter.push(decoder.decode(value, { stream: true }))) this.onLine(line);
          }
        } finally {
          this.reader.releaseLock();
          this.reader = null;
        }
        if (!this.running) break;
      }
    } catch (err) {
      failure = err;
    }
    try {
      await this.port.close();
    } catch { /* device already gone */ }
    this.port = null;
    if (this.running) {
      this.running = false;
      this.status('error', failure ? failure.message : 'Serial port closed');
    }
  }
}
