// The projects screen: every project in the library, newest first. New project: empty or from an example.
// Projects that are in the cloud (Google Drive, OneDrive) but not yet on this phone are shown dashed; opening one
// downloads it.
import { h, icon, button, toast, ask, sheet, actionSheet, confirmSheet, fmtWords, go, closeAllSheets, cleanName } from './util.js';
import * as L from './library.js';
import * as sync from './sync.js';
import { provider, providerFor } from './storage.js';
import { longPress } from './binder.js';
import { kvGet, kvSet, under, exists, all as vfsAll } from './vfs.js';
import { multiLibraryOn } from './settings.js';
import {
  activeLibrary, listLibraries, switchLibrary, removeLibrary, renameLibrary,
  openLibrariesSheet, openAddLibrarySheet, createLibrariesSidebar,
} from './libraries.js';
import { createInstallButton, isDesktopViewport } from './desktop_shell.js';
import * as localfs from './localfs.js';
import { downloadBackupZip, restoreBackupZip, downloadProjectBackupZip } from './backup_zip.js';

// how the Projects page is sorted (lion, handoff row 4; the desktop's column sorting), remembered on this phone
export const SORTS = [
  ['new', 'Newest first (the usual order)'], ['old', 'Oldest first'], ['az', 'Title A to Z'], ['za', 'Title Z to A'], ['words', 'Most words'],
];
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function sortProjects(list, how) {
  const out = list.slice();
  const t = (a, b) => collator.compare(a.title || '', b.title || '');
  if (how === 'old') out.sort((a, b) => String(a.created).localeCompare(String(b.created)) || t(a, b));
  else if (how === 'az') out.sort(t);
  else if (how === 'za') out.sort((a, b) => t(b, a));
  else if (how === 'words') out.sort((a, b) => (b.words ?? -1) - (a.words ?? -1) || t(a, b));
  return out;   // 'new': the library's own order (newest first)
}

function searchIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ic tiny desk-search-ic');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4.2-4.2');
  svg.append(p);
  return svg;
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
}

function exampleCounts(x) {
  if (typeof x.folders === 'number' && typeof x.documents === 'number') {
    return { folders: x.folders, documents: x.documents, pictures: x.pictures || 0 };
  }
  const files = Array.isArray(x.files) ? x.files : [];
  const folderSet = new Set();
  let documents = 0;
  let pictures = 0;
  for (const f of files) {
    const p = String(f.path || '');
    const parts = p.split('/').filter(Boolean);
    for (let i = 0; i < parts.length - 1; i++) {
      if (!parts[i].startsWith('.') && parts[0].toLowerCase() !== 'images') {
        folderSet.add(parts.slice(0, i + 1).join('/'));
      }
    }
    if (f.svg || /\.(png|jpe?g|gif|webp|svg)$/i.test(p)) pictures++;
    else if (/\.(md|txt)$/i.test(p)) documents++;
  }
  return { folders: folderSet.size, documents, pictures };
}

const AGO = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};

/** The small status chip: phone only, synced, syncing, offline, sign in again. Tap: sync now / sign in. */
export function syncChip() {
  const label = h('span', {});
  const chip = h('button', { type: 'button', class: 'sync', 'aria-label': 'Sync status' }, h('i', { class: 'dot' }), label);
  let off = () => {}, offLocal = () => {}, timer = 0;
  const paintLocal = (lst) => {
    if (chip.dataset.seen && !chip.isConnected) { off(); offLocal(); clearInterval(timer); return; }
    if (chip.isConnected) chip.dataset.seen = '1';
    if (!localfs.isLocalFolderMode()) return;
    chip.classList.remove('hidden');
    if (lst.state === 'permission') {
      chip.dataset.state = 'signin';
      label.textContent = `Reconnect ${lst.name || localfs.folderName() || 'folder'}`;
    } else if (lst.state === 'syncing') {
      chip.dataset.state = 'syncing';
      label.textContent = 'Reading folder…';
    } else if (lst.state === 'error') {
      chip.dataset.state = 'error';
      label.textContent = 'Folder error';
    } else {
      chip.dataset.state = 'ok';
      label.textContent = `Folder: ${lst.name || localfs.folderName() || 'Local'}`;
    }
    chip.title = lst.message || 'Click to refresh from your local folder';
  };
  const paint = (st) => {
    if (chip.dataset.seen && !chip.isConnected) { off(); offLocal(); clearInterval(timer); return; }
    if (chip.isConnected) chip.dataset.seen = '1';
    if (localfs.isLocalFolderMode()) { paintLocal(localfs.getLocalStatus()); return; }
    const P = provider();
    if (!P) { chip.dataset.state = 'phone'; label.textContent = ''; chip.classList.add('hidden'); return; }
    chip.classList.remove('hidden');
    chip.dataset.state = st.state === 'done' || st.state === 'idle' ? 'ok' : st.state;
    const togo = Object.keys(st.projects || {}).length;
    label.textContent = { syncing: togo ? `Syncing… ${togo} to go` : 'Syncing…', offline: 'Offline', signin: 'Sign in', error: 'Sync problem' }[st.state]
      || (st.last ? `Synced ${AGO(st.last)}` : P.short);
    chip.title = st.message || '';
  };
  off = sync.onStatus(paint);
  offLocal = localfs.onLocalStatus(paintLocal);
  paint(sync.getStatus());
  timer = setInterval(() => paint(sync.getStatus()), 30000);
  chip.addEventListener('click', async () => {
    if (localfs.isLocalFolderMode()) {
      const lst = localfs.getLocalStatus();
      if (lst.state === 'permission') {
        const ok = await localfs.reconnectPermission();
        if (ok) toast(`Reconnected "${localfs.folderName()}".`);
        return;
      }
      const res = await localfs.pullFromDisk();
      if (res.ok) toast(`Refreshed ${res.count} file${res.count === 1 ? '' : 's'} from "${localfs.folderName()}".`);
      return;
    }
    const st = sync.getStatus();
    if (st.state === 'signin') { try { await provider()?.signIn({ returnTo: location.hash }); } catch (e) { toast(e.message, 'error'); return; } }
    if (st.state === 'error' && st.message) toast(st.message, 'error');
    sync.syncNow();
  });
  return chip;
}

