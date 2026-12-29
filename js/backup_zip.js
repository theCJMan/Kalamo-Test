// Client-side Library Backup to ZIP & Restore from ZIP (pure browser JS, no dependencies).
// Packs the active library from vfs.js into a standard .zip and restores stored (0) or deflated (8) ZIPs safely.
import * as vfs from './vfs.js';
import { makeZip } from './zip.js';
import { isDesktopViewport } from './desktop_shell.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

const BACKUP_HANDLE_KEY = 'backup_folder_handle';
const BACKUP_NAME_KEY = 'backup_folder_name';
// In-memory fallback map keyed by active library id so non-cloneable test mock handles
// never throw DataCloneError on IndexedDB put and stay isolated per library.
const memBackupHandles = new Map();

function curLibKey() {
  return vfs.kvGet('active_library_id', 'default') || 'default';
}

function getSavedBackupHandle() {
  const libId = curLibKey();
  const saved = vfs.kvGet(BACKUP_HANDLE_KEY, null);
  if (saved && typeof saved.getFileHandle === 'function') {
    memBackupHandles.set(libId, saved);
    return saved;
  }
  const mem = memBackupHandles.get(libId);
  if (mem && typeof mem.getFileHandle === 'function' && vfs.kvGet(BACKUP_NAME_KEY, '')) {
    return mem;
  }
  return null;
}

export function isBackupFolderSupported() {
  return typeof window !== 'undefined'
    && (typeof window.showDirectoryPicker === 'function'
      || typeof window.__kalamoMockBackupDirPicker === 'function');
}

export function getBackupFolderName() {
  const savedName = vfs.kvGet(BACKUP_NAME_KEY, '') || '';
  if (savedName) return savedName;
  const h = getSavedBackupHandle();
  return (h && h.name) || '';
}

export function hasBackupFolder() {
  return !!getSavedBackupHandle() || !!vfs.kvGet(BACKUP_NAME_KEY, '');
}

export async function pickBackupFolder() {
  if (!isBackupFolderSupported()) {
    throw new Error('Choosing a backup folder requires Chrome, Edge, or Brave.');
  }
  let handle;
  try {
    handle = typeof window.__kalamoMockBackupDirPicker === 'function'
      ? await window.__kalamoMockBackupDirPicker({ mode: 'readwrite', id: 'kalamo-backups' })
      : await window.showDirectoryPicker({ mode: 'readwrite', id: 'kalamo-backups' });
  } catch (e) {
    if (e && e.name === 'AbortError') return null;
    throw e;
  }
  if (!handle) return null;
  const name = handle.name || 'Backups';
  memBackupHandles.set(curLibKey(), handle);
  try {
    await vfs.kvSet(BACKUP_HANDLE_KEY, handle);
  } catch (e) {
    /* non-cloneable test mock handle stays in memBackupHandles */
  }
  await vfs.kvSet(BACKUP_NAME_KEY, name);
  return { name, handle };
}

export async function clearBackupFolder() {
  memBackupHandles.delete(curLibKey());
  await vfs.kvDel(BACKUP_HANDLE_KEY);
  await vfs.kvDel(BACKUP_NAME_KEY);
}

async function hasReadWritePermission(handle) {
  if (!handle) return false;
  if (typeof handle.queryPermission === 'function') {
    try {
      const state = await handle.queryPermission({ mode: 'readwrite' });
      if (state === 'granted') return true;
    } catch (e) {
      return false;
    }
  } else {
    return true;
  }
  if (typeof handle.requestPermission === 'function') {
    try {
      const state = await handle.requestPermission({ mode: 'readwrite' });
      return state === 'granted';
    } catch (e) {
      return false;
    }
  }
  return false;
}

async function resolveBackupFolderHandle() {
  const saved = getSavedBackupHandle();
  if (saved) {
    const ok = await hasReadWritePermission(saved);
    if (ok) return saved;
  }
  const picked = await pickBackupFolder();
  if (!picked || !picked.handle) return null;
  return picked.handle;
}

async function writeZipToFolder(dirHandle, filename, bytes) {
  const fh = await dirHandle.getFileHandle(filename, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(bytes);
  } finally {
    await w.close();
  }
}

