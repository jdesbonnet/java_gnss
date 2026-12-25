/*
 * C/N0 bars: signal strength of every satellite in view. One group per
 * satellite, one bar per signal it is tracked on; colour is the
 * constellation. Satellites not used in the fix are drawn faded.
 */

import { ChartBase, d3, INK, consColor, consName, barPath, showTip, hideTip, CONSTELLATIONS } from './common.js';

export class Cn0Bars extends ChartBase {
  constructor(options) {
    super({ ...options, margin: { top: 8, right: 12, bottom: 34, left: 36 }, label: 'Signal strength by satellite' });
    this.layer('y-axis');
    this.layer('bars');
    this.layer('labels');
    this.layer('hits');
  }

  draw(store) {
    const sats = store.satellites();
    if (!sats.length) {
      this.setEmpty('Waiting for GSV sentences');
      return;
    }
    this.setEmpty(null);

    const y = d3.scaleLinear().domain([0, 55]).range([this.h, 0]);
    const x = d3.scaleBand().domain(sats.map((s) => s.id)).range([0, this.w]).paddingInner(0.25).paddingOuter(0.1);
    const bw = x.bandwidth();
    this.drawYAxis(y, { ticks: 5 });
    this.layer('y-axis').selectAll('line.base').data([0]).join('line').attr('class', 'base')
      .attr('x1', 0).attr('x2', this.w).attr('y1', this.h + 0.5).attr('y2', this.h + 0.5).style('stroke', INK.axis);

    const bars = [];
    for (const sat of sats) {
      const n = sat.signals.length;
      const gap = n > 1 && bw / n > 4 ? 2 : n > 1 ? 1 : 0;
      const width = Math.max(1, Math.min(24, (bw - gap * (n - 1)) / n));
      const start = x(sat.id) + (bw - (width * n + gap * (n - 1))) / 2;
      sat.signals.forEach((sig, i) => {
        if (sig.snr == null) return;
        bars.push({ key: `${sat.id}/${sig.name}`, sat, x: start + i * (width + gap), width, snr: sig.snr });
      });
    }
    this.layer('bars').selectAll('path').data(bars, (d) => d.key).join('path')
      .attr('d', (d) => barPath(d.x, y(d.snr), d.width, this.h - y(d.snr), 4))
      .style('fill', (d) => consColor(d.sat.cons))
      .style('fill-opacity', (d) => (store.hasGsa && !d.sat.used ? 0.35 : 1));

    const rotate = bw < 24;
    const every = Math.ceil(11 / Math.max(1, x.step()));
    this.layer('labels').selectAll('text').data(sats.filter((_, i) => i % every === 0), (d) => d.id).join('text')
      .attr('transform', (d) => {
        const cx = x(d.id) + bw / 2;
        return rotate ? `translate(${cx + 3},${this.h + 8}) rotate(-90)` : `translate(${cx},${this.h + 15})`;
      })
      .attr('text-anchor', rotate ? 'end' : 'middle')
      .style('font-size', rotate ? '9px' : '10px')
      .style('fill', INK.secondary)
      .text((d) => d.id);

    this.layer('hits').selectAll('rect').data(sats, (d) => d.id).join('rect')
      .attr('x', (d) => x(d.id) - (x.step() - bw) / 2).attr('width', x.step())
      .attr('y', 0).attr('height', this.h + this.margin.bottom)
      .style('fill', 'transparent')
      .on('pointermove', (event, d) => showTip(event, `${d.id} · ${consName(d.cons)}`, [
        ...d.signals.map((sig) => ({ label: sig.name, color: consColor(d.cons), value: sig.snr == null ? 'not tracked' : `${sig.snr} dB-Hz` })),
        ...(d.el != null ? [{ label: 'Elevation', value: `${d.el}°` }] : []),
        ...(store.hasGsa ? [{ label: 'Used in fix', value: d.used ? 'yes' : 'no' }] : [])
      ]))
      .on('pointerleave', hideTip);

    const present = CONSTELLATIONS.filter((c) => sats.some((s) => s.cons === c.key));
    const multi = sats.some((s) => s.signals.length > 1);
    this.setLegend(
      present.map((c) => ({ label: c.name, color: consColor(c.key), shape: 'square' })),
      [multi ? 'One bar per signal' : '', store.hasGsa ? 'Faded: not used in fix' : ''].filter(Boolean).join(' · ')
    );
  }
}
