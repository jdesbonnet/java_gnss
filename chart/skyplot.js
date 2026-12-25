/*
 * skyplot.js
 *
 * Live sky plot of GNSS satellites: azimuth around the circle (north up),
 * elevation from the horizon at the rim to the zenith at the centre.
 * Colour is the constellation, marker size the signal strength (C/N0), and a
 * dark outline marks satellites used in the position fix. Recent tracks are
 * drawn as trails.
 *
 * Usage, standalone:
 *   import SkyPlot from './skyplot.js';
 *   const plot = new SkyPlot({ container: '#skyplot', size: 500 });
 *   plot.update(arrayOfNmeaSentences);     // GSV (and optionally GSA)
 *
 * Usage, with a shared store (see store.js):
 *   plot.update(store);
 */

import { ChartBase, d3, INK, consColor, consName, showTip, hideTip, CONSTELLATIONS } from './charts/common.js';
import { GnssStore } from './store.js';

export default class SkyPlot extends ChartBase {
  /**
   * @param {Object} options
   * @param {string|HTMLElement} options.container - Selector or element to host the plot
   * @param {number} [options.size] - Fixed diameter in pixels; omit to fill the container
   * @param {number} [options.historyLength] - Trail length in satellite updates when fed sentences directly
   */
  constructor({ container, size, historyLength = 100 }) {
    super({ container, margin: { top: 0, right: 0, bottom: 0, left: 0 }, label: 'Sky plot' });
    if (size) {
      this.el.style.width = `${size}px`;
      this.el.style.height = `${size + 28}px`;
    }
    this.historyLength = historyLength;
    this.ownStore = null;
    this.grid = this.layer('grid');
    this.layer('trails');
    this.layer('sats');
  }

  /**
   * @param {GnssStore|string[]} input a store, or an array of NMEA sentences
   */
  update(input) {
    if (Array.isArray(input)) {
      this.ownStore ??= new GnssStore();
      for (const sentence of input) this.ownStore.ingest(sentence);
      super.update(this.ownStore);
    } else {
      super.update(input);
    }
  }

