/*
 * Fix quality timeline: a band showing the GGA fix quality (no fix,
 * autonomous, DGPS, RTK float, RTK fixed) over the time window.
 */

import { ChartBase, d3, INK, fmtTime, showTip, hideTip } from './common.js';
import { since } from '../store.js';
import { FIX_QUALITY } from '../nmea.js';

/** Status colours are reserved for state; each is paired with its label. */
const QUALITY_COLOR = {
  0: 'var(--status-critical, #dc3c3d)',
  1: 'var(--status-neutral, #8a8a8a)',
  2: 'var(--status-warning, #fbb315)',
  5: 'var(--status-serious, #f18a59)',
  4: 'var(--status-good, #0aac23)'
};
const OTHER_COLOR = 'var(--status-other, #b9b9b9)';
const LEGEND_ORDER = [4, 5, 2, 1, 0];

export const qualityColor = (q) => QUALITY_COLOR[q] ?? OTHER_COLOR;
export const qualityLabel = (q) => FIX_QUALITY[q] ?? `Quality ${q}`;

export class FixTimeline extends ChartBase {
  constructor(options) {
    super({ ...options, margin: { top: 6, right: 12, bottom: 22, left: 36 }, label: 'Fix quality over time' });
    this.layer('bands');
    this.layer('x-axis');
    this.hit = this.g.append('rect').style('fill', 'none').style('pointer-events', 'all')
      .on('pointermove', (event) => this.#hover(event))
      .on('pointerleave', hideTip);
  }

  draw(store) {
    const t1 = store.t;
    const rows = t1 == null ? [] : since(store.fix, t1 - this.windowMs).filter((f) => f.quality != null);
    if (!rows.length) {
      this.setEmpty('Waiting for GGA sentences');
      return;
    }
    this.setEmpty(null);
    const x = d3.scaleUtc().domain([t1 - this.windowMs, t1]).range([0, this.w]);

    // Runs of equal quality. A run ends where the next begins, or after a
    // data gap of more than 5 s.
    const runs = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const run = runs[runs.length - 1];
      const prev = rows[i - 1];
      if (run && run.quality === row.quality && row.t - prev.t <= 5000) run.end = row.t;
      else {
        if (run && row.t - prev.t <= 5000) run.end = row.t;
        runs.push({ quality: row.quality, start: row.t, end: row.t });
      }
    }
    const bandH = Math.min(28, this.h);
    const top = (this.h - bandH) / 2;
    this.layer('bands').selectAll('rect').data(runs).join('rect')
      .attr('x', (d) => x(d.start)).attr('y', top)
      .attr('width', (d) => Math.max(1.5, x(d.end) - x(d.start))).attr('height', bandH)
      .style('fill', (d) => qualityColor(d.quality));
    this.drawTimeAxis(x);

    const present = new Set(rows.map((r) => r.quality));
    const items = LEGEND_ORDER.filter((q) => present.has(q)).map((q) => ({ label: qualityLabel(q), color: qualityColor(q), shape: 'square' }));
    for (const q of present) if (!LEGEND_ORDER.includes(q)) items.push({ label: qualityLabel(q), color: OTHER_COLOR, shape: 'square' });
    this.setLegend(items);

    this.hit.attr('width', this.w).attr('height', this.h);
    this._hover = { rows, x };
  }

  #hover(event) {
    const state = this._hover;
    if (!state) return;
    const [px] = d3.pointer(event, this.g.node());
    const i = d3.bisector((row) => row.t).center(state.rows, +state.x.invert(px));
    const row = state.rows[i];
    showTip(event, `${fmtTime(row.t)} UTC`, [
      { label: 'Fix', color: qualityColor(row.quality), value: qualityLabel(row.quality) },
      ...(row.numSats != null ? [{ label: 'Satellites used', value: String(row.numSats) }] : []),
      ...(row.diffAge != null ? [{ label: 'Correction age', value: `${row.diffAge} s` }] : [])
    ]);
  }
}
