/*
 * Shared plumbing for the input sources.
 *
 * Every source has the same shape:
 *   const src = new SomeSource(options);
 *   src.onLine = (line, timeHint) => store.ingest(line, timeHint);
 *   src.onStatus = (state, message) => ...;   // 'connecting' | 'live' | 'ended' | 'error' | 'idle'
 *   await src.start();
 *   src.stop();
 */

export class Source {
  onLine = () => {};
  onStatus = () => {};

  status(state, message = '') {
    this.onStatus(state, message);
  }
}

/** Splits arbitrary text chunks into complete lines. */
export class LineSplitter {
  #buffer = '';

  /** @returns {string[]} the complete lines the chunk finished */
  push(chunk) {
    this.#buffer += chunk;
    const lines = this.#buffer.split(/\r?\n/);
    this.#buffer = lines.pop() ?? '';
    // A receiver that never sends a newline must not grow the buffer forever.
    if (this.#buffer.length > 65536) this.#buffer = '';
    return lines.filter((l) => l.length > 0);
  }

  flush() {
    const rest = this.#buffer;
    this.#buffer = '';
    return rest ? [rest] : [];
  }
}
