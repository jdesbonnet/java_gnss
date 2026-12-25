/*
 * TimeSeries: a line chart (optionally stacked areas, optionally stepped)
 * over the most recent windowMs of data, with a crosshair tooltip.
 *
 * Usage:
 *   new TimeSeries({
 *     container: '#dop',
 *     rows: (store, t0) => since(store.dop, t0),          // [{ t, ... }]
 *     series: [{ key: 'pdop', label: 'PDOP', color: SERIES[0] }],
 *     unit: '', zero: true,
 *     empty: 'Waiting for GSA sentences'
 *   });
 */

import { ChartBase, d3, INK, fmtTime, fmtNum, thin, showTip, hideTip } from './common.js';

export class TimeSeries extends ChartBase {
  /**
   * @param {Object} options
   * @param {(store, t0: number) => Array} options.rows  samples from t0 on, each with a `t`
   * @param {Array<{key, label, color, value?: (row) => number|null, shape?: string}>} options.series
   * @param {boolean} [options.stacked]   draw the series as stacked areas
   * @param {Array} [options.overlay]     extra line series drawn over a stack
   * @param {boolean} [options.step]      hold each value until the next sample
   * @param {boolean} [options.zero]      keep zero in the y domain
   * @param {[number, number]} [options.domain] fixed y domain
   * @param {string} [options.unit]
   * @param {(v: number) => string} [options.tickFormat]
   * @param {string} [options.empty]      message when there is no data
   */
  constructor(options) {
    super({ ...options, label: options.label ?? 'Time series' });
    this.opt = { overlay: [], unit: '', zero: false, stacked: false, step: false, ...options };
    const value = (s) => ({ ...s, value: s.value ?? ((row) => row[s.key] ?? null) });
    this.series = this.opt.series.map(value);
    this.overlay = this.opt.overlay.map(value);

    this.layer('y-axis');
    this.layer('areas');
    this.layer('lines');
    this.layer('x-axis');
    this.cross = this.layer('cross').style('display', 'none');
    this.cross.append('line').style('stroke', INK.secondary).style('stroke-width', 1);
    this.hit = this.g.append('rect').style('fill', 'none').style('pointer-events', 'all')
      .on('pointermove', (event) => this.#hover(event))
      .on('pointerleave', () => {
        this.cross.style('display', 'none');
        hideTip();
      });
  }

  draw(store) {
    const t1 = store.t;
    const t0 = t1 == null ? 0 : t1 - this.windowMs;
    const all = t1 == null ? [] : this.opt.rows(store, t0);
    const has = (s) => all.some((row) => s.value(row) != null);
    const series = this.series.filter(has);
    const overlay = this.overlay.filter(has);
    if (!series.length && !overlay.length) {
      this.setEmpty(this.opt.empty ?? 'No data yet');
      return;
    }
    this.setEmpty(null);
    const rows = thin(all, Math.max(200, this.w));

    const x = d3.scaleUtc().domain([t0, t1]).range([0, this.w]);
    const stackSeries = this.opt.stacked ? series : [];
    const lineSeries = this.opt.stacked ? overlay : [...series, ...overlay];

    // Stack bottoms and tops per row.
    const stacks = stackSeries.map(() => []);
    for (const row of rows) {
      let base = 0;
      stackSeries.forEach((s, i) => {
        const v = s.value(row) ?? 0;
        stacks[i].push({ t: row.t, y0: base, y1: base + v });
        base += v;
      });
    }

    let lo = Infinity;
    let hi = -Infinity;
    for (const row of rows) {
      for (const s of lineSeries) {
        const v = s.value(row);
        if (v == null) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    for (const layer of stacks) for (const p of layer) if (p.y1 > hi) hi = p.y1;
    if (stackSeries.length || this.opt.zero) lo = Math.min(lo, 0);
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    if (hi === lo) { hi += Math.abs(hi) * 0.1 || 1; if (!this.opt.zero) lo -= Math.abs(lo) * 0.1 || 1; }
    const pad = (hi - lo) * 0.08;
    const domain = this.opt.domain ?? [lo < 0 || !this.opt.zero && !stackSeries.length ? lo - pad : lo, hi + pad];
    const y = d3.scaleLinear().domain(domain).range([this.h, 0]);
    if (!this.opt.domain) y.nice(4);

    this.drawYAxis(y, { ticks: Math.max(2, Math.min(5, Math.floor(this.h / 36))), format: this.opt.tickFormat ?? y.tickFormat(4) });
    this.drawTimeAxis(x);

    const curve = this.opt.step ? d3.curveStepAfter : d3.curveLinear;
    const area = d3.area().curve(curve).x((p) => x(p.t)).y0((p) => y(p.y0)).y1((p) => y(p.y1));
    const top = d3.line().curve(curve).x((p) => x(p.t)).y((p) => y(p.y1));
    this.layer('areas').selectAll('g').data(stackSeries, (s) => s.key).join((enter) => {
      const g = enter.append('g');
      g.append('path').attr('class', 'fill').style('fill-opacity', 0.3).style('stroke', 'none');
      g.append('path').attr('class', 'top').style('fill', 'none').style('stroke-width', 1.5).style('stroke-linejoin', 'round');
      return g;
    }).each(function (s, i) {
      const g = d3.select(this);
      g.select('.fill').style('fill', s.color).attr('d', area(stacks[i]));
      g.select('.top').style('stroke', s.color).attr('d', top(stacks[i]));
    });

    this.layer('lines').selectAll('path').data(lineSeries, (s) => s.key).join('path')
      .style('fill', 'none')
      .style('stroke', (s) => s.color)
      .style('stroke-width', 2)
      .style('stroke-linejoin', 'round')
      .style('stroke-linecap', 'round')
      .style('stroke-dasharray', (s) => (s.shape === 'dash' ? '6 4' : null))
      .attr('d', (s) => d3.line().curve(curve).defined((row) => s.value(row) != null)
        .x((row) => x(row.t)).y((row) => y(s.value(row)))(rows));

    const shown = [...stackSeries, ...lineSeries];
    // One configured series needs no legend; the panel title names it.
    const needsLegend = this.series.length + this.overlay.length > 1;
    this.setLegend(needsLegend ? shown.map((s) => ({
      label: s.label, color: s.color, shape: s.shape ?? (stackSeries.includes(s) ? 'square' : 'line')
    })) : []);

    this.hit.attr('width', this.w).attr('height', this.h);
    this._hover = { rows, x, shown };
  }

  #hover(event) {
    const state = this._hover;
    if (!state || !state.rows.length) return;
    const [px] = d3.pointer(event, this.g.node());
    const t = +state.x.invert(px);
    const i = d3.bisector((row) => row.t).center(state.rows, t);
    const row = state.rows[i];
    const cx = Math.round(state.x(row.t)) + 0.5;
    this.cross.style('display', null).select('line').attr('x1', cx).attr('x2', cx).attr('y1', 0).attr('y2', this.h);
    showTip(event, `${fmtTime(row.t)} UTC`, state.shown.map((s) => ({
      label: s.label,
      color: s.color,
      value: (s.format ?? ((v) => fmtNum(v, this.opt.unit)))(s.value(row))
    })));
  }
}
