// Commercial Levels (Com 0-4) & Ed25519 Offline Licence Verifier (B4.1 / Phase D.1, branch hawk).
// Strictly separate from UI Modes 1-4 (UI Modes control screen complexity; Com 0-4 control commercial rights).
// Supports:
//   - Offline RFC 8032 Ed25519 verification via WebCrypto (compatible with Python cryptography & PHP 8 libsodium).
//   - Individual, Corporate, and School licences (name, surname, email, org, org_id, contract, seats, expiry).
//   - 30-day offline grace period after expiry before downgrading to Com 0 (never locks user's plain .md files).
//   - Free Early Access mode (CONFIG.COMMERCIAL_GATES_ACTIVE === false) with local tester preview toggle.

import { CONFIG } from './config.js';
import { kvGet, kvSet, kvDel } from './vfs.js';
import { sheet, button, h } from './util.js';

const TOKEN_KEY = 'kalamo_license_token';
const PREVIEW_KEY = 'kalamo_preview_gates';
const PORTAL_URL_KEY = 'kalamo_license_portal_url';
const PROFILE_KEY = 'kalamo_license_profile';
const GRACE_DAYS = 30;
const DAY_MS = 86400 * 1000;

export const TIERS = [
  { level: 0, code: 'Com 0', name: 'Community (Free)', summary: 'Local & cloud writing, Markdown, basic maths, print/PDF export, single user.' },
  { level: 1, code: 'Com 1', name: 'Solo Creator', summary: 'All Com 0 + Split View, Word (.docx) & EPUB export, ZIP backups, PC Local Folder, Multiple Libraries, App Lock.' },
  { level: 2, code: 'Com 2', name: 'Pro / Small Team', summary: 'All Com 1 + Multi-user RBAC, document sharing rules, AI spend caps, Activity Log, Collaborative Whiteboard.' },
  { level: 3, code: 'Com 3', name: 'Organization', summary: 'All Com 2 + Approved Device Network, Emergency Recovery Code, Corporate/School CSV seat management.' },
  { level: 4, code: 'Com 4', name: 'Enterprise', summary: 'All Com 3 + Office LAN / HTTPS server, SSO (Google/Microsoft/Apple), isolated Client Portal.' },
];

/** Feature -> minimum required Com level (0-4) when commercial gates are enforced. */
export const FEATURES = {
  // Com 0 (always free)
  core_editor: 0,
  basic_math: 0,
  cloud_sync: 0,
  print_pdf: 0,
  workcheck_offline: 0,
  // Com 1 (Solo Creator)
  export_docx: 1,
  export_epub: 1,
  backup_zip: 1,
  split_view: 1,
  local_folder: 1,
  multi_library: 1,
  app_lock: 1,
  workcheck_tutor: 1,
  // Com 2 (Pro / Small Team)
  team_rbac: 2,
  ai_budgets: 2,
  activity_log: 2,
  collab_whiteboard: 2,
  workcheck_teacher: 2,
  // Com 3 (Organization / School)
  device_approval: 3,
  recovery_code: 3,
  // Com 4 (Enterprise)
  lan_server: 4,
  sso: 4,
  client_portal: 4,
};

export function tierInfo(level) {
  return TIERS[Math.max(0, Math.min(4, Number(level) || 0))] || TIERS[0];
}

function b64uToBytes(str) {
  const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseIsoDayUtc(s) {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s).trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
}

/**
 * Verify a KB1.<payload>.<sig> licence token offline using Ed25519 WebCrypto.
 * Returns { ok, reason, payload, status, effectiveTier, graceDaysLeft }.
 */
