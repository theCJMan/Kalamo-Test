// "Check for updates": the app is cached on the device by a service worker so it runs offline. A new version is
// noticed when online (at start, every few hours, or from Settings) and offered with a Reload button; nothing changes
// while you write until you tap Reload. Tapping Reload opens a full-screen "Updating Kalamo Bhala" spinner overlay,
// waits for the new service worker to finish installing, activates it cleanly (or flushes stale app caches if the
// browser refuses to hand over), and confirms the new version after reload.
import { h, toast } from './util.js';
import { CONFIG } from './config.js';
import { isTestChannel, isAuthed } from './auth_gate.js';

const UPDATED_KEY = 'kalamo.just_updated';

let reg = null;
let bannerEl = null;
let bannerTextEl = null;
let pendingLabel = '';
let applying = false;
let reloading = false;

export function currentVersionLabel() {
  const b = (CONFIG.BUILD || '').trim();
  return isTestChannel() && b ? `${CONFIG.VERSION} · ${b}` : CONFIG.VERSION;
}

function currentTag() {
  return `${CONFIG.VERSION}|${CONFIG.BUILD || ''}`;
}

function formatTargetLabel(info) {
  if (!info) return '';
  if (typeof info === 'string') return info;
  const v = info.version || '';
  const b = info.build || '';
  if (v && v !== CONFIG.VERSION) return isTestChannel() && b ? `${v} · ${b}` : v;
  if (b && b !== (CONFIG.BUILD || '')) return `${v || CONFIG.VERSION} · ${b}`;
  return v;
}

function isNewerInfo(info) {
  if (!info || !info.version) return false;
  if (info.version !== CONFIG.VERSION) return true;
  if (info.build && CONFIG.BUILD && info.build !== CONFIG.BUILD) return true;
  return false;
}

function showUpdateOverlay(initialStatus) {
  let ov = document.querySelector('.update-overlay');
  if (!ov) {
    const spin = h('div', { class: 'update-spin', 'aria-hidden': 'true' });
    const title = h('h2', { class: 'update-title' }, 'Updating Kalamo Bhala');
    const status = h('p', { class: 'update-status', 'aria-live': 'polite' }, initialStatus || 'Loading new version, please wait…');
    const note = h('p', { class: 'update-note' }, 'Please wait — your writing is safely saved.');
    ov = h('div', { class: 'update-overlay', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': 'Updating Kalamo Bhala' },
      h('div', { class: 'update-card' }, spin, title, status, note));
    document.body.append(ov);
  }
  const setStatus = (msg) => {
    const el = ov.querySelector('.update-status');
    if (el) el.textContent = msg;
  };
  setStatus(initialStatus || 'Loading new version, please wait…');
  return { el: ov, setStatus };
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([
    promise,
    new Promise((resolve) => { t = setTimeout(() => resolve('timeout'), ms); }),
  ]).finally(() => clearTimeout(t));
}

function waitForInstalled(worker, timeoutMs = 30000) {
  if (!worker) return Promise.resolve(false);
  if (worker.state === 'installed' || worker.state === 'activated') return Promise.resolve(true);
  if (worker.state === 'redundant') return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker.removeEventListener('statechange', onChange);
      resolve(ok);
    };
    const onChange = () => {
      if (worker.state === 'installed' || worker.state === 'activated') finish(true);
      else if (worker.state === 'redundant') finish(false);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    worker.addEventListener('statechange', onChange);
  });
}

function reloadFresh() {
  if (reloading) return;
  reloading = true;
  try {
    const u = new URL(location.href);
    u.searchParams.set('_upd', String(Date.now()));
    location.replace(u.toString());
  } catch (e) {
    location.reload();
  }
}

function offer(versionOrInfo) {
  const label = formatTargetLabel(versionOrInfo) || pendingLabel;
  if (label) pendingLabel = label;

  // On Test builds while still idle on Screen 0 (#/auth) before sign-in starts, auto-apply immediately
  // so we never test stale cache — but never interrupt an active sign-in or already-signed-in session!
  if (isTestChannel() && !isAuthed() && !window.__kalamoAuthBusy && (!location.hash || location.hash === '#/auth')) {
    if (reg && reg.waiting) { apply(pendingLabel); return; }
  }

  const msg = `A new version of Kalamo Bhala${pendingLabel ? ` (${pendingLabel})` : ''} is ready.`;
  if (bannerEl) {
    if (bannerTextEl) bannerTextEl.textContent = msg;
    return;
  }
  bannerTextEl = h('span', {}, msg);
  bannerEl = h('div', { class: 'banner', role: 'status' },
    bannerTextEl,
    h('button', { type: 'button', class: 'btn', onclick: () => apply(pendingLabel) }, 'Reload'));
  document.body.append(bannerEl);
}

