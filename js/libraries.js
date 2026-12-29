// Mobile Multiple Libraries & Library Switcher (B35):
// - Default library stays in 'kalamo-mobile' IndexedDB (100% backwards-compatible)
// - Additional libraries each use their own isolated IndexedDB ('kalamo-mobile-lib-<id>')
// - Cancels/resets in-flight sync BEFORE switching DBs so libraries can NEVER mix
// - Supports copying prompts & model collections (.kalamo/ai/*) when creating a new library
import { h, icon, button, toast, ask, sheet, confirmSheet } from './util.js';
import * as fs from './vfs.js';
import { PROVIDERS, providerFor, findCloudFolderConflict } from './storage.js';
import { chooseCloudFolder } from './setup.js';
import { applyLook } from './settings.js';
import * as sync from './sync.js';
import * as ai from './ai.js';
import { isDesktopViewport } from './desktop_shell.js';
import * as localfs from './localfs.js';

const SYNC_KV_KEYS = [
  'storage', 'drive_folder', 'onedrive_folder', 'dropbox_folder',
  'localfs_handle', 'localfs_name',
  'ops', 'synced_with', 'remote_projects', 'deep', 'last_sync', 'projects_sort', 'sync_lineage',
];
const DUPLICABLE_KV_KEYS = [
  'openrouter_key', 'openrouter_key_how',
  'provider_key_openai', 'provider_key_anthropic', 'provider_key_google', 'provider_key_xai',
  'scheme', 'theme', 'text_size',
  'spellcheck', 'spell_lang',
  'tools_math', 'tools_sci', 'tools_graph', 'tools_draw',
  'chat_context', 'chat_model', 'import_model', 'picture_model', 'picture_count',
];
const LIB_KV_KEYS = [...SYNC_KV_KEYS, ...DUPLICABLE_KV_KEYS];
const AI_COPY_FILES = ['.kalamo/ai/prompts.json', '.kalamo/ai/collections.json', '.kalamo/ai/standard.json'];

// Keeps non-cloneable test mock directory handles available per library in memory
const memLocalHandles = new Map();

function devWord() {
  return isDesktopViewport() ? 'computer' : 'phone';
}

async function saveLibrariesList(list) {
  for (const lib of list) {
    if (lib.kv && lib.kv.localfs_handle) memLocalHandles.set(lib.id, lib.kv.localfs_handle);
    else if (lib.kv && lib.kv.storage !== 'localfs') memLocalHandles.delete(lib.id);
  }
  try {
    await fs.kvSet('mobile_libraries', list);
  } catch (e) {
    // Fallback for non-cloneable mock handles in automated tests: strip raw handle before IDB put
    const safe = list.map((lib) => {
      if (!lib.kv || !('localfs_handle' in lib.kv)) return lib;
      const kv = { ...lib.kv };
      delete kv.localfs_handle;
      return { ...lib, kv };
    });
    await fs.kvSet('mobile_libraries', safe);
  }
}

function snapshotCurrentKv() {
  const snap = {};
  for (const k of LIB_KV_KEYS) {
    const v = fs.kvGet(k, undefined);
    if (v !== undefined && v !== null) snap[k] = v;
  }
  return snap;
}

function defaultLibName() {
  const mode = fs.kvGet('storage', null);
  if (mode === 'localfs') {
    const ln = fs.kvGet('localfs_name', '');
    if (ln) return ln;
  }
  const p = providerFor(mode);
  const f = p ? fs.kvGet(p.folderKey, null) : null;
  if (f && f.name) return f.name.replace(/_CloudSync$/i, '') || f.name;
  return 'Default Library';
}

function rawList() {
  const saved = fs.kvGet('mobile_libraries', null);
  const list = Array.isArray(saved) ? saved.map((x) => ({ ...x })) : [];
  if (!list.length) {
    list.unshift({ id: 'default', name: defaultLibName(), kv: snapshotCurrentKv() });
  }
  return list;
}

export function activeLibraryId() {
  return fs.kvGet('active_library_id', 'default') || 'default';
}

