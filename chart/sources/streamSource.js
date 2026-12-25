/*
 * Reads NMEA lines from a network stream:
 *   ws:// or wss://      WebSocket (text or binary frames)
 *   http:// or https://  Server-Sent Events (EventSource)
 *
 * A frame or event may carry one sentence, several lines, or an arbitrary
 * chunk of a byte stream; all three work.
 */

import { Source, LineSplitter } from './lines.js';

export class StreamSource extends Source {
  /** @param {{ url: string }} options */
  constructor({ url }) {
    super();
    this.url = url.trim();
    this.running = false;
    this.ws = null;
    this.es = null;
    this.retryTimer = null;
    this.retryMs = 1000;
  }

  get kind() {
    return /^wss?:/i.test(this.url) ? 'WebSocket' : 'SSE';
  }

  async start() {
    if (!/^(wss?|https?):\/\//i.test(this.url)) {
      this.status('error', 'URL must start with ws://, wss://, http:// or https://');
      return;
    }
    this.running = true;
    this.#connect();
  }

  stop() {
    this.running = false;
    clearTimeout(this.retryTimer);
    this.ws?.close();
    this.es?.close();
    this.ws = this.es = null;
    this.status('idle');
  }

  #connect() {
    if (!this.running) return;
    this.status('connecting', this.url);
    try {
      if (this.kind === 'WebSocket') this.#connectWebSocket();
      else this.#connectSse();
    } catch (err) {
      this.running = false;
      this.status('error', err.message);
    }
  }

  #connectWebSocket() {
    const splitter = new LineSplitter();
    const decoder = new TextDecoder('latin1');
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.retryMs = 1000;
      this.status('live', `WebSocket ${this.url}`);
    };
    ws.onmessage = (event) => {
      const text = typeof event.data === 'string' ? event.data : decoder.decode(event.data, { stream: true });
      this.#deliver(text, splitter);
    };
    ws.onclose = () => {
      if (this.ws !== ws || !this.running) return;
      this.ws = null;
      this.status('connecting', `WebSocket closed, retrying in ${Math.round(this.retryMs / 1000)} s`);
      this.retryTimer = setTimeout(() => this.#connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 30000);
    };
  }

  #connectSse() {
    const splitter = new LineSplitter();
    const es = new EventSource(this.url);
    this.es = es;
    es.onopen = () => this.status('live', `SSE ${this.url}`);
    es.onmessage = (event) => this.#deliver(`${event.data}\n`, splitter);
    es.onerror = () => {
      if (this.es !== es || !this.running) return;
      // EventSource reconnects by itself unless the server refused outright.
      if (es.readyState === EventSource.CLOSED) {
        this.running = false;
        this.status('error', 'SSE connection refused');
      } else {
        this.status('connecting', 'SSE connection lost, retrying');
      }
    };
  }

  /** One sentence per message is the common case; chunked streams also work. */
  #deliver(text, splitter) {
    if (!/[\r\n]/.test(text) && text.startsWith('$')) {
      for (const line of splitter.flush()) this.onLine(line);
      this.onLine(text);
      return;
    }
    for (const line of splitter.push(text)) this.onLine(line);
  }
}