export async function verifyToken(token, { publicKeyB64 = CONFIG.LICENSE_PUBLIC_KEY, now = Date.now() } = {}) {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'KB1') {
    return { ok: false, reason: 'Invalid licence format (expected KB1.…).', status: 'invalid', effectiveTier: 0, graceDaysLeft: 0 };
  }
  if (!publicKeyB64) {
    return { ok: false, reason: 'No licence public key configured.', status: 'invalid', effectiveTier: 0, graceDaysLeft: 0 };
  }
  let sigBytes, pubBytes, payload;
  try {
    sigBytes = b64uToBytes(parts[2]);
    pubBytes = b64uToBytes(publicKeyB64);
    if (sigBytes.length !== 64 || pubBytes.length !== 32) {
      return { ok: false, reason: 'Malformed licence signature or key.', status: 'invalid', effectiveTier: 0, graceDaysLeft: 0 };
    }
    const payloadBytes = b64uToBytes(parts[1]);
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch (e) {
    return { ok: false, reason: 'Could not decode licence token.', status: 'invalid', effectiveTier: 0, graceDaysLeft: 0 };
  }
  if (!payload || payload.v !== 1 || typeof payload.tier !== 'number' || payload.tier < 0 || payload.tier > 4) {
    return { ok: false, reason: 'Unsupported licence payload.', status: 'invalid', effectiveTier: 0, graceDaysLeft: 0 };
  }

  // Cryptographic Ed25519 verification via WebCrypto
  try {
    if (!globalThis.crypto?.subtle) {
      return { ok: false, reason: 'Browser WebCrypto is unavailable in this context.', status: 'invalid', effectiveTier: 0, graceDaysLeft: 0 };
    }
    const pubKey = await crypto.subtle.importKey('raw', pubBytes, { name: 'Ed25519' }, false, ['verify']);
    const msgBytes = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const valid = await crypto.subtle.verify('Ed25519', pubKey, sigBytes, msgBytes);
    if (!valid) {
      return { ok: false, reason: 'Licence signature check failed (tampered or wrong key).', status: 'invalid', effectiveTier: 0, graceDaysLeft: 0 };
    }
  } catch (e) {
    return { ok: false, reason: `Signature verification error: ${e.message}`, status: 'invalid', effectiveTier: 0, graceDaysLeft: 0 };
  }

  // Expiry + configurable per-person / per-company offline grace window (default 30 days; 0 = no grace)
  const graceDays = (typeof payload.grace === 'number' && Number.isFinite(payload.grace))
    ? Math.max(0, Math.min(365, Math.floor(payload.grace)))
    : GRACE_DAYS;
  const expMs = parseIsoDayUtc(payload.exp);
  if (expMs == null) {
    return { ok: true, reason: '', payload, status: 'active', effectiveTier: payload.tier, graceDaysLeft: 0, graceDays };
  }
  if (now <= expMs) {
    return { ok: true, reason: '', payload, status: 'active', effectiveTier: payload.tier, graceDaysLeft: 0, graceDays };
  }
  const daysPast = Math.floor((now - expMs) / DAY_MS);
  if (graceDays > 0 && daysPast <= graceDays) {
    return {
      ok: true,
      reason: '',
      payload,
      status: 'grace',
      effectiveTier: payload.tier,
      graceDaysLeft: Math.max(1, graceDays - daysPast),
      graceDays,
    };
  }
  return {
    ok: false,
    reason: graceDays > 0
      ? `Licence expired on ${payload.exp} (${graceDays}-day grace period ended).`
      : `Licence expired on ${payload.exp}.`,
    payload,
    status: 'expired',
    effectiveTier: 0,
    graceDaysLeft: 0,
    graceDays,
  };
}

let cachedState = {
  loaded: false,
  hasToken: false,
  status: 'free', // 'free' | 'active' | 'grace' | 'expired' | 'invalid'
  tier: 0,
  payload: null,
  graceDaysLeft: 0,
  graceDays: GRACE_DAYS,
  reason: '',
};

export function gatesEnforced() {
  return Boolean(CONFIG.COMMERCIAL_GATES_ACTIVE) || Boolean(kvGet(PREVIEW_KEY, false));
}