export function listLibraries() {
  const curId = activeLibraryId();
  const dev = devWord();
  return rawList().map((lib) => {
    const kv = lib.id === curId ? snapshotCurrentKv() : (lib.kv || {});
    const st = kv.storage || 'phone';
    const p = providerFor(st);
    const folder = p ? (kv[p.folderKey] || null) : null;
    const isLocalFs = st === 'localfs';
    return {
      id: lib.id,
      name: lib.name || 'Library',
      storage: st,
      providerLabel: isLocalFs ? 'Local folder' : (p ? p.short : `On ${dev}`),
      folderName: isLocalFs ? (kv.localfs_name || '') : (folder?.name || ''),
      active: lib.id === curId,
    };
  });
}

export function activeLibrary() {
  return listLibraries().find((x) => x.active) || listLibraries()[0];
}

export async function switchLibrary(id, { skipAutoSync = false } = {}) {
  const curId = activeLibraryId();
  const list = rawList();
  const target = list.find((x) => x.id === id);
  if (!target) throw new Error('Library not found.');
  if (id === curId) return target;

  // 0. If the library we are leaving is cloud-linked and has dirty edits, queue it for background flush!
  const leavingProv = providerFor(fs.kvGet('storage', null));
  if (leavingProv && leavingProv.signedIn() && fs.kvGet(leavingProv.folderKey, null)) {
    const hasDirty = fs.all().some((e) => e.kind === 'file' && e.dirty);
    if (hasDirty) {
      const q = new Set(fs.kvGet('bg_sync_libs', []));
      q.add(curId);
      await fs.kvSet('bg_sync_libs', [...q]);
    }
  }

  // 1. Stop any in-flight sync or local folder mirror from the old library BEFORE touching kv or IndexedDB
  await sync.resetForLibrarySwitch();
  localfs.stopMirror();

  // 2. Save old library's per-library kv snapshot
  const curEntry = list.find((x) => x.id === curId);
  if (curEntry) curEntry.kv = snapshotCurrentKv();
  await saveLibrariesList(list);

  // 3. Apply target library's per-library kv snapshot cleanly (clears old remote_projects, deep, folder, etc.)
  const nextKv = target.kv || {};
  for (const k of LIB_KV_KEYS) {
    if (k in nextKv && nextKv[k] !== undefined && nextKv[k] !== null) {
      try { await fs.kvSet(k, nextKv[k]); } catch (e) { /* non-cloneable test mock handle stays in kvMem */ }
    } else if (k === 'localfs_handle' && memLocalHandles.has(id)) {
      try { await fs.kvSet(k, memLocalHandles.get(id)); } catch (e) { /* stays in kvMem */ }
    } else {
      await fs.kvDel(k);
    }
  }
  await fs.kvSet('active_library_id', id);

  // 4. Switch isolated IndexedDB entries store, apply appearance & reload AI prompts/collections
  await fs.switchEntriesDb(id);
  applyLook();
  await ai.loadLibrary().catch(() => {});

  // 5. Rebind local folder or trigger cloud sync if the target library is linked
  if (fs.kvGet('storage', null) === 'localfs') {
    if (!skipAutoSync) {
      await localfs.onLibrarySwitched(memLocalHandles.get(id) || null);
      await ai.loadLibrary().catch(() => {});
    }
  } else {
    await localfs.onLibrarySwitched(null);
    if (!skipAutoSync) {
      const p = providerFor(fs.kvGet('storage', null));
      if (p && p.signedIn() && fs.kvGet(p.folderKey, null)) {
        sync.syncNow().catch(() => {});
      }
    }
  }
  return target;
}

