/* Attendance stays online and in memory; workout storage is never touched. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LiftLogAttendance = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const ZONE = 'Europe/London', MINUTE = 60000;
  const TEN_MINUTE_START = Date.UTC(2027, 0, 1, 15);
  const GATEWAY = 'https://liftlog-attendance-api.biltong.chatgpt.site';
  const requestOptions = Object.freeze({
    credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer'
  });
  const validToken = token => typeof token === 'string' && /^llat_[A-Za-z0-9_-]{43}$/.test(token);
  function approvedDevice(value, now = Date.now()) {
    if (!validToken(value?.token) || !Number.isFinite(instant(value.expiresAt)) || instant(value.expiresAt) <= now) return null;
    return {token: value.token, expiresAt: value.expiresAt};
  }
  async function deviceRequest(fetchImpl, path, headers, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const result = await fetchImpl(GATEWAY + path, {
        ...requestOptions, method: 'POST', signal: controller.signal,
        headers: {Accept: 'application/json', ...headers}, body
      });
      if (!result.ok) throw Object.assign(new Error('Device request failed'), {status: result.status});
      return await result.json();
    } finally { clearTimeout(timer); }
  }
  async function pairDevice(code, fetchImpl = fetch) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) {
      throw Object.assign(new Error('Invalid code format'), {status: 400});
    }
    const result = await deviceRequest(fetchImpl, '/api/pair', {'Content-Type':'application/json'}, JSON.stringify({code}));
    const device = approvedDevice(result);
    if (!device) throw new Error('Invalid approval response');
    return device;
  }
  async function unpairDevice(token, fetchImpl = fetch) {
    if (!validToken(token)) return false;
    try {
      const result = await deviceRequest(fetchImpl, '/api/unpair', {Authorization: 'Bearer ' + token});
      return result?.unpaired === true;
    } catch (error) { return error.status === 401; }
  }
  const GYMS = Object.freeze({greenwich: 'Greenwich', movement: 'Greenwich Movement'});
  const londonFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const validPeople = value => Number.isSafeInteger(value) && value >= 0 && value <= 100000;
  const instant = value => typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
  function londonParts(value) {
    const fields = {};
    londonFormatter.formatToParts(new Date(value)).forEach(part => { if (part.type !== 'literal') fields[part.type] = part.value; });
    return fields;
  }
  function dayKey(value) {
    const p = londonParts(value);
    return `${p.year}-${p.month}-${p.day}`;
  }
  function parseDay(key) {
    if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new Error('Invalid attendance date');
    const [year, month, day] = key.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (year < 2000 || year > 2200 || date.toISOString().slice(0, 10) !== key) throw new Error('Invalid attendance date');
    return date;
  }
  function addDays(key, amount) {
    const date = parseDay(key); date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  }
  function monday(key) {
    return addDays(key, -(parseDay(key).getUTCDay() + 6) % 7);
  }
  function londonMidnight(key) {
    const target = parseDay(key).getTime();
    let candidate = target;
    // Midnight is unambiguous in London, including the two clock-change dates.
    for (let i = 0; i < 3; i++) {
      const p = londonParts(candidate);
      const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
      candidate += target - wall;
    }
    return candidate;
  }
  function periodFor(view, key) {
    const date = view === 'week' ? monday(key) : (parseDay(key), key);
    return {date, start: londonMidnight(date), end: londonMidnight(addDays(date, view === 'week' ? 7 : 1)), bucketMinutes: 10};
  }
  // Reuse formatters across up to 1,014 observations in an autumn week.
  const timeFormats = [false, true].map(withDate => new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE, ...(withDate ? {weekday: 'short', day: 'numeric', month: 'short'} : {}),
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short'
  }));
  function formatTime(at, withDate = false) {
    return timeFormats[withDate ? 1 : 0].format(new Date(at));
  }
  function formatDay(key, options = {day: 'numeric', month: 'short'}) {
    return new Intl.DateTimeFormat('en-GB', {timeZone: 'UTC', ...options}).format(parseDay(key));
  }
  function periodLabel(view, key, now) {
    if (view === 'day') return key === dayKey(now) ? 'Today' : formatDay(key, {weekday: 'short', day: 'numeric', month: 'short'});
    const start = monday(key);
    return start === monday(dayKey(now)) ? 'This week' : `${formatDay(start)} – ${formatDay(addDays(start, 6))}`;
  }
  function normalizeSeries(rows, period, range = false) {
    if (!Array.isArray(rows) || rows.length > 12000) return [];
    const byTime = new Map();
    rows.forEach(row => {
      if (!row || typeof row !== 'object') return;
      const at = instant(row.at);
      if (!Number.isFinite(at) || at < period.start || at >= period.end) return;
      if (range) {
        if (validPeople(row.low) && validPeople(row.high) && row.high >= row.low) byTime.set(at, {at, low: row.low, high: row.high});
      } else byTime.set(at, {at, people: validPeople(row.people) ? row.people : null});
    });
    return [...byTime.values()].sort((a, b) => a.at - b.at);
  }
  function normalizeResponse(raw, query) {
    if (!raw || raw.gym !== query.gym) throw new Error('Invalid gym attendance response');
    const start = instant(raw.period?.start), end = instant(raw.period?.end), bucketMinutes = raw.period?.bucketMinutes;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 8 * 86400000 || ![10, 15, 60].includes(bucketMinutes) || (raw.period?.predictionMinutes ?? 60) !== 60) {
      throw new Error('Invalid gym attendance period');
    }
    const expected = periodFor(query.view, query.date);
    if (start !== expected.start || end !== expected.end) throw new Error('Unexpected gym attendance period');
    const period = {start, end, bucketMinutes, predictionMinutes: 60};
    const observedAt = instant(raw.current?.observedAt);
    return {gym: raw.gym, period,
      deviceExpiresAt: Number.isFinite(instant(raw.deviceExpiresAt)) ? raw.deviceExpiresAt : null,
      current: {people: validPeople(raw.current?.people) ? raw.current.people : null,
        observedAt: Number.isFinite(observedAt) ? observedAt : null,
        timestampKind: raw.current?.timestampKind === 'checked' ? 'checked' : 'source',
        status: ['fresh', 'stale', 'unavailable'].includes(raw.current?.status) ? raw.current.status : 'unavailable'},
      recorded: normalizeSeries(raw.recorded, period), predicted: normalizeSeries(raw.predicted, period),
      range: normalizeSeries(raw.range, period, true), rangeKind: raw.rangeKind === 'prediction' ? 'prediction' : 'typical',
      forecast: {status: ['ready', 'learning', 'unavailable'].includes(raw.forecast?.status) ? raw.forecast.status : 'unavailable',
        basis: typeof raw.forecast?.basis === 'string' ? raw.forecast.basis.slice(0, 300) : ''}};
  }
  // A ten-minute series preserves earlier quarter-hour slots. Count from
  // the shared boundary so two neighbouring readings never merge or split.
  function stepAt(at, step) {
    return step === 10 * MINUTE && at < TEN_MINUTE_START ? 15 * MINUTE : step;
  }
  function slotIndex(at, step) {
    return Math.floor((at - TEN_MINUTE_START) / stepAt(at, step));
  }
  function sliderIndex(period, at) {
    const step = period.bucketMinutes * MINUTE;
    return slotIndex(clamp(at, period.start, period.end - 1), step) - slotIndex(period.start, step);
  }
  function seriesSegments(points, bucketMinutes) {
    const step = bucketMinutes * MINUTE;
    const segments = []; let segment = [];
    points.forEach(point => {
      if (!validPeople(point.people)) { if (segment.length) segments.push(segment); segment = []; return; }
      if (segment.length && slotIndex(point.at, step) - slotIndex(segment.at(-1).at, step) > 1) { segments.push(segment); segment = []; }
      segment.push(point);
    });
    if (segment.length) segments.push(segment);
    return segments;
  }
  function inspectionAt(data, at, now) {
    const {start, end, bucketMinutes} = data.period;
    // History uses the observed interval. Forecasts represent the whole
    // upcoming hour. Never display a neighbour for an unrecorded slot.
    const selected = clamp(at, start, end - 1);
    const step = stepAt(selected, bucketMinutes * MINUTE), hour = 60 * MINUTE;
    const slot = start + Math.floor((selected - start) / step) * step;
    const hourly = start + Math.floor((selected - start) / hour) * hour;
    const future = slot > now, bucket = future && hourly > now ? hourly : slot;
    const point = future
      ? data.predicted.find(p => p.at === bucket && p.at > now)
      : data.recorded.find(p => p.at >= bucket && p.at < bucket + step && p.at <= now);
    return {bucket, at: point?.at ?? bucket, people: point?.people ?? null, future,
      kind: validPeople(point?.people) ? (future ? 'predicted' : 'recorded') : 'gap'};
  }
  function adjacentBucket(bucket, direction, now, step) {
    const hour = 60 * MINUTE, firstForecast = (Math.floor(now / hour) + 1) * hour;
    const nowStep = stepAt(now, step), current = Math.floor(now / nowStep) * nowStep;
    if (direction > 0) return bucket >= firstForecast ? bucket + hour : bucket >= current ? firstForecast : bucket + stepAt(bucket, step);
    return bucket > firstForecast ? bucket - hour : bucket > current ? current : bucket - stepAt(bucket - 1, step);
  }
  function inspectionLabel(item, view) {
    const label = formatTime(item.at, view === 'week');
    if (item.kind === 'gap') return `${label} · ${item.future ? 'No prediction available' : 'No recorded data'}`;
    return `${label} · ${item.kind === 'predicted' ? 'Predicted' : 'Recorded'} · ${item.kind === 'predicted' ? 'about ' : ''}${Math.round(item.people)} people`;
  }
  function requestURL(query, force = false, opened = false) {
    if (!Object.hasOwn(GYMS, query.gym) || !['day','week'].includes(query.view)) throw new Error('Invalid attendance query');
    parseDay(query.date);
    const url = new URL(GATEWAY + '/attendance');
    url.searchParams.set('gym', query.gym); url.searchParams.set('view', query.view); url.searchParams.set('date', query.date);
    url.searchParams.set('interval', '10');
    if (force) url.searchParams.set('refresh', '1');
    else if (opened) url.searchParams.set('open', '1');
    return url.toString();
  }
  function abortError() { const error = new Error('Attendance request cancelled'); error.name = 'AbortError'; return error; }
  function createRequestManager({fetchImpl, token, timeoutMs = 12000}) {
    let pending = null;
    function cancel() {
      if (!pending) return;
      const task = pending; pending = null;
      task.controller?.abort(); task.reject(abortError()); clearTimeout(task.timer);
    }
    function request(query, force = false, opened = false) {
      if (!validToken(token)) return Promise.reject(Object.assign(new Error('Device approval required'), {status: 401}));
      const key = `${query.gym}/${query.view}/${query.date}`;
      const deliberate = force || opened;
      if (pending?.key === key && (pending.deliberate || !deliberate)) return pending.promise;
      cancel();
      const task = {key, deliberate, controller: typeof AbortController === 'function' ? new AbortController() : null};
      const stopped = new Promise((_, reject) => { task.reject = reject; });
      pending = task;
      task.timer = setTimeout(() => {
        const error = new Error('Attendance request timed out'); error.name = 'TimeoutError';
        task.reject(error); task.controller?.abort();
      }, timeoutMs);
      const headers = {Accept: 'application/json', Authorization: 'Bearer ' + token};
      task.promise = Promise.race([stopped, Promise.resolve().then(() => fetchImpl(requestURL(query, force, opened), {
        ...requestOptions, method: 'GET', headers, signal: task.controller?.signal
      })).then(response => {
        if (!response.ok) { const error = new Error('Attendance is unavailable'); error.status = response.status; throw error; }
        return response.json();
      }).then(raw => normalizeResponse(raw, query))]).finally(() => {
        clearTimeout(task.timer); if (pending === task) pending = null;
      });
      return task.promise;
    }
    return {request, cancel};
  }

  let instanceSequence = 0;
  function create({root, token, onUnauthorized, onApproval, fetchImpl, now = () => Date.now()} = {}) {
    if (!root?.ownerDocument) throw new Error('Attendance requires a root element');
    const doc = root.ownerDocument, win = doc.defaultView || globalThis;
    const getNow = () => { const value = now(); return value instanceof Date ? value.getTime() : Number(value); };
    const fetcher = fetchImpl || win.fetch?.bind(win);
    const requests = createRequestManager({fetchImpl: fetcher, token});
    const prefix = `attendance-${++instanceSequence}`;
    const state = {gym: 'greenwich', view: 'day', date: dayKey(getNow()), today: dayKey(getNow()), data: null, loading: false, error: '', active: false,
      destroyed: false, version: 0, selected: null, gesture: null, frame: null, plot: null};
    const listeners = [];
    let ageTimer;
    const listen = (element, event, handler, options) => { element.addEventListener(event, handler, options); listeners.push(() => element.removeEventListener(event, handler, options)); };
    root.classList.add('gym-attendance');
    root.innerHTML = `
      <div class="ga-heading"><h2>Gym busyness</h2><button type="button" class="ga-refresh" aria-label="Refresh gym attendance" title="Refresh gym attendance"><img src="assets/icons/arrows-clockwise-bold.svg" alt="" aria-hidden="true"></button></div>
      <div class="ga-gyms" role="group" aria-label="Gym"><button type="button" data-gym="greenwich" aria-pressed="true">Greenwich</button><button type="button" data-gym="movement" aria-pressed="false">Movement</button></div>
      <div class="ga-current"><h3 class="ga-gym-name">Greenwich</h3><p class="ga-count">Loading…</p><p class="ga-updated"></p></div>
      <section class="ga-chart-card" aria-label="Gym attendance chart">
        <div class="ga-toolbar"><div class="ga-date-nav"><button type="button" class="ga-prev" aria-label="Previous day"><img src="assets/icons/caret-left-bold.svg" alt="" aria-hidden="true"></button><label class="ga-date-label"><span class="ga-period-label">Today</span><input class="ga-date" type="date" aria-label="Choose attendance date"></label><button type="button" class="ga-next" aria-label="Next day"><img src="assets/icons/caret-right-bold.svg" alt="" aria-hidden="true"></button></div><div class="ga-views" role="group" aria-label="Attendance period"><button type="button" data-view="day" aria-pressed="true">Day</button><button type="button" data-view="week" aria-pressed="false">Week</button></div></div>
        <p class="ga-status" role="status" aria-live="polite"></p>
        <div class="ga-plot"><canvas class="ga-canvas" role="slider" aria-label="Inspect gym attendance by time" aria-orientation="horizontal" aria-describedby="${prefix}-help"></canvas><output class="ga-readout" hidden></output><p class="ga-empty"></p></div>
        <div class="ga-legend" aria-label="Chart legend"><span><i class="ga-recorded-key" aria-hidden="true"></i>Recorded</span><span><i class="ga-predicted-key" aria-hidden="true"></i>Predicted</span><span class="ga-range-key-label" hidden><i class="ga-range-key" aria-hidden="true"></i><span>Typical range</span></span></div>
        <p id="${prefix}-help" class="ga-sr-only">Drag left or right across the chart to inspect a time. Vertical swipes scroll the page. Arrow keys inspect adjacent times; Home and End inspect the first and last times. Page Up and Page Down move an hour in Day or a day in Week. Escape clears inspection. Dates and times use London time. Recorded values, predictions and missing data are listed in the following table.</p>
        <div class="ga-sr-only"><table class="ga-data"><caption>Gym attendance</caption><thead><tr><th scope="col">London time</th><th scope="col">Type</th><th scope="col">People</th></tr></thead><tbody></tbody></table></div>
      </section>`;
    const $ = selector => root.querySelector(selector);
    const canvas = $('.ga-canvas'), readout = $('.ga-readout'), status = $('.ga-status');
    const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
    const raf = callback => win.requestAnimationFrame ? win.requestAnimationFrame(callback) : win.setTimeout(callback, 16);
    const cancelFrame = id => win.cancelAnimationFrame ? win.cancelAnimationFrame(id) : win.clearTimeout(id);
    function queuePaint() {
      if (state.frame !== null || state.destroyed || !state.active) return;
      state.frame = raf(() => { state.frame = null; draw(); });
    }
    function colors() {
      const style = win.getComputedStyle(root), body = doc.body;
      const token = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
      const dark = body.classList.contains('theme-dark');
      return {ink: token('--black', '#1a1a1a'), accent: token('--red', '#ff3333'), surface: token('--white', '#fff'),
        grid: token('--purple-grid', dark ? '#444' : '#e6e6e6'), muted: token('--purple-muted', dark ? '#c1c1c1' : '#666')};
    }
    function query() { return {gym: state.gym, view: state.view, date: state.view === 'week' ? monday(state.date) : state.date}; }
    function currentInspection() { return state.data && state.selected !== null ? inspectionAt(state.data, state.selected, getNow()) : null; }
    function updateInspection(announce = false) {
      const selected = currentInspection();
      readout.hidden = !selected;
      if (selected) {
        const label = inspectionLabel(selected, state.view);
        readout.textContent = label;
        canvas.setAttribute('aria-valuetext', label);
        canvas.setAttribute('aria-valuenow', String(sliderIndex(state.data.period, selected.bucket)));
        if (announce) status.textContent = label;
      } else {
        readout.textContent = '';
        const p = state.data?.period;
        canvas.setAttribute('aria-valuenow', String(p ? sliderIndex(p, getNow()) : 0));
        canvas.setAttribute('aria-valuetext', 'No time selected. Use arrow keys to inspect attendance.');
      }
      queuePaint();
    }
    function updateTable() {
      const table = $('.ga-data'), body = table.querySelector('tbody'); body.replaceChildren();
      table.querySelector('caption').textContent = `${GYMS[state.gym]} attendance · ${periodLabel(state.view, state.date, getNow())}`;
      if (!state.data) return;
      const rows = [...state.data.recorded.filter(p => p.at <= getNow()).map(p => ({...p, kind: 'Recorded'})),
        ...state.data.predicted.filter(p => p.at > getNow()).map(p => ({...p, kind: 'Predicted'}))].sort((a, b) => a.at - b.at);
      const fragment = doc.createDocumentFragment();
      rows.forEach(item => {
        const row = doc.createElement('tr'), time = doc.createElement('th'); time.scope = 'row'; time.textContent = formatTime(item.at, true); row.appendChild(time);
        [item.kind, item.people === null ? 'No data' : `${Math.round(item.people)}${item.kind === 'Predicted' ? ' (estimate)' : ''}`].forEach(value => { const cell = doc.createElement('td'); cell.textContent = value; row.appendChild(cell); });
        fragment.appendChild(row);
      });
      body.appendChild(fragment);
    }
    function render() {
      if (state.destroyed) return;
      root.querySelectorAll('[data-gym]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.gym === state.gym)));
      root.querySelectorAll('[data-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === state.view)));
      $('.ga-gym-name').textContent = GYMS[state.gym];
      $('.ga-period-label').textContent = periodLabel(state.view, state.date, getNow());
      $('.ga-date').value = state.date;
      $('.ga-prev').setAttribute('aria-label', `Previous ${state.view}`); $('.ga-next').setAttribute('aria-label', `Next ${state.view}`);
      const date = $('.ga-date');
      date.min = addDays(dayKey(getNow()), -724);
      date.max = addDays(dayKey(getNow()), 7);
      const jump = state.view === 'week' ? 7 : 1;
      $('.ga-prev').disabled = addDays(state.date, -jump) < date.min;
      $('.ga-next').disabled = addDays(state.date, jump) > date.max;
      const refresh = $('.ga-refresh'); refresh.disabled = state.loading || !fetcher;
      refresh.setAttribute('aria-busy', String(state.loading));
      const current = state.data?.current, hasCurrent = current && validPeople(current.people) && current.observedAt !== null && current.status !== 'unavailable';
      const age = getNow() - current?.observedAt;
      const stale = state.error || current?.status === 'stale' || age >= 5 * MINUTE;
      // Change the label even if the visitor leaves this screen open.
      // This is a display timer only. It never initiates a network request.
      win.clearTimeout(ageTimer);
      if (state.active && hasCurrent && !stale) ageTimer = win.setTimeout(render, 5 * MINUTE - Math.max(0, age) + 1);
      $('.ga-count').textContent = hasCurrent ? `${Math.round(current.people)} people ${stale ? 'last seen' : 'now'}` : state.loading ? 'Loading…' : 'Count unavailable';
      const timeLabel = current?.timestampKind === 'checked' ? (stale ? 'Last checked' : 'Checked') : (stale ? 'Last updated' : 'Updated');
      $('.ga-updated').textContent = hasCurrent ? `${timeLabel} ${formatTime(current.observedAt, true)}` : state.loading ? '' : 'Live attendance for this gym is unavailable.';
      status.textContent = state.error || (state.loading ? 'Refreshing attendance…' : state.data?.forecast.status === 'learning' ? (state.data.forecast.basis || 'Learning this gym’s attendance pattern.') : '');
      status.classList.toggle('ga-error', Boolean(state.error));
      const empty = $('.ga-empty');
      const hasPoints = state.data && (state.data.recorded.some(p => validPeople(p.people) && p.at <= getNow()) || state.data.predicted.some(p => validPeople(p.people) && p.at > getNow()));
      empty.hidden = Boolean(hasPoints);
      empty.textContent = state.loading && !state.data ? 'Loading attendance…' : state.error && !state.data ? 'Attendance could not be loaded. Try refreshing.' : 'No attendance data for this period.';
      const period = state.data?.period;
      canvas.tabIndex = period ? 0 : -1; canvas.setAttribute('aria-disabled', String(!period));
      canvas.setAttribute('aria-valuemin', '0');
      canvas.setAttribute('aria-valuemax', String(period ? sliderIndex(period, period.end - 1) : 0));
      const rangeLabel = $('.ga-range-key-label'); rangeLabel.hidden = !state.data?.range.length;
      rangeLabel.lastElementChild.textContent = state.data?.rangeKind === 'prediction' ? 'Prediction range' : 'Typical range';
      updateInspection(); updateTable(); queuePaint();
    }
    function draw() {
      if (state.destroyed || !state.active) return;
      const rect = canvas.getBoundingClientRect(), width = rect.width, height = rect.height;
      if (width <= 0 || height <= 0) return;
      const density = Math.min(3, win.devicePixelRatio || 1);
      canvas.width = Math.round(width * density); canvas.height = Math.round(height * density);
      const ctx = canvas.getContext('2d'); if (!ctx) return;
      ctx.setTransform(density, 0, 0, density, 0, 0); ctx.clearRect(0, 0, width, height);
      const c = colors(), period = state.data?.period || periodFor(state.view, state.date);
      const plot = {left: 39, top: 31, width: Math.max(1, width - 51), height: Math.max(1, height - 69)};
      state.plot = plot;
      const actual = (state.data?.recorded || []).filter(p => p.at <= getNow()), future = (state.data?.predicted || []).filter(p => p.at > getNow());
      const values = [...actual, ...future].map(p => p.people).filter(validPeople);
      (state.data?.range || []).forEach(p => values.push(p.high));
      const rawMax = Math.max(20, ...values), magnitude = Math.pow(10, Math.floor(Math.log10(rawMax / 4)));
      const step = [1, 2, 2.5, 5, 10].map(n => n * magnitude).find(n => n >= rawMax / 4) || rawMax / 4;
      const maximum = Math.ceil(rawMax / step) * step;
      const x = at => plot.left + (at - period.start) / (period.end - period.start) * plot.width;
      const y = people => plot.top + plot.height - people / maximum * plot.height;
      ctx.font = '11px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif'; ctx.fillStyle = c.muted; ctx.textAlign = 'left';
      ctx.fillText('People', 9, 14);
      for (let n = 0; n <= maximum + step / 2; n += step) {
        ctx.strokeStyle = c.grid; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(plot.left, y(n)); ctx.lineTo(plot.left + plot.width, y(n)); ctx.stroke();
        ctx.fillStyle = c.muted; ctx.textAlign = 'right'; ctx.fillText(String(n), plot.left - 7, y(n) + 4);
      }
      const ticks = [];
      if (state.view === 'day') {
        const every = width < 360 ? 6 : 4;
        for (let at = period.start; at < period.end; at += 60 * MINUTE) {
          const p = londonParts(at); if (+p.hour % every === 0) ticks.push({at, label: p.hour});
        }
        ticks.push({at: period.end, label: '24'});
      } else {
        for (let key = dayKey(period.start), i = 0; i < 8; i++, key = addDays(key, 1)) {
          const at = londonMidnight(key); if (at >= period.end) break;
          if (at >= period.start) ticks.push({at, label: formatDay(key, {weekday: 'short'})});
        }
      }
      let lastTick = -Infinity;
      ticks.forEach(tick => {
        const pointX = x(tick.at); if (pointX - lastTick < 35) return; lastTick = pointX;
        ctx.strokeStyle = c.grid; ctx.beginPath(); ctx.moveTo(pointX, plot.top); ctx.lineTo(pointX, plot.top + plot.height); ctx.stroke();
        ctx.fillStyle = c.muted; ctx.textAlign = 'center'; ctx.fillText(tick.label, pointX, plot.top + plot.height + 20);
      });
      ctx.fillStyle = c.muted; ctx.textAlign = 'center'; ctx.fillText(state.view === 'week' ? 'London days' : 'London time', plot.left + plot.width / 2, height - 3);
      ctx.save(); ctx.beginPath(); ctx.rect(plot.left, plot.top, plot.width, plot.height); ctx.clip();
      const range = state.data?.range || [];
      seriesSegments(range.map(p => ({...p, people: p.low})), 60).forEach(segment => {
        if (segment.length < 2) return;
        ctx.beginPath(); segment.forEach((p, i) => i ? ctx.lineTo(x(p.at), y(p.low)) : ctx.moveTo(x(p.at), y(p.low)));
        segment.slice().reverse().forEach(p => ctx.lineTo(x(p.at), y(p.high))); ctx.closePath();
        ctx.globalAlpha = .12; ctx.fillStyle = c.accent; ctx.fill(); ctx.globalAlpha = 1;
      });
      function line(points, color, dash) {
        ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2.6; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.setLineDash(dash);
        seriesSegments(points, dash.length ? 60 : period.bucketMinutes).forEach(segment => {
          ctx.beginPath(); segment.forEach((p, i) => i ? ctx.lineTo(x(p.at), y(p.people)) : ctx.moveTo(x(p.at), y(p.people))); ctx.stroke();
          const dotEvery = Math.max(1, Math.ceil(points.length / 22));
          segment.forEach((point, index) => {
            if (segment.length !== 1 && (dash.length || index % dotEvery !== 0)) return;
            ctx.beginPath(); ctx.arc(x(point.at), y(point.people), 2.5, 0, Math.PI * 2); ctx.fill();
          });
        }); ctx.setLineDash([]);
      }
      line(actual, c.accent, []); line(future, c.ink, [6, 6]);
      const nowTime = getNow();
      if (nowTime > period.start && nowTime < period.end) {
        ctx.strokeStyle = c.muted; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(x(nowTime), plot.top); ctx.lineTo(x(nowTime), plot.top + plot.height); ctx.stroke(); ctx.setLineDash([]);
      }
      const selected = currentInspection();
      if (selected) {
        const px = x(selected.at); ctx.strokeStyle = c.ink; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px, plot.top); ctx.lineTo(px, plot.top + plot.height); ctx.stroke();
        if (selected.people !== null) {
          ctx.beginPath(); ctx.arc(px, y(selected.people), 5, 0, Math.PI * 2); ctx.fillStyle = selected.kind === 'recorded' ? c.accent : c.ink; ctx.fill(); ctx.strokeStyle = c.surface; ctx.lineWidth = 2; ctx.stroke();
        }
      }
      ctx.restore();
      if (nowTime > period.start && nowTime < period.end) {
        ctx.fillStyle = c.muted; ctx.textAlign = 'center'; ctx.fillText('Now', clamp(x(nowTime), plot.left + 14, width - 20), plot.top - 7);
      }
    }
    async function load(force = false, opened = false) {
      if (state.destroyed || !state.active || !fetcher) { render(); return; }
      if (win.navigator?.onLine === false) {
        state.error = 'You’re offline. Attendance needs an internet connection.';
        render();
        return;
      }
      const version = ++state.version, requested = query();
      state.loading = true; state.error = ''; render();
      try {
        const data = await requests.request(requested, force, opened);
        if (state.destroyed || !state.active || version !== state.version) return;
        if (data.deviceExpiresAt) onApproval?.(data.deviceExpiresAt);
        state.data = data;
        if (state.selected !== null && (state.selected < data.period.start || state.selected >= data.period.end)) state.selected = null;
      } catch (error) {
        if (state.destroyed || !state.active || version !== state.version || error.name === 'AbortError') return;
        if (error.status === 401) {
          state.data = null; state.selected = null;
          onUnauthorized();
          return;
        }
        if (win.navigator?.onLine === false) state.error = 'You’re offline. Attendance needs an internet connection.';
        else if (error.status === 409) state.error = 'The account owner needs to reconnect PureGym.';
        else if (error.status === 429) state.error = 'Too many refreshes. Try again in a minute.';
        else if (error.name === 'TimeoutError') state.error = 'Attendance took too long to load. Try refreshing.';
        else state.error = 'Attendance is unavailable. Try refreshing.';
      } finally {
        if (!state.destroyed && state.active && version === state.version) { state.loading = false; render(); }
      }
    }
    function change(update) {
      if (update.date && (update.date < $('.ga-date').min || update.date > $('.ga-date').max)) {
        $('.ga-date').value = state.date;
        return;
      }
      requests.cancel(); state.version++; state.gesture = null; state.selected = null; state.data = null; state.error = '';
      Object.assign(state, update); render(); void load();
    }
    function selectAt(clientX, announce = false) {
      if (!state.data || !state.plot) return;
      const rect = canvas.getBoundingClientRect(), p = state.plot, period = state.data.period;
      state.selected = period.start + clamp((clientX - rect.left - p.left) / p.width, 0, 1) * (period.end - period.start);
      updateInspection(announce);
    }
    function clearGesture() {
      const gesture = state.gesture; state.gesture = null;
      if (gesture && canvas.hasPointerCapture?.(gesture.id)) canvas.releasePointerCapture(gesture.id);
    }
    root.querySelectorAll('[data-gym]').forEach(button => listen(button, 'click', () => { if (button.dataset.gym !== state.gym) change({gym: button.dataset.gym}); }));
    root.querySelectorAll('[data-view]').forEach(button => listen(button, 'click', () => { if (button.dataset.view !== state.view) change({view: button.dataset.view}); }));
    listen($('.ga-prev'), 'click', () => change({date: addDays(state.date, state.view === 'week' ? -7 : -1)}));
    listen($('.ga-next'), 'click', () => change({date: addDays(state.date, state.view === 'week' ? 7 : 1)}));
    listen($('.ga-date'), 'change', event => { try { parseDay(event.target.value); change({date: event.target.value}); } catch (_) { event.target.value = state.date; } });
    listen($('.ga-refresh'), 'click', () => { void load(true); });
    listen(canvas, 'pointerdown', event => {
      if (event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) { clearGesture(); return; }
      if (!state.data) return;
      state.gesture = {id: event.pointerId, x: event.clientX, y: event.clientY, mode: 'pending'};
    });
    listen(canvas, 'pointermove', event => {
      const g = state.gesture; if (!g || g.id !== event.pointerId) return;
      const dx = event.clientX - g.x, dy = event.clientY - g.y;
      if (g.mode === 'pending') {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return;
        g.mode = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'scrub' : 'vertical';
        if (g.mode === 'scrub') canvas.setPointerCapture?.(event.pointerId);
      }
      if (g.mode === 'scrub') selectAt(event.clientX);
    });
    listen(canvas, 'pointerup', event => {
      const g = state.gesture; if (!g || g.id !== event.pointerId) return;
      if (g.mode !== 'vertical') selectAt(event.clientX);
      clearGesture();
    });
    listen(canvas, 'pointercancel', clearGesture); listen(canvas, 'lostpointercapture', clearGesture);
    listen(canvas, 'keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || !state.data) return;
      if (event.key === 'Escape') { state.selected = null; updateInspection(); event.preventDefault(); return; }
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Enter'].includes(event.key)) return;
      const p = state.data.period, step = p.bucketMinutes * MINUTE;
      const last = p.end - stepAt(p.end - 1, step);
      let next = state.selected === null ? inspectionAt(state.data, getNow(), getNow()).bucket : currentInspection().bucket;
      if (event.key === 'Home') next = p.start;
      else if (event.key === 'End') next = last;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = adjacentBucket(next, event.key === 'ArrowLeft' ? -1 : 1, getNow(), step);
      else if (event.key === 'PageUp' || event.key === 'PageDown') next += (event.key === 'PageUp' ? -1 : 1) * (state.view === 'week' ? 24 : 1) * 60 * MINUTE;
      state.selected = clamp(next, p.start, last); updateInspection(); event.preventDefault();
    });
    listen(win, 'blur', clearGesture);
    listen(win, 'resize', queuePaint, {passive: true});
    listen(doc, 'visibilitychange', () => { if (doc.hidden) { clearGesture(); if (state.frame !== null) { cancelFrame(state.frame); state.frame = null; } } });
    if (reduced?.addEventListener) listen(reduced, 'change', queuePaint);
    const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(queuePaint) : null;
    resize?.observe(canvas.parentElement);
    render();
    return {
      enter(opened = false) {
        if (state.destroyed) return Promise.resolve();
        state.active = true;
        const today = dayKey(getNow());
        if (state.date === state.today && state.date !== today) {
          state.date = today;
          state.data = null;
          state.selected = null;
        }
        state.today = today;
        render(); return load(false, opened);
      },
      leave() {
        win.clearTimeout(ageTimer);
        state.active = false; state.version++; state.loading = false; requests.cancel(); clearGesture();
        // Do not show the last device's readings while access is being rechecked.
        state.data = null; state.selected = null; state.error = '';
        canvas.width = 0;
        render();
        if (state.frame !== null) { cancelFrame(state.frame); state.frame = null; }
      },
      offline() {
        requests.cancel(); state.version++; state.loading = false;
        state.error = 'You’re offline. Attendance needs an internet connection.';
        render();
      },
      refresh() { return load(true); },
      renderTheme() { queuePaint(); },
      destroy() {
        win.clearTimeout(ageTimer);
        if (state.destroyed) return;
        state.destroyed = true; state.active = false; state.version++; requests.cancel(); clearGesture(); resize?.disconnect();
        if (state.frame !== null) cancelFrame(state.frame);
        listeners.forEach(remove => remove()); root.replaceChildren();
      }
    };
  }
  return Object.freeze({create, approvedDevice, pairDevice, unpairDevice, dayKey, addDays, monday, londonMidnight, periodFor, periodLabel, formatTime,
    normalizeResponse, normalizeSeries, seriesSegments, adjacentBucket, inspectionAt, inspectionLabel, requestURL, createRequestManager});
});