export function isGatePreviewOn() {
  return Boolean(kvGet(PREVIEW_KEY, false));
}

export async function setGatePreview(on) {
  await kvSet(PREVIEW_KEY, !!on);
  window.dispatchEvent(new CustomEvent('kalamo:license-changed', { detail: getLicenseState() }));
}

export async function loadLicenseState({ publicKeyB64 = CONFIG.LICENSE_PUBLIC_KEY } = {}) {
  const token = kvGet(TOKEN_KEY, '');
  if (!token) {
    cachedState = { loaded: true, hasToken: false, status: 'free', tier: 0, payload: null, graceDaysLeft: 0, graceDays: GRACE_DAYS, reason: '' };
    return getLicenseState();
  }
  const res = await verifyToken(token, { publicKeyB64 });
  cachedState = {
    loaded: true,
    hasToken: true,
    status: res.status,
    tier: res.effectiveTier,
    payload: res.payload || null,
    graceDaysLeft: res.graceDaysLeft || 0,
    graceDays: typeof res.graceDays === 'number' ? res.graceDays : GRACE_DAYS,
    reason: res.reason || '',
  };
  return getLicenseState();
}

export function getLicenseState() {
  return {
    ...cachedState,
    gatesEnforced: gatesEnforced(),
    freeBetaMode: !gatesEnforced(),
    effectiveLevel: gatesEnforced() ? cachedState.tier : 4,
    tierInfo: tierInfo(cachedState.tier),
  };
}

export async function activateLicense(token, { publicKeyB64 = CONFIG.LICENSE_PUBLIC_KEY } = {}) {
  const clean = String(token || '').trim();
  const res = await verifyToken(clean, { publicKeyB64 });
  if (!res.ok) {
    return { ok: false, reason: res.reason, status: res.status };
  }
  await kvSet(TOKEN_KEY, clean);
  await loadLicenseState({ publicKeyB64 });
  window.dispatchEvent(new CustomEvent('kalamo:license-changed', { detail: getLicenseState() }));
  return { ok: true, state: getLicenseState() };
}

export async function deactivateLicense() {
  await kvDel(TOKEN_KEY);
  await loadLicenseState();
  window.dispatchEvent(new CustomEvent('kalamo:license-changed', { detail: getLicenseState() }));
  return getLicenseState();
}

export function getPortalUrl() {
  const custom = String(kvGet(PORTAL_URL_KEY, '') || '').trim().replace(/\/+$/, '');
  if (custom) return custom;
  return String(CONFIG.LICENSE_API_URL || 'https://kalamobhala.com/wp-json/kalamo/v1').trim().replace(/\/+$/, '');
}

export async function setPortalUrl(url) {
  const clean = String(url || '').trim().replace(/\/+$/, '');
  if (!clean) await kvDel(PORTAL_URL_KEY);
  else await kvSet(PORTAL_URL_KEY, clean);
  return getPortalUrl();
}

export function getRegisteredProfile() {
  const prof = kvGet(PROFILE_KEY, null);
  if (prof && typeof prof === 'object' && prof.email) return prof;
  return null;
}

/**
 * Register or sync this user's licence with the Kalamo Licence Portal (WordPress or local test server).
 * POSTs { name, surname, email } to `${apiUrl}/register`, verifies the returned KB1. token offline,
 * activates it, and saves the registered profile.
 */