async function readAiFilesFromLibraryDb(libId) {
  if (typeof indexedDB === 'undefined') return [];
  const dbName = (!libId || libId === 'default') ? 'kalamo-mobile' : `kalamo-mobile-lib-${libId}`;
  let tmpDb = null;
  try {
    tmpDb = await new Promise((resolve, reject) => {
      const r = indexedDB.open(dbName, 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('entries')) d.createObjectStore('entries', { keyPath: 'path' });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    if (!tmpDb.objectStoreNames.contains('entries')) return [];
    const out = [];
    const t = tmpDb.transaction(['entries'], 'readonly');
    const st = t.objectStore('entries');
    for (const path of AI_COPY_FILES) {
      const entry = await new Promise((resolve) => {
        const gr = st.get(path);
        gr.onsuccess = () => resolve(gr.result || null);
        gr.onerror = () => resolve(null);
      });
      if (entry && entry.kind === 'file' && entry.text != null) {
        out.push([path, entry.text]);
      }
    }
    return out;
  } catch (e) {
    return [];
  } finally {
    if (tmpDb) { try { tmpDb.close(); } catch (e) { /* ignore */ } }
  }
}

export async function addLibrary({ name, storage = 'phone', folder = null, localHandle = null, copyAll = true, copyFromId = null, mode = 'new' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Library name cannot be empty.');
  const shouldCopy = mode === 'link' ? false : !!copyAll;

  const list = rawList();
  const curId = activeLibraryId();
  const curSnap = snapshotCurrentKv();
  const curEntry = list.find((x) => x.id === curId);
  if (curEntry) curEntry.kv = curSnap;

  // Snapshot ALL duplicable settings + AI prompts & model collections from the chosen source library
  const srcId = copyFromId || curId;
  const srcSnap = srcId === curId ? curSnap : (list.find((x) => x.id === srcId)?.kv || {});
  let aiBackup = [];
  if (shouldCopy) {
    if (srcId === curId) {
      for (const path of AI_COPY_FILES) {
        const txt = fs.read(path);
        if (txt != null) aiBackup.push([path, txt]);
      }
    } else {
      aiBackup = await readAiFilesFromLibraryDb(srcId);
    }
  }

  const id = 'lib_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  const kv = { storage: storage || 'phone', ops: [], remote_projects: [], deep: [], synced_with: '' };
  if (shouldCopy) {
    for (const k of DUPLICABLE_KV_KEYS) {
      if (k in srcSnap && srcSnap[k] !== undefined && srcSnap[k] !== null) kv[k] = srcSnap[k];
    }
  }
  const p = providerFor(storage);
  if (storage === 'localfs') {
    if (!localHandle) throw new Error('Choose a local folder first.');
    kv.storage = 'localfs';
    kv.remote_projects = [];
    kv.ops = [];
    kv.synced_with = '';
    delete kv.drive_folder;
    delete kv.onedrive_folder;
    delete kv.dropbox_folder;
    kv.localfs_handle = localHandle;
    kv.localfs_name = localHandle.name || 'Local Folder';
    memLocalHandles.set(id, localHandle);
  } else if (p && folder) {
    const conflict = findCloudFolderConflict(p.key, folder.id);
    if (conflict) {
      throw new Error(`That ${p.short} folder is already used by library "${conflict.name}". Each library must use its own separate Cloud Sync folder.`);
    }
    kv[p.folderKey] = folder;
    kv.synced_with = `${p.key}:${folder.id}`;
  }
  list.push({ id, name: cleanName, kv });
  await saveLibrariesList(list);
  await switchLibrary(id, { skipAutoSync: true });

  // Write copied prompts & model collections into the new isolated library DB
  if (aiBackup.length) {
    for (const [path, txt] of aiBackup) {
      await fs.write(path, txt);
    }
    await ai.loadLibrary().catch(() => {});
  }

  // Populate projects immediately before returning so the Projects table renders full right away
  if (storage === 'localfs' && localHandle) {
    await localfs.bindLibraryHandle(localHandle, { pull: true, pushIfEmpty: mode !== 'link' });
    await ai.loadLibrary().catch(() => {});
  } else if (p && p.signedIn() && folder) {
    await sync.syncNow().catch(() => {});
    await ai.loadLibrary().catch(() => {});
    // On Desktop, automatically pull discovered remote projects so Created, Words & Description populate immediately
    if (isDesktopViewport()) {
      const remotes = sync.remoteProjects();
      if (remotes.length) {
        const immediate = remotes.slice(0, 5);
        const rest = remotes.slice(5);
        for (const r of immediate) {
          if (activeLibraryId() !== id) break;
          if (r && r.id) {
            await sync.fetchProject(r.id).catch(() => {});
            window.dispatchEvent(new CustomEvent('kalamo:projects-refresh'));
          }
        }
        if (rest.length) {
          (async () => {
            for (const r of rest) {
              if (activeLibraryId() !== id) break;
              if (r && r.id) {
                await sync.fetchProject(r.id).catch(() => {});
                window.dispatchEvent(new CustomEvent('kalamo:projects-refresh'));
              }
            }
          })();
        }
      }
    }
  }
  return { id, name: cleanName };
}

export async function renameLibrary(id, newName) {
  const clean = String(newName || '').trim();
  if (!clean) throw new Error('Library name cannot be empty.');
  const list = rawList();
  const target = list.find((x) => x.id === id);
  if (!target) throw new Error('Library not found.');
  target.name = clean;
  await saveLibrariesList(list);
}

export async function removeLibrary(id) {
  if (id === activeLibraryId()) throw new Error('Switch to another library before removing this one.');
  const cur = rawList();
  if (cur.length <= 1) throw new Error('You must keep at least one library.');
  const list = cur.filter((x) => x.id !== id);
  memLocalHandles.delete(id);
  await saveLibrariesList(list);
  const bg = fs.kvGet('bg_sync_libs', []);
  if (Array.isArray(bg) && bg.includes(id)) await fs.kvSet('bg_sync_libs', bg.filter((x) => x !== id));
  // Never delete default's local IndexedDB data or settings on removal (mirrors live Desktop unregistering from settings.env)
  if (id !== 'default') {
    await fs.deleteLibraryDb(id);
  }
}

export function openAddLibrarySheet({ onAdded } = {}) {
  const desk = isDesktopViewport();
  const dev = devWord();
  const canLocalFs = desk && localfs.isSupported();
  const configuredProviders = Object.values(PROVIDERS).filter((p) => p.configured());

  let mode = 'new';
  let chosenFolder = null;
  let chosenLocalHandle = null;

  const modeHint = h('p', { class: 'lib-mode-hint muted small' }, '');
  const tabNew = h('button', {
    type: 'button',
    role: 'tab',
    class: 'lib-mode-tab active',
    'aria-selected': 'true',
    onclick: () => setMode('new'),
  }, 'New Library');
  const tabLink = h('button', {
    type: 'button',
    role: 'tab',
    class: 'lib-mode-tab',
    'aria-selected': 'false',
    onclick: () => setMode('link'),
  }, 'Link Existing');
  const modeTabs = h('div', { class: 'lib-mode-tabs', role: 'tablist', 'aria-label': 'Library mode' }, tabNew, tabLink);

  const nameInput = h('input', {
    type: 'text',
    class: 'field-input',
    placeholder: 'e.g. Work Library',
    autocomplete: 'off',
  });
  const storageSel = h('select', { class: 'field-input', 'aria-label': 'Storage location' });

  const folderFieldLabel = h('label', { class: 'field-label' }, 'Cloud Sync folder');
  const folderLabel = h('span', { class: 'lib-folder-name muted small' }, 'No folder chosen yet.');
  const pickBtnText = h('span', {}, 'Choose cloud folder…');
  const pickBtn = button([icon('folder'), pickBtnText], async () => {
    const st = storageSel.value;
    errEl.textContent = '';
    if (st === 'localfs') {
      try {
        const handle = await localfs.pickDirectoryHandle();
        if (!handle) return;
        chosenLocalHandle = handle;
        folderLabel.textContent = `Folder: ${handle.name || 'Local Folder'}`;
        if (!nameInput.value.trim() && handle.name) {
          nameInput.value = handle.name.replace(/_CloudSync$/i, '') || handle.name;
        }
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        errEl.textContent = e.message || 'Could not choose local folder.';
      }
      return;
    }
    const p = providerFor(st);
    if (!p) return;
    if (!p.signedIn()) { toast(`Sign in to ${p.label} first in Settings → Start & storage.`, 'error'); return; }
    const f = await chooseCloudFolder(p, { defaultName: nameInput.value.trim() || (desk ? 'Kalamo Library' : '') });
    if (!f) return;
    const conflict = findCloudFolderConflict(p.key, f.id);
    if (conflict) {
      errEl.textContent = `That ${p.short} folder is already used by library "${conflict.name}". Choose or create a separate Cloud Sync folder.`;
      return;
    }
    errEl.textContent = '';
    chosenFolder = f;
    folderLabel.textContent = `Folder: ${f.name}`;
    if (!nameInput.value.trim()) nameInput.value = f.name.replace(/_CloudSync$/i, '') || f.name;
  });
  const folderRow = h('div', { class: 'field lib-folder-field hidden' },
    folderFieldLabel,
    h('div', { class: 'lib-folder-row' }, pickBtn, folderLabel));

  const copyCb = h('input', { type: 'checkbox', checked: true });
  const copyWrap = h('label', { class: 'check lib-copy-check' },
    copyCb,
    h('span', {}, 'Duplicate ALL settings, AI keys, tools, appearance, prompts & models'));

  const existingLibs = listLibraries();
  const curLibId = activeLibraryId();
  const copyFromSel = h('select', { class: 'field-input', 'aria-label': 'Copy settings from' },
    ...existingLibs.map((lib) => h('option', { value: lib.id, selected: lib.id === curLibId }, lib.name)));
  copyFromSel.value = curLibId;
  const copyFromRow = h('div', { class: 'field lib-copy-from-field' },
    h('label', { class: 'field-label' }, 'Copy settings from'),
    copyFromSel);
  copyCb.addEventListener('change', () => {
    copyFromSel.disabled = !copyCb.checked;
  });

  const errEl = h('p', { class: 'note lib-add-err', style: { color: 'var(--danger)', minHeight: '1.2em' } }, '');

  const cancelBtn = button('Cancel', () => s.close('done'), 'ghost');
  const submitBtn = button('Create Library', async () => {
    const name = nameInput.value.trim();
    const st = storageSel.value;
    errEl.textContent = '';
    if (!name) { errEl.textContent = 'Enter a library name.'; nameInput.focus(); return; }
    if (st === 'localfs' && !chosenLocalHandle) {
      errEl.textContent = 'Choose a local folder first.';
      return;
    }
    if (st !== 'phone' && st !== 'localfs' && !chosenFolder) {
      errEl.textContent = mode === 'new'
        ? `Choose a cloud folder first (or switch storage to ${desk ? 'Browser storage only' : 'On this phone only'}).`
        : 'Choose a cloud folder first.';
      return;
    }
    const prevLabel = submitBtn.textContent;
    submitBtn.disabled = true;
    cancelBtn.disabled = true;
    submitBtn.textContent = st === 'phone'
      ? 'Creating…'
      : (mode === 'link' ? 'Linking & loading projects…' : 'Creating & loading…');
    try {
      await addLibrary({
        name,
        storage: st,
        folder: chosenFolder,
        localHandle: chosenLocalHandle,
        copyAll: mode === 'new' && copyCb.checked,
        copyFromId: copyFromSel.value,
        mode,
      });
      s.close('done');
      if (st === 'localfs') {
        const fn = chosenLocalHandle?.name || 'Local Folder';
        toast(mode === 'link' ? `Linked "${name}" (${fn}).` : `Created "${name}" (${fn}).`);
      } else if (chosenFolder) {
        toast(mode === 'link' ? `Linked "${name}" (${chosenFolder.name}).` : `Added "${name}" (${chosenFolder.name}).`);
      } else {
        toast(`Created "${name}" on this ${dev}.`);
      }
      if (onAdded) onAdded();
    } catch (e) {
      submitBtn.disabled = false;
      cancelBtn.disabled = false;
      submitBtn.textContent = prevLabel;
      errEl.textContent = e.message;
    }
  }, 'primary');

  function updateFolderRow() {
    const st = storageSel.value;
    chosenFolder = null;
    chosenLocalHandle = null;
    errEl.textContent = '';
    if (st === 'phone') {
      folderRow.classList.add('hidden');
      return;
    }
    folderRow.classList.remove('hidden');
    if (st === 'localfs') {
      folderFieldLabel.textContent = 'Local folder on this computer';
      pickBtnText.textContent = 'Choose local folder…';
      folderLabel.textContent = 'No local folder chosen yet.';
    } else {
      folderFieldLabel.textContent = 'Cloud Sync folder';
      pickBtnText.textContent = 'Choose cloud folder…';
      folderLabel.textContent = 'No cloud folder chosen yet.';
    }
  }

  function rebuildStorageOptions() {
    const opts = [];
    if (canLocalFs) {
      opts.push(h('option', { value: 'localfs' }, 'Local folder on this computer'));
    }
    if (mode === 'new') {
      opts.push(h('option', { value: 'phone' }, desk ? 'Browser storage only (this computer)' : 'On this phone only'));
    }
    for (const p of configuredProviders) {
      opts.push(h('option', { value: p.key }, `${p.label}${p.signedIn() ? '' : ' (sign in first)'}`));
    }
    if (!opts.length) {
      opts.push(h('option', { value: 'phone' }, desk ? 'Browser storage only (this computer)' : 'On this phone only'));
    }
    storageSel.replaceChildren(...opts);
    updateFolderRow();
  }

  function setMode(next) {
    mode = next === 'link' ? 'link' : 'new';
    tabNew.classList.toggle('active', mode === 'new');
    tabNew.setAttribute('aria-selected', String(mode === 'new'));
    tabLink.classList.toggle('active', mode === 'link');
    tabLink.setAttribute('aria-selected', String(mode === 'link'));
    modeHint.textContent = mode === 'link'
      ? `Connect an existing Kalamo library folder from this ${dev} or cloud sync. Its own settings and prompts are kept.`
      : `Create a new writing library on this ${dev} or in a cloud sync folder.`;
    copyWrap.classList.toggle('hidden', mode === 'link');
    copyFromRow.classList.toggle('hidden', mode === 'link');
    submitBtn.textContent = mode === 'link' ? 'Link Library' : 'Create Library';
    const titleEl = s?.el?.querySelector('.sheet-head h2');
    if (titleEl) titleEl.textContent = mode === 'link' ? 'Link Existing Library' : 'New Library';
    rebuildStorageOptions();
  }

  storageSel.addEventListener('change', updateFolderRow);

  const s = sheet({
    title: 'New Library',
    cls: 'desk-lib-add-dlg',
    body: h('div', { class: 'lib-add-form' },
      modeTabs,
      modeHint,
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, 'Library name'), nameInput),
      h('div', { class: 'field' }, h('label', { class: 'field-label' }, 'Storage location'), storageSel),
      folderRow,
      copyWrap,
      copyFromRow,
      errEl),
    actions: [cancelBtn, submitBtn],
  });
  if (desk) {
    const head = s.el.querySelector('.sheet-head');
    if (head) {
      head.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (e.target && e.target.closest('button, a, input, select')) return;
        e.preventDefault();
        const rect = s.el.getBoundingClientRect();
        s.el.classList.add('is-dragged');
        s.el.style.left = `${rect.left}px`;
        s.el.style.top = `${rect.top}px`;
        s.el.style.right = 'auto';
        s.el.style.bottom = 'auto';
        const startX = e.clientX;
        const startY = e.clientY;
        const startLeft = rect.left;
        const startTop = rect.top;
        head.setPointerCapture(e.pointerId);
        const onMove = (ev) => {
          const w = s.el.offsetWidth || rect.width;
          const ht = s.el.offsetHeight || rect.height;
          const nx = Math.max(8, Math.min(window.innerWidth - w - 8, Math.round(startLeft + (ev.clientX - startX))));
          const ny = Math.max(8, Math.min(window.innerHeight - ht - 8, Math.round(startTop + (ev.clientY - startY))));
          s.el.style.left = `${nx}px`;
          s.el.style.top = `${ny}px`;
        };
        const onUp = () => {
          head.removeEventListener('pointermove', onMove);
          head.removeEventListener('pointerup', onUp);
          head.removeEventListener('pointercancel', onUp);
        };
        head.addEventListener('pointermove', onMove);
        head.addEventListener('pointerup', onUp);
        head.addEventListener('pointercancel', onUp);
      });
    }
  }
  setMode('new');
  nameInput.focus();
}