function triggerBrowserDownload(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

const MAX_ENTRIES = 5000;
const MAX_FILE_BYTES = 250 * 1024 * 1024; // 250 MB per file (corrupt-ZIP guard; allows large books & backups)
const MAX_FILE_LABEL = '250 MB';

const TEXT_EXTS = new Set(['md', 'json', 'txt']);
const PIC_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function backupFilename(when = new Date()) {
  const y = when.getFullYear();
  const m = pad2(when.getMonth() + 1);
  const d = pad2(when.getDate());
  return `Kalamo-Backup-${y}-${m}-${d}.zip`;
}

function isTrashPath(path) {
  return path === '.trash' || path.startsWith('.trash/') || path.includes('/.trash/');
}

function extOf(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Validate and normalize a ZIP entry path.
 * Throws on path-traversal or absolute paths; returns null for directories or ignored metadata.
 */
function sanitizeZipPath(rawName) {
  const name = String(rawName || '').replace(/\\/g, '/');
  if (!name || name.endsWith('/')) return null;
  if (name.includes('\0')) throw new Error('Backup ZIP contains an invalid null byte in a path.');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    throw new Error(`Backup ZIP contains an unsafe absolute path: ${name}`);
  }
  const parts = name.split('/');
  for (const part of parts) {
    if (part === '..') {
      throw new Error(`Backup ZIP contains an unsafe traversal path: ${name}`);
    }
    if (part === '' || part === '.') {
      throw new Error(`Backup ZIP contains an invalid path: ${name}`);
    }
  }
  // Refuse .git/ directories and macOS archive metadata
  if (parts.includes('.git')) return null;
  if (parts[0] === '__MACOSX' || parts[parts.length - 1] === '.DS_Store') return null;
  if (isTrashPath(name)) return null;
  return name;
}

async function inflateRawBounded(raw, limitBytes) {
  const ds = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = ds.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        throw new Error(`Backup ZIP contains a file larger than ${MAX_FILE_LABEL}.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * Pack all library files from vfs.all() into a ZIP archive.
 * Skips folders and .trash entries.
 * @returns {Promise<{ bytes: Uint8Array, filename: string, fileCount: number }>}
 */
export async function buildBackupZip(when = new Date()) {
  const entries = vfs.all()
    .filter((e) => e && e.kind === 'file' && e.path && !isTrashPath(e.path))
    .sort((a, b) => a.path.localeCompare(b.path));

  const files = [];
  for (const e of entries) {
    if (e.text != null) {
      files.push({ name: e.path, data: enc.encode(e.text) });
    } else if (e.blob) {
      const buf = await e.blob.arrayBuffer();
      files.push({ name: e.path, data: new Uint8Array(buf) });
    }
  }

  const bytes = makeZip(files, when);
  return {
    bytes,
    filename: backupFilename(when),
    fileCount: files.length,
  };
}

/**
 * Pack a single project's files from vfs.under(pid) into a ZIP archive.
 * @returns {Promise<{ bytes: Uint8Array, filename: string, fileCount: number }>}
 */
export async function buildProjectBackupZip(pid, when = new Date()) {
  const prefix = `${pid}/`;
  const files = [];
  for (const e of vfs.under(pid)) {
    if (e.kind !== 'file' || !e.path.startsWith(prefix) || isTrashPath(e.path)) continue;
    if (e.text != null) files.push({ name: e.path, data: e.text });
    else if (e.blob) files.push({ name: e.path, data: new Uint8Array(await e.blob.arrayBuffer()) });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  const bytes = makeZip(files, when);
  const safe = String(pid || 'project').replace(/[^A-Za-z0-9._ -]+/g, '_').trim() || 'project';
  const y = when.getFullYear(), mo = String(when.getMonth() + 1).padStart(2, '0'), d = String(when.getDate()).padStart(2, '0');
  const filename = `${safe}-Backup-${y}-${mo}-${d}.zip`;
  return { bytes, filename, fileCount: files.length };
}

/**
 * Build the library backup ZIP and write it directly into the configured Backup Folder on Desktop
 * (picking one in-flight if none is set yet), or fall back to a browser download on phones / unsupported browsers.
 * @returns {Promise<{ filename: string, fileCount: number, folderName?: string, savedToFolder?: boolean } | { cancelled: true }>}
 */
export async function downloadBackupZip() {
  if (isDesktopViewport() && isBackupFolderSupported()) {
    const dirHandle = await resolveBackupFolderHandle();
    if (!dirHandle) return { cancelled: true };
    const { bytes, filename, fileCount } = await buildBackupZip();
    await writeZipToFolder(dirHandle, filename, bytes);
    return { filename, fileCount, folderName: dirHandle.name || getBackupFolderName(), savedToFolder: true };
  }
  const { bytes, filename, fileCount } = await buildBackupZip();
  triggerBrowserDownload(bytes, filename);
  return { filename, fileCount };
}

/**
 * Build and save a ZIP backup for a single project (matches Desktop's per-row Back up button).
 * Writes directly into the configured Backup Folder on Desktop (picking one in-flight if none is set yet),
 * or falls back to a browser download on phones / unsupported browsers.
 */
export async function downloadProjectBackupZip(pid, when = new Date()) {
  if (isDesktopViewport() && isBackupFolderSupported()) {
    const dirHandle = await resolveBackupFolderHandle();
    if (!dirHandle) return { cancelled: true };
    const { bytes, filename, fileCount } = await buildProjectBackupZip(pid, when);
    await writeZipToFolder(dirHandle, filename, bytes);
    return { filename, fileCount, folderName: dirHandle.name || getBackupFolderName(), savedToFolder: true };
  }
  const { bytes, filename, fileCount } = await buildProjectBackupZip(pid, when);
  triggerBrowserDownload(bytes, filename);
  return { filename, fileCount };
}

/**
 * Restore files from a standard ZIP (stored method 0 or deflated method 8) into vfs.js.
 * Non-destructive: skips files whose existing content is identical; overwrites changed files cleanly.
 * Enforces ZIP-bomb and path-traversal safety guards.
 * @param {ArrayBuffer | Uint8Array} arrayBuffer
 * @returns {Promise<{ restored: number, skipped: number }>}
 */
export async function restoreBackupZip(arrayBuffer) {
  const b = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  if (b.length < 22) throw new Error('This file is not a valid ZIP archive.');

  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65536); i--) {
    if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This file is not a valid ZIP archive.');

  const count = u16(b, eocd + 10);
  if (count > MAX_ENTRIES) {
    throw new Error(`Backup ZIP has too many entries (${count}; limit is ${MAX_ENTRIES}).`);
  }

  let p = u32(b, eocd + 16);
  const items = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || u32(b, p) !== 0x02014b50) {
      throw new Error('The backup ZIP table of contents is damaged.');
    }
    const method = u16(b, p + 10);
    const compSize = u32(b, p + 20);
    const uncompSize = u32(b, p + 24);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    const local = u32(b, p + 42);
    if (p + 46 + nameLen > b.length) {
      throw new Error('The backup ZIP is truncated.');
    }
    const rawName = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    const safePath = sanitizeZipPath(rawName);
    if (!safePath) continue;

    if (uncompSize > MAX_FILE_BYTES) {
      throw new Error(`File "${safePath}" exceeds the ${MAX_FILE_LABEL} safety limit.`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`File "${safePath}" uses an unsupported ZIP compression method (${method}).`);
    }
    items.push({ path: safePath, method, compSize, uncompSize, local });
  }

  let restored = 0;
  let skipped = 0;

  for (const item of items) {
    const ext = extOf(item.path);
    const isText = TEXT_EXTS.has(ext);
    const picMime = PIC_MIME[ext] || null;
    if (!isText && !picMime) {
      skipped++;
      continue;
    }

    if (item.local + 30 > b.length || u32(b, item.local) !== 0x04034b50) {
      throw new Error(`Backup ZIP entry "${item.path}" is damaged.`);
    }
    const dataStart = item.local + 30 + u16(b, item.local + 26) + u16(b, item.local + 28);
    const dataEnd = dataStart + item.compSize;
    if (dataEnd > b.length) {
      throw new Error(`Backup ZIP entry "${item.path}" is truncated.`);
    }
    const raw = b.subarray(dataStart, dataEnd);

    let bytes;
    if (item.method === 0) {
      if (raw.length > MAX_FILE_BYTES) {
        throw new Error(`File "${item.path}" exceeds the ${MAX_FILE_LABEL} safety limit.`);
      }
      bytes = raw;
    } else {
      bytes = await inflateRawBounded(raw, MAX_FILE_BYTES);
    }

    const existing = vfs.get(item.path);
    if (existing && existing.kind === 'folder') {
      skipped++;
      continue;
    }

    if (isText) {
      const text = dec.decode(bytes);
      if (existing && existing.kind === 'file' && existing.text === text) {
        skipped++;
        continue;
      }
      await vfs.write(item.path, text);
      restored++;
    } else if (picMime) {
      if (existing && existing.kind === 'file' && existing.blob && existing.blob.size === bytes.length) {
        const oldBytes = new Uint8Array(await existing.blob.arrayBuffer());
        if (bytesEqual(oldBytes, bytes)) {
          skipped++;
          continue;
        }
      }
      const blob = new Blob([bytes], { type: picMime });
      await vfs.write(item.path, { blob, mime: picMime });
      restored++;
    }
  }

  return { restored, skipped };
}
