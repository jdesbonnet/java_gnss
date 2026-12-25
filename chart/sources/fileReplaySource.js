/*
 * Replays an NMEA log at a multiple of real time, paced by the UTC time in
 * the sentences themselves.
 */

import { Source } from './lines.js';
import { parseSentence } from '../nmea.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class FileReplaySource extends Source {
  /** Called with the fraction of the file replayed so far (0..1). */
  onProgress = () => {};

  /**
   * @param {Object} options
   * @param {File|Blob} [options.file] a local file, or
   * @param {string} [options.url]     a URL to fetch the log from
   * @param {number} [options.speed=1]
   */
  constructor({ file, url, speed = 1 }) {
    super();
    this.file = file;
    this.url = url;
    this.speed = speed;
    this.running = false;
  }

  async start() {
    this.running = true;
    this.status('connecting', this.file?.name ?? this.url);
    let text;
    try {
      if (this.file) text = await this.file.text();
      else {
        const res = await fetch(this.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        text = await res.text();
      }
    } catch (err) {
      this.running = false;
      this.status('error', err.message);
      return;
    }
    this.#run(text.split(/\r?\n/), this.file?.name ?? this.url);
  }

  stop() {
    this.running = false;
    this.status('idle');
  }

  async #run(lines, name) {
    this.status('live', name);
    let lastTod = null;
    let due = performance.now();
    for (let i = 0; i < lines.length && this.running; i++) {
      const line = lines[i];
      if (!line) continue;
      const tod = parseSentence(line)?.tod;
      if (tod != null) {
        if (lastTod != null && tod !== lastTod) {
          // Gaps in the log (and midnight) are skipped rather than waited out.
          const dt = tod - lastTod;
          due += (dt > 0 && dt < 10 ? dt * 1000 : 0) / this.speed;
        }
        lastTod = tod;
        const wait = due - performance.now();
        if (wait > 4) {
          this.onProgress(i / lines.length);
          await sleep(wait);
        } else if (wait < -1000) {
          due = performance.now(); // fell behind (hidden tab): don't burst
        }
      }
      this.onLine(line);
    }
    if (this.running) {
      this.running = false;
      this.onProgress(1);
      this.status('ended', `${name}: end of file`);
    }
  }
}