export function openLibrariesSheet({ onSwitched } = {}) {
  const listEl = h('div', { class: 'list' });

  function draw() {
    const libs = listLibraries();
    listEl.replaceChildren(...libs.map((lib) => {
      const sub = lib.folderName ? `${lib.providerLabel} · ${lib.folderName}` : lib.providerLabel;
      const rowMain = h('button', {
        type: 'button',
        class: 'item lib-sheet-main' + (lib.active ? ' active' : ''),
        onclick: async () => {
          if (lib.active) { s.close('done'); return; }
          try {
            await switchLibrary(lib.id);
            s.close('done');
            toast(`Switched to "${lib.name}".`);
            if (onSwitched) onSwitched(lib);
          } catch (e) { toast(e.message, 'error'); }
        },
      },
      icon('folder'),
      h('div', { class: 't' }, h('b', {}, (lib.active ? '✓ ' : '') + lib.name), h('span', {}, sub)));

      const renBtn = h('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': `Rename ${lib.name}`,
        onclick: async () => {
          const next = await ask('Rename library', { value: lib.name, okLabel: 'Save' });
          if (!next || next.trim() === lib.name) return;
          try { await renameLibrary(lib.id, next); draw(); toast(`Renamed to "${next.trim()}".`); if (lib.active && onSwitched) onSwitched(lib); }
          catch (e) { toast(e.message, 'error'); }
        },
      }, icon('edit'));

      const rmBtn = (!lib.active && libs.length > 1) ? h('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': `Remove ${lib.name}`,
        onclick: async () => {
          const dev = devWord();
          const ok = await confirmSheet(`Remove library from ${dev}?`,
            `Remove "${lib.name}" from this ${dev}? Any files in ${lib.providerLabel} are NOT deleted.`, { ok: 'Remove', danger: true });
          if (!ok) return;
          try { await removeLibrary(lib.id); draw(); toast(`Removed "${lib.name}" from ${dev}.`); }
          catch (e) { toast(e.message, 'error'); }
        },
      }, icon('trash')) : null;

      return h('div', { class: 'lib-sheet-row' }, rowMain, renBtn, rmBtn);
    }));
  }

  const s = sheet({
    title: 'Libraries',
    body: h('div', {},
      h('p', { class: 'note', style: { padding: '0 16px 8px' } }, 'Switch between your writing libraries or link another folder from Google Drive, OneDrive, or Dropbox.'),
      listEl),
    actions: [
      button([icon('plus'), 'New library'], () => {
        s.close('done');
        openAddLibrarySheet({ onAdded: onSwitched });
      }, 'primary'),
      button('Close', () => s.close('done'), 'ghost'),
    ],
  });
  draw();
}

