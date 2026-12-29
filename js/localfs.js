// PC Local Folder storage adapter (B4.0 Phase B, branch hawk):
// Uses the browser File System Access API (showDirectoryPicker) on Chrome, Edge, Brave, and Opera
// to read/write plain .md files, pictures, and .kalamo/ metadata directly in a user-chosen PC folder
// (e.g. Documents/MyWritings) while keeping the fast in-memory + IndexedDB VFS mirror in sync.
// Safari and Firefox do not support showDirectoryPicker; isSupported() returns false cleanly there.

import * as fs from './vfs.js';
import { SETTINGS_FILE, loadSettingsFromDisk } from './settings.js';

const HANDLE_KEY = 'localfs_handle';
const NAME_KEY = 'localfs_name';
const MAX_BYTES = 15 * 1024 * 1024;
const PICTURE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const PROJECT_META = new Set(['project.json', 'order.json', 'toggles.json', 'pictures.json', 'imports.json', 'locks.json', 'fonts.json']);
const AI_FILES = new Set(['prompts.json', 'collections.json', 'standard.json']);
const CHAT_RE = /^\.kalamo\/chats\/(?:[^/]+\.md|pictures\/[^/]+\.(?:png|jpe?g|webp|gif|svg))$/i;

let dirHandle = null;
let offVfs = null;
let mirroring = false;
let busyPull = false;
const statusListeners = new Set();
let lastStatus = { state: 'idle', name: '', message: '' };

function emit(patch) {
  lastStatus = { ...lastStatus, ...patch };
  for (const fn of statusListeners) {
    try { fn(lastStatus); } catch (e) { console.error(e); }
  }
}

export function onLocalStatus(fn) {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}

export function getLocalStatus() {
  return lastStatus;
}

export function isSupported() {
  if (typeof window === 'undefined') return false;
  return typeof window.showDirectoryPicker === 'function' || typeof window.__kalamoMockDirPicker === 'function';
}

export function isLocalFolderMode() {
  return fs.kvGet('storage', '') === 'localfs';
}

export function folderName() {
  return (dirHandle && dirHandle.name) || fs.kvGet(NAME_KEY, '') || '';
}

export function hasFolder() {
  return !!(dirHandle || fs.kvGet(HANDLE_KEY, null));
}

function isWantedFile(name, size = 0) {
  if (size > MAX_BYTES) return false;
  const lower = name.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.json')) return true;
  for (const ext of PICTURE_EXTS) if (lower.endsWith(ext)) return true;
  return false;
}

export function isSyncablePath(rel) {
  rel = String(rel || '').replace(/^\/+|\/+$/g, '');
  if (!rel) return false;
  const parts = rel.split('/');
  if (parts[0] === '.kalamo') {
    if (rel === SETTINGS_FILE) return true;
    if (parts.length === 3 && parts[1] === 'ai' && AI_FILES.has(parts[2])) return true;
    return CHAT_RE.test(rel);
  }
  if (parts[0].startsWith('.')) return false;
  if (parts.length < 2) return false;
  const sub = parts.slice(1);
  if (sub[0] === '.kalamo') return sub.length === 2 && PROJECT_META.has(sub[1]);
  if (sub.some((p) => p.startsWith('.'))) return false;
  return isWantedFile(parts[parts.length - 1]);
}

function isSyncableDir(rel) {
  rel = String(rel || '').replace(/^\/+|\/+$/g, '');
  if (!rel) return true;
  const parts = rel.split('/');
  if (parts[0] === '.kalamo') {
    if (parts.length === 1) return true;
    if (parts[1] === 'ai' && parts.length === 2) return true;
    if (parts[1] === 'chats' && (parts.length === 2 || (parts.length === 3 && parts[2] === 'pictures'))) return true;
    return false;
  }
  if (parts[0].startsWith('.')) return false;
  if (parts.length === 1) return true;
  const sub = parts.slice(1);
  if (sub[0] === '.kalamo') return sub.length === 1;
  return !sub.some((p) => p.startsWith('.'));
}

async function getSavedHandle() {
  if (dirHandle) return dirHandle;
  const saved = fs.kvGet(HANDLE_KEY, null);
  if (saved && typeof saved.getDirectoryHandle === 'function') {
    dirHandle = saved;
    return dirHandle;
  }
  return null;
}

export async function permissionState() {
  const h = await getSavedHandle();
  if (!h) return 'none';
  if (typeof h.queryPermission !== 'function') return 'granted';
  try {
    return await h.queryPermission({ mode: 'readwrite' });
  } catch (e) {
    return 'prompt';
  }
}

export async function ensurePermission(interactive = false) {
  const h = await getSavedHandle();
  if (!h) return false;
  const st = await permissionState();
  if (st === 'granted') return true;
  if (!interactive || typeof h.requestPermission !== 'function') return false;
  try {
    const res = await h.requestPermission({ mode: 'readwrite' });
    return res === 'granted';
  } catch (e) {
    return false;
  }
}

