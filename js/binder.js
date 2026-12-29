// The binder: a drawer from the left with the project's folders and documents.
// Tap a document to open it; press and hold any item for Rename, Duplicate, Move to folder…, Move up/down, Sort A to Z
// (folders), New here, Use in AI, Summarise, Change the tense, Send to…, Delete. Press and hold the project's name for
// the whole project's Summarise, tense, Send to… and Sort A to Z.
import { h, icon, ask, confirmSheet, actionSheet, toast, sheet, button, fmtWords, docTitle, go, backChanged } from './util.js';
import * as L from './library.js';
import * as fs from './vfs.js';
import { selectedDocs, setSelected } from './runner.js';
import { startImport, importDocuments, importFolderDirect, importGalleryImagesDirect, importAudioFiles, importQuickCameraPhotos } from './imports.js';
import { pickTense } from './textjobs.js';
import { isDesktopViewport } from './desktop_shell.js';
import { sortedNewActions, recordNewAction, sortedImportActions, recordImportAction } from './quick_actions.js';

const SORT_MODES = [
  ['manual', 'Manual order'],
  ['name_asc', 'Name (A → Z)'],
  ['name_desc', 'Name (Z → A)'],
  ['modified', 'Recently modified'],
];
const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const parentOf = (rel) => (rel && rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const baseOf = (rel) => (rel && rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel);
const isPdfFile = (name) => /\.pdf$/i.test(String(name || ''));
const isHtmlFile = (name) => /\.html?$/i.test(String(name || ''));
const isViewerFile = (name) => isPdfFile(name) || isHtmlFile(name);

function svgIcon(d, cls = 'ic') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}

