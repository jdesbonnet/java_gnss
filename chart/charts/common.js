/*
 * Shared pieces for the chart modules: colours, the responsive ChartBase,
 * legends and the hover tooltip.
 *
 * Colours are CSS custom properties (defined in dashboard.css) with literal
 * fallbacks, so a chart also works on a page without that stylesheet.
 */

import * as d3 from 'https://cdn.jsdelivr.net/npm/d3@7/+esm';
import { CONSTELLATIONS } from '../nmea.js';

export { d3, CONSTELLATIONS };

/** Categorical slots in their fixed order. */
export const SERIES = [
  'var(--series-1, #257de0)',
  'var(--series-2, #f47230)',
  'var(--series-3, #00b894)',
  'var(--series-4, #f2a600)',
  'var(--series-5, #ee7fac)',
  'var(--series-6, #008a17)',
  'var(--series-7, #6a4ce2)'
];

/** Each constellation owns one slot; the colour follows the entity. */
const CONS_COLOR = Object.fromEntries(CONSTELLATIONS.map((c, i) => [c.key, SERIES[i]]));
const CONS_NAME = Object.fromEntries(CONSTELLATIONS.map((c) => [c.key, c.name]));

export const consColor = (key) => CONS_COLOR[key] ?? 'var(--text-secondary, #666666)';
export const consName = (key) => CONS_NAME[key] ?? key;

export const INK = {
  primary: 'var(--text-primary, #191919)',
  secondary: 'var(--text-secondary, #666666)',
  grid: 'var(--grid, #e7e7e7)',
  axis: 'var(--axis, #c2c2c2)',
  surface: 'var(--surface-1, #ffffff)'
};

export const fmtTime = d3.utcFormat('%H:%M:%S');
const fmtTimeShort = d3.utcFormat('%H:%M');

/** Tick format for a time axis spanning windowMs. */
export const timeTickFormat = (windowMs) => (windowMs > 20 * 60000 ? fmtTimeShort : fmtTime);

/** Format a number with a sensible number of decimals for its size. */
export function fmtNum(v, unit = '') {
  if (v == null || !Number.isFinite(v)) return '–';
  const a = Math.abs(v);
  const digits = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
  return v.toFixed(digits) + (unit ? ` ${unit}` : '');
}

/** Thin an array to at most `max` items, always keeping the last one. */
export function thin(arr, max) {
  if (arr.length <= max) return arr;
  const step = Math.ceil(arr.length / max);
  const out = [];
  for (let i = (arr.length - 1) % step; i < arr.length; i += step) out.push(arr[i]);
  return out;
}

