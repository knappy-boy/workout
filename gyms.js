/* Gyms is optional. Approvals stay outside LiftLog's workout database and exports. */
(() => {
  const key = 'liftlog.workout.gym-device.v1';
  const byId = id => document.getElementById(id);
  const panel = byId('tab-gyms'), root = byId('attendanceRoot');
  const loading = byId('attendanceMessage'), retry = byId('retryAttendance');
  const form = byId('pairAttendanceForm'), code = byId('attendanceCode');
  const unlock = byId('pairAttendance'), forget = byId('forgetAttendance');
  const status = byId('pairStatus');
  const visible = () => panel.classList.contains('active') && !document.hidden;
  let moduleLoad, api, attempts = 0, chart, current, sessionOnly;
  let version = 0, expiryTimer, busy = false;

  function setBusy(value) {
    busy = unlock.disabled = code.disabled = value;
    form.setAttribute('aria-busy', String(value));
    if (!value) LiftLogUpdates.notifySafe();
  }
  function stored() {
    if (sessionOnly) return sessionOnly;
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }
  function remember(device) {
    try {
      localStorage.setItem(key, JSON.stringify(device));
      sessionOnly = null;
    } catch { sessionOnly = device; }
  }
  function dispose() {
    clearTimeout(expiryTimer);
    chart?.destroy();
    current = chart = null;
    root.replaceChildren();
    forget.hidden = true;
  }
  function clearApproval(device, message) {
    if (stored()?.token === device.token) {
      try { localStorage.removeItem(key); } catch { /* Storage unavailable. */ }
      sessionOnly = null;
    }
    dispose();
    status.textContent = message;
    code.value = '';
    form.hidden = false;
  }
  function expire(device) {
    if (current !== device) return;
    clearApproval(device, 'Access expired or was revoked. Ask for a new code.');
  }
  function watchExpiry(device) {
    clearTimeout(expiryTimer);
    const left = Date.parse(device.expiresAt) - Date.now();
    if (left <= 0) { expire(device); return; }
    // Long timeouts would overflow the browser's signed timer range.
    expiryTimer = setTimeout(() => watchExpiry(device), Math.min(left, 86400000));
  }
  function updateDeadline(device, expiresAt) {
    if (device !== current || !(Date.parse(expiresAt) > Date.parse(device.expiresAt))) return;
    const saved = stored();
    if (saved?.token !== device.token) return; // Another tab removed or replaced it.
    // Always keep the later server-issued deadline across concurrent requests.
    const newer = Date.parse(expiresAt) > Date.parse(saved.expiresAt);
    device.expiresAt = newer ? expiresAt : saved.expiresAt;
    if (newer) remember(device);
    watchExpiry(device);
  }
  function leave() {
    version++;
    code.value = '';
    chart?.leave();
  }
  async function sync(event) {
    // Restoring the last tab after an update, reconnecting and foregrounding
    // may reload the chart. Only a deliberate tab click counts as a visit.
    const opened = event?.type === 'click' && event.isTrusted && event.currentTarget?.dataset.tab === 'gyms';
    if (!visible()) { leave(); return; }
    const request = ++version;
    const online = navigator.onLine !== false;
    // Removing an approval must still work if the optional charts cannot load.
    forget.hidden = !stored();
    retry.hidden = true;
    if (!api && online) {
      form.hidden = true;
      loading.hidden = false;
      loading.textContent = 'Loading gym attendance…';
      try {
        // Failed module downloads can be cached until the page is closed.
        moduleLoad ||= import(attempts ? './gym-attendance.js?interval=10&retry=' + attempts : './gym-attendance.js?interval=10');
        await moduleLoad;
        api = window.LiftLogAttendance;
      } catch {
        moduleLoad = null;
        attempts++;
        if (request === version && visible()) {
          loading.textContent = 'Couldn’t load gym attendance. Check your connection and retry.';
          retry.hidden = false;
        }
        return;
      }
    }
    if (request !== version || !visible()) return;
    loading.hidden = true;
    const saved = stored();
    if (saved?.token !== current?.token) dispose();
    forget.hidden = !saved;
    unlock.disabled = busy || !online;
    if (!online) {
      if (chart) chart.offline();
      else {
        loading.hidden = false;
        loading.textContent = 'You’re offline. Reconnect to check gym attendance.';
        retry.hidden = false;
        form.hidden = true;
      }
      return;
    }
    if (saved && !api.approvedDevice(saved)) {
      clearApproval(saved, 'Device approval expired. Ask for a new code.');
      return;
    }
    form.hidden = Boolean(saved);
    if (!saved) return;
    if (!chart) {
      const device = current = saved;
      chart = api.create({root, token: device.token, onUnauthorized: () => expire(device),
        onApproval: expiresAt => updateDeadline(device, expiresAt)});
      watchExpiry(device);
    }
    status.textContent = sessionOnly ? 'Access is temporary because this browser cannot save the approval.' : '';
    await chart?.enter(opened);
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !api || !visible() || !navigator.onLine || form.hidden) return;
    const value = code.value.trim();
    code.value = '';
    setBusy(true);
    status.textContent = 'Checking the code…';
    try {
      const device = await api.pairDevice(value);
      if (stored()) {
        // Another tab finished first. Keep its approval and retire this one.
        await api.unpairDevice(device.token);
      } else remember(device);
      status.textContent = '';
    } catch (error) {
      status.textContent = error.status === 400 ? 'Paste the full approval code from the owner.'
        : error.status === 401 ? 'This code is invalid, expired or already used. Ask for a fresh code.'
        : error.status === 429 ? 'Too many tries. Wait a minute and try again.'
        : 'Couldn’t verify access. Check your connection and try again.';
    } finally {
      setBusy(false);
      await sync();
      if (visible() && !form.hidden) code.focus({preventScroll: true});
    }
  });
  forget.addEventListener('click', async () => {
    const device = stored();
    if (!device || busy || !await askConfirm('Remove gym access?', 'This device will need a new approval code. Your workouts will stay on this device.')) return;
    if (stored()?.token !== device.token || !visible()) return;
    setBusy(true);
    clearApproval(device, 'Removing access…');
    const revoked = navigator.onLine && api && await api.unpairDevice(device.token);
    status.textContent = revoked ? 'Access removed. Your workouts are unchanged.'
      : 'Access removed here. Ask the owner to revoke this device too.';
    setBusy(false);
    await sync();
  });
  window.addEventListener('storage', event => {
    if (event.key !== key && event.key !== null) return;
    sessionOnly = null;
    const saved = stored();
    if (current && saved?.token === current.token && api.approvedDevice(saved)) {
      updateDeadline(current, saved.expiresAt);
      return;
    }
    dispose();
    status.textContent = '';
    code.value = '';
    void sync();
  });
  document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', sync));
  retry.addEventListener('click', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('online', sync);
  window.addEventListener('offline', sync);
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', event => { if (event.persisted) void sync(); });
  byId('btnTheme').addEventListener('click', () => chart?.renderTheme());
  if (visible()) void sync();
})();