function findNode(kids, rel) {
  if (!rel) return null;
  for (const k of kids || []) {
    if (k.path === rel) return k;
    if (k.type === 'folder') {
      const hit = findNode(k.children, rel);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * opts: { pid, current() -> rel, open(rel), renamed(oldRel, newRel), deleted(rel), pictures() (All pictures),
 *         onHistory() (Version history / Restore), onDocHistory(rel) (Document history),
 *         onPrint({path, type}), onExport({path, type}),
 *         job(cmd, {path, type}) (a text job), share({path, type}) (Send to…) }
 * Returns { el, shade, open(), close(), isOpen(), refresh(), dragStart(x), dragMove(x), dragEnd(x) }
 */
export function createBinder(opts) {
  const { pid } = opts;
  const openKey = `binder_open:${pid}`;
  const sortKey = `binder_sort_${pid}`;
  let sortMode = fs.kvGet(sortKey, 'manual') || 'manual';
  if (!SORT_MODES.some(([k]) => k === sortMode)) sortMode = 'manual';

  const tree = h('div', { class: 'tree', role: 'tree', 'aria-label': 'Binder' });
  const titleB = h('b', {});
  const titleS = h('span', {});
  const titleBtn = h('button', { type: 'button', class: 'title', 'aria-label': 'All projects' },
    h('span', { class: 'small' }, '‹ All projects'), titleB, titleS);
  const shade = h('div', { class: 'drawer-shade' });
  let selectedFolder = '';
  let selectedNode = null; // { path, type: 'file'|'folder', name, locked }

  // ---------- Desktop Binder Sort Button & Popover ----------
  let sortPop = null;
  let sortPopCleanup = null;
  const sortBtn = h('button', {
    type: 'button',
    class: 'icon-btn desk-binder-btn desk-binder-sort-btn',
    'aria-label': 'Sort binder',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    onclick: (e) => { e.stopPropagation(); toggleSortPop(); },
  }, icon('sort'));

  function updateSortBtn() {
    const label = SORT_MODES.find(([k]) => k === sortMode)?.[1] || 'Manual order';
    sortBtn.title = `Sort binder: ${label}`;
    sortBtn.setAttribute('aria-label', `Sort binder: ${label}`);
    sortBtn.classList.toggle('active', sortMode !== 'manual');
  }
  updateSortBtn();

  function closeSortPop() {
    if (sortPopCleanup) { sortPopCleanup(); sortPopCleanup = null; }
    if (sortPop) { sortPop.remove(); sortPop = null; }
    sortBtn.setAttribute('aria-expanded', 'false');
  }

  async function setSortMode(nextMode, { silent = false } = {}) {
    if (!SORT_MODES.some(([k]) => k === nextMode)) nextMode = 'manual';
    if (sortMode === nextMode) return;
    sortMode = nextMode;
    await fs.kvSet(sortKey, sortMode);
    updateSortBtn();
    render();
    if (!silent) {
      const label = SORT_MODES.find(([k]) => k === sortMode)?.[1] || sortMode;
      toast(`Binder order: ${label}`);
    }
  }

  function toggleSortPop() {
    if (sortPop) { closeSortPop(); return; }
    closeContextMenu();
    closeAddPop();
    sortPop = h('div', { class: 'desk-sort-pop', role: 'menu', 'aria-label': 'Sort binder' },
      ...SORT_MODES.map(([val, lbl]) => h('button', {
        type: 'button',
        role: 'menuitemradio',
        'aria-checked': String(sortMode === val),
        class: `desk-ctx-item${sortMode === val ? ' on' : ''}`,
        onclick: async () => {
          closeSortPop();
          await setSortMode(val);
        },
      }, h('span', { class: 'desk-ctx-check', 'aria-hidden': 'true' }, sortMode === val ? '✓' : ''), h('span', {}, lbl))),
    );
    document.body.append(sortPop);
    const r = sortBtn.getBoundingClientRect();
    const w = sortPop.offsetWidth || 185;
    const ht = sortPop.offsetHeight || 140;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    const top = r.bottom + 4 + ht > window.innerHeight - 8 ? Math.max(8, r.top - ht - 4) : Math.round(r.bottom + 4);
    sortPop.style.left = `${Math.round(left)}px`;
    sortPop.style.top = `${Math.round(top)}px`;
    sortBtn.setAttribute('aria-expanded', 'true');

    const onOutside = (e) => {
      if (!sortPop) return;
      if (sortPop.contains(e.target) || sortBtn.contains(e.target)) return;
      closeSortPop();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSortPop(); sortBtn.focus(); }
    };
    const onResize = () => closeSortPop();
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    sortPopCleanup = () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }

  function nodeMtime(node) {
    let best = fs.get(`${pid}/${node.path}`)?.mtime || 0;
    if (node.type === 'folder' && Array.isArray(node.children)) {
      for (const c of node.children) {
        const cm = nodeMtime(c);
        if (cm > best) best = cm;
      }
    }
    return best;
  }

  function sortNodes(nodes) {
    if (!Array.isArray(nodes) || nodes.length < 2 || sortMode === 'manual') return nodes || [];
    const list = nodes.slice();
    if (sortMode === 'modified') {
      list.sort((a, b) => (nodeMtime(b) - nodeMtime(a)) || naturalCollator.compare(a.name, b.name));
      return list;
    }
    const dir = sortMode === 'name_desc' ? -1 : 1;
    list.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      const na = a.type === 'file' ? docTitle(a.name) : a.name;
      const nb = b.type === 'file' ? docTitle(b.name) : b.name;
      return dir * naturalCollator.compare(na, nb);
    });
    return list;
  }

  // ---------- Desktop Right-Click Context Menu ----------
  let ctxMenu = null;
  let ctxCleanup = null;
  function closeContextMenu() {
    if (ctxCleanup) { ctxCleanup(); ctxCleanup = null; }
    if (ctxMenu) { ctxMenu.remove(); ctxMenu = null; }
  }

  function folderHasUnlocked(node) {
    if (node.type === 'file') return !node.locked;
    for (const c of node.children || []) {
      if (folderHasUnlocked(c)) return true;
    }
    return false;
  }

  async function renameNodePrompt(node) {
    if (!node) return null;
    const isFile = node.type === 'file';
    const n = await ask('Rename', { value: isFile ? docTitle(node.name) : node.name, ok: 'Rename' });
    if (n == null) return null;
    try {
      const nr = await L.renameNode(pid, node.path, n);
      if (!isFile) remapOpenFolders(node.path, nr);
      opts.renamed(node.path, nr);
      render();
      return nr;
    } catch (e) {
      toast(e.message, 'error');
      return null;
    }
  }

  async function deleteNodePrompt(node) {
    if (!node) return false;
    const isFile = node.type === 'file';
    const ok = await confirmSheet(
      `Delete "${isFile ? docTitle(node.name) : node.name}"?`,
      `${isFile && node.locked ? 'It is locked. ' : ''}It goes to the project's trash; you can restore it from there.`,
      { ok: 'Delete', danger: true },
    );
    if (!ok) return false;
    try {
      await L.deleteNode(pid, node.path);
      opts.deleted(node.path);
      render();
      toast('Moved to the trash.');
      return true;
    } catch (e) {
      toast(e.message, 'error');
      return false;
    }
  }

  function openContextMenu(node, x, y) {
    closeContextMenu();
    closeSortPop();
    closeAddPop();
    const isFile = node.type === 'file';
    const nodeTarget = { path: node.path, type: isFile ? 'file' : 'folder' };
    const willLock = isFile ? !node.locked : folderHasUnlocked(node);
    const hasLockable = isFile || (node.files > 0);
    const triggerPath = node.path;

    const ctxItem = (label, run, { danger = false, checked = false, title = null } = {}) => h('button', {
      type: 'button',
      role: 'menuitem',
      class: `desk-ctx-item${danger ? ' danger' : ''}${checked ? ' on' : ''}`,
      title,
      style: checked ? null : { paddingLeft: '10px' },
      onclick: async (e) => {
        e.stopPropagation();
        closeContextMenu();
        await run();
      },
    },
    checked ? h('span', { class: 'desk-ctx-check', 'aria-hidden': 'true' }, '✓') : null,
    h('span', {}, label));

    const ctxSep = () => h('div', { class: 'desk-ctx-sep', role: 'separator' });

    const groups = [];

    // Group 1: History / Split View (file) or New / Import here (folder)
    const g1 = [];
    if (isFile) {
      if (opts.onDocHistory || opts.onHistory) {
        g1.push(ctxItem('History…', () => (opts.onDocHistory ? opts.onDocHistory(node.path) : opts.onHistory?.())));
      }
      if (opts.openSplit) {
        g1.push(ctxItem('Open in Split View', () => opts.openSplit(node.path)));
      }
    } else {
      g1.push(
        ctxItem('New document here', () => newItem('file', node.path)),
        ctxItem('New folder here', () => newItem('folder', node.path)),
        ctxItem('Import into folder…', () => startImport(pid, node.path)),
      );
    }
    if (g1.length) groups.push(g1);

    // Group 2: Node management (Rename, Duplicate/Sort, Move, Lock, Delete)
    const g2 = [];
    g2.push(ctxItem('Rename… (F2)', () => renameNodePrompt(node)));
    if (isFile) {
      g2.push(ctxItem('Duplicate', async () => {
        try {
          const nr = await L.duplicateNode(pid, node.path);
          render();
          toast(`Copied as "${docTitle(nr.split('/').pop())}".`);
        } catch (e) { toast(e.message, 'error'); }
      }));
    }
    g2.push(ctxItem('Move to folder…', () => moveTo(node)));
    if (!isFile) {
      g2.push(ctxItem('Sort A to Z', async () => {
        if (sortMode !== 'manual') await setSortMode('manual', { silent: true });
        await sortHere(node.path);
      }));
      const undo = undoItem(node.path);
      if (undo.length) g2.push(ctxItem(undo[0].label, undo[0].run));
    }
    if (hasLockable) {
      g2.push(ctxItem(
        willLock ? (isFile ? 'Lock' : 'Lock all in folder') : (isFile ? 'Unlock' : 'Unlock all in folder'),
        async () => {
          try {
            await L.setLock(pid, node.path, willLock);
            render();
            toast(willLock ? 'Locked.' : 'Unlocked.');
          } catch (e) { toast(e.message, 'error'); }
        },
      ));
    }
    g2.push(ctxItem('Delete… (Del)', () => deleteNodePrompt(node), { danger: true }));
    if (g2.length) groups.push(g2);

    // Group 3: AI Text Jobs (LDA parity)
    const g3 = [];
    if (opts.job) {
      g3.push(ctxItem('Summarise…', () => opts.job('summarise', nodeTarget)));
      if (isFile) {
        g3.push(
          ctxItem('Rewrite in the past tense…', () => opts.job('past', nodeTarget)),
          ctxItem('Rewrite in the present tense…', () => opts.job('present', nodeTarget)),
          ctxItem('Rewrite in the future tense…', () => opts.job('future', nodeTarget)),
        );
      }
    }
    if (g3.length) groups.push(g3);

    // Group 4: Output & Pictures
    const g4 = [];
    if (opts.onPrint || opts.share) {
      g4.push(ctxItem('Print…', () => (opts.onPrint ? opts.onPrint(nodeTarget) : opts.share?.(nodeTarget))));
    }
    if (opts.onExport || opts.share) {
      g4.push(ctxItem('Export…', () => (opts.onExport ? opts.onExport(nodeTarget) : opts.share?.(nodeTarget))));
    }
    if (opts.share) {
      g4.push(ctxItem('Send to…', () => opts.share?.(nodeTarget)));
    }
    if (opts.pictures) {
      g4.push(ctxItem('Browse All Project Pictures…', () => opts.pictures?.()));
    }
    if (g4.length) groups.push(g4);

    // Compact reorder sub-section (drag-and-drop and Alt+Up/Down remain primary)
    const reorderRow = h('div', {
      class: 'desk-ctx-reorder',
      style: { display: 'flex', gap: '4px', alignItems: 'center' },
    },
    h('button', {
      type: 'button',
      role: 'menuitem',
      class: 'desk-ctx-item',
      title: 'Move up (Alt+↑)',
      style: { flex: '1', justifyContent: 'center', padding: '0 6px', fontSize: '.76rem', color: 'var(--muted)' },
      onclick: async (e) => {
        e.stopPropagation();
        closeContextMenu();
        if (sortMode !== 'manual') await setSortMode('manual', { silent: true });
        await L.shiftNode(pid, node.path, -1);
        render();
      },
    }, icon('up', 'ic tiny'), h('span', {}, 'Move up')),
    h('button', {
      type: 'button',
      role: 'menuitem',
      class: 'desk-ctx-item',
      title: 'Move down (Alt+↓)',
      style: { flex: '1', justifyContent: 'center', padding: '0 6px', fontSize: '.76rem', color: 'var(--muted)' },
      onclick: async (e) => {
        e.stopPropagation();
        closeContextMenu();
        if (sortMode !== 'manual') await setSortMode('manual', { silent: true });
        await L.shiftNode(pid, node.path, 1);
        render();
      },
    }, icon('down', 'ic tiny'), h('span', {}, 'Move down')));
    groups.push([reorderRow]);

    const items = [];
    groups.forEach((g, idx) => {
      if (idx > 0) items.push(ctxSep());
      items.push(...g);
    });

    ctxMenu = h('div', {
      class: 'desk-ctx-menu',
      role: 'menu',
      tabindex: '-1',
      'aria-label': `Actions for ${isFile ? docTitle(node.name) : node.name}`,
      style: { maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' },
    }, ...items);
    document.body.append(ctxMenu);

    const w = ctxMenu.offsetWidth || 228;
    const ht = ctxMenu.offsetHeight || 360;
    const left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - ht - 8));
    ctxMenu.style.left = `${Math.round(left)}px`;
    ctxMenu.style.top = `${Math.round(top)}px`;

    const onOutside = (e) => {
      if (!ctxMenu) return;
      if (ctxMenu.contains(e.target)) return;
      closeContextMenu();
    };
    const onKey = (e) => {
      if (!ctxMenu) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeContextMenu();
        tree.querySelector(`button.node[data-path="${CSS.escape(triggerPath)}"]`)?.focus();
        return;
      }
      const btns = [...ctxMenu.querySelectorAll('button.desk-ctx-item')];
      const idx = btns.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' && btns.length) {
        e.preventDefault();
        btns[(idx + 1) % btns.length].focus();
      } else if (e.key === 'ArrowUp' && btns.length) {
        e.preventDefault();
        const prev = idx < 0 ? btns.length - 1 : (idx + btns.length - 1) % btns.length;
        btns[prev].focus();
      }
    };
    const onResize = () => closeContextMenu();
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    ctxCleanup = () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }

  // ---------- Desktop Drag-and-Drop Reordering & Nesting ----------
  let dragPath = null;
  function clearDropMarks() {
    tree.classList.remove('drop-root');
    titleBtn.classList.remove('drop-into');
    tree.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((n) => {
      n.classList.remove('drop-before', 'drop-after', 'drop-into');
    });
  }
  function dropZone(e, btn, isFolder) {
    const r = btn.getBoundingClientRect();
    const y = r.height ? (e.clientY - r.top) / r.height : 0.5;
    if (isFolder) return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'into';
    return y < 0.5 ? 'before' : 'after';
  }
  function canDropOn(src, targetPath, zone) {
    if (!src) return false;
    if (targetPath === src) return false;
    const dest = zone === 'into' ? targetPath : parentOf(targetPath);
    if (dest === src || dest.startsWith(src + '/')) return false;
    return true;
  }
  function remapOpenFolders(oldPath, newPath) {
    let changed = false;
    const next = new Set();
    for (const p of openFolders) {
      if (p === oldPath || p.startsWith(oldPath + '/')) {
        next.add(newPath + p.slice(oldPath.length));
        changed = true;
      } else {
        next.add(p);
      }
    }
    if (changed) {
      openFolders.clear();
      for (const p of next) openFolders.add(p);
      saveOpen();
    }
  }
  function siblingNamesIn(folderRel) {
    const t = L.tree(pid);
    if (!folderRel) return t.children.map((c) => c.name);
    const find = (kids) => {
      for (const k of kids) {
        if (k.path === folderRel) return (k.children || []).map((c) => c.name);
        if (k.type === 'folder') {
          const r = find(k.children || []);
          if (r) return r;
        }
      }
      return null;
    };
    return find(t.children) || [];
  }
  async function writeOrderFor(folderRel, names) {
    const p = `${pid}/.kalamo/order.json`;
    let obj = {};
    try {
      const raw = fs.read(p);
      if (raw) obj = JSON.parse(raw) || {};
    } catch { obj = {}; }
    obj[folderRel] = names;
    await fs.write(p, JSON.stringify(obj, null, 2));
  }
  async function performDrop(targetNode, zone) {
    const src = dragPath;
    dragPath = null;
    clearDropMarks();
    if (!src) return;

    const targetPath = targetNode ? targetNode.path : '';
    const z = targetNode ? zone : 'into';
    if (!canDropOn(src, targetPath, z)) return;

    if (sortMode !== 'manual') {
      await setSortMode('manual', { silent: true });
      toast('Switched to manual binder order.');
    }

    const destFolder = z === 'into' ? targetPath : parentOf(targetPath);
    const srcFolder = parentOf(src);
    let currentName = baseOf(src);

    try {
      if (srcFolder !== destFolder) {
        const newRel = await L.moveNode(pid, src, destFolder);
        currentName = baseOf(newRel);
        remapOpenFolders(src, newRel);
        if (destFolder) { openFolders.add(destFolder); saveOpen(); }
        opts.renamed(src, newRel);
      }
      if (targetNode && (z === 'before' || z === 'after')) {
        const sibs = siblingNamesIn(destFolder).filter((n) => n !== currentName);
        const idx = sibs.indexOf(targetNode.name);
        const insertAt = idx < 0 ? sibs.length : (z === 'before' ? idx : idx + 1);
        sibs.splice(insertAt, 0, currentName);
        await writeOrderFor(destFolder, sibs);
      }
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  tree.addEventListener('dragover', (e) => {
    if (!dragPath || !isDesktopViewport()) return;
    if (e.target !== tree) return;
    e.preventDefault();
    clearDropMarks();
    tree.classList.add('drop-root');
  });
  tree.addEventListener('dragleave', (e) => {
    if (e.target === tree) tree.classList.remove('drop-root');
  });
  tree.addEventListener('drop', (e) => {
    if (!dragPath || !isDesktopViewport()) return;
    if (e.target !== tree) return;
    e.preventDefault();
    performDrop(null, 'into');
  });
  titleBtn.addEventListener('dragover', (e) => {
    if (!dragPath || !isDesktopViewport()) return;
    e.preventDefault();
    clearDropMarks();
    titleBtn.classList.add('drop-into');
  });
  titleBtn.addEventListener('dragleave', () => titleBtn.classList.remove('drop-into'));
  titleBtn.addEventListener('drop', (e) => {
    if (!dragPath || !isDesktopViewport()) return;
    e.preventDefault();
    performDrop(null, 'into');
  });

  const addPop = h('div', { class: 'binder-add-pop icons-only', role: 'menu', hidden: true });
  const addBtn = h('button', { type: 'button', class: 'icon-btn binder-add-btn', 'aria-label': 'Add to selected folder', title: 'Add', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onclick: (e) => { e.stopPropagation(); closeImpPop(); toggleAddPop(); } }, icon('plus'));
  const addWrap = h('div', { class: 'binder-add-wrap' }, addPop, addBtn);
  let addPopCleanup = null;

  const impPop = h('div', { class: 'binder-add-pop icons-only', role: 'menu', hidden: true });
  const impBtn = h('button', { type: 'button', class: 'icon-btn binder-imp-btn', 'aria-label': 'Import into selected folder', title: 'Import', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onclick: (e) => { e.stopPropagation(); closeAddPop(); toggleImpPop(); } }, icon('upload'));
  const impWrap = h('div', { class: 'binder-add-wrap' }, impPop, impBtn);
  let impPopCleanup = null;

  function fillNewPop() {
    const target = selectedFolder && fs.isFolder(`${pid}/${selectedFolder}`) ? selectedFolder : '';
    addPop.replaceChildren(...sortedNewActions().map((act) => h('button', {
      type: 'button',
      class: 'binder-add-opt icon-only',
      role: 'menuitem',
      'aria-label': target ? `${act.label} in ${target.split('/').pop()}` : act.label,
      title: act.label,
      onclick: (e) => {
        e.stopPropagation();
        closeAddPop();
        recordNewAction(act.id);
        if (act.id === 'folder') newFolder(target);
        else if (opts.onQuickAction) opts.onQuickAction(act.id, target);
      },
    }, icon(act.icon))));
  }
  function fillImpPop() {
    const target = selectedFolder && fs.isFolder(`${pid}/${selectedFolder}`) ? selectedFolder : '';
    impPop.replaceChildren(...sortedImportActions().map((act) => h('button', {
      type: 'button',
      class: 'binder-add-opt icon-only',
      role: 'menuitem',
      'aria-label': target ? `${act.label} into ${target.split('/').pop()}` : act.label,
      title: act.label,
      onclick: (e) => {
        e.stopPropagation();
        closeImpPop();
        recordImportAction(act.id);
        if (act.id === 'document') importDocuments(pid, target);
        else if (act.id === 'folder') importFolderDirect(pid, target);
        else if (act.id === 'image') importGalleryImagesDirect(pid, target);
        else if (act.id === 'camera') importQuickCameraPhotos(pid, target);
        else if (act.id === 'audio') importAudioFiles(pid, target);
      },
    }, icon(act.icon))));
  }
  function closeAddPop() {
    if (addPopCleanup) { addPopCleanup(); addPopCleanup = null; }
    if (addPop.hidden) return;
    addPop.hidden = true;
    addBtn.setAttribute('aria-expanded', 'false');
    addBtn.classList.remove('open');
  }
  function closeImpPop() {
    if (impPopCleanup) { impPopCleanup(); impPopCleanup = null; }
    if (impPop.hidden) return;
    impPop.hidden = true;
    impBtn.setAttribute('aria-expanded', 'false');
    impBtn.classList.remove('open');
  }
  function closeAllPops() {
    closeAddPop();
    closeImpPop();
    closeSortPop();
    closeContextMenu();
  }
  function toggleAddPop() {
    const open = addPop.hidden;
    if (!open) { closeAddPop(); return; }
    closeContextMenu();
    closeSortPop();
    closeImpPop();
    fillNewPop();
    addPop.hidden = false;
    addBtn.setAttribute('aria-expanded', 'true');
    addBtn.classList.add('open');
    const onOutside = (e) => {
      if (addPop.hidden) return;
      if (addWrap.contains(e.target)) return;
      closeAddPop();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAddPop(); addBtn.focus(); }
    };
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    addPopCleanup = () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }

  // ---------- Desktop Binder Tree Keyboard Navigation (F2, Delete, ContextMenu, Arrows) ----------
  tree.addEventListener('keydown', async (e) => {
    if (!isDesktopViewport()) return;
    if (ctxMenu || sortPop || !addPop.hidden) return;
    if (e.target?.closest?.('.desk-ai-switch')) return;
    const btn = document.activeElement?.closest?.('button.node');
    if (!btn || !tree.contains(btn)) return;
    const path = btn.dataset.path;
    if (!path) return;
    const node = findNode(augmentViewerFiles(L.tree(pid).children, ''), path);
    if (!node) return;

    if (e.key === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const nr = await renameNodePrompt(node);
      if (nr) tree.querySelector(`button.node[data-path="${CSS.escape(nr)}"]`)?.focus();
      return;
    }
    if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      await deleteNodePrompt(node);
      return;
    }
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      const r = btn.getBoundingClientRect();
      openContextMenu(node, r.left + 40, r.bottom);
      return;
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      e.stopPropagation();
      if (sortMode !== 'manual') await setSortMode('manual', { silent: true });
      await L.shiftNode(pid, node.path, e.key === 'ArrowUp' ? -1 : 1);
      render();
      tree.querySelector(`button.node[data-path="${CSS.escape(node.path)}"]`)?.focus();
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const nodes = [...tree.querySelectorAll('button.node')];
      const idx = nodes.indexOf(btn);
      if (e.key === 'ArrowDown' && idx >= 0 && idx < nodes.length - 1) {
        e.preventDefault();
        nodes[idx + 1].focus();
      } else if (e.key === 'ArrowUp' && idx > 0) {
        e.preventDefault();
        nodes[idx - 1].focus();
      } else if (node.type === 'folder' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        const wantOpen = e.key === 'ArrowRight';
        if (wantOpen !== openFolders.has(node.path)) {
          if (wantOpen) openFolders.add(node.path);
          else openFolders.delete(node.path);
          saveOpen();
          render();
          tree.querySelector(`button.node[data-path="${CSS.escape(node.path)}"]`)?.focus();
        }
      }
    }
  });

  // ---------- Desktop Binder Top Icon Toolbar & Bottom Footer ----------
  const deskMoveBtn = h('button', {
    type: 'button',
    class: 'icon-btn desk-binder-btn',
    'aria-label': 'Move to folder…',
    title: 'Move current document to folder…',
    dataset: { action: 'move' },
    onclick: () => {
      closeAllPops();
      const cur = opts.current();
      const node = cur ? findNode(L.tree(pid).children, cur) : null;
      if (node) moveTo(node);
    },
  }, icon('folderin'));

  const deskShareBtn = h('button', {
    type: 'button',
    class: 'icon-btn desk-binder-btn',
    'aria-label': 'Export / Send to…',
    title: 'Export / Send to…',
    dataset: { action: 'share' },
    disabled: !opts.onExport && !opts.share,
    onclick: () => {
      closeAllPops();
      const cur = opts.current();
      const target = { path: cur || '', type: cur ? 'file' : 'project' };
      if (opts.onExport) opts.onExport(target);
      else if (opts.share) opts.share(target);
    },
  }, icon('download'));

  const deskPicsBtn = opts.pictures ? h('button', {
    type: 'button',
    class: 'icon-btn desk-binder-btn',
    'aria-label': 'All pictures',
    title: 'All pictures',
    dataset: { action: 'pictures' },
    onclick: () => { closeAllPops(); opts.pictures(); },
  }, icon('image')) : null;

  const deskRenameBtn = h('button', {
    type: 'button',
    class: 'icon-btn desk-binder-btn',
    'aria-label': 'Rename',
    title: 'Rename current document (F2)',
    dataset: { action: 'rename' },
    onclick: async () => {
      closeAllPops();
      const cur = opts.current();
      const node = cur ? findNode(L.tree(pid).children, cur) : null;
      if (node) await renameNodePrompt(node);
    },
  }, icon('edit'));

  const deskDeleteBtn = h('button', {
    type: 'button',
    class: 'icon-btn desk-binder-btn',
    'aria-label': 'Delete selected item',
    title: 'Delete selected (Del)',
    dataset: { action: 'delete' },
    onclick: async () => {
      closeAllPops();
      await deleteSelected();
    },
  }, icon('trash'));

  const deskCollapseBtn = h('button', {
    type: 'button',
    class: 'icon-btn desk-binder-btn',
    'aria-label': 'Collapse binder',
    title: 'Collapse binder (Ctrl+\\)',
    dataset: { action: 'collapse' },
    onclick: () => { closeAllPops(); window.dispatchEvent(new CustomEvent('kalamo:toggle-binder')); },
  }, icon('panel'));

  const deskBar = h('div', { class: 'desk-binder-bar', role: 'toolbar', 'aria-label': 'Binder actions', hidden: true },
    sortBtn,
    deskMoveBtn,
    deskShareBtn,
    deskPicsBtn,
    deskRenameBtn,
    deskDeleteBtn,
    deskCollapseBtn);

  const deskSummary = h('span', { class: 'desk-binder-summary' });
  const deskFoot = h('div', { class: 'desk-binder-foot', hidden: true }, deskSummary);

  const drawerFoot = h('div', { class: 'drawer-foot' },
    addWrap,
    impWrap,
    opts.pictures ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'All pictures', title: 'All pictures', onclick: () => { closeAddPop(); closeImpPop(); api.close(); opts.pictures(); } }, icon('image')) : null,
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Delete selected item', title: 'Delete selected', onclick: () => { closeAddPop(); closeImpPop(); deleteSelected(); } }, icon('trash')));

  function toggleImpPop() {
    const open = impPop.hidden;
    if (!open) { closeImpPop(); return; }
    closeContextMenu();
    closeSortPop();
    closeAddPop();
    fillImpPop();
    impPop.hidden = false;
    impBtn.setAttribute('aria-expanded', 'true');
    impBtn.classList.add('open');
    const onDown = (e) => { if (!impWrap.contains(e.target)) closeImpPop(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeImpPop(); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    impPopCleanup = () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }
  const el = h('aside', { class: 'drawer', 'aria-label': 'Binder', 'aria-hidden': 'true' },
    h('div', { class: 'drawer-head' },
      titleBtn,
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close binder', onclick: () => api.close() }, icon('close'))),
    deskBar,
    tree,
    h('p', { class: 'drawer-hint' }, "Press and hold an item (or the project's name) for more."),
    drawerFoot,
    deskFoot);

  function syncDeskChrome() {
    const desk = isDesktopViewport();
    deskBar.hidden = !desk;
    deskFoot.hidden = !desk;
    drawerFoot.hidden = desk;
    sortBtn.style.display = desk ? 'inline-grid' : '';
    addBtn.classList.toggle('desk-binder-btn', desk);
    addPop.classList.toggle('desk-add-down', desk);
    impBtn.classList.toggle('desk-binder-btn', desk);
    impPop.classList.toggle('desk-add-down', desk);
    if (desk) {
      if (addWrap.parentElement !== deskBar) deskBar.prepend(addWrap);
      if (impWrap.parentElement !== deskBar) sortBtn.after(impWrap);
      addPop.style.top = 'calc(100% + 6px)';
      addPop.style.bottom = 'auto';
      impPop.style.top = 'calc(100% + 6px)';
      impPop.style.bottom = 'auto';
    } else {
      if (addWrap.parentElement !== drawerFoot) drawerFoot.prepend(addWrap);
      if (impWrap.parentElement !== drawerFoot) addWrap.after(impWrap);
      addPop.style.top = '';
      addPop.style.bottom = '';
      impPop.style.top = '';
      impPop.style.bottom = '';
    }
    const hasDoc = !!opts.current();
    const hasSel = !!(selectedNode || hasDoc);
    deskMoveBtn.disabled = !hasDoc;
    deskRenameBtn.disabled = !hasDoc;
    deskDeleteBtn.disabled = !hasSel;
    deskShareBtn.disabled = !opts.onExport && !opts.share;
  }
  syncDeskChrome();

  let wasConnected = false;
  const onDeskMode = () => {
    if (el.isConnected) wasConnected = true;
    else if (wasConnected) { window.removeEventListener('kalamo:desktop-mode', onDeskMode); return; }
    closeAllPops();
    syncDeskChrome();
    render();
  };
  window.addEventListener('kalamo:desktop-mode', onDeskMode);

  el.addEventListener('click', (e) => {
    if (!addWrap.contains(e.target)) closeAddPop();
    if (!impWrap.contains(e.target)) closeImpPop();
  });
  tree.addEventListener('click', (e) => {
    if (e.target === tree && (selectedFolder || selectedNode)) {
      selectedFolder = '';
      selectedNode = null;
      render();
      opts.onFolderSelect?.('', false);
    }
  });
  shade.addEventListener('click', () => api.close());
  longPress(titleBtn, () => projectMenu(), () => { api.close(); go('#/'); });

  /** Text jobs (online only, as every AI item) and Send to… for a document, folder or the project. */
  function jobItems(item) {
    const out = [];
    if (opts.job && navigator.onLine) {
      out.push({ label: 'Summarise', icon: 'spark', run: () => { api.close(); opts.job('summarise', item); } });
      // a tense rewrite of a whole folder or project is too risky (owner, test round 18 Nov 2026): documents only
      if (item.type === 'file') out.push({ label: 'Change the tense…', icon: 'spark', run: () => pickTense((k) => { api.close(); opts.job(k, item); }) });
    }
    if (opts.share) out.push({ label: 'Send to…', icon: 'send', run: () => opts.share(item) });
    return out;
  }
  function projectMenu() {
    actionSheet(L.tree(pid).title, [...jobItems({ path: '', type: 'project' }),
      { label: 'Sort A to Z (top level)', icon: 'list', run: () => sortHere('') },
      ...undoItem(''),
      { label: 'All projects', icon: 'book', run: () => { api.close(); go('#/'); } }]);
  }

  let isOpen = false;
  const openFolders = new Set(fs.kvGet(openKey, []));
  const saveOpen = () => fs.kvSet(openKey, [...openFolders]);

  function row(node, depth, selSet) {
    const cur = opts.current();
    const isFile = node.type === 'file';
    const isPdf = isFile && isPdfFile(node.name);
    const isHtml = isFile && isHtmlFile(node.name);
    const on = isFile && !isPdf && selSet.has(node.path);
    const desk = isDesktopViewport();

    let aiSwitch = null;
    if (desk) {
      let checked = 'false';
      let partial = false;
      let swTitle = 'Excluded from AI prompts';
      let folderDocList = null;
      let folderAllOn = false;
      if (isPdf) {
        checked = 'false';
        swTitle = 'Binary PDF files cannot be included in AI prompts';
      } else if (isFile) {
        checked = on ? 'true' : 'false';
        swTitle = on ? 'Include in AI prompts ({{selected_documents}})' : 'Excluded from AI prompts';
      } else {
        folderDocList = L.folderDocs(pid, node.path);
        const hitCount = folderDocList.filter((p) => selSet.has(p)).length;
        if (folderDocList.length > 0 && hitCount === folderDocList.length) {
          checked = 'true';
          folderAllOn = true;
          swTitle = 'Include in AI prompts ({{selected_documents}})';
        } else if (hitCount > 0) {
          checked = 'mixed';
          partial = true;
          swTitle = 'Include in AI prompts ({{selected_documents}})';
        } else {
          checked = 'false';
          swTitle = 'Excluded from AI prompts';
        }
      }
      const label = isFile ? docTitle(node.name) : node.name;
      aiSwitch = h('button', {
        type: 'button',
        role: 'switch',
        class: 'desk-ai-switch',
        disabled: isPdf ? true : null,
        style: isPdf ? { opacity: '0.35', cursor: 'not-allowed' } : null,
        'aria-checked': checked,
        'aria-label': isPdf ? `${label} (PDF cannot be included in AI prompts)` : `Include ${label} in AI prompts`,
        title: swTitle,
        draggable: 'false',
        dataset: { partial: String(partial) },
        onpointerdown: (e) => e.stopPropagation(),
        onmousedown: (e) => e.stopPropagation(),
        ontouchstart: (e) => e.stopPropagation(),
        oncontextmenu: (e) => { e.stopPropagation(); e.preventDefault(); },
        ondragstart: (e) => { e.preventDefault(); e.stopPropagation(); },
        onclick: async (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (isPdf) return;
          try {
            if (isFile) {
              await L.toggleDoc(pid, node.path);
            } else if (folderDocList && folderDocList.length) {
              await L.setFolderToggle(pid, node.path, !folderAllOn);
            }
            render();
          } catch (err) {
            toast(err.message, 'error');
          }
        },
      });
    }

    const viewerBadge = isPdf || isHtml ? h('span', {
      class: `binder-ext-badge binder-ext-${isPdf ? 'pdf' : 'html'}`,
      dataset: { ext: isPdf ? 'pdf' : 'html' },
      style: {
        fontSize: '.64rem',
        fontWeight: '700',
        letterSpacing: '.03em',
        padding: '1px 5px',
        borderRadius: '4px',
        marginLeft: '4px',
        flex: 'none',
        background: 'var(--accent-soft, rgba(138, 90, 43, .14))',
        color: 'var(--accent, #8a5a2b)',
      },
    }, isPdf ? 'PDF' : 'HTML') : null;

    // Only ONE item highlighted at a time: if a folder is explicitly selected, only that folder highlights;
    // otherwise the active file highlights.
    const folderActive = selectedNode && selectedNode.type === 'folder';
    const isSelectedFolder = !isFile && folderActive && selectedNode.path === node.path;
    const isCurrentFile = isFile && !folderActive && (selectedNode ? selectedNode.path === node.path : node.path === cur);
    const btn = h('button', {
      type: 'button', role: 'treeitem',
      class: `node${isCurrentFile ? ' current' : ''}${isSelectedFolder ? ' selected-folder' : ''}${!isFile && openFolders.has(node.path) ? ' open' : ''}`,
      'aria-expanded': isFile ? null : String(openFolders.has(node.path)),
      'aria-selected': String(isFile ? isCurrentFile : isSelectedFolder),
      draggable: desk ? 'true' : null,
      dataset: { path: node.path, type: node.type, ...(isPdf ? { ext: 'pdf' } : isHtml ? { ext: 'html' } : {}) },
    },
    isFile ? icon('doc') : icon('chevron', 'ic chev'),
    isFile ? null : icon('folder'),
    h('span', { class: 'name' }, isFile ? docTitle(node.name) : node.name),
    viewerBadge,
    isFile && node.locked ? h('span', { class: 'lock-mark', title: 'Locked document', role: 'img', 'aria-label': 'Locked' }, '🔒') : null,
    !desk && on ? h('i', { class: 'on', title: 'Used by AI prompts' }) : null,
    h('span', { class: 'w' }, node.words ? node.words.toLocaleString('en') : ''),
    aiSwitch);
    longPress(btn, (ev) => {
      if (ev && isDesktopViewport()) openContextMenu(node, ev.clientX, ev.clientY);
      else menu(node);
    }, () => {
      if (isFile) {
        selectedNode = { path: node.path, type: 'file', name: node.name, locked: !!node.locked };
        selectedFolder = fs.parent(node.path);
        opts.open(node.path);
        if (!el.classList.contains('desk-docked')) api.close();
        else render();
      } else {
        selectedNode = { path: node.path, type: 'folder', name: node.name, locked: false };
        selectedFolder = node.path;
        if (openFolders.has(node.path)) openFolders.delete(node.path); else openFolders.add(node.path);
        saveOpen();
        render();
        opts.onFolderSelect?.(node.path, node.files === 0);
      }
    });
    if (desk) {
      btn.addEventListener('dragstart', (e) => {
        if (e.target && e.target.closest?.('.desk-ai-switch')) { e.preventDefault(); return; }
        closeContextMenu();
        closeSortPop();
        dragPath = node.path;
        btn.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', node.path);
        }
      });
      btn.addEventListener('dragend', () => {
        dragPath = null;
        btn.classList.remove('dragging');
        clearDropMarks();
      });
      btn.addEventListener('dragover', (e) => {
        if (!dragPath) return;
        const z = dropZone(e, btn, !isFile);
        if (!canDropOn(dragPath, node.path, z)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        clearDropMarks();
        btn.classList.add(`drop-${z}`);
      });
      btn.addEventListener('dragleave', () => {
        btn.classList.remove('drop-before', 'drop-after', 'drop-into');
      });
      btn.addEventListener('drop', (e) => {
        if (!dragPath) return;
        e.preventDefault();
        e.stopPropagation();
        const z = dropZone(e, btn, !isFile);
        performDrop(node, z);
      });
    }
    const wrap = h('div', {}, btn);
    if (!isFile && openFolders.has(node.path)) {
      const sortedKids = sortNodes(node.children);
      wrap.append(h('div', { class: 'kids', role: 'group' }, sortedKids.map((c) => row(c, depth + 1, selSet))));
    }
    return wrap;
  }

  function augmentViewerFiles(nodes, folderRel) {
    const out = (nodes || []).map((n) => (
      n.type === 'folder' ? { ...n, children: augmentViewerFiles(n.children, n.path) } : n
    ));
    const existing = new Set(out.map((n) => n.name));
    const dir = folderRel ? `${pid}/${folderRel}` : pid;
    const extras = [];
    for (const e of fs.list(dir)) {
      if (e.name.startsWith('.') || e.kind !== 'file' || existing.has(e.name)) continue;
      if (isViewerFile(e.name)) {
        extras.push({
          name: e.name,
          path: folderRel ? `${folderRel}/${e.name}` : e.name,
          type: 'file',
          words: 0,
          locked: false,
        });
      }
    }
    if (extras.length) {
      extras.sort((a, b) => naturalCollator.compare(a.name, b.name));
      out.push(...extras);
    }
    return out;
  }

  async function deleteSelected() {
    let target = selectedNode;
    if (!target) {
      const cur = opts.current();
      if (cur && fs.exists(`${pid}/${cur}`)) {
        target = { path: cur, type: 'file', name: cur.split('/').pop(), locked: L.isLocked(pid, cur) };
      }
    }
    if (!target || !fs.exists(`${pid}/${target.path}`)) {
      toast('Select a file or folder first.');
      return;
    }
    const isFile = target.type === 'file';
    const label = isFile ? docTitle(target.name) : target.name;
    const ok = await confirmSheet(`Delete "${label}"?`, `${isFile && target.locked ? 'It is locked. ' : ''}It goes to the project's trash; you can restore it from there.`, { ok: 'Delete', danger: true });
    if (!ok) return;
    try {
      await L.deleteNode(pid, target.path);
      if (selectedFolder === target.path || selectedFolder.startsWith(target.path + '/')) selectedFolder = '';
      selectedNode = null;
      opts.deleted(target.path);
      render();
      toast('Moved to the trash.');
    } catch (e) { toast(e.message, 'error'); }
  }

  function render() {
    if (el.isConnected) wasConnected = true;
    syncDeskChrome();
    const t = L.tree(pid);
    titleB.textContent = t.title;
    titleS.textContent = fmtWords(t.words);
    deskSummary.textContent = `${t.words.toLocaleString('en')} words in ${t.files} document${t.files === 1 ? '' : 's'}`;
    const selSet = new Set(selectedDocs(pid));
    const topKids = sortNodes(augmentViewerFiles(t.children, ''));
    tree.replaceChildren(...(topKids.length ? topKids.map((n) => row(n, 0, selSet))
      : [h('p', { class: 'empty small' }, 'No documents yet. Add one below.')]));
    // the open document's folders stay open
    const cur = opts.current();
    if (cur && cur.includes('/')) {
      let changed = false;
      const parts = cur.split('/');
      for (let i = 1; i < parts.length; i++) { const f = parts.slice(0, i).join('/'); if (!openFolders.has(f)) { openFolders.add(f); changed = true; } }
      if (changed) { saveOpen(); render(); }
    }
  }

  async function newFolder(parent) {
    const name = await ask('New folder', { label: 'Name', ok: 'Create' });
    if (name == null) return null;
    try {
      const rel = await L.createNode(pid, parent, 'folder', name);
      if (parent) openFolders.add(parent);
      openFolders.add(rel);
      saveOpen();
      selectedFolder = rel;
      render();
      opts.onFolderSelect?.(rel, true);
      return rel;
    } catch (e) { toast(e.message, 'error'); return null; }
  }

  async function newItem(kind, parent) {
    if (kind === 'file' && opts.onQuickAction) {
      opts.onQuickAction('document', parent);
      return;
    }
    if (kind === 'folder') { await newFolder(parent); return; }
    const name = await ask('New document', { label: 'Name', ok: 'Create' });
    if (name == null) return;
    try {
      const rel = await L.createNode(pid, parent, kind, name);
      if (parent) { openFolders.add(parent); saveOpen(); }
      render();
      opts.open(rel); api.close();
    } catch (e) { toast(e.message, 'error'); }
  }

  function menu(node) {
    const isFile = node.type === 'file';
    const parent = isFile ? (node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : '') : node.path;
    const on = isFile && selectedDocs(pid).includes(node.path);
    actionSheet(isFile ? docTitle(node.name) : node.name, [
      ...(isFile && opts.openSplit && el.classList.contains('desk-docked')
        ? [{ label: 'Open in Split View', icon: 'doc', run: () => opts.openSplit(node.path) }] : []),
      { label: 'Rename', icon: 'edit', run: async () => {
        const n = await ask('Rename', { value: isFile ? docTitle(node.name) : node.name, ok: 'Rename' });
        if (n == null) return;
        try {
          const nr = await L.renameNode(pid, node.path, n);
          if (selectedFolder === node.path) selectedFolder = nr;
          else if (selectedFolder.startsWith(node.path + '/')) selectedFolder = nr + selectedFolder.slice(node.path.length);
          opts.renamed(node.path, nr);
          render();
        } catch (e) { toast(e.message, 'error'); }
      } },
      { label: 'Duplicate', icon: 'doc', run: async () => {
        try {
          const nr = await L.duplicateNode(pid, node.path);
          render();
          toast(`Copied as "${isFile ? docTitle(nr.split('/').pop()) : nr.split('/').pop()}".`);
        } catch (e) { toast(e.message, 'error'); }
      } },
      { label: 'Move to folder…', icon: 'folder', run: () => moveTo(node) },
      { label: isFile ? 'New document next to it' : 'New document in this folder', icon: 'plus', run: () => newItem('file', parent) },
      { label: isFile ? 'New folder next to it' : 'New folder in this folder', icon: 'folder', run: () => newItem('folder', parent) },
      ...(isFile ? [] : [{ label: 'Import…', icon: 'down', run: () => startImport(pid, node.path) }]),
      ...jobItems({ path: node.path, type: isFile ? 'file' : 'folder' }),
      ...(isFile && !isPdfFile(node.name) ? [{ label: on ? 'Stop using in AI prompts' : 'Use in AI prompts', icon: 'spark', run: async () => { await setSelected(pid, node.path, !on); render(); toast(on ? 'No longer sent with prompts.' : 'Sent with prompts that use {{selected_documents}}.'); } }] : []),
      { label: 'Move up', icon: 'up', run: async () => { await L.shiftNode(pid, node.path, -1); render(); } },
      { label: 'Move down', icon: 'down', run: async () => { await L.shiftNode(pid, node.path, 1); render(); } },
      ...(isFile ? [] : [{ label: 'Sort A to Z', icon: 'list', run: () => sortHere(node.path) }, ...undoItem(node.path)]),
      { label: 'Delete', icon: 'trash', danger: true, run: async () => {
        const ok = await confirmSheet(`Delete "${isFile ? docTitle(node.name) : node.name}"?`, `${isFile && node.locked ? 'It is locked. ' : ''}It goes to the project's trash; you can restore it from there.`, { ok: 'Delete', danger: true });
        if (!ok) return;
        try {
          await L.deleteNode(pid, node.path);
          if (selectedFolder === node.path || selectedFolder.startsWith(node.path + '/')) selectedFolder = '';
          opts.deleted(node.path);
          render();
          toast('Moved to the trash.');
        } catch (e) { toast(e.message, 'error'); }
      } },
    ]);
  }

  /** Sort a folder's items A to Z (folders first, numbers in number order). The order from before is kept on this
   *  phone, so the folder's menu offers "Undo Sort A to Z" (lion test round: "How do I UNSORT the folder"). */
  const undoKey = (rel) => `sort_undo:${pid}:${rel}`;
  async function sortHere(rel) {
    try {
      const { before } = await L.sortFolder(pid, rel);
      await fs.kvSet(undoKey(rel), before);
      render();
      toast((rel ? `"${rel.split('/').pop()}" sorted A to Z.` : 'Sorted A to Z.') + ' Press and hold it → Undo Sort A to Z puts your own order back.');
    } catch (e) { toast(e.message, 'error'); }
  }
  function undoItem(rel) {
    const before = fs.kvGet(undoKey(rel), null);
    return Array.isArray(before) ? [{ label: 'Undo Sort A to Z', icon: 'back', run: async () => {
      try { await L.restoreOrder(pid, rel, before); await fs.kvSet(undoKey(rel), null); render(); toast('Your own order is back.'); } catch (e) { toast(e.message, 'error'); }
    } }] : [];
  }

  /** Move to folder…: the project's folders (not the item itself or what is inside it); the same file moves (also on Drive). */
  function moveTo(node) {
    const isFile = node.type === 'file';
    const here = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : '';
    const targets = L.folders(pid).filter((f) => isFile || (f !== node.path && !f.startsWith(node.path + '/')));
    const s = sheet({
      title: `Move "${isFile ? docTitle(node.name) : node.name}" to…`,
      body: h('div', { class: 'list move-list' }, targets.map((f) => h('button', { type: 'button', class: 'item move-target', dataset: { folder: f }, disabled: f === here,
        onclick: async () => {
          s.close('done');
          try {
            const nr = await L.moveNode(pid, node.path, f);
            if (f) { openFolders.add(f); saveOpen(); }
            opts.renamed(node.path, nr);
            render();
            toast(`Moved to ${f ? `"${f.split('/').pop()}"` : 'the top of the project'}.`);
          } catch (e) { toast(e.message, 'error'); }
        } },
      icon('folder'),
      h('div', { class: 't', style: { paddingLeft: `${(f ? f.split('/').length - 1 : 0) * 14}px` } },
        h('b', {}, f ? f.split('/').pop() : 'Top of the project'), f === here ? h('span', {}, 'It is here now') : null)))),
    });
  }

  function showTrash() {
    const items = L.trashList(pid);
    const s = sheet({
      title: 'Recycle bin',
      body: items.length ? h('div', { class: 'list' }, items.map((t) => h('button', { type: 'button', class: 'item', onclick: async () => {
        s.close('done');
        try { const rel = await L.trashRestore(pid, t.id); render(); toast(`Restored as "${docTitle(rel.split('/').pop())}".`); } catch (e) { toast(e.message, 'error'); }
      } }, h('div', { class: 't' }, h('b', {}, docTitle(t.path.split('/').pop())), h('span', {}, `${t.path} · deleted ${t.deleted.slice(0, 16).replace('T', ' ')}`)), h('span', { class: 'tag' }, 'Restore'))))
        : h('p', { class: 'muted' }, 'The recycle bin is empty.'),
    });
  }

  // ---------- opening, closing, dragging ----------
  let dragX0 = null, dragOpen0 = false;
  const W = () => el.getBoundingClientRect().width || 320;
  const api = {
    el, shade, refresh: render, isOpen: () => isOpen,
    selectedFolder: () => (selectedFolder && fs.isFolder(`${pid}/${selectedFolder}`) ? selectedFolder : ''),
    selectFolder(path) {
      selectedFolder = path || '';
      selectedNode = selectedFolder ? { path: selectedFolder, type: 'folder', name: selectedFolder.split('/').pop(), locked: false } : null;
      if (selectedFolder) { openFolders.add(selectedFolder); saveOpen(); }
      render();
    },
    newFolder,
    showTrash,
    open() {
      if (isOpen) return;
      render();
      isOpen = true;
      el.classList.add('open'); shade.classList.add('open'); el.setAttribute('aria-hidden', 'false');
      document.activeElement?.blur?.();
      if (opts.onOpen) opts.onOpen();
      backChanged();   // one Back step fewer while the binder is open
      // scroll only the binder's own list to the open document (scrollIntoView could also move the whole screen on a
      // phone while the keyboard closes, pushing the Document / Folder buttons out of sight)
      setTimeout(() => {
        const n = tree.querySelector('.node.current');
        if (!n) return;
        const t = tree.getBoundingClientRect(), r = n.getBoundingClientRect();
        tree.scrollTop += (r.top - t.top) - (t.height - r.height) / 2;
      }, 250);
    },
    close() {
      closeAddPop();
      closeImpPop();
      closeContextMenu();
      closeSortPop();
      if (!isOpen) return;
      isOpen = false;
      el.classList.remove('open'); shade.classList.remove('open'); el.setAttribute('aria-hidden', 'true');
      el.style.transform = ''; shade.style.opacity = '';
      if (opts.onClose) opts.onClose();
      backChanged();
    },
    dragStart(x) { dragX0 = x; dragOpen0 = isOpen; if (!isOpen) render(); el.classList.add('dragging'); shade.classList.add('dragging'); },
    dragMove(x) {
      if (dragX0 == null) return;
      const w = W();
      const off = Math.max(-w, Math.min(0, (dragOpen0 ? 0 : -w) + (x - dragX0)));
      el.style.transform = `translateX(${off}px)`;
      shade.style.opacity = String(1 + off / w);
      shade.style.pointerEvents = 'auto';
    },
    dragEnd(x) {
      if (dragX0 == null) return;
      const dx = x - dragX0;
      dragX0 = null;
      el.classList.remove('dragging'); shade.classList.remove('dragging');
      el.style.transform = ''; shade.style.opacity = ''; shade.style.pointerEvents = '';
      if (dragOpen0 ? dx > -60 : dx > 60) { isOpen = false; api.open(); } else { isOpen = true; api.close(); }
    },
  };
  // swipe left on the open drawer closes it
  let sx = null;
  el.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (sx == null) return;
    const dx = e.touches[0].clientX - sx;
    if (dx < -12 && el.dataset.drag !== '1') { el.dataset.drag = '1'; api.dragStart(sx); }
    if (el.dataset.drag === '1') api.dragMove(e.touches[0].clientX);
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (el.dataset.drag === '1') { el.dataset.drag = ''; api.dragEnd(e.changedTouches[0].clientX); }
    sx = null;
  });
  return api;
}