// Unsynced Close Guard: warn before closing the browser tab while cloud edits are still syncing or dirty
let beforeUnloadRegistered = false;
function ensureBeforeUnloadGuard() {
  if (beforeUnloadRegistered || typeof window === 'undefined') return;
  beforeUnloadRegistered = true;
  window.addEventListener('beforeunload', (e) => {
    if (!providerFor(kvGet('storage', null))) return;
    if (sync.isRunning() || vfsAll().some((entry) => entry.kind === 'file' && entry.dirty)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}
ensureBeforeUnloadGuard();

export function mountProjects(root) {
  const activeCloudProvider = () => providerFor(kvGet('storage', null));
  const P = activeCloudProvider();
  const desktop = isDesktopViewport();
  const how = () => (SORTS.some(([k]) => k === kvGet('projects_sort')) ? kvGet('projects_sort') : 'new');
  const showMultiLib = multiLibraryOn();
  const curLib = activeLibrary();
  const installBtn = createInstallButton();

  // Desktop 6-column table sort state (matches live Kalamo Desktop: default Title ascending)
  let deskSortCol = 'title';
  let deskSortAsc = true;

  async function openSettings() {
    if (isDesktopViewport()) {
      try {
        const mod = await import('./settingsui.js');
        if (typeof mod.openDesktopSettings === 'function') {
          mod.openDesktopSettings();
          return;
        }
      } catch (e) { /* fall back to hash route */ }
    }
    go('#/settings');
  }

  const list = h('div', { class: desktop ? 'cards desk-proj-table-wrap' : 'cards' });
  let libSidebar = null;
  let searchInput = null;
  let countEl = null;
  let thTitle = null;
  let thCreated = null;
  let thWords = null;
  let thDesc = null;
  let tbody = null;
  let tableEl = null;
  let screen = null;

  if (desktop) {
    const libBadge = h('span', {
      class: 'desk-lib-badge',
      title: `Active library: ${curLib.name}`,
    }, icon('folder', 'ic tiny'), h('span', {}, curLib.name));

    const appBrand = h('span', { class: 'desk-app-brand' },
      icon('book', 'ic'),
      h('span', { class: 'desk-app-title' }, 'Kalamo Bhala'));

    const topBar = h('header', { class: 'bar desk-proj-bar' },
      appBrand,
      libBadge,
      h('span', { style: { flex: '1' } }),
      installBtn,
      syncChip(),
      h('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': 'Settings',
        title: 'Settings',
        onclick: () => openSettings(),
      }, icon('gear')));

    // 1-Row Library Header Bar directly above the Projects frame
    const libTagText = curLib.storage === 'localfs'
      ? (curLib.folderName ? `Local · ${curLib.folderName}` : 'Local folder')
      : (curLib.storage === 'phone'
        ? 'Browser storage'
        : (curLib.folderName ? `${curLib.providerLabel} · ${curLib.folderName}` : curLib.providerLabel));

    const libCount = listLibraries().length;

    const btnLibImport = h('button', {
      type: 'button',
      class: 'btn desk-lib-bar-btn',
      title: `Import a Library .zip backup into "${curLib.name}"`,
      onclick: () => importLibraryBackupDesktop(),
    }, icon('up', 'ic tiny'), 'Import…');

    const btnLibBackup = h('button', {
      type: 'button',
      class: 'btn desk-lib-bar-btn',
      title: `Download a full .zip backup of "${curLib.name}"`,
      onclick: () => backupAllDesktop(),
    }, icon('down', 'ic tiny'), 'Back up…');

    const btnLibDelete = h('button', {
      type: 'button',
      class: 'btn desk-lib-bar-btn danger',
      disabled: libCount <= 1,
      title: libCount <= 1
        ? 'You must keep at least one library'
        : `Remove "${curLib.name}" from Kalamo (files on disk and in the cloud are not deleted)`,
      onclick: () => deleteActiveLibraryDesktop(),
    }, icon('trash', 'ic tiny'), 'Delete');

    const btnLibEdit = h('button', {
      type: 'button',
      class: 'btn desk-lib-bar-btn',
      title: `Rename "${curLib.name}"`,
      onclick: () => editActiveLibraryDesktop(),
    }, icon('edit', 'ic tiny'), 'Edit');

    const btnLibNew = h('button', {
      type: 'button',
      class: 'btn desk-lib-bar-btn primary',
      title: 'Create a new library or link an existing folder',
      onclick: () => openAddLibrarySheet({
        onAdded: () => window.dispatchEvent(new CustomEvent('kalamo:libraries-changed')),
      }),
    }, icon('plus', 'ic tiny'), 'New');

    const libBar = h('div', { class: 'desk-lib-bar', role: 'region', 'aria-label': 'Active library' },
      h('div', { class: 'desk-lib-bar-info' },
        icon('folder', 'ic tiny'),
        h('span', { class: 'desk-lib-bar-name', title: curLib.name }, curLib.name),
        h('span', { class: 'desk-lib-bar-tag', title: libTagText }, libTagText)),
      h('div', { class: 'desk-lib-bar-actions' },
        btnLibImport,
        btnLibBackup,
        btnLibDelete,
        btnLibEdit,
        btnLibNew));

    // Page-head right action buttons in exact live Kalamo Desktop order
    const btnImport = h('button', {
      type: 'button',
      class: 'btn desk-head-btn',
      title: 'Import a Kalamo backup (.zip) or Markdown / text files (.md, .txt)',
      onclick: () => importDesktop(),
    }, icon('up', 'ic tiny'), 'Import…');

    const btnBackupAll = h('button', {
      type: 'button',
      class: 'btn desk-head-btn',
      title: 'Download one ZIP backup of every project in this library',
      onclick: () => backupAllDesktop(),
    }, icon('down', 'ic tiny'), 'Back up all…');

    const btnTrash = h('button', {
      type: 'button',
      class: 'btn desk-head-btn',
      title: 'Deleted projects: restore or delete permanently',
      onclick: () => trashDesktop(),
    }, icon('trash', 'ic tiny'), 'Trash…');

    const btnExamples = h('button', {
      type: 'button',
      class: 'btn desk-head-btn desk-examples-btn',
      title: 'Add a ready-made example project to your library',
      onclick: () => examplesDesktop(),
    }, icon('doc', 'ic tiny'), 'Examples…');

    const deskNewBtn = h('button', {
      type: 'button',
      class: 'btn primary desk-only-btn',
      onclick: () => createProjectDesktop(),
    }, icon('plus', 'ic tiny'), 'New Project');

    const pageHead = h('div', { class: 'brand desk-page-head' },
      h('div', { class: 'desk-page-title' },
        h('h1', {}, 'Projects'),
        h('p', {}, 'Choose a project to open, or start a new one.')),
      h('div', { class: 'desk-page-actions' },
        btnImport,
        btnBackupAll,
        btnTrash,
        btnExamples,
        deskNewBtn));

    searchInput = h('input', {
      type: 'search',
      class: 'desk-proj-search',
      placeholder: 'Search projects…',
      'aria-label': 'Search projects',
      oninput: () => render(),
    });
    const searchWrap = h('label', { class: 'desk-proj-search-wrap' }, searchIconSvg(), searchInput);

    const setDeskSort = (col) => {
      if (deskSortCol === col) {
        deskSortAsc = !deskSortAsc;
      } else {
        deskSortCol = col;
        deskSortAsc = col !== 'words';
      }
      render();
    };

    thTitle = h('th', { scope: 'col', class: 'sortable-th col-title', onclick: () => setDeskSort('title') }, 'Title');
    thCreated = h('th', { scope: 'col', class: 'sortable-th col-created', onclick: () => setDeskSort('created') }, 'Created');
    const thSync = h('th', {
      scope: 'col',
      class: 'col-sync',
      title: 'Cloud Sync: Green = synced, Orange = unsynced changes, Red = never synced. Click dot to sync.',
    }, 'Sync');
    thWords = h('th', { scope: 'col', class: 'sortable-th col-words num', onclick: () => setDeskSort('words') }, 'Words');
    thDesc = h('th', { scope: 'col', class: 'sortable-th col-desc', onclick: () => setDeskSort('description') }, 'Description');
    const thActions = h('th', { scope: 'col', class: 'col-actions' }, 'Actions');

    tbody = h('tbody');
    tableEl = h('table', { class: 'desk-proj-table' },
      h('thead', {}, h('tr', {}, thTitle, thCreated, thSync, thWords, thDesc, thActions)),
      tbody);

    countEl = h('p', { class: 'desk-proj-count muted small', 'aria-live': 'polite' });

    if (showMultiLib) {
      libSidebar = createLibrariesSidebar({ onSwitched: () => mountProjects(root) });
    }

    const mainCol = h('main', { class: 'content desk-proj-main' },
      h('div', { class: 'desk-proj-inner' }, libBar, pageHead, searchWrap, list, countEl));

    const layout = h('div', { class: 'desk-proj-layout' + (showMultiLib ? '' : ' no-lib-sidebar') },
      libSidebar ? libSidebar.el : null,
      libSidebar ? libSidebar.splitter : null,
      mainCol);

    screen = h('div', { class: 'screen desk-proj-screen' },
      topBar,
      layout,
      h('button', { type: 'button', class: 'fab', 'aria-label': 'New project', onclick: () => newProject() }, icon('plus')));
  } else {
    const deskNewBtn = h('button', { type: 'button', class: 'btn primary desk-only-btn', onclick: () => newProject() }, icon('plus', 'ic tiny'), 'New project');
    const sortLabel = h('span', {});
    const sortBtn = h('button', { type: 'button', class: 'sort-btn', 'aria-label': 'Sort projects', onclick: () => chooseSort() }, icon('list'), sortLabel);
    const paintSort = () => { sortLabel.textContent = SORTS.find(([k]) => k === how())[1]; };
    paintSort();
    function chooseSort() {
      actionSheet('Sort projects', SORTS.map(([k, label]) => ({ label: (k === how() ? '✓ ' : '') + label, run: async () => { await kvSet('projects_sort', k); paintSort(); render(); } })));
    }
    const libBtn = showMultiLib ? h('button', {
      type: 'button',
      class: 'lib-pill',
      'aria-label': `Switch library (${curLib.name})`,
      onclick: () => openLibrariesSheet({ onSwitched: () => mountProjects(root) }),
    }, icon('folder'), h('span', {}, curLib.name), h('span', { class: 'caret', 'aria-hidden': 'true' }, '▾')) : null;

    screen = h('div', { class: 'screen' },
      h('header', { class: 'bar' }, libBtn, h('span', { style: { flex: '1' } }), installBtn, deskNewBtn, syncChip(),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Settings', onclick: () => openSettings() }, icon('gear'))),
      h('div', { class: 'brand' }, h('h1', {}, 'Projects'), h('p', {}, P
        ? `Shared with your desktop through ${P.label}.`
        : 'Kept on this phone.'),
        sortBtn),
      h('main', { class: 'content' }, list),
      h('button', { type: 'button', class: 'fab', 'aria-label': 'New project', onclick: () => newProject() }, icon('plus')));
  }
  root.replaceChildren(screen);

  function projectSyncState(p) {
    if (!activeCloudProvider()) return 'off';
    if (!p.local) return 'synced';
    const entries = under(p.id);
    const hasSynced = entries.some((e) => e.base && e.base.id);
    if (!hasSynced) {
      // If this project already has content-hash lineage from a previous cloud sync, it is NOT "never synced" —
      // it is simply waiting to re-link to the newly switched cloud (Orange, not Red).
      const lin = kvGet('sync_lineage', {}) || {};
      const prefix = `${p.id}/`;
      const everSynced = Object.keys(lin).some((k) => k.startsWith(prefix));
      return everSynced ? 'dirty' : 'never';
    }
    const hasDirty = entries.some((e) => e.kind === 'file' && e.dirty);
    return hasDirty ? 'dirty' : 'synced';
  }

  function syncDotTitle(dotState, verb) {
    if (dotState === 'synced') return `Synced — ${verb} to sync now`;
    if (dotState === 'dirty') return `Has unsynced changes — ${verb} to sync now`;
    if (dotState === 'never') return `Never synced — ${verb} to sync now`;
    return 'Cloud Sync is off for this library';
  }

  function makeSyncDot(p, dotState) {
    const cloudP = activeCloudProvider();
    if (!cloudP && !desktop) return null;
    const verb = desktop ? 'click' : 'tap';
    return h('span', {
      role: 'button',
      tabindex: '0',
      class: `proj-sync-dot dot-${dotState}`,
      'aria-label': `Sync ${p.title} (${dotState})`,
      title: syncDotTitle(dotState, verb),
      onpointerdown: (e) => e.stopPropagation(),
      onclick: (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!activeCloudProvider()) {
          toast('Cloud Sync is off for this library. Turn it on in Settings → Folders & Reset → Cloud Sync.');
          return;
        }
        const busy = sync.isRunning();
        sync.setPriority(p.id, '');
        sync.syncNow();
        if (busy) toast(`Cloud sync is busy — "${p.title}" will sync next.`);
      },
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.click();
        }
      },
    }, h('i', { 'aria-hidden': 'true' }));
  }

  function updateDesktopHeaders() {
    if (!desktop) return;
    const cols = [
      [thTitle, 'title', 'Title'],
      [thCreated, 'created', 'Created'],
      [thWords, 'words', 'Words'],
      [thDesc, 'description', 'Description'],
    ];
    for (const [th, col, label] of cols) {
      const active = deskSortCol === col;
      th.setAttribute('aria-sort', active ? (deskSortAsc ? 'ascending' : 'descending') : 'none');
      th.textContent = label + (active ? (deskSortAsc ? ' ▲' : ' ▼') : '');
    }
  }

  function renderDesktop(allProjects) {
    updateDesktopHeaders();
    const q = (searchInput?.value || '').trim().toLowerCase();
    const projects = (q
      ? allProjects.filter((p) => (p.title + ' ' + (p.description || '')).toLowerCase().includes(q))
      : allProjects.slice());

    projects.sort((a, b) => {
      let cmp = 0;
      if (deskSortCol === 'title') cmp = collator.compare(a.title || '', b.title || '');
      else if (deskSortCol === 'created') cmp = (new Date(a.created || 0).getTime() || 0) - (new Date(b.created || 0).getTime() || 0);
      else if (deskSortCol === 'words') cmp = (a.words ?? -1) - (b.words ?? -1);
      else if (deskSortCol === 'description') cmp = collator.compare(a.description || '', b.description || '');
      return deskSortAsc ? cmp : -cmp;
    });

    if (!allProjects.length) {
      list.replaceChildren(h('div', { class: 'empty' },
        h('b', {}, 'No projects yet'),
        'Choose New Project to start one, Import… to restore a backup, or Examples… to look around.'));
      if (countEl) {
        countEl.textContent = 'No projects yet. Choose New Project to start one, Import… to restore a backup, or Examples… to look around in a ready-made project.';
      }
      return;
    }

    if (!projects.length) {
      list.replaceChildren(h('div', { class: 'empty' },
        h('b', {}, 'No matching projects'),
        `No projects match "${searchInput.value.trim()}".`));
      if (countEl) countEl.textContent = `0 of ${allProjects.length} project${allProjects.length === 1 ? '' : 's'} · Library: ${curLib.name}`;
      return;
    }

    const cloudP = activeCloudProvider();
    tbody.replaceChildren(...projects.map((p) => {
      const dotState = projectSyncState(p);
      const dotEl = makeSyncDot(p, dotState);

      const titleBtn = h('button', {
        type: 'button',
        class: 'desk-proj-title',
        onclick: (e) => { e.stopPropagation(); open(p); },
      }, p.title);

      const actionsCell = p.local
        ? h('div', { class: 'desk-row-actions' },
            h('button', {
              type: 'button',
              class: 'icon-btn desk-row-act',
              'aria-label': `Back up ${p.title}`,
              title: `Back up ${p.title}`,
              onclick: (e) => { e.stopPropagation(); backupProjectDesktop(p); },
            }, icon('down', 'ic tiny')),
            h('button', {
              type: 'button',
              class: 'icon-btn desk-row-act',
              'aria-label': `Duplicate ${p.title}`,
              title: `Duplicate ${p.title}`,
              onclick: (e) => { e.stopPropagation(); duplicateProj(p); },
            }, icon('doc', 'ic tiny')),
            h('button', {
              type: 'button',
              class: 'icon-btn desk-row-act',
              'aria-label': `Edit name and description of ${p.title}`,
              title: `Edit name and description of ${p.title}`,
              onclick: (e) => { e.stopPropagation(); editProjDesktop(p); },
            }, icon('edit', 'ic tiny')),
            h('button', {
              type: 'button',
              class: 'icon-btn desk-row-act danger',
              'aria-label': `Delete ${p.title}`,
              title: `Delete ${p.title}`,
              onclick: (e) => { e.stopPropagation(); deleteProj(p); },
            }, icon('trash', 'ic tiny')))
        : h('button', {
            type: 'button',
            class: 'btn desk-dl-btn',
            title: `Download "${p.title}" from ${cloudP?.label || 'cloud'}`,
            onclick: (e) => { e.stopPropagation(); open(p); },
          }, icon('down', 'ic tiny'), 'Download');

      const descText = (p.description || '').trim();
      const tr = h('tr', {
        class: `desk-proj-row${p.local ? '' : ' remote'}`,
        dataset: { project: p.id },
        onclick: () => open(p),
      },
      h('th', { scope: 'row', class: 'col-title' },
        h('div', { class: 'desk-proj-title-wrap' },
          titleBtn,
          !p.local ? h('small', { class: 'desk-remote-hint muted' }, `On ${cloudP?.label || 'cloud'} · click to download`) : null,
          h('small', { class: 'sync-note', hidden: true }),
          h('i', { class: 'sync-bar', hidden: true, 'aria-hidden': 'true' }, h('b', {})))),
      h('td', { class: 'col-created' }, formatDate(p.created)),
      h('td', { class: 'col-sync' }, dotEl),
      h('td', {
        class: 'col-words num',
        title: p.local ? `${fmtWords(p.words)} · ${p.files} document${p.files === 1 ? '' : 's'}` : '',
      }, p.local ? (p.words || 0).toLocaleString() : '—'),
      h('td', { class: 'col-desc' },
        h('div', { class: 'desk-proj-desc-text' + (descText ? '' : ' is-empty'), title: descText || 'No description' },
          descText || 'No description')),
      h('td', { class: 'col-actions' }, actionsCell));
      return tr;
    }));

    if (tableEl.parentElement !== list) list.replaceChildren(tableEl);
    if (countEl) {
      countEl.textContent = `${projects.length} of ${allProjects.length} project${allProjects.length === 1 ? '' : 's'} · Library: ${curLib.name}`;
    }
  }

  function render() {
    const cloudP = activeCloudProvider();
    const raw = L.listProjects(cloudP ? sync.remoteProjects() : []);
    if (libSidebar) libSidebar.refresh();
    if (desktop) {
      renderDesktop(raw);
      bars(sync.getStatus());
      return;
    }
    const projects = sortProjects(raw, how());
    if (!projects.length) {
      list.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'No projects yet'), 'Tap + to start one, or add an example to look around.'));
      return;
    }
    list.replaceChildren(...projects.map((p) => {
      const dotState = projectSyncState(p);
      const dotEl = makeSyncDot(p, dotState);
      const card = h('button', { type: 'button', class: `card${p.local ? '' : ' remote'}`, dataset: { project: p.id } },
        icon(p.local ? 'book' : 'cloud'),
        h('div', { class: 't' }, h('b', {}, p.title), h('span', {}, p.local ? `${fmtWords(p.words)} · ${p.files} document${p.files === 1 ? '' : 's'}` : `On ${cloudP?.label} · tap to bring it to this phone`),
          h('small', { class: 'sync-note', hidden: true })),
        dotEl,
        icon('chevron'),
        h('i', { class: 'sync-bar', hidden: true, 'aria-hidden': 'true' }, h('b', {})));
      longPress(card, () => (p.local ? menu(p) : null), () => open(p));
      return card;
    }));
    bars(sync.getStatus());
  }

  // a thin bar under each project that is coming down or going up, and "12 of 40 files" (otter-12)
  function bars(st) {
    const verb = desktop ? 'click' : 'tap';
    for (const item of list.querySelectorAll('[data-project]')) {
      const pid = item.dataset.project;
      const isLocal = !item.classList.contains('remote');
      const dot = item.querySelector('.proj-sync-dot');
      if (dot) {
        const ds = projectSyncState({ id: pid, local: isLocal });
        dot.className = `proj-sync-dot dot-${ds}`;
        dot.title = syncDotTitle(ds, verb);
      }
      const pr = (st.projects || {})[pid];
      const bar = item.querySelector('.sync-bar'), note = item.querySelector('.sync-note');
      if (!bar || !note) continue;
      const on = st.state === 'syncing' && !!pr;
      bar.hidden = !on; note.hidden = !on;
      item.classList.toggle('syncing', on);
      if (!on) continue;
      const pct = pr.total ? Math.round(100 * pr.done / pr.total) : 0;
      bar.firstChild.style.width = `${pr.state === 'waiting' ? 0 : pct}%`;
      bar.classList.toggle('waiting', pr.state === 'waiting');
      note.textContent = pr.state === 'waiting' ? (fetching.has(pid) ? 'Next in line…' : 'Waiting to sync…')
        : `Syncing: ${pr.done} of ${pr.total} file${pr.total === 1 ? '' : 's'}`;
    }
  }

  async function open(p) {
    if (!p.local) {
      const dev = desktop ? 'this computer' : 'this phone';
      if (!navigator.onLine) { toast(`You are offline. This project comes to ${dev} when you are online.`, 'error'); return; }
      if (fetching.has(p.id)) { toast(`"${p.title}" is on its way: it opens when it is complete.`); return; }
      fetching.add(p.id);
      toast(`Bringing "${p.title}" to ${dev}… It goes first; the bar shows how far it got.`);
      const here = location.hash;
      try { await sync.fetchProject(p.id); } finally { fetching.delete(p.id); }
      const arrived = L.listProjects().some((x) => x.id === p.id);
      // the writer went into another project (or Settings) meanwhile: do not pull them away (owner, 23 Nov 2026)
      if (!list.isConnected || location.hash !== here) {
        if (arrived) toast(`"${p.title}" is on ${dev} now. Open it from Projects when you are ready.`);
        return;
      }
      if (!arrived) { toast(sync.getStatus().message || 'Could not download it.', 'error'); render(); return; }
    }
    go(`#/write/${encodeURIComponent(p.id)}`);
  }

  // ---------- Desktop Modals & Actions (mirrors live Kalamo Desktop) ----------
  function openProjectFormDialog({ title, okLabel, initialTitle = '', initialDescription = '', hint = '' }) {
    return new Promise((resolve) => {
      const nameInput = h('input', {
        type: 'text',
        class: 'field-input',
        value: initialTitle,
        placeholder: 'e.g. My Novel',
        'aria-label': 'Project name',
        autocomplete: 'off',
      });
      const descInput = h('textarea', {
        class: 'field-area desk-desc-input',
        rows: '3',
        placeholder: 'Short note about this project (optional)',
        'aria-label': 'Description (optional)',
      }, initialDescription);
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        resolve(v);
        s.close('done');
      };
      const submit = () => finish({ title: nameInput.value, description: descInput.value });
      const form = h('form', {
        class: 'desk-proj-form',
        onsubmit: (e) => { e.preventDefault(); submit(); },
        onkeydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(null); } },
      },
      h('label', { class: 'field-label' }, 'Project name'),
      nameInput,
      hint ? h('p', { class: 'muted small desk-form-hint' }, hint) : null,
      h('label', { class: 'field-label' }, 'Description (optional)'),
      descInput);

      const s = sheet({
        title,
        cls: 'desk-proj-form-dlg',
        body: form,
        onClose: () => { if (!done) { done = true; resolve(null); } },
        actions: [
          button('Cancel', () => finish(null), 'ghost'),
          button(okLabel, submit, 'primary'),
        ],
      });
      setTimeout(() => { nameInput.focus(); if (initialTitle) nameInput.select(); }, 60);
    });
  }

  async function createProjectDesktop() {
    const v = await openProjectFormDialog({ title: 'New project', okLabel: 'Create project' });
    if (!v) return;
    try {
      const id = await L.createProject(v.title, v.description);
      go(`#/write/${encodeURIComponent(id)}`);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function editProjDesktop(p) {
    const v = await openProjectFormDialog({
      title: 'Edit project',
      okLabel: 'Save',
      initialTitle: p.title,
      initialDescription: p.description || '',
      hint: 'The project folder is renamed to match.',
    });
    if (!v) return;
    try {
      await L.updateProject(p.id, v.title, v.description);
      closeAllSheets();
      render();
      toast('Project updated.');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function duplicateProj(p) {
    try {
      const id = await L.duplicateProject(p.id);
      closeAllSheets();
      render();
      toast(`Created "${id}".`);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function backupProjectDesktop(p) {
    try {
      const res = await downloadProjectBackupZip(p.id);
      if (res?.cancelled) return;
      toast(res.savedToFolder
        ? `Saved ${res.filename} to "${res.folderName}" (${res.fileCount} file${res.fileCount === 1 ? '' : 's'}).`
        : `Downloaded ${res.filename} (${res.fileCount} file${res.fileCount === 1 ? '' : 's'}).`);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function showImportBusyOverlay(initialMsg) {
    const status = h('p', { class: 'update-status', 'aria-live': 'polite' }, initialMsg || 'Importing, please wait…');
    const ov = h('div', { class: 'update-overlay', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': 'Importing backup' },
      h('div', { class: 'update-card' },
        h('div', { class: 'update-spin', 'aria-hidden': 'true' }),
        h('h2', { class: 'update-title' }, 'Importing Backup'),
        status,
        h('p', { class: 'update-note' }, 'Large backups can take a few moments — please keep Kalamo open.')));
    document.body.append(ov);
    return {
      setStatus: (m) => { status.textContent = m; },
      close: () => ov.remove(),
    };
  }

  async function importZipOrRaptor(file, { onProgress = null } = {}) {
    const lower = String(file.name || '').toLowerCase();
    if (lower.endsWith('.json')) {
      const { importRaptorBackupMobile } = await import('./setup.js');
      const created = await importRaptorBackupMobile(file, { onProgress });
      return { kind: 'raptor', count: created.length };
    }
    const buf = await file.arrayBuffer();
    let isRaptor = false;
    try {
      const { openZip } = await import('./office.js');
      const { isRaptorBackupZip } = await import('./setup.js');
      isRaptor = isRaptorBackupZip(openZip(buf));
    } catch { /* let restoreBackupZip handle or report */ }
    if (isRaptor) {
      const { importRaptorBackupMobile } = await import('./setup.js');
      const created = await importRaptorBackupMobile(file, { onProgress });
      return { kind: 'raptor', count: created.length };
    }
    if (onProgress) onProgress(`Restoring "${file.name}"…`);
    const res = await restoreBackupZip(buf);
    return { kind: 'kalamo', restored: res.restored, skipped: res.skipped };
  }

  function importLibraryBackupDesktop() {
    const input = h('input', {
      type: 'file',
      accept: '.zip,.json',
      style: { display: 'none' },
    });
    input.addEventListener('change', async () => {
      const zf = (input.files && input.files[0]) || null;
      input.remove();
      if (!zf) return;
      const ok = await confirmSheet(
        `Import backup into "${curLib.name}"?`,
        `Import files or projects from "${zf.name}" into the active library "${curLib.name}"?`,
        { ok: 'Import' },
      );
      if (!ok) return;
      const busy = showImportBusyOverlay(`Reading "${zf.name}"…`);
      try {
        const res = await importZipOrRaptor(zf, { onProgress: (m) => busy.setStatus(m) });
        render();
        if (libSidebar) libSidebar.refresh();
        if (res.kind === 'raptor') {
          toast(`Imported ${res.count} Raptor Write project${res.count === 1 ? '' : 's'} from "${zf.name}".`);
        } else {
          toast(`Imported ${res.restored} file${res.restored === 1 ? '' : 's'} from "${zf.name}"${res.skipped ? ` (${res.skipped} unchanged)` : ''}.`);
        }
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        busy.close();
      }
    });
    document.body.append(input);
    input.click();
  }

  async function editActiveLibraryDesktop() {
    const next = await ask('Rename library', { value: curLib.name, ok: 'Save' });
    if (!next || next.trim() === curLib.name) return;
    try {
      await renameLibrary(curLib.id, next);
      toast(`Renamed library to "${next.trim()}".`);
      window.dispatchEvent(new CustomEvent('kalamo:libraries-changed'));
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function deleteActiveLibraryDesktop() {
    const libs = listLibraries();
    if (libs.length <= 1) {
      toast('You must keep at least one library.', 'error');
      return;
    }
    const ok = await confirmSheet(
      `Remove "${curLib.name}"?`,
      `Remove '${curLib.name}' from Kalamo? Your files on disk and in the cloud are NOT deleted.`,
      { ok: 'Remove', danger: true },
    );
    if (!ok) return;
    const oldId = curLib.id;
    const nextLib = libs.find((x) => x.id !== oldId);
    if (!nextLib) return;
    try {
      await switchLibrary(nextLib.id);
      await removeLibrary(oldId);
      toast(`Removed "${curLib.name}" from Kalamo.`);
      window.dispatchEvent(new CustomEvent('kalamo:libraries-changed'));
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function backupAllDesktop() {
    try {
      const res = await downloadBackupZip();
      if (res?.cancelled) return;
      toast(res.savedToFolder
        ? `Saved ${res.filename} to "${res.folderName}" (${res.fileCount} file${res.fileCount === 1 ? '' : 's'}).`
        : `Downloaded ${res.filename} (${res.fileCount} file${res.fileCount === 1 ? '' : 's'}).`);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function importDesktop() {
    const input = h('input', {
      type: 'file',
      accept: '.zip,.json,.md,.txt',
      multiple: true,
      style: { display: 'none' },
    });
    input.addEventListener('change', async () => {
      const files = [...(input.files || [])];
      input.remove();
      if (!files.length) return;
      const archives = files.filter((f) => /\.(zip|json)$/i.test(f.name));
      const docs = files.filter((f) => /\.(md|txt)$/i.test(f.name));
      const busy = archives.length ? showImportBusyOverlay(`Reading "${archives[0].name}"…`) : null;
      try {
        for (const zf of archives) {
          const res = await importZipOrRaptor(zf, { onProgress: (m) => busy?.setStatus(m) });
          render();
          if (res.kind === 'raptor') {
            toast(`Imported ${res.count} Raptor Write project${res.count === 1 ? '' : 's'} from "${zf.name}".`);
          } else {
            toast(`Restored ${res.restored} file${res.restored === 1 ? '' : 's'} from "${zf.name}"${res.skipped ? ` (${res.skipped} unchanged)` : ''}.`);
          }
        }
        if (docs.length) {
          const baseStem = docs[0].name.replace(/\.(md|txt)$/i, '').trim() || 'Imported Project';
          let baseName = 'Imported Project';
          try { baseName = cleanName(baseStem); } catch { baseName = 'Imported Project'; }
          let projName = baseName;
          for (let n = 2; exists(projName); n++) projName = `${baseName} (${n})`;
          const pid = await L.createProject(projName, '');
          for (const df of docs) {
            const text = await df.text();
            await L.createNode(pid, '', 'file', df.name, text);
          }
          render();
          toast(`Imported ${docs.length} document${docs.length === 1 ? '' : 's'} into "${pid}".`);
        }
        if (!archives.length && !docs.length) {
          toast('Choose a backup (.zip), Raptor Write export (.zip / .json), or Markdown / text files (.md, .txt).', 'error');
        }
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        busy?.close();
      }
    });
    document.body.append(input);
    input.click();
  }

  function trashDesktop() {
    const bodyList = h('div', { class: 'desk-trash-list' });

    function drawTrash() {
      const items = L.libraryTrashList();
      if (!items.length) {
        bodyList.replaceChildren(h('div', { class: 'desk-trash-empty muted' },
          'Trash is empty. Deleted projects appear here until you restore or permanently delete them.'));
        return;
      }
      bodyList.replaceChildren(...items.map((item) => h('div', { class: 'desk-trash-row' },
        h('div', { class: 'desk-trash-info' },
          h('b', { class: 'desk-trash-title' }, item.title),
          item.deleted ? h('span', { class: 'muted small' }, `Deleted ${item.deleted}`) : null),
        h('div', { class: 'desk-trash-actions' },
          h('button', {
            type: 'button',
            class: 'btn',
            onclick: async () => {
              try {
                const name = await L.libraryTrashRestore(item.id);
                drawTrash();
                render();
                toast(`Restored "${name}".`);
              } catch (e) { toast(e.message, 'error'); }
            },
          }, 'Restore'),
          h('button', {
            type: 'button',
            class: 'btn danger',
            onclick: async () => {
              const ok = await confirmSheet(
                `Delete "${item.title}" permanently?`,
                'This cannot be undone. All documents in this deleted project will be erased.',
                { ok: 'Delete permanently', danger: true },
              );
              if (!ok) return;
              try {
                await L.libraryTrashPurge(item.id);
                drawTrash();
                toast(`Deleted "${item.title}" permanently.`);
              } catch (e) { toast(e.message, 'error'); }
            },
          }, 'Delete permanently')))));
    }

    const s = sheet({
      title: 'Trash',
      cls: 'desk-wide-dlg desk-trash-dlg',
      body: h('div', { class: 'desk-dlg-stack' },
        h('p', { class: 'muted small' }, 'Deleted projects are kept in this library\'s .trash folder until you restore them or delete them permanently.'),
        bodyList),
      actions: [button('Close', () => s.close('done'))],
    });
    drawTrash();
  }

  async function examplesDesktop() {
    let ex = [];
    try { ex = await L.examples(); } catch (e) { toast(`The examples could not be loaded: ${e.message}`, 'error'); return; }

    const s = sheet({
      title: 'Example projects',
      cls: 'desk-wide-dlg desk-examples-dlg',
      body: h('div', { class: 'desk-examples' },
        h('p', { class: 'muted small desk-examples-intro' },
          'Add a ready-made project to your library to see how Kalamo can be used. It becomes an ordinary project: change it, add to it or delete it whenever you like.'),
        ...ex.map((x) => {
          const c = exampleCounts(x);
          const countText = `${c.folders} folder${c.folders === 1 ? '' : 's'}, ${c.documents} document${c.documents === 1 ? '' : 's'}${c.pictures ? `, ${c.pictures} picture${c.pictures === 1 ? '' : 's'}` : ''}`;
          return h('div', { class: 'desk-example-card' },
            h('div', { class: 'desk-example-info' },
              h('h3', { class: 'desk-example-title' }, x.title),
              h('p', { class: 'desk-example-desc muted small' }, x.description || ''),
              h('p', { class: 'desk-example-meta muted small' }, countText)),
            h('button', {
              type: 'button',
              class: 'btn primary desk-example-add',
              'aria-label': `Add ${x.title}`,
              onclick: async (e) => {
                e.currentTarget.disabled = true;
                try {
                  const id = await L.addExample(x.key);
                  s.close('done');
                  toast(`Added "${id}" to your library.`);
                  render();
                  go(`#/write/${encodeURIComponent(id)}`);
                } catch (err) {
                  toast(err.message, 'error');
                  e.currentTarget.disabled = false;
                }
              },
            }, 'Add'));
        })),
      actions: [button('Close', () => s.close('done'))],
    });
  }

  // ---------- Mobile & Shared Project Actions ----------
  async function newProject() {
    if (desktop) { createProjectDesktop(); return; }
    actionSheet('New project', [
      { label: 'Empty project', icon: 'plus', run: async () => {
        const name = await ask('New project', { label: 'Name', ok: 'Create' });
        if (name == null) return;
        try { const id = await L.createProject(name); go(`#/write/${encodeURIComponent(id)}`); } catch (e) { toast(e.message, 'error'); }
      } },
      { label: 'From an example', icon: 'book', run: () => examples() },
    ]);
  }

  async function examples() {
    if (desktop) { examplesDesktop(); return; }
    let ex = [];
    try { ex = await L.examples(); } catch (e) { toast(`The examples could not be loaded: ${e.message}`, 'error'); return; }
    const s = sheet({
      title: 'Examples',
      body: h('div', {}, h('p', { class: 'muted small' }, 'A ready-made project to look around in. Change it or delete it; the example itself stays.'),
        ...ex.map((x) => h('button', { type: 'button', class: 'choice', onclick: async () => {
          s.close('done');
          try { const id = await L.addExample(x.key); toast(`Added "${id}".`); render(); } catch (e) { toast(e.message, 'error'); }
        } }, icon('book'), h('div', {}, h('b', {}, x.title), h('span', {}, x.description))))),
    });
  }

  async function renameProj(p) {
    const n = await ask('Rename project', { value: p.title, ok: 'Rename' });
    if (n == null) return;
    try { await L.renameProject(p.id, n); closeAllSheets(); render(); } catch (e) { toast(e.message, 'error'); }
  }

  async function deleteProj(p) {
    const cloudP = activeCloudProvider();
    const ok = await confirmSheet(`Delete "${p.title}"?`, cloudP
      ? `It moves to the library's .trash folder (in ${cloudP.label} too), as on the desktop.`
      : `It moves to the library's trash on ${desktop ? 'this computer' : 'this phone'}.`, { ok: 'Move to trash', danger: true });
    if (!ok) return;
    // the project's menu must not stay on screen for a project that is gone (owner, retest 17 Nov 2026)
    try { await L.deleteProject(p.id); closeAllSheets(); render(); toast('Project moved to trash.'); } catch (e) { toast(e.message, 'error'); }
  }

  function menu(p) {
    actionSheet(p.title, [
      { label: 'Rename', icon: 'edit', run: () => renameProj(p) },
      { label: 'Duplicate', icon: 'doc', run: () => duplicateProj(p) },
      { label: 'Delete', icon: 'trash', danger: true, run: () => deleteProj(p) },
    ]);
  }

  const fetching = new Set();
  render();
  const off = sync.onStatus((st) => { if (!list.isConnected) { off(); return; } if (st.state === 'done') render(); else bars(st); });
  const cleanupListeners = () => {
    window.removeEventListener('kalamo:desktop-mode', onMode);
    window.removeEventListener('kalamo:libraries-changed', onLibsChanged);
    window.removeEventListener('kalamo:projects-refresh', onProjectsRefresh);
  };
  const onMode = (ev) => {
    if (!screen.isConnected) { cleanupListeners(); return; }
    if (Boolean(ev.detail?.desktop) !== desktop) {
      cleanupListeners();
      off();
      mountProjects(root);
    }
  };
  const onLibsChanged = () => {
    if (!screen.isConnected) { cleanupListeners(); return; }
    cleanupListeners();
    off();
    mountProjects(root);
  };
  const onProjectsRefresh = () => {
    if (!screen.isConnected) { cleanupListeners(); return; }
    render();
  };
  window.addEventListener('kalamo:desktop-mode', onMode);
  window.addEventListener('kalamo:libraries-changed', onLibsChanged);
  window.addEventListener('kalamo:projects-refresh', onProjectsRefresh);
}