async function resolveDir(root, relDir, create = false) {
  let cur = root;
  if (!relDir) return cur;
  for (const part of relDir.split('/').filter(Boolean)) {
    cur = await cur.getDirectoryHandle(part, { create });
  }
  return cur;
}

async function writeEntryToDisk(root, rel, entry) {
  if (!entry || entry.kind !== 'file' || !isSyncablePath(rel)) return;
  const idx = rel.lastIndexOf('/');
  const parent = idx >= 0 ? rel.slice(0, idx) : '';
  const name = idx >= 0 ? rel.slice(idx + 1) : rel;
  const dir = await resolveDir(root, parent, true);
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    if (entry.blob) await w.write(entry.blob);
    else await w.write(entry.text ?? '');
  } finally {
    await w.close();
  }
}

async function removePathFromDisk(root, rel) {
  const idx = rel.lastIndexOf('/');
  const parent = idx >= 0 ? rel.slice(0, idx) : '';
  const name = idx >= 0 ? rel.slice(idx + 1) : rel;
  if (!name) return;
  try {
    const dir = await resolveDir(root, parent, false);
    await dir.removeEntry(name, { recursive: true });
  } catch (e) {
    // Already removed or not present on disk
  }
}

/** Walk the chosen PC folder and load all Kalamo files into VFS (marked synced). */
export async function pullFromDisk() {
  const root = await getSavedHandle();
  if (!root) return { ok: false, count: 0, reason: 'no-folder' };
  const granted = await ensurePermission(false);
  if (!granted) {
    emit({ state: 'permission', name: root.name, message: 'Click to reconnect local folder permission.' });
    return { ok: false, count: 0, reason: 'permission' };
  }
  busyPull = true;
  emit({ state: 'syncing', name: root.name, message: 'Reading local folder…' });
  let count = 0;
  try {
    const walk = async (dir, prefix) => {
      for await (const [name, handle] of dir.entries()) {
        const rel = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'directory') {
          if (!isSyncableDir(rel)) continue;
          await fs.mkdirp(rel, { synced: true });
          await walk(handle, rel);
        } else if (handle.kind === 'file') {
          if (!isSyncablePath(rel)) continue;
          const file = await handle.getFile();
          if (file.size > MAX_BYTES) continue;
          const lower = name.toLowerCase();
          if (lower.endsWith('.md') || lower.endsWith('.json')) {
            const text = await file.text();
            const existing = fs.get(rel);
            if (!existing || existing.text !== text) {
              await fs.write(rel, text, { synced: true, base: { id: rel, md5: '' } });
            }
          } else {
            const blob = file;
            await fs.write(rel, { blob, mime: file.type || 'application/octet-stream' }, { synced: true, base: { id: rel, md5: '' } });
          }
          count++;
        }
      }
    };
    await walk(root, '');
    await loadSettingsFromDisk().catch(() => {});
    emit({ state: 'ok', name: root.name, message: `Local folder: ${root.name}` });
    return { ok: true, count };
  } catch (e) {
    emit({ state: 'error', name: root.name, message: `Local folder error: ${e.message}` });
    return { ok: false, count, reason: e.message };
  } finally {
    busyPull = false;
  }
}

/** Write all current VFS entries to the chosen PC folder (e.g. when connecting a brand-new empty folder). */
export async function pushAllToDisk() {
  const root = await getSavedHandle();
  if (!root) return { ok: false, count: 0 };
  const granted = await ensurePermission(false);
  if (!granted) return { ok: false, count: 0, reason: 'permission' };
  emit({ state: 'syncing', name: root.name, message: 'Writing to local folder…' });
  let count = 0;
  try {
    for (const entry of fs.all()) {
      if (entry.kind === 'folder' && isSyncableDir(entry.path)) {
        await resolveDir(root, entry.path, true);
      } else if (entry.kind === 'file' && isSyncablePath(entry.path)) {
        await writeEntryToDisk(root, entry.path, entry);
        count++;
      }
    }
    emit({ state: 'ok', name: root.name, message: `Local folder: ${root.name}` });
    return { ok: true, count };
  } catch (e) {
    emit({ state: 'error', name: root.name, message: `Could not write to local folder: ${e.message}` });
    return { ok: false, count, reason: e.message };
  }
}

/** Ask the user to pick a PC directory handle (does not bind or mutate storage yet). */
export async function pickDirectoryHandle() {
  if (!isSupported()) {
    throw new Error('Direct local folder access is supported in Chrome, Edge, and Brave. Use Cloud Sync on Safari or Firefox.');
  }
  const picker = window.__kalamoMockDirPicker || window.showDirectoryPicker;
  return await picker({ id: 'kalamo-library', mode: 'readwrite', startIn: 'documents' });
}