/** Tap runs onTap; pressing ~0.5 s (without moving) runs onLong. Right-click also counts as a long press. */
export function longPress(el, onLong, onTap) {
  // One press opens the menu once. The phone's own long-press (contextmenu) can come before or after the timer
  // (Android's long-press time is often shorter than 480 ms): whichever comes first opens it, the other is ignored.
  // Before (17 Nov 2026) the menu could open twice, one over the other, so after Delete the second one stayed on screen.
  // A late contextmenu (after the finger lifted) within a second of the menu opening is the same press: ignored too.
  let t = null, fired = false, touching = false, x0 = 0, y0 = 0, firedAt = 0;
  const long = () => { if (fired) return; fired = true; firedAt = Date.now(); if (t) { clearTimeout(t); t = null; } navigator.vibrate?.(12); onLong(); };
  el.addEventListener('touchstart', (e) => {
    fired = false; touching = true; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    t = setTimeout(() => { t = null; long(); }, 480);
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (t && (Math.abs(e.touches[0].clientX - x0) > 10 || Math.abs(e.touches[0].clientY - y0) > 10)) { clearTimeout(t); t = null; }
  }, { passive: true });
  const end = () => { touching = false; if (t) { clearTimeout(t); t = null; } };
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
  el.addEventListener('click', (e) => { if (fired) { e.preventDefault(); fired = false; return; } onTap(); });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (touching) { long(); return; }   // during a touch press: once
    if (Date.now() - firedAt < 1000) return;   // the same press, reported after the finger lifted
    onLong(e);                          // a mouse right-click (desktop browser)
  });
}