export async function registerWithPortal({ name = '', surname = '', email = '', apiUrl = '', publicKeyB64 = CONFIG.LICENSE_PUBLIC_KEY } = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { ok: false, state: getLicenseState(), reason: 'Please enter a valid email address.' };
  }
  const cleanName = String(name || '').trim();
  const cleanSurname = String(surname || '').trim();
  const base = String(apiUrl || getPortalUrl()).trim().replace(/\/+$/, '');
  let res, data;
  try {
    res = await fetch(`${base}/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanName, surname: cleanSurname, email: cleanEmail }),
    });
    data = await res.json().catch(() => ({}));
  } catch (e) {
    return { ok: false, state: getLicenseState(), reason: `Could not reach licence portal (${e.message || 'network error'}).` };
  }
  if (res.status === 403 || data?.status === 'revoked') {
    await deactivateLicense();
    return { ok: false, state: getLicenseState(), reason: data?.error || data?.message || 'This licence has been revoked.' };
  }
  if (!res.ok || !data?.token) {
    return { ok: false, state: getLicenseState(), reason: data?.error || data?.message || `Portal registration failed (HTTP ${res.status}).` };
  }
  const act = await activateLicense(data.token, { publicKeyB64 });
  if (!act.ok) {
    return { ok: false, state: getLicenseState(), reason: act.reason || 'Portal returned an invalid licence token.' };
  }
  await kvSet(PROFILE_KEY, {
    name: cleanName || act.state.payload?.name || '',
    surname: cleanSurname || act.state.payload?.surname || '',
    email: cleanEmail,
  });
  return { ok: true, state: act.state, reason: '' };
}

/**
 * Refresh the current user's signed KB1. licence token from the Kalamo Licence Portal.
 * If the server responds 403 (revoked), automatically deactivates the local token.
 */
export async function refreshFromPortal({ apiUrl = '', email = '', publicKeyB64 = CONFIG.LICENSE_PUBLIC_KEY } = {}) {
  const prof = getRegisteredProfile();
  const cleanEmail = String(email || prof?.email || getLicenseState().payload?.email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { ok: false, state: getLicenseState(), reason: 'No registered email found. Register first.' };
  }
  const base = String(apiUrl || getPortalUrl()).trim().replace(/\/+$/, '');
  let res, data;
  try {
    res = await fetch(`${base}/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: cleanEmail }),
    });
    data = await res.json().catch(() => ({}));
  } catch (e) {
    return { ok: false, state: getLicenseState(), reason: `Could not reach licence portal (${e.message || 'network error'}).` };
  }
  if (res.status === 403 || data?.status === 'revoked') {
    await deactivateLicense();
    return { ok: false, state: getLicenseState(), reason: data?.error || data?.message || 'This licence has been revoked.' };
  }
  if (!res.ok || !data?.token) {
    return { ok: false, state: getLicenseState(), reason: data?.error || data?.message || `Could not refresh licence (HTTP ${res.status}).` };
  }
  const act = await activateLicense(data.token, { publicKeyB64 });
  if (!act.ok) {
    return { ok: false, state: getLicenseState(), reason: act.reason || 'Portal returned an invalid licence token.' };
  }
  return { ok: true, state: act.state, reason: '' };
}

/** Check if a feature key is allowed under the current licence (always true while Free Early Access is active). */
export function canUse(featureKey) {
  if (!gatesEnforced()) return true;
  const needed = FEATURES[featureKey] ?? 0;
  return cachedState.tier >= needed;
}

/** Gate helper: returns true if allowed, or shows a polite upgrade sheet and returns false. */
export function requireFeature(featureKey, label = 'This feature', { onOpenLicense = null } = {}) {
  if (canUse(featureKey)) return true;
  const needed = FEATURES[featureKey] ?? 1;
  const info = tierInfo(needed);
  const s = sheet({
    title: `Available in ${info.code} (${info.name})`,
    body: h('div', {},
      h('p', {}, `${label} requires a ${info.code} — ${info.name} licence or higher.`),
      h('p', { class: 'muted small' }, 'Your existing writing and plain Markdown files are always yours and never locked.')),
    actions: [
      button('Enter Licence Key…', () => {
        s.close('done');
        if (onOpenLicense) onOpenLicense();
      }, 'primary'),
      button('Close', () => s.close('done'), 'ghost'),
    ],
  });
  return false;
}
