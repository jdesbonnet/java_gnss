/*
 * C/N0 against elevation: one dot per satellite and signal. A healthy
 * antenna shows signal strength rising with elevation; dots well below the
 * trend point to obstruction or multipath.
 */

import { ChartBase, d3, INK, consColor, consName, showTip, hideTip, CONSTELLATIONS } from './common.js';

export class Cn0Elevation extends ChartBase {
  constructor(options) {
    super({ ...options, margin: { top: 8, right: 14, bottom: 34, left: 36 }, label: 'Signal strength against elevation' });
    this.layer('y-axis');
    this.layer('x-axis');
    this.layer('dots');
  }

  draw(store) {
    const dots = [];
    for (const sat of store.satellites()) {
      if (sat.el == null) continue;
      for (const sig of sat.signals) {
        if (sig.snr != null) dots.push({ key: `${sat.id}/${sig.name}`, sat, sig });
      }
    }
    if (!dots.length) {
      this.setEmpty('Waiting for GSV sentences');
      return;
    }
    this.setEmpty(null);

    const x = d3.scaleLinear().domain([0, 90]).range([0, this.w]);
    const y = d3.scaleLinear().domain([0, 55]).range([this.h, 0]);
    this.drawYAxis(y, { ticks: 5 });
    const xa = this.layer('x-axis');
    xa.selectAll('line').data([0]).join('line')
      .attr('x1', 0).attr('x2', this.w).attr('y1', this.h + 0.5).attr('y2', this.h + 0.5).style('stroke', INK.axis);
    xa.selectAll('text.tick').data([0, 15, 30, 45, 60, 75, 90]).join('text').attr('class', 'tick')
      .attr('x', (v) => x(v)).attr('y', this.h + 15).attr('text-anchor', 'middle')
      .style('fill', INK.secondary).text((v) => `${v}°`);
    xa.selectAll('text.title').data([0]).join('text').attr('class', 'title')
      .attr('x', this.w).attr('y', this.h + 30).attr('text-anchor', 'end')
      .style('fill', INK.secondary).text('Elevation');

    this.layer('dots').selectAll('circle').data(dots, (d) => d.key).join('circle')
      .attr('cx', (d) => x(d.sat.el)).attr('cy', (d) => y(d.sig.snr)).attr('r', 4.5)
      .style('fill', (d) => consColor(d.sat.cons))
      .style('stroke', INK.surface).style('stroke-width', 1.5)
      .on('pointermove', (event, d) => showTip(event, `${d.sat.id} · ${consName(d.sat.cons)}`, [
        { label: d.sig.name, color: consColor(d.sat.cons), value: `${d.sig.snr} dB-Hz` },
        { label: 'Elevation', value: `${d.sat.el}°` }
      ]))
      .on('pointerleave', hideTip);

    const present = CONSTELLATIONS.filter((c) => dots.some((d) => d.sat.cons === c.key));
    this.setLegend(present.map((c) => ({ label: c.name, color: consColor(c.key), shape: 'dot' })));
  }
}