/** Path for a bar that is square at the baseline and rounded at the data end. */
export function barPath(x, y, w, h, r = 4) {
  r = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + r}a${r},${r} 0 0 1 ${r},${-r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}V${y + h}Z`;
}

// --- tooltip ---------------------------------------------------------------

let tipEl = null;

/**
 * Show the shared tooltip near a pointer event.
 * @param {MouseEvent} event
 * @param {string} title
 * @param {Array<{label: string, value: string, color?: string}>} rows
 */
export function showTip(event, title, rows = []) {
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.className = 'viz-tip';
    tipEl.setAttribute('role', 'status');
    Object.assign(tipEl.style, { position: 'fixed', pointerEvents: 'none', zIndex: 1000 });
    (document.querySelector('.viz-root') ?? document.body).appendChild(tipEl);
  }
  tipEl.replaceChildren();
  const head = document.createElement('div');
  head.className = 'viz-tip-title';
  head.textContent = title;
  tipEl.appendChild(head);
  for (const row of rows) {
    const line = document.createElement('div');
    line.className = 'viz-tip-row';
    const key = document.createElement('span');
    key.className = 'viz-tip-key';
    if (row.color) {
      const swatch = document.createElement('i');
      swatch.style.background = row.color;
      key.appendChild(swatch);
    }
    key.appendChild(document.createTextNode(row.label));
    const value = document.createElement('span');
    value.className = 'viz-tip-value';
    value.textContent = row.value;
    line.append(key, value);
    tipEl.appendChild(line);
  }
  tipEl.style.display = 'block';
  const { width, height } = tipEl.getBoundingClientRect();
  let x = event.clientX + 14;
  let y = event.clientY + 14;
  if (x + width > window.innerWidth - 8) x = event.clientX - width - 14;
  if (y + height > window.innerHeight - 8) y = event.clientY - height - 14;
  tipEl.style.left = `${Math.max(4, x)}px`;
  tipEl.style.top = `${Math.max(4, y)}px`;
}

export function hideTip() {
  if (tipEl) tipEl.style.display = 'none';
}

// --- base class ------------------------------------------------------------

/**
 * A chart that fills its container and redraws when the container resizes.
 *
 * Builds:  container.chart > .chart-legend + .chart-plot > svg + .chart-empty
 * Subclasses implement draw(store), using this.g (translated by the margin),
 * this.w and this.h (the inner plot size).
 */
export class ChartBase {
  /** How much history the chart shows, in ms. Set by the page. */
  windowMs = 300000;

  constructor({ container, margin = { top: 8, right: 12, bottom: 22, left: 36 }, label = 'Chart' }) {
    this.el = typeof container === 'string' ? document.querySelector(container) : container;
    if (!this.el) throw new Error(`Chart container not found: ${container}`);
    this.margin = margin;
    this.el.classList.add('chart');
    Object.assign(this.el.style, { display: 'flex', flexDirection: 'column', minHeight: '0' });

    this.legendEl = document.createElement('div');
    this.legendEl.className = 'chart-legend';
    this.plotEl = document.createElement('div');
    this.plotEl.className = 'chart-plot';
    Object.assign(this.plotEl.style, { position: 'relative', flex: '1 1 auto', minHeight: '0' });
    this.emptyEl = document.createElement('div');
    this.emptyEl.className = 'chart-empty';
    Object.assign(this.emptyEl.style, {
      position: 'absolute', inset: '0', display: 'none', alignItems: 'center', justifyContent: 'center',
      textAlign: 'center', font: '13px system-ui, sans-serif', color: INK.secondary, padding: '0 16px'
    });
    this.el.append(this.legendEl, this.plotEl);

    this.svg = d3.select(this.plotEl).append('svg')
      .attr('role', 'img')
      .attr('aria-label', label)
      .style('display', 'block')
      .style('position', 'absolute')
      .style('inset', '0')
      .style('font', '11px system-ui, -apple-system, "Segoe UI", sans-serif')
      .style('font-variant-numeric', 'tabular-nums');
    this.g = this.svg.append('g');
    this.plotEl.appendChild(this.emptyEl);

    this.w = 0;
    this.h = 0;
    this.store = null;
    this._legendKey = null;
    this.observer = new ResizeObserver(() => {
      this.#measure();
      this.render();
    });
    this.observer.observe(this.plotEl);
    this.#measure();
  }

  #measure() {
    const { width, height } = this.plotEl.getBoundingClientRect();
    this.width = Math.floor(width);
    this.height = Math.floor(height);
    this.w = Math.max(0, this.width - this.margin.left - this.margin.right);
    this.h = Math.max(0, this.height - this.margin.top - this.margin.bottom);
    this.svg.attr('width', this.width).attr('height', this.height);
    this.g.attr('transform', `translate(${this.margin.left},${this.margin.top})`);
  }

  /** Draw the chart from a GnssStore. */
  update(store) {
    this.store = store;
    this.render();
  }

  render() {
    if (!this.store || this.w < 20 || this.h < 20) return;
    this.draw(this.store);
  }

  /** Show a message instead of the plot, or pass null to show the plot. */
  setEmpty(message) {
    this.emptyEl.textContent = message ?? '';
    this.emptyEl.style.display = message ? 'flex' : 'none';
    this.g.style('display', message ? 'none' : null);
    if (message) {
      this.setLegend([]);
      hideTip();
    }
  }

  /**
   * @param {Array<{label: string, color?: string, shape?: 'line'|'dot'|'square'|'ring'|'dash'}>} items
   * @param {string} [note] plain text shown after the keys
   */
  setLegend(items, note = '') {
    const key = JSON.stringify([items, note]);
    if (key === this._legendKey) return;
    this._legendKey = key;
    this.legendEl.replaceChildren();
    for (const item of items) {
      const span = document.createElement('span');
      span.className = 'legend-item';
      const mark = document.createElement('i');
      mark.className = `legend-mark legend-${item.shape ?? 'line'}`;
      if (item.color) mark.style.setProperty('--mark', item.color);
      span.append(mark, document.createTextNode(item.label));
      this.legendEl.appendChild(span);
    }
    if (note) {
      const span = document.createElement('span');
      span.className = 'legend-note';
      span.textContent = note;
      this.legendEl.appendChild(span);
    }
  }

  /** Horizontal gridlines with tick labels on the left. */
  drawYAxis(y, { ticks = 4, format = (v) => v } = {}) {
    const values = y.ticks(ticks);
    const layer = this.layer('y-axis');
    layer.selectAll('line').data(values).join('line')
      .attr('x1', 0).attr('x2', this.w)
      .attr('y1', (v) => Math.round(y(v)) + 0.5).attr('y2', (v) => Math.round(y(v)) + 0.5)
      .style('stroke', INK.grid);
    layer.selectAll('text').data(values).join('text')
      .attr('x', -6).attr('y', (v) => y(v)).attr('dy', '0.32em')
      .attr('text-anchor', 'end')
      .style('fill', INK.secondary)
      .text(format);
  }

  /** Time axis along the bottom: a baseline and a few labelled ticks. */
  drawTimeAxis(x) {
    const count = Math.max(2, Math.min(6, Math.floor(this.w / 90)));
    const values = x.ticks(count);
    const format = timeTickFormat(this.windowMs);
    const layer = this.layer('x-axis');
    layer.selectAll('line.base').data([0]).join('line').attr('class', 'base')
      .attr('x1', 0).attr('x2', this.w).attr('y1', this.h + 0.5).attr('y2', this.h + 0.5)
      .style('stroke', INK.axis);
    layer.selectAll('text').data(values).join('text')
      .attr('x', (v) => x(v)).attr('y', this.h + 15)
      .attr('text-anchor', 'middle')
      .style('fill', INK.secondary)
      .text(format);
  }

  /** A named <g>, created on first use, in creation order. */
  layer(name) {
    let sel = this.g.select(`g.layer-${name}`);
    if (sel.empty()) sel = this.g.append('g').attr('class', `layer-${name}`);
    return sel;
  }

  destroy() {
    this.observer.disconnect();
    this.el.replaceChildren();
  }
}