  draw(store) {
    const sats = store.satellites().filter((s) => s.el != null && s.az != null);
    if (!sats.length) {
      this.setEmpty('Waiting for GSV sentences');
      return;
    }
    this.setEmpty(null);

    const size = Math.min(this.w, this.h);
    const R = Math.max(10, size / 2 - 18);
    const cx = this.w / 2;
    const cy = this.h / 2;
    const pos = (el, az) => {
      const r = (R * (90 - el)) / 90;
      const a = (az * Math.PI) / 180;
      return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
    };

    this.#drawGrid(cx, cy, R);

    // Trails: with a shared store they cover the time window; when fed
    // sentences directly they cover the last historyLength updates.
    const t0 = this.ownStore ? -Infinity : store.t - this.windowMs;
    const visible = new Set(sats.map((s) => s.id));
    const trails = [];
    for (const sat of sats) {
      let pts = store.trails.get(sat.id) ?? [];
      pts = this.ownStore ? pts.slice(-this.historyLength) : pts.filter((p) => p.t >= t0);
      const path = [...pts.map((p) => pos(p.el, p.az)), pos(sat.el, sat.az)];
      if (path.length > 1 && visible.has(sat.id)) trails.push({ id: sat.id, cons: sat.cons, path });
    }
    this.layer('trails').selectAll('path').data(trails, (d) => d.id).join('path')
      .style('fill', 'none')
      .style('stroke', (d) => consColor(d.cons))
      .style('stroke-width', 1.5)
      .style('stroke-opacity', 0.45)
      .style('stroke-linecap', 'round')
      .attr('d', (d) => d3.line()(d.path));

    const radius = (s) => (s.snr == null ? 4 : 4 + 5 * Math.max(0, Math.min(1, (s.snr - 20) / 30)));
    const showLabels = sats.length <= 70 && R > 90;
    const groups = this.layer('sats').selectAll('g.sat').data(sats, (d) => d.id).join((enter) => {
      const g = enter.append('g').attr('class', 'sat');
      g.append('circle').attr('class', 'ring');
      g.append('circle').attr('class', 'dot');
      g.append('text').attr('text-anchor', 'middle').style('font-size', '10px')
        .style('paint-order', 'stroke').style('stroke-width', 3).style('stroke-linejoin', 'round');
      g.append('circle').attr('class', 'hit').attr('r', 12).style('fill', 'transparent');
      return g;
    });
    groups.attr('transform', (d) => `translate(${pos(d.el, d.az)})`)
      .on('pointermove', (event, d) => showTip(event, `${d.id} · ${consName(d.cons)}`, [
        { label: 'Elevation', value: `${d.el}°` },
        { label: 'Azimuth', value: `${d.az}°` },
        ...d.signals.map((sig) => ({ label: sig.name, value: sig.snr == null ? 'not tracked' : `${sig.snr} dB-Hz` })),
        ...(store.hasGsa ? [{ label: 'Used in fix', value: d.used ? 'yes' : 'no' }] : [])
      ]))
      .on('pointerleave', hideTip);
    // The outer ring separates overlapping markers; it turns dark for
    // satellites used in the fix.
    groups.select('.ring')
      .attr('r', (d) => radius(d) + 2)
      .style('fill', (d) => (store.hasGsa && d.used ? INK.primary : INK.surface));
    groups.select('.dot')
      .attr('r', (d) => (d.snr == null ? radius(d) - 1 : radius(d)))
      .style('fill', (d) => (d.snr == null ? INK.surface : consColor(d.cons)))
      .style('stroke', (d) => (d.snr == null ? consColor(d.cons) : 'none'))
      .style('stroke-width', 2);
    groups.select('text')
      .attr('y', (d) => -radius(d) - 5)
      .style('display', showLabels ? null : 'none')
      .style('fill', INK.primary)
      .style('stroke', INK.surface)
      .text((d) => d.id);

    const present = CONSTELLATIONS.filter((c) => sats.some((s) => s.cons === c.key));
    this.setLegend(
      [
        ...present.map((c) => ({ label: c.name, color: consColor(c.key), shape: 'dot' })),
        ...(store.hasGsa ? [{ label: 'Used in fix', color: INK.primary, shape: 'ring' }] : [])
      ],
      'Marker size: C/N0'
    );
  }

  #drawGrid(cx, cy, R) {
    const key = `${cx},${cy},${R}`;
    if (key === this._gridKey) return;
    this._gridKey = key;
    const g = this.grid;
    g.selectAll('*').remove();
    g.append('circle').attr('cx', cx).attr('cy', cy).attr('r', R).style('fill', 'none').style('stroke', INK.axis);
    for (const el of [30, 60]) {
      const r = (R * (90 - el)) / 90;
      g.append('circle').attr('cx', cx).attr('cy', cy).attr('r', r).style('fill', 'none').style('stroke', INK.grid);
      g.append('text').attr('x', cx + 3).attr('y', cy - r - 3).style('fill', INK.secondary).style('font-size', '10px').text(`${el}°`);
    }
    for (let az = 0; az < 360; az += 45) {
      const a = (az * Math.PI) / 180;
      g.append('line').attr('x1', cx).attr('y1', cy)
        .attr('x2', cx + R * Math.sin(a)).attr('y2', cy - R * Math.cos(a))
        .style('stroke', INK.grid);
    }
    for (const [label, az] of [['N', 0], ['E', 90], ['S', 180], ['W', 270]]) {
      const a = (az * Math.PI) / 180;
      g.append('text')
        .attr('x', cx + (R + 10) * Math.sin(a)).attr('y', cy - (R + 10) * Math.cos(a))
        .attr('text-anchor', 'middle').attr('dy', '0.35em')
        .style('fill', INK.secondary).style('font-size', '12px').style('font-weight', 600)
        .text(label);
    }
  }
}