/** Bind a chosen directory handle to the active library, pull from disk, and start write-through mirroring. */
export async function bindLibraryHandle(handle, { pull = true, pushIfEmpty = false } = {}) {
  stopMirror();
  if (!handle) {
    dirHandle = null;
    emit({ state: 'idle', name: '', message: '' });
    return { ok: false, count: 0, reason: 'no-folder' };
  }
  dirHandle = handle;
  try { await fs.kvSet(HANDLE_KEY, handle); } catch (e) { /* non-cloneable test mock handle stays in memory */ }
  await fs.kvSet(NAME_KEY, handle.name || 'Local Folder');
  await fs.kvSet('storage', 'localfs');
  // Clear any cloud sync placeholders/ops so a local folder never shows cloud download rows
  await fs.kvSet('remote_projects', []);
  await fs.kvSet('ops', []);
  await fs.kvSet('synced_with', '');
  await ensurePermission(true);
  let res = { ok: true, count: 0 };
  if (pull) {
    res = await pullFromDisk();
  }
  if (pushIfEmpty && res.ok && res.count === 0 && fs.all().length > 0) {
    await pushAllToDisk();
  }
  startMirror();
  return res;
}

/** Refresh local folder binding after switching active libraries. */
export async function onLibrarySwitched(fallbackHandle = null) {
  stopMirror();
  dirHandle = null;
  if (!isLocalFolderMode()) {
    emit({ state: 'idle', name: '', message: '' });
    return { ok: true, count: 0 };
  }
  const saved = fs.kvGet(HANDLE_KEY, null) || fallbackHandle;
  if (saved && typeof saved.getDirectoryHandle === 'function') {
    dirHandle = saved;
    if (!fs.kvGet(HANDLE_KEY, null)) {
      try { await fs.kvSet(HANDLE_KEY, saved); } catch (e) { /* non-cloneable test mock handle stays in memory */ }
    }
  }
  if (!dirHandle) {
    emit({ state: 'permission', name: folderName(), message: 'Choose your local folder again.' });
    return { ok: false, count: 0, reason: 'no-folder' };
  }
  const st = await permissionState();
  if (st === 'granted') {
    const pulled = await pullFromDisk();
    startMirror();
    return pulled;
  }
  emit({ state: 'permission', name: dirHandle.name || folderName(), message: 'Click to reconnect local folder.' });
  return { ok: false, count: 0, reason: 'permission' };
}

/** Ask the user to pick a PC folder (Chrome/Edge/Brave), persist handle, and sync bidirectionally. */
export async function pickFolder() {
  const handle = await pickDirectoryHandle();
  if (!handle) return null;
  const pulled = await bindLibraryHandle(handle, { pull: true, pushIfEmpty: true });
  return { name: handle.name || 'Local Folder', pulled: pulled.count };
}

/** Re-request read/write permission after browser restart (must be called from a user click). */
export async function reconnectPermission() {
  const ok = await ensurePermission(true);
  if (!ok) return false;
  await pullFromDisk();
  startMirror();
  return true;
}

/** Disconnect local folder (keeps all files safe on disk; switches Kalamo back to browser-only storage). */
export async function disconnectFolder() {
  stopMirror();
  dirHandle = null;
  await fs.kvDel(HANDLE_KEY);
  await fs.kvDel(NAME_KEY);
  if (fs.kvGet('storage') === 'localfs') await fs.kvSet('storage', 'phone');
  emit({ state: 'idle', name: '', message: '' });
}

/** Start live write-through mirroring from VFS changes to the PC folder. */
export function startMirror() {
  if (mirroring || !isLocalFolderMode()) return;
  mirroring = true;
  offVfs = fs.onChange(async (path, why) => {
    if (busyPull || why === 'pull' || !isLocalFolderMode()) return;
    const root = await getSavedHandle();
    if (!root) return;
    const ok = await ensurePermission(false);
    if (!ok) {
      emit({ state: 'permission', name: root.name, message: 'Click to reconnect local folder.' });
      return;
    }
    try {
      if (why === 'remove') {
        await removePathFromDisk(root, path);
      } else if (why === 'write') {
        const entry = fs.get(path);
        if (entry) await writeEntryToDisk(root, path, entry);
      }
      emit({ state: 'ok', name: root.name, message: `Saved to ${root.name}` });
    } catch (e) {
      emit({ state: 'error', name: root.name, message: `Disk write error: ${e.message}` });
    }
  });
}

export function stopMirror() {
  mirroring = false;
  if (offVfs) { offVfs(); offVfs = null; }
}

/** Called on app boot when storage === 'localfs'. */
export async function bootLocalFolder() {
  if (!isLocalFolderMode()) return;
  const h = await getSavedHandle();
  if (!h) {
    emit({ state: 'permission', name: folderName(), message: 'Choose your local folder again.' });
    return;
  }
  const st = await permissionState();
  if (st === 'granted') {
    await pullFromDisk();
    startMirror();
  } else {
    emit({ state: 'permission', name: h.name || folderName(), message: 'Click to reconnect local folder.' });
  }
}