async function apply(targetLabel) {
  if (applying) return;
  applying = true;
  if (bannerEl) { bannerEl.remove(); bannerEl = null; bannerTextEl = null; }

  const overlay = showUpdateOverlay('Saving your open document…');
  try {
    sessionStorage.setItem(UPDATED_KEY, JSON.stringify({
      from: currentTag(),
      to: targetLabel || '',
      at: Date.now(),
    }));
  } catch (e) { /* private mode */ }

  // 1. Flush any unsaved writing before switching versions
  if (window.kalamoFlush) {
    try { await withTimeout(window.kalamoFlush(), 3000); } catch (e) { /* saved as far as possible */ }
  }

  // 2. Make sure the browser actually checks for and finishes downloading the new Service Worker
  if ('serviceWorker' in navigator && reg) {
    overlay.setStatus(`Downloading new version${targetLabel ? ` (${targetLabel})` : ''}…`);
    try { await withTimeout(reg.update(), 8000); } catch (e) { /* continue */ }

    if (!reg.waiting && reg.installing) {
      await waitForInstalled(reg.installing, 30000);
    }

    // 3. Hand control cleanly to the waiting Service Worker and wait for controllerchange
    const w = reg.waiting;
    if (w) {
      overlay.setStatus('Activating new version…');
      const changed = new Promise((resolve) => {
        const onCtrl = () => {
          navigator.serviceWorker.removeEventListener('controllerchange', onCtrl);
          resolve(true);
        };
        navigator.serviceWorker.addEventListener('controllerchange', onCtrl);
      });
      w.postMessage({ type: 'SKIP_WAITING' });
      const res = await withTimeout(changed, 6000);
      if (res === true) {
        overlay.setStatus('Reloading…');
        reloadFresh();
        return;
      }
    }

    // 4. Fallback: if the browser kept a stale HTTP-cached sw.js or another tab blocked activation,
    // clear ONLY the app-shell caches (never IndexedDB writing/settings and never kalamo-draw-*)
    // and unregister the stuck worker so the reload pulls brand-new files directly from the server.
    overlay.setStatus('Refreshing offline copy…');
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('kalamo-mobile-')).map((k) => caches.delete(k)));
    } catch (e) { /* ignore */ }
    try { await reg.unregister(); } catch (e) { /* ignore */ }
  }

  overlay.setStatus('Reloading…');
  reloadFresh();
}

function stripUpdateParamAndConfirm() {
  try {
    const u = new URL(location.href);
    if (u.searchParams.has('_upd')) {
      u.searchParams.delete('_upd');
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    }
  } catch (e) { /* ignore */ }

  let raw = null;
  try {
    raw = sessionStorage.getItem(UPDATED_KEY);
    if (raw) sessionStorage.removeItem(UPDATED_KEY);
  } catch (e) { /* ignore */ }
  if (!raw) return;
  try {
    const info = JSON.parse(raw);
    const nowTag = currentTag();
    if (info.from && info.from !== nowTag) {
      toast(`Updated to Kalamo Bhala ${currentVersionLabel()}.`);
    } else if (info.to && info.to !== currentVersionLabel()) {
      toast(`Still running ${currentVersionLabel()} — try Check for updates again in a moment.`, 'error');
    } else {
      toast(`Kalamo Bhala ${currentVersionLabel()} loaded.`);
    }
  } catch (e) { /* ignore */ }
}

export async function startUpdates() {
  stripUpdateParamAndConfirm();
  if (!('serviceWorker' in navigator)) return;
  try {
    reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  } catch (e) { console.warn('No offline copy:', e); return; }

  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Reload when the user initiated Reload (applying) or when an already-controlled tab gets a new SW
    if ((applying || hadController) && !reloading) {
      reloadFresh();
    }
  });

  const watch = (w) => w && w.addEventListener('statechange', () => {
    if (w.state === 'installed' && navigator.serviceWorker.controller && !applying) {
      offer(pendingLabel);
    }
  });
  if (reg.waiting && navigator.serviceWorker.controller) offer(pendingLabel);
  watch(reg.installing);
  reg.addEventListener('updatefound', () => watch(reg.installing));

  checkForUpdate(false);
  setInterval(() => checkForUpdate(false), 4 * 3600 * 1000);

  // the offline copy can be dropped by the phone while Kalamo runs: check it at start and when back online
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'REPAIRED') return;
    offlineCopy = e.data;
    if (e.data.still && !warned) { warned = true; toast("Part of Kalamo's offline copy is missing on this phone. Open Kalamo once with internet to fetch it again.", 'error'); }
  });
  const repair = () => navigator.serviceWorker.ready.then((r) => r.active && r.active.postMessage({ type: 'REPAIR' })).catch(() => {});
  repair();
  addEventListener('online', repair);
}
let warned = false;
/** The last check of the offline copy: {version, missing, still} (missing: files that were gone, still: not fetched again). */
export let offlineCopy = null;

/** Ask the site for the newest version. loud: say so when there is nothing new (Settings button). */
export async function checkForUpdate(loud) {
  if (!navigator.onLine) { if (loud) toast('You are offline. Try again when you are online.'); return; }
  let latest = null;
  try {
    const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (r.ok) latest = await r.json();
  } catch (e) { /* offline or blocked */ }
  try { if (reg) await reg.update(); } catch (e) { /* ignore */ }
  if (isNewerInfo(latest)) { offer(latest); return; }
  if (reg && (reg.waiting || reg.installing) && navigator.serviceWorker.controller) {
    offer(latest || pendingLabel);
    return;
  }
  if (loud) toast(latest && latest.version ? `You have the newest version (${currentVersionLabel()}).` : 'Could not check for updates right now.');
}
