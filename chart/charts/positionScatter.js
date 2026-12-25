/*
 * Position scatter: east/north offset of each fix from the mean position of
 * the time window, with CEP50 and 2DRMS rings.
 */

import { ChartBase, d3, INK, SERIES, fmtTime, thin, showTip, hideTip } from './common.js';

/** Format a length in metres with a unit that suits its size. */
export function fmtLength(m) {
  if (m == null || !Number.isFinite(m)) return '–';
  const a = Math.abs(m);
  if (a < 0.1) return `${(m * 1000).toFixed(1)} mm`;
  if (a < 1) return `${(m * 100).toFixed(1)} cm`;
  return `${m.toFixed(a < 10 ? 2 : 1)} m`;
}

/** One unit for a whole axis reaching ±half metres, e.g. "-2 m", "0 m", "2 m". */
function axisFormat(half) {
  const [k, unit] = half < 0.1 ? [1000, 'mm'] : half < 1 ? [100, 'cm'] : [1, 'm'];
  return (v) => `${+(v * k).toFixed(3)} ${unit}`;
}

export class PositionScatter extends ChartBase {
  constructor(options) {
    super({ ...options, margin: { top: 8, right: 12, bottom: 22, left: 12 }, label: 'Position scatter' });
    this.layer('grid');
    this.layer('rings');
    this.points = this.layer('points').append('path')
      .style('fill', 'none').style('stroke', SERIES[0]).style('stroke-opacity', 0.55)
      .style('stroke-width', 4).style('stroke-linecap', 'round');
    this.latest = this.layer('latest').append('circle').attr('r', 5)
      .style('fill', SERIES[0]).style('stroke', INK.surface).style('stroke-width', 2);
    this.marker = this.layer('marker').append('circle').attr('r', 6).style('display', 'none')
      .style('fill', 'none').style('stroke', INK.primary).style('stroke-width', 1.5);
    this.hit = this.g.append('rect').style('fill', 'none').style('pointer-events', 'all')
      .on('pointermove', (event) => this.#hover(event))
      .on('pointerleave', () => {
        this.marker.style('display', 'none');
        hideTip();
      });
  }

  draw(store) {
    const { points, stats } = store.t == null ? { points: [] } : store.enu(this.windowMs);
    if (!points.length) {
      this.setEmpty('Waiting for GGA sentences with a position');
      return;
    }
    this.setEmpty(null);

    const size = Math.min(this.w, this.h);
    const ox = (this.w - size) / 2;
    const oy = (this.h - size) / 2;
    let reach = stats.drms2;
    for (const p of points) reach = Math.max(reach, Math.abs(p.e), Math.abs(p.n));
    reach = Math.max(reach * 1.15, 0.005);
    const scale = d3.scaleLinear().domain([-reach, reach]).nice(4);
    const half = scale.domain()[1];
    const x = d3.scaleLinear().domain([-half, half]).range([ox, ox + size]);
    const y = d3.scaleLinear().domain([-half, half]).range([oy + size, oy]);

    // Grid: equal scales on both axes, labelled along the bottom and the
    // centre line so the tick labels never need a wide margin.
    const ticks = x.ticks(4);
    const grid = this.layer('grid');
    grid.selectAll('line.v').data(ticks).join('line').attr('class', 'v')
      .attr('x1', (v) => Math.round(x(v)) + 0.5).attr('x2', (v) => Math.round(x(v)) + 0.5)
      .attr('y1', oy).attr('y2', oy + size)
      .style('stroke', (v) => (v === 0 ? INK.axis : INK.grid));
    grid.selectAll('line.h').data(ticks).join('line').attr('class', 'h')
      .attr('y1', (v) => Math.round(y(v)) + 0.5).attr('y2', (v) => Math.round(y(v)) + 0.5)
      .attr('x1', ox).attr('x2', ox + size)
      .style('stroke', (v) => (v === 0 ? INK.axis : INK.grid));
    grid.selectAll('text.xt').data(ticks).join('text').attr('class', 'xt')
      .attr('x', (v) => x(v)).attr('y', oy + size + 15).attr('text-anchor', 'middle')
      .style('fill', INK.secondary).text(axisFormat(half));
    grid.selectAll('text.dir').data([['N', 0, half], ['E', half, 0]]).join('text').attr('class', 'dir')
      .attr('x', (d) => x(d[1]) + (d[0] === 'E' ? -4 : 5)).attr('y', (d) => y(d[2]) + (d[0] === 'E' ? -5 : 12))
      .attr('text-anchor', (d) => (d[0] === 'E' ? 'end' : 'start'))
      .style('fill', INK.secondary).style('font-weight', 600).text((d) => d[0]);

    const rings = [
      { key: 'cep', label: `CEP50 ${fmtLength(stats.cep50)}`, r: stats.cep50 },
      { key: 'drms', label: `2DRMS ${fmtLength(stats.drms2)}`, r: stats.drms2 }
    ].filter((r) => r.r > 0 && points.length > 2);
    const k = size / (2 * half);
    const rg = this.layer('rings').selectAll('g').data(rings, (d) => d.key).join((enter) => {
      const g = enter.append('g');
      g.append('circle').style('fill', 'none').style('stroke', INK.secondary)
        .style('stroke-width', 1.5).style('stroke-dasharray', '6 4');
      g.append('text').style('fill', INK.primary).style('paint-order', 'stroke')
        .style('stroke', INK.surface).style('stroke-width', 3).style('stroke-linejoin', 'round');
      return g;
    });
    rg.select('circle').attr('cx', x(0)).attr('cy', y(0)).attr('r', (d) => d.r * k);
    // Labels sit on opposite sides of the rings so they cannot collide.
    rg.select('text')
      .attr('x', x(0)).attr('y', (d) => (d.key === 'cep' ? y(0) + d.r * k + 13 : y(0) - d.r * k - 5))
      .attr('text-anchor', 'middle')
      .text((d) => d.label);

    const drawn = thin(points, 3000);
    this.points.attr('d', drawn.map((p) => `M${x(p.e).toFixed(1)},${y(p.n).toFixed(1)}h0`).join(''));
    const last = points[points.length - 1];
    this.latest.attr('cx', x(last.e)).attr('cy', y(last.n));

    this.setLegend([], [
      `${stats.n} fixes`,
      `σE ${fmtLength(stats.sigE)}`,
      `σN ${fmtLength(stats.sigN)}`,
      stats.sigU != null ? `σU ${fmtLength(stats.sigU)}` : ''
    ].filter(Boolean).join(' · '));

    this.hit.attr('x', ox).attr('y', oy).attr('width', size).attr('height', size);
    this._hover = { drawn, x, y };
  }

  #hover(event) {
    const state = this._hover;
    if (!state) return;
    const [px, py] = d3.pointer(event, this.g.node());
    let best = null;
    let bestD = 20 * 20;
    for (const p of state.drawn) {
      const d = (state.x(p.e) - px) ** 2 + (state.y(p.n) - py) ** 2;
      if (d < bestD) { bestD = d; best = p; }
    }
    if (!best) {
      this.marker.style('display', 'none');
      hideTip();
      return;
    }
    this.marker.style('display', null).attr('cx', state.x(best.e)).attr('cy', state.y(best.n));
    showTip(event, `${fmtTime(best.t)} UTC`, [
      { label: 'East', value: fmtLength(best.e) },
      { label: 'North', value: fmtLength(best.n) },
      ...(best.u != null ? [{ label: 'Up', value: fmtLength(best.u) }] : [])
    ]);
  }
}
