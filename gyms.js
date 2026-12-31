/* The offline workout app can open even if the online-only attendance module fails. */
(() => {
  const panel = document.getElementById("tab-gyms");
  const mount = document.getElementById("attendanceRoot");
  const loading = document.getElementById("attendanceMessage");
  const retry = document.getElementById("retryAttendance");
  let attendance, entering = 0, moduleLoad, retryCount = 0;
  const visible = () => panel.classList.contains("active") && !document.hidden;
  const failure = text => {
    loading.textContent = text;
    retry.hidden = false;
  };
  async function sync() {
    const request = ++entering;
    if (!visible()) { attendance?.leave(); return; }
    if (!navigator.onLine) {
      if (attendance) attendance.offline();
      else failure("You’re offline. Reconnect to check gym attendance.");
      return;
    }
    if (!attendance) {
      retry.hidden = true;
      loading.textContent = "Loading gym attendance…";
      try {
        // This chart module is loaded only on demand. It contains no membership login.
        // Some browsers cache a failed dynamic import for the document's lifetime.
        moduleLoad ||= import(retryCount ? "./gym-attendance.js?retry=" + retryCount : "./gym-attendance.js");
        await moduleLoad;
        if (entering !== request || !visible()) return;
        attendance = window.LiftLogAttendance.create({root: mount});
        loading.hidden = true;
      } catch (_) {
        moduleLoad = null;
        retryCount++;
        if (entering === request && visible()) failure("Couldn’t load gym attendance. Check your connection and retry.");
        return;
      }
    }
    await attendance.enter();
  }
  document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", sync));
  retry.addEventListener("click", sync);
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  window.addEventListener("pageshow", event => { if (event.persisted) sync(); });
  document.getElementById("btnTheme").addEventListener("click", () => attendance?.renderTheme());
  if (visible()) sync();
})();