/**
 * Persistent Left Libraries Sidebar for the Desktop Projects screen (>= 960px, when multiLibraryOn() is true).
 * Mirrors Kalamo Desktop's Libraries Binder: shows all libraries with active highlight, project count & storage label,
 * + New Library button, inline Rename/Remove actions, and a Manage… action.
 */
export function createLibrariesSidebar({ onSwitched } = {}) {
  const listEl = h('ul', { class: 'desk-lib-list', role: 'listbox', 'aria-label': 'Libraries' });
  const footInfo = h('span', { class: 'desk-lib-cloud muted small' }, '');

  function activeProjectCount() {
    const localIds = new Set();
    for (const e of fs.list('')) {
      if (e.kind === 'folder' && !e.name.startsWith('.')) localIds.add(e.name);
    }
    const p = providerFor(fs.kvGet('storage', null));
    if (p) {
      for (const r of sync.remoteProjects()) {
        if (r && r.id) localIds.add(r.id);
      }
    }
    return localIds.size;
  }

  function storageLabel(lib) {
    if (lib.storage === 'localfs') return lib.folderName ? `Local · ${lib.folderName}` : 'Local folder';
    if (lib.storage === 'phone') return 'Local';
    return lib.folderName ? `${lib.providerLabel} · ${lib.folderName}` : lib.providerLabel;
  }

  function refresh() {
    const libs = listLibraries();
    const curCount = activeProjectCount();
    const cur = libs.find((x) => x.active) || libs[0];

    if (cur) {
      if (cur.storage === 'localfs') {
        footInfo.textContent = cur.folderName ? `Folder: ${cur.folderName}` : 'Local folder';
      } else if (cur.storage === 'phone') {
        footInfo.textContent = 'Cloud Sync: Off';
      } else {
        footInfo.textContent = cur.folderName ? `Cloud: ${cur.folderName}` : `Cloud: ${cur.providerLabel}`;
      }
      footInfo.title = footInfo.textContent;
    } else {
      footInfo.textContent = '';
    }

    if (!libs.length) {
      listEl.replaceChildren(h('li', { class: 'desk-lib-empty muted small' }, 'No libraries yet.'));
      return;
    }

    listEl.replaceChildren(...libs.map((lib) => {
      const sub = lib.active
        ? `${curCount} project${curCount === 1 ? '' : 's'} · ${storageLabel(lib)}`
        : storageLabel(lib);

      const itemBtn = h('button', {
        type: 'button',
        role: 'option',
        'aria-selected': String(!!lib.active),
        class: 'desk-lib-item' + (lib.active ? ' active' : ''),
        title: `${lib.name} (${sub})`,
        onclick: async () => {
          if (lib.active) return;
          try {
            await switchLibrary(lib.id);
            refresh();
            toast(`Switched to "${lib.name}".`);
            if (onSwitched) onSwitched(lib);
          } catch (e) {
            toast(e.message, 'error');
          }
        },
      },
      icon('folder', 'ic tiny'),
      h('span', { class: 'desk-lib-meta' },
        h('span', { class: 'desk-lib-name' }, lib.name),
        h('span', { class: 'desk-lib-sub' }, sub)));

      const renBtn = h('button', {
        type: 'button',
        class: 'icon-btn desk-lib-act',
        'aria-label': `Rename ${lib.name}`,
        title: `Rename "${lib.name}"`,
        onclick: async (e) => {
          e.stopPropagation();
          const next = await ask('Rename library', { value: lib.name, ok: 'Save' });
          if (!next || next.trim() === lib.name) return;
          try {
            await renameLibrary(lib.id, next);
            refresh();
            toast(`Renamed to "${next.trim()}".`);
            if (lib.active && onSwitched) onSwitched(activeLibrary());
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      }, icon('edit', 'ic tiny'));

      const cannotRemove = !!lib.active || libs.length <= 1;
      const rmBtn = h('button', {
        type: 'button',
        class: 'icon-btn desk-lib-act danger',
        disabled: cannotRemove,
        'aria-label': `Remove ${lib.name}`,
        title: lib.active
          ? 'Switch to another library before removing this one'
          : (libs.length <= 1 ? 'You must keep at least one library' : `Remove "${lib.name}" from this ${devWord()}`),
        onclick: async (e) => {
          e.stopPropagation();
          if (cannotRemove) return;
          const dev = devWord();
          const ok = await confirmSheet(
            `Remove library from this ${dev}?`,
            `Remove "${lib.name}" from this ${dev}? Any files in ${lib.providerLabel} are NOT deleted.`,
            { ok: 'Remove', danger: true },
          );
          if (!ok) return;
          try {
            await removeLibrary(lib.id);
            refresh();
            toast(`Removed "${lib.name}" from this ${dev}.`);
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      }, icon('trash', 'ic tiny'));

      return h('li', { class: 'desk-lib-row' + (lib.active ? ' active' : '') },
        itemBtn,
        h('span', { class: 'desk-lib-actions' }, renBtn, rmBtn));
    }));
  }

  const newBtn = h('button', {
    type: 'button',
    class: 'btn desk-lib-new-btn',
    title: 'Create or link a new library',
    onclick: () => openAddLibrarySheet({
      onAdded: () => {
        refresh();
        if (onSwitched) onSwitched(activeLibrary());
      },
    }),
  }, icon('plus', 'ic tiny'), 'New');

  const savedW = Number(fs.kvGet('desk_lib_w', 240)) || 240;
  const initW = Math.max(190, Math.min(380, savedW));

  const el = h('aside', {
    class: 'desk-lib-sidebar',
    'aria-label': 'Libraries',
    style: { width: `${initW}px` },
  },
  h('div', { class: 'desk-lib-head' },
    h('h2', {}, 'Libraries'),
    newBtn),
  listEl,
  h('div', { class: 'desk-lib-foot' }, footInfo));

  // Resizable splitter on the right edge (190px–380px, default 240px, persisted to desk_lib_w)
  const splitter = h('div', {
    class: 'desk-splitter desk-lib-splitter',
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-label': 'Resize libraries sidebar (double-click to reset)',
    title: 'Drag to resize libraries sidebar (double-click to reset)',
    tabindex: '0',
  });
  splitter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    splitter.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = el.getBoundingClientRect().width;
    document.body.classList.add('desk-resizing');
    const onMove = (ev) => {
      const next = Math.max(190, Math.min(380, Math.round(startW + (ev.clientX - startX))));
      el.style.width = `${next}px`;
    };
    const onUp = () => {
      document.body.classList.remove('desk-resizing');
      splitter.removeEventListener('pointermove', onMove);
      splitter.removeEventListener('pointerup', onUp);
      splitter.removeEventListener('pointercancel', onUp);
      const w = Math.max(190, Math.min(380, Math.round(el.getBoundingClientRect().width)));
      fs.kvSet('desk_lib_w', w);
    };
    splitter.addEventListener('pointermove', onMove);
    splitter.addEventListener('pointerup', onUp);
    splitter.addEventListener('pointercancel', onUp);
  });
  splitter.addEventListener('dblclick', () => {
    el.style.width = '240px';
    fs.kvSet('desk_lib_w', 240);
  });
  splitter.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const curW = Math.round(el.getBoundingClientRect().width) || 240;
    const next = Math.max(190, Math.min(380, curW + (e.key === 'ArrowRight' ? 16 : -16)));
    el.style.width = `${next}px`;
    fs.kvSet('desk_lib_w', next);
  });

  refresh();
  return { el, splitter, refresh };
}
