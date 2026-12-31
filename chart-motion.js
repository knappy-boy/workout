(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LiftLogChartMotion = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const ease = value => 1 - Math.pow(1 - value, 3);

  // Each chart retains only its current picture and latest target. A new render
  // cancels the old frame before starting from what is actually on screen.
  function createAnimator({ requestFrame, cancelFrame, now, reduced = () => false }) {
    const charts = new Map();
    function cancel(key, clear = false) {
      const state = charts.get(key);
      if (!state) return;
      if (state.frame !== null) cancelFrame(state.frame);
      state.frame = null;
      state.version++;
      if (clear) charts.delete(key);
    }
    function finish(key) {
      const state = charts.get(key);
      if (!state) return;
      cancel(key);
      state.current = new Map(state.rows.map(row => [row.key, row.value]));
      state.draw(state.rows.map(row => row.value), true);
    }
    function animate(key, rows, draw, { duration = 380, stagger = 24, cascade = false, reset = false } = {}) {
      const previous = charts.get(key);
      cancel(key);
      const targets = rows.map(row => ({ ...row, value: Number.isFinite(row.value) ? Math.max(0, row.value) : 0 }));
      const from = targets.map(row => reset ? 0 : previous?.current.get(row.key) ?? 0);
      const current = new Map(targets.map((row, i) => [row.key, from[i]]));
      const state = { current, rows: targets, draw, frame: null, version: 0 };
      charts.set(key, state);
      if (reduced() || duration <= 0 || targets.every((row, i) => row.value === from[i])) {
        finish(key);
        return;
      }
      const started = now();
      const version = state.version;
      const frame = time => {
        if (charts.get(key) !== state || state.version !== version) return;
        if (reduced()) { finish(key); return; }
        let finished = true;
        const values = targets.map((row, i) => {
          const delay = cascade ? Math.min(160, (row.delayIndex ?? i) * stagger) : 0;
          const progress = clamp((time - started - delay) / duration, 0, 1);
          if (progress < 1) finished = false;
          const value = progress === 1 ? row.value : from[i] + (row.value - from[i]) * ease(progress);
          state.current.set(row.key, value);
          return value;
        });
        state.draw(values, finished);
        state.frame = finished ? null : requestFrame(frame);
      };
      state.draw(from, false);
      state.frame = requestFrame(frame);
    }
    return { animate, cancel, finish, finishAll() { for (const key of charts.keys()) finish(key); }, cancelAll() { for (const key of charts.keys()) cancel(key, true); } };
  }

  // A fractional viewport makes dragging continuous rather than whole-record jumps.
  function viewport(total, zoom, offset) {
    const count = Math.min(total, Math.max(2, total / clamp(zoom, 1, 10)));
    return { count, offset: clamp(offset, 0, Math.max(0, total - count)) };
  }
  function anchoredZoom(total, oldZoom, oldOffset, nextZoom, anchor = 0.5) {
    const before = viewport(total, oldZoom, oldOffset);
    const after = viewport(total, nextZoom, 0);
    const fraction = clamp(anchor, 0, 1);
    return viewport(total, nextZoom, before.offset + fraction * Math.max(0, before.count - 1) - fraction * Math.max(0, after.count - 1)).offset;
  }
  // Canvas geometry is expressed in CSS pixels, independent of display density.
  function plotGeometry(width, height, padding = { top: 20, right: 20, bottom: 40, left: 40 }) {
    return { left: padding.left, top: padding.top,
      width: Math.max(0, Number(width) - padding.left - padding.right || 0),
      height: Math.max(0, Number(height) - padding.top - padding.bottom || 0) };
  }
  function hitTest(items, x, y, radius = 24) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return -1;
    let found = -1, distance = radius;
    items.forEach((item, index) => {
      if (item.width !== undefined) {
        if (item.width > 0 && item.height > 0 && x >= item.x && x <= item.x + item.width && y >= item.y && y <= item.y + item.height) found = index;
      } else {
        const next = Math.hypot(item.x - x, item.y - y);
        if (next <= distance) { distance = next; found = index; }
      }
    });
    return found;
  }
  function niceRange(values) {
    const numbers = values.filter(Number.isFinite);
    const low = Math.min(...numbers, Infinity), high = Math.max(...numbers, -Infinity);
    if (!numbers.length) return { min: 0, max: 1, step: .2 };
    const raw = Math.max(high - low, Math.abs(high) * .1, 1) / 4;
    const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].find(n => n * magnitude >= raw) * magnitude;
    const min = Math.max(0, Math.floor(low / step) * step - step);
    const max = Math.max(min + step, Math.ceil(high / step) * step + step);
    return { min, max, step };
  }
  function formatAxisValue(value, step = 1) {
    if (!Number.isFinite(value)) return '';
    const absolute = Math.abs(value);
    const divisor = absolute >= 1e9 ? 1e9 : absolute >= 1e6 ? 1e6 : absolute >= 10000 ? 1000 : 1;
    const suffix = divisor === 1e9 ? 'B' : divisor === 1e6 ? 'M' : divisor === 1000 ? 'K' : '';
    const increment = Math.abs(step / divisor) || 1;
    let precision = 0;
    while (precision < 12) {
      const scaled = increment * Math.pow(10, precision), rounded = Math.round(scaled);
      if (rounded > 0 && Math.abs(scaled - rounded) <= 1e-8 * Math.max(1, scaled)) break;
      precision++;
    }
    if (precision > 8 || absolute > 0 && absolute < 1e-8) {
      // Keep enough significant figures to distinguish neighbouring tiny ticks.
      const significant = Math.min(14, Math.max(1, Math.ceil(Math.log10(Math.max(1, absolute / Math.abs(step)))) + 2));
      return value.toExponential(significant - 1).replace(/\.0+(?=e)/, '');
    }
    const rounded = Number((value / divisor).toFixed(precision));
    return (Object.is(rounded, -0) ? 0 : rounded).toLocaleString(undefined, { maximumFractionDigits: precision }) + suffix;
  }
  function axisTicks(values, { zeroBaseline = false, maxTicks = 6, integer = false, minSpan } = {}) {
    const numbers = values.filter(Number.isFinite);
    const dataMin = numbers.length ? Math.min(...numbers) : 0;
    const dataMax = numbers.length ? Math.max(...numbers) : 0;
    const limit = clamp(Math.floor(maxTicks) || 6, 3, 8);
    const minimum = Number.isFinite(minSpan) && minSpan > 0 ? minSpan : Math.max(Math.abs(dataMin), Math.abs(dataMax)) * .06;
    const low = zeroBaseline ? Math.min(0, dataMin) : dataMin;
    const high = zeroBaseline ? Math.max(0, dataMax) : dataMax;
    const span = Math.max(high - low, minimum, integer ? 1 : high === 0 ? 1 : 1e-12);
    function nextStep(raw) {
      const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
      const step = [1, 2, 2.5, 5, 10].find(number => number * magnitude >= raw) * magnitude;
      return integer ? Math.max(1, Math.ceil(step)) : step;
    }
    let step = nextStep(span / Math.max(1, limit - 2)), min, max;
    for (let attempt = 0; attempt < 30; attempt++) {
      min = zeroBaseline ? Math.floor(low / step) * step : (Math.floor(low / step) - 1) * step;
      if (dataMin >= 0) min = Math.max(0, min);
      max = Math.max(min + step, (Math.ceil(high / step) + (zeroBaseline ? 0 : 1)) * step);
      if (Math.round((max - min) / step) + 1 <= limit) break;
      step = nextStep(step * 1.01);
    }
    const count = Math.max(1, Math.round((max - min) / step));
    const ticks = Array.from({ length: count + 1 }, (_, index) => Number((min + index * step).toPrecision(14)));
    min = ticks[0]; max = ticks[ticks.length - 1];
    const format = value => formatAxisValue(value, step);
    return { min, max, step, ticks, labels: ticks.map(format), format };
  }
  function spacedAxisLabels(candidates, minGap = 12) {
    if (!candidates.length) return [];
    // Reserve the latest date first. A forced final label must never crowd a
    // preceding tick, even when the number of records is not divisible by its step.
    const last = candidates[candidates.length - 1], selected = [];
    const finalLeft = last.x - last.width / 2;
    let previousRight = -Infinity;
    for (const item of candidates.slice(0, -1)) {
      const left = item.x - item.width / 2, right = item.x + item.width / 2;
      if (left >= previousRight + minGap && right + minGap <= finalLeft) {
        selected.push(item); previousRight = right;
      }
    }
    selected.push(last);
    return selected;
  }
  return { createAnimator, viewport, anchoredZoom, plotGeometry, hitTest, niceRange, formatAxisValue, axisTicks, spacedAxisLabels };
});
