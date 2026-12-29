// Reserved Option 2 Local Helper Hook (B4.0 Phase B, branch hawk):
// Clean seam for the future optional signed Kalamo Local Helper (our existing Python .pyc engine at 127.0.0.1:8765).
// Does NOT auto-poll on boot (zero console network errors in pure Option 1 PWA mode); only probes when explicitly
// requested by the user in Settings or when Option 2 is enabled.

import { kvGet, kvSet } from './vfs.js';

const DEFAULT_URL = 'http://127.0.0.1:8765';
const listeners = new Set();

let state = {
  connected: false,
  url: DEFAULT_URL,
  version: null,
  checkedAt: 0,
  capabilities: {
    localDisk: false,
    git: false,
    ollama: false,
    lanSecurity: false,
  },
};

function notify() {
  for (const fn of listeners) {
    try { fn(state); } catch (e) { console.error(e); }
  }
}

export function getHelperUrl() {
  return kvGet('local_helper_url', DEFAULT_URL) || DEFAULT_URL;
}

export async function setHelperUrl(url) {
  const clean = String(url || DEFAULT_URL).trim().replace(/\/+$/, '');
  await kvSet('local_helper_url', clean || DEFAULT_URL);
  state = { ...state, url: clean || DEFAULT_URL };
  notify();
}

export function getHelperStatus() {
  return { ...state, capabilities: { ...state.capabilities } };
}

export function isHelperConnected() {
  return !!state.connected;
}

export function onHelperChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Probe the optional Option 2 Local Helper once.
 * Never throws: returns updated status object ({ connected, version, capabilities }).
 */
export async function probeHelper({ timeoutMs = 800 } = {}) {
  const url = getHelperUrl();
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : 0;
  try {
    const resp = await fetch(`${url}/api/health`, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json().catch(() => ({}));
    state = {
      connected: true,
      url,
      version: data.version || 'connected',
      checkedAt: Date.now(),
      capabilities: {
        localDisk: true,
        git: !!data.git,
        ollama: !!data.ollama,
        lanSecurity: !!data.security,
      },
    };
  } catch (e) {
    state = {
      connected: false,
      url,
      version: null,
      checkedAt: Date.now(),
      capabilities: {
        localDisk: false,
        git: false,
        ollama: false,
        lanSecurity: false,
      },
    };
  } finally {
    if (timer) clearTimeout(timer);
    notify();
  }
  return getHelperStatus();
}
