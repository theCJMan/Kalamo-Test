// Widescreen Desktop PWA Shell (B4.0 Phase A, branch hawk):
// On viewports >= 960px, upgrades the mobile PWA into a 3-pane desktop studio:
//   1. Persistent, resizable Left Binder column (with Collapse toggle + Ctrl+\).
//   2. Persistent Desktop Top Formatting Toolbar (Bold, Italic, Underline, H1-H3, Lists, Align, Font, Insert, Tools).
//   3. Side-by-side Split View reference pane (with doc picker, Swap, Copy, draggable splitter, Ctrl+Shift+S).
//   4. Docked Right AI Chat pane (automatically docks .chat-screen on desktop with drag-resize & Full-screen toggle).
//   5. Desktop keyboard shortcuts (Ctrl+F, Ctrl+Shift+L/E/R/J, Ctrl+\, Ctrl+Shift+S, Ctrl+Shift+C, Ctrl+Shift+M).
//   6. One-click "Install App" button when Chrome/Edge offers PWA installation.
//   7. Markdown Source View toggle (</> MD) & anchored Table Insert/Edit popover.
// On viewports < 960px, stays completely dormant so the phone layout and tests are 100% unchanged.

import { h, icon, toast, docTitle, button, ask, go, fmtWords, countWords, debounce } from './util.js';
import * as L from './library.js';
import * as fs from './vfs.js';
import { markdownToElement } from '../vendor/kalamo-editor.js';
import { openChat, closeChat } from './chat.js';
import { toolOn } from './settings.js';
import { mountDesktopPaletteBar } from './palette_bar.js';
import { openMobileWorkCheck, closeWorkCheck } from './workcheck_ui.js';

const DESK_MQ = '(min-width: 960px)';
const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(DESK_MQ) : { matches: false, addEventListener() {} };

export function isDesktopViewport() {
  return !!mq.matches;
}

let desktopInitDone = false;
export function initDesktopMode() {
  if (desktopInitDone) return;
  desktopInitDone = true;
  const sync = () => {
    const on = isDesktopViewport();
    document.body.classList.toggle('is-desktop', on);
    window.dispatchEvent(new CustomEvent('kalamo:desktop-mode', { detail: { desktop: on } }));
  };
  sync();
  if (mq.addEventListener) mq.addEventListener('change', sync);
  else if (mq.addListener) mq.addListener(sync);

  // Re-broadcast install prompt availability so header buttons can appear live
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    window.__kalamoInstall = e;
    window.dispatchEvent(new CustomEvent('kalamo:install-ready'));
  });
  addEventListener('appinstalled', () => {
    window.__kalamoInstall = null;
    window.dispatchEvent(new CustomEvent('kalamo:install-ready'));
    toast('Kalamo Bhala installed as a desktop app.');
  });
}

/** One-click "Install App" button shown on desktop browsers when Chrome/Edge offers PWA install. */
export function createInstallButton() {
  const btn = h('button', {
    type: 'button',
    class: 'desk-install-btn hidden',
    title: 'Install Kalamo Bhala as a standalone app on this computer',
    onclick: async () => {
      const ev = window.__kalamoInstall;
      if (!ev) return;
      try {
        ev.prompt();
        const res = await ev.userChoice;
        if (res && res.outcome === 'accepted') {
          window.__kalamoInstall = null;
          paint();
        }
      } catch (err) {
        toast(`Could not start install: ${err.message}`, 'error');
      }
    },
  }, icon('down', 'ic tiny'), h('span', {}, 'Install App'));

  const paint = () => {
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone;
    btn.classList.toggle('hidden', !window.__kalamoInstall || !!standalone);
  };
  paint();
  const onReady = () => {
    if (!btn.isConnected && btn.dataset.seen) {
      window.removeEventListener('kalamo:install-ready', onReady);
      return;
    }
    if (btn.isConnected) btn.dataset.seen = '1';
    paint();
  };
  window.addEventListener('kalamo:install-ready', onReady);
  return btn;
}

/** Attach a horizontal drag-to-resize splitter to `col` (left or right). */
function makeSplitter(col, { side = 'left', min = 200, max = 560, storageKey = null } = {}) {
  const handle = h('div', { class: 'desk-splitter', role: 'separator', 'aria-orientation': 'vertical', title: 'Drag to resize' });
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = col.getBoundingClientRect().width;
    document.body.classList.add('desk-resizing');
    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const minW = typeof min === 'function' ? min() : min;
      const maxW = typeof max === 'function' ? max() : max;
      const hi = Math.max(minW, maxW);
      const next = Math.max(minW, Math.min(hi, side === 'left' ? startW + dx : startW - dx));
      col.style.width = `${Math.round(next)}px`;
    };
    const onUp = () => {
      document.body.classList.remove('desk-resizing');
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      if (storageKey) {
        const minW = typeof min === 'function' ? min() : min;
        const w = Math.round(col.getBoundingClientRect().width);
        if (w >= minW) fs.kvSet(storageKey, w);
      }
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  });
  return handle;
}

const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
const ZOOM_MIN = ZOOM_STEPS[0];
const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];
function clampZoom(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 100;
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(n)));
}

/**
 * Independent single-pane zoom control (− 100% +, 50%–200%, LDA steps, Ctrl+Wheel on wheelEls).
 * Click or double-click the % button to reset to 100%.
 */
function makeZoomControl({ cls, storageKey, label, wheelEls = [], onApply }) {
  let pct = clampZoom(fs.kvGet(storageKey, 100));
  const outBtn = h('button', {
    type: 'button',
    class: 'desk-zoom-btn',
    dataset: { zoom: 'out' },
    title: `Zoom out ${label} (or Ctrl + scroll)`,
    'aria-label': `Zoom out ${label}`,
    onmousedown: (e) => e.preventDefault(),
    onclick: () => step(-1),
  }, '−');
  const pctBtn = h('button', {
    type: 'button',
    class: 'desk-zoom-pct',
    dataset: { zoom: 'reset' },
    title: `Click to reset ${label} zoom to 100%`,
    'aria-label': `${label} zoom percentage (click to reset to 100%)`,
    onmousedown: (e) => e.preventDefault(),
    onclick: () => set(100),
    ondblclick: () => set(100),
  }, `${pct}%`);
  const inBtn = h('button', {
    type: 'button',
    class: 'desk-zoom-btn',
    dataset: { zoom: 'in' },
    title: `Zoom in ${label} (or Ctrl + scroll)`,
    'aria-label': `Zoom in ${label}`,
    onmousedown: (e) => e.preventDefault(),
    onclick: () => step(1),
  }, '+');
  const el = h('div', { class: `desk-zoom ${cls}`, role: 'group', 'aria-label': `${label} zoom` }, outBtn, pctBtn, inBtn);
  function set(next, persist = true) {
    pct = clampZoom(next);
    pctBtn.textContent = `${pct}%`;
    outBtn.disabled = pct <= ZOOM_MIN;
    inBtn.disabled = pct >= ZOOM_MAX;
    onApply(pct);
    if (persist) fs.kvSet(storageKey, pct);
  }
  function step(dir) {
    if (dir > 0) {
      const hi = ZOOM_STEPS.find((s) => s > pct);
      set(hi ?? ZOOM_MAX);
    } else {
      const lo = [...ZOOM_STEPS].reverse().find((s) => s < pct);
      set(lo ?? ZOOM_MIN);
    }
  }
  const onWheel = (e) => {
    if (!(e.ctrlKey || e.metaKey) || !isDesktopViewport()) return;
    e.preventDefault();
    if (!e.deltaY) return;
    step(e.deltaY < 0 ? 1 : -1);
  };
  for (const w of wheelEls) w.addEventListener('wheel', onWheel, { passive: false });
  set(pct, false);
  return {
    el,
    get: () => pct,
    set,
    step,
    destroy: () => { for (const w of wheelEls) w.removeEventListener('wheel', onWheel); },
  };
}

/** Tiny inline SVG icon helper for desktop-specific glyphs (clock, columns, panel). */
function deskSvg(pathD, cls = 'ic tiny') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', pathD);
  svg.append(p);
  return svg;
}

const DESK_FONTS = [
  ['', 'Default'],
  ['Georgia', 'Georgia'],
  ['Merriweather', 'Merriweather'],
  ['Lora', 'Lora'],
  ['Crimson Pro', 'Crimson Pro'],
  ['Inter', 'Inter'],
  ['Segoe UI', 'Segoe UI'],
  ['Arial', 'Arial'],
  ['Times New Roman', 'Times New Roman'],
  ['Courier New', 'Courier New'],
];
const DESK_SIZES = ['', '10', '11', '11.5', '12', '13', '14', '16', '18', '20', '24'];

/**
 * Mount the widescreen desktop workspace inside write.js.
 * Returns { syncToolbar(), onDocChanged(), onSaved(), openSplit(rel), closeSplit(), toggleSplit(),
 *   isSplitOpen(), getSplitRel(), setSplitViewer(nodeOrNull, title), toggleBinder(), toggleMdSource(), destroy() }.
 */
export function mountDesktopShell(opts) {
  const {
    pid, screen, headerBar, titleEl, moreBtn = null, findSlot, pageEl, wordsEl, binder, ed, S, ctx,
    openDoc, runAction, runInsert, showHistory, printDoc, shareDoc, renameDoc,
    togglePages, isPagesOn, pickFontAction, editLinkAction, toggleLock,
    dictateAction, isDictating, readAloudAction, aiAction,
    findbar, blocked, saveSoon, flush, goProjects,
    openPipeline, openSuperSearch, openShortcuts, toggleWorksheet, openGuide,
  } = opts;

  let binderCollapsed = !!fs.kvGet('desk_binder_collapsed', false);
  let tbCollapsed = !!fs.kvGet('desk_tb_collapsed', false);
  let splitRel = null;
  const splitImgUrls = new Map();

  // ---------- 0. Markdown Source View & Table Popover state ----------
  const pageHost = pageEl.querySelector('.page-host');
  let mdSourceOn = false;
  let mdDirty = false;
  let mdDocRel = null;
  const mdArea = h('textarea', {
    class: 'desk-md-source hidden',
    spellcheck: 'false',
    autocapitalize: 'off',
    'aria-label': 'Markdown source',
  });
  pageEl.append(mdArea);

  const flushMdToEditor = () => {
    if (!mdSourceOn || !mdDirty || S.locked || !S.rel || S.rel !== mdDocRel) return;
    mdDirty = false;
    ed.setMarkdown(mdArea.value);
    if (wordsEl) wordsEl.textContent = S.rel ? fmtWords(countWords(mdArea.value)) : '';
    saveSoon();
  };
  const syncMdSoon = debounce(flushMdToEditor, 250);
  mdArea.addEventListener('input', () => {
    if (!mdSourceOn || S.locked) return;
    mdDirty = true;
    if (wordsEl) wordsEl.textContent = S.rel ? fmtWords(countWords(mdArea.value)) : '';
    syncMdSoon();
  });
  mdArea.addEventListener('blur', () => {
    syncMdSoon.flush();
    flushMdToEditor();
  });

  function enterMdSource() {
    if (!isDesktopViewport() || !S.rel) return;
    closeTablePopover();
    paletteBar.setDomain(null);
    mdSourceOn = true;
    mdDirty = false;
    mdDocRel = S.rel;
    mdArea.value = ed.getMarkdown();
    mdArea.readOnly = !!S.locked;
    if (pageHost) pageHost.classList.add('hidden');
    mdArea.classList.remove('hidden');
    syncToolbar();
    mdArea.focus();
  }

  function exitMdSource({ flushToEditor = true, focusEditor = true } = {}) {
    if (!mdSourceOn) return;
    if (flushToEditor) {
      syncMdSoon.flush();
      flushMdToEditor();
    } else {
      mdDirty = false;
    }
    mdSourceOn = false;
    mdDocRel = null;
    mdArea.classList.add('hidden');
    if (pageHost) pageHost.classList.toggle('hidden', !S.rel);
    syncToolbar();
    if (focusEditor && S.rel && isDesktopViewport()) ed.focus();
  }

  function toggleMdSource() {
    if (mdSourceOn) exitMdSource({ flushToEditor: true, focusEditor: true });
    else enterMdSource();
  }

  let tablePop = null;
  let tablePopCleanup = null;
  function closeTablePopover() {
    if (tablePopCleanup) { tablePopCleanup(); tablePopCleanup = null; }
    if (tablePop) { tablePop.remove(); tablePop = null; }
    if (tbButtons.table) tbButtons.table.setAttribute('aria-expanded', 'false');
    syncToolbar();
  }

  function openTablePopover() {
    if (!isDesktopViewport() || !S.rel || mdSourceOn || blocked()) return;
    if (tablePop) { closeTablePopover(); return; }
    const a = ed.active();
    const inTable = !!a.inTable;
    const tInfo = a.table || { align: 'left', borders: true };

    const popItem = (label, onClick, { cls = '', disabled = false, title = '', active = false, badge = '' } = {}) => h('button', {
      type: 'button',
      role: 'menuitem',
      class: `desk-table-pop-item${cls ? ' ' + cls : ''}${active ? ' on' : ''}`,
      disabled,
      title: title || label,
      onmousedown: (e) => e.preventDefault(),
      onclick: () => {
        if (disabled) return;
        closeTablePopover();
        onClick();
      },
    }, h('span', {}, label), badge ? h('span', { class: 'desk-table-pop-badge' }, badge) : null);

    const execTable = (cmd) => {
      if (!S.rel || blocked()) return;
      ed.exec(cmd);
      saveSoon();
      syncToolbar();
    };

    const items = [
      popItem('Insert 3×3 table', () => { runInsert('table'); syncToolbar(); }, {
        disabled: inTable,
        title: inTable ? 'Move cursor outside current table to insert another' : 'Insert a 3×3 table',
      }),
    ];

    if (inTable) {
      const curAlign = tInfo.align || 'left';
      const bordersOn = tInfo.borders !== false;
      items.push(
        h('div', { class: 'desk-table-pop-sep', role: 'separator' }),
        h('div', { class: 'desk-table-pop-sec' }, 'Rows & columns'),
        popItem('Add row below', () => execTable('rowAfter')),
        popItem('Add column right', () => execTable('colAfter')),
        popItem('Delete row', () => execTable('delRow')),
        popItem('Delete column', () => execTable('delCol')),
        h('div', { class: 'desk-table-pop-sep', role: 'separator' }),
        h('div', { class: 'desk-table-pop-sec' }, 'Table alignment'),
        h('div', { class: 'desk-table-pop-row', role: 'group', 'aria-label': 'Table alignment' },
          [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']].map(([val, lbl]) => h('button', {
            type: 'button',
            class: `desk-table-pop-seg${curAlign === val ? ' on' : ''}`,
            'aria-pressed': String(curAlign === val),
            onmousedown: (e) => e.preventDefault(),
            onclick: () => {
              closeTablePopover();
              if (!S.rel || blocked()) return;
              ed.setTableAlign(val);
              saveSoon();
              syncToolbar();
            },
          }, lbl)),
        ),
        h('div', { class: 'desk-table-pop-sep', role: 'separator' }),
        h('div', { class: 'desk-table-pop-sec' }, 'Options'),
        popItem('Toggle header row', () => execTable('headerRow')),
        popItem('Toggle header column', () => execTable('headerCol')),
        ...(a.merge ? [popItem('Merge selected cells', () => execTable('merge'))] : []),
        ...(a.split ? [popItem('Split cell', () => execTable('split'))] : []),
        popItem('Toggle borders', () => execTable('tableBorders'), { active: bordersOn, badge: bordersOn ? 'On' : 'Off' }),
        h('div', { class: 'desk-table-pop-sep', role: 'separator' }),
        popItem('Delete table', () => execTable('delTable'), { cls: 'danger' }),
      );
    }

    tablePop = h('div', { class: 'desk-table-pop', role: 'menu', 'aria-label': 'Table options' }, ...items);
    document.body.append(tablePop);

    const anchor = tbButtons.table;
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      const popW = tablePop.offsetWidth || 230;
      const popH = tablePop.offsetHeight || 120;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - popW - 10));
      const top = r.bottom + 6 + popH > window.innerHeight - 10
        ? Math.max(8, r.top - popH - 6)
        : Math.round(r.bottom + 6);
      tablePop.style.left = `${Math.round(left)}px`;
      tablePop.style.top = `${Math.round(top)}px`;
      anchor.setAttribute('aria-expanded', 'true');
    }

    const onOutside = (e) => {
      if (!tablePop) return;
      if (tablePop.contains(e.target) || (tbButtons.table && tbButtons.table.contains(e.target))) return;
      closeTablePopover();
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeTablePopover();
      }
    };
    const onWinResize = () => closeTablePopover();
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onEsc, true);
    window.addEventListener('resize', onWinResize);
    tablePopCleanup = () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onEsc, true);
      window.removeEventListener('resize', onWinResize);
    };
    syncToolbar();
  }

  // ---------- 1. Persistent Left Binder Column ----------
  const savedBinderW = Number(fs.kvGet('desk_binder_w', 270)) || 270;
  const binderCol = h('div', { class: 'desk-binder-col', style: { width: `${Math.max(210, Math.min(460, savedBinderW))}px` } });
  const binderSplitter = makeSplitter(binderCol, { side: 'left', min: 210, max: 460, storageKey: 'desk_binder_w' });

  // ---------- 2. Persistent Desktop Formatting Ribbon (Row 3) ----------
  const tbButtons = {};
  const tbBtn = (id, label, title, onClick, extraClass = '') => {
    const b = h('button', {
      type: 'button',
      class: `desk-tb-btn${extraClass ? ' ' + extraClass : ''}`,
      title,
      'aria-label': title,
      dataset: { cmd: id },
      onmousedown: (e) => e.preventDefault(), // keep editor selection
      onclick: onClick,
    }, ...(Array.isArray(label) ? label : [label]));
    tbButtons[id] = b;
    return b;
  };
  const sep = () => h('span', { class: 'desk-tb-sep', 'aria-hidden': 'true' });

  const execFmt = (cmd) => {
    if (!S.rel || mdSourceOn || blocked()) return;
    ed.exec(cmd);
    saveSoon();
    syncToolbar();
  };

  // Inline Font Family & Font Size selectors (wired directly to ProseMirror ed.setFont / ed.setFontSize)
  const fontSelect = h('select', {
    class: 'desk-font-select',
    'aria-label': 'Font family',
    title: 'Font family (applies to selection or next typed text)',
    onchange: () => {
      if (!S.rel || mdSourceOn || blocked()) { syncToolbar(); return; }
      ed.setFont(fontSelect.value);
      saveSoon();
      syncToolbar();
    },
  }, ...DESK_FONTS.map(([val, lbl]) => h('option', { value: val }, lbl)));

  const sizeSelect = h('select', {
    class: 'desk-size-select',
    'aria-label': 'Font size',
    title: 'Font size in points (applies to selection or next typed text)',
    onchange: () => {
      if (!S.rel || mdSourceOn || blocked()) { syncToolbar(); return; }
      ed.setFontSize(sizeSelect.value);
      saveSoon();
      syncToolbar();
    },
  }, ...DESK_SIZES.map((z) => h('option', { value: z }, z ? `${z} pt` : 'Default')));

  const tbGroup = (label, ...items) => h('div', { class: 'desk-tb-group', role: 'group', 'aria-label': label }, ...items);

  const toolbar = h('div', { class: 'desk-toolbar', role: 'toolbar', 'aria-label': 'Formatting and tools' },
    // Group 1 — Text & Headings
    tbGroup('Text and headings',
      tbBtn('bold', h('b', {}, 'B'), 'Bold (Ctrl+B)', () => execFmt('bold')),
      tbBtn('italic', h('i', {}, 'I'), 'Italic (Ctrl+I)', () => execFmt('italic')),
      tbBtn('underline', h('u', {}, 'U'), 'Underline (Ctrl+U)', () => execFmt('underline')),
      tbBtn('strike', h('s', {}, 'S'), 'Strikethrough', () => execFmt('strike')),
      tbBtn('link', icon('link', 'ic tiny'), 'Add or edit link (Ctrl+K)', async () => {
        if (!S.rel || mdSourceOn || blocked()) return;
        if (editLinkAction) await editLinkAction();
        syncToolbar();
      }),
      sep(),
      tbBtn('h1', 'H1', 'Heading 1', () => execFmt('h1')),
      tbBtn('h2', 'H2', 'Heading 2', () => execFmt('h2')),
      tbBtn('h3', 'H3', 'Heading 3', () => execFmt('h3')),
    ),
    // Group 2 — Inline Font Family & Font Size
    tbGroup('Font and size',
      fontSelect,
      sizeSelect,
      tbBtn('font', 'Aa', 'More fonts and size…', () => { if (!S.rel || mdSourceOn || blocked()) return; pickFontAction(); }),
    ),
    // Group 3 — Alignment
    tbGroup('Alignment',
      tbBtn('alignLeft', icon('align-left', 'ic tiny'), 'Align left (Ctrl+Shift+L)', () => execFmt('alignLeft')),
      tbBtn('alignCenter', icon('align-center', 'ic tiny'), 'Align centre (Ctrl+Shift+E)', () => execFmt('alignCenter')),
      tbBtn('alignRight', icon('align-right', 'ic tiny'), 'Align right (Ctrl+Shift+R)', () => execFmt('alignRight')),
      tbBtn('alignJustify', icon('align-justify', 'ic tiny'), 'Justify (Ctrl+Shift+J)', () => execFmt('alignJustify')),
    ),
    // Group 4 — Lists & Breaks
    tbGroup('Lists and breaks',
      tbBtn('bulletList', '• List', 'Bullet list', () => execFmt('bullet')),
      tbBtn('orderedList', '1. List', 'Numbered list', () => execFmt('ordered')),
      tbBtn('blockquote', '❝', 'Block quote', () => execFmt('quote')),
      tbBtn('hr', '* * *', 'Insert scene break', () => execFmt('hr')),
    ),
    // Group 5 — Page & Insert Tools (Mode 1–4 & Extra Tools aware)
    tbGroup('Page and insert',
      tbBtn('pages', [icon('pages', 'ic tiny'), h('span', {}, 'Pages')], 'Page view settings', () => togglePages()),
      tbBtn('table', icon('table', 'ic tiny'), 'Table insert & edit', () => openTablePopover()),
      tbBtn('math', '∑', 'Math equation ribbon (or /math)', () => {
        if (!S.rel || mdSourceOn || blocked()) return;
        if (!ed.active().math) ed.insertMathTemplate('$1', { mode: 'block' });
        paletteBar.setDomain('math');
        saveSoon();
        syncToolbar();
      }),
      tbBtn('science', icon('science', 'ic tiny'), 'Science equation ribbon (Chemistry, Physics, Units & Diagrams)', () => {
        if (!S.rel || mdSourceOn || blocked()) return;
        if (!ed.active().math) ed.insertMathTemplate('\\ce{$1}', { mode: 'block' });
        paletteBar.setDomain('science');
        saveSoon();
        syncToolbar();
      }),
      tbBtn('workcheck', icon('grad', 'ic tiny'), 'Check Math & Science steps (Student Tutor / Teacher Marking)', () => openWorkCheckFromToolbar(), !(toolOn('math') || toolOn('sci')) ? 'hidden' : ''),
      tbBtn('graph', icon('graph', 'ic tiny'), 'Insert function graph (/drawgraph)', () => runInsert('drawgraph')),
      tbBtn('diagram', icon('diagram', 'ic tiny'), 'Insert Mermaid diagram (/diagram)', () => runInsert('diagram')),
      tbBtn('draw', icon('edit', 'ic tiny'), 'Hand-drawn sketch (/draw)', () => runInsert('draw')),
    ),
    // Group 6 — Undo / Redo & Search / Voice
    tbGroup('History, search and voice',
      tbBtn('undo', icon('undo', 'ic tiny'), 'Undo (Ctrl+Z)', () => execFmt('undo')),
      tbBtn('redo', icon('redo', 'ic tiny'), 'Redo (Ctrl+Y)', () => execFmt('redo')),
      sep(),
      tbBtn('find', icon('search', 'ic tiny'), 'Find & replace (Ctrl+F)', () => { if (S.rel) findbar.open(); }),
      tbBtn('dictate', icon('mic', 'ic tiny'), 'Dictate into document', () => {
        if (!S.rel || mdSourceOn || blocked()) return;
        if (dictateAction) dictateAction();
        syncToolbar();
      }),
      tbBtn('read', icon('speaker', 'ic tiny'), 'Read aloud', () => {
        if (!S.rel) return;
        if (readAloudAction) readAloudAction();
        else runAction('read');
      }),
    ),
  );

  function openWorkCheckFromToolbar(subject = null) {
    if (!S.rel) return;
    const sel = ed.hasSelection?.() ? ed.getSelectedMarkdown().trim() : '';
    const activeTex = ed.getActiveMathLatex?.() || '';
    openMobileWorkCheck({
      initialText: sel || activeTex || '',
      subject,
      role: 'tutor',
      onInsert: !S.locked ? (md) => { if (!blocked()) { ed.insertMarkdown(md); saveSoon(); } } : null,
    });
  }

  // Contextual Auto-Swapping Math & Science Ribbon (shares the exact same single toolbar row)
  const paletteBar = mountDesktopPaletteBar({
    toolbar,
    ed,
    blocked,
    saveSoon,
    runInsert,
    openDictate: (domain) => runInsert(domain === 'science' ? 'dictatescience' : 'dictatemath'),
    openGuide: (key) => {
      const norm = (key === 'sciguide' || key === 'sci' || key === 'science') ? 'sciguide' : 'mathguide';
      if (typeof openGuide === 'function') openGuide(norm);
      else runInsert(norm);
    },
    canEdit: () => isDesktopViewport() && !!S.rel && !S.locked && !mdSourceOn,
    onDomainChange: () => applyToolbarCollapse(),
  });

  // Compact Toolbar Collapse/Expand chevron (persisted in desk_tb_collapsed)
  const collapseBtn = h('button', {
    type: 'button',
    class: 'desk-tb-collapse',
    dataset: { cmd: 'tbCollapse' },
    'data-palette-ui': '1',
    'aria-expanded': String(!tbCollapsed),
    title: 'Collapse or expand the formatting toolbar',
    onmousedown: (e) => e.preventDefault(),
    onclick: () => {
      tbCollapsed = !tbCollapsed;
      fs.kvSet('desk_tb_collapsed', tbCollapsed);
      applyToolbarCollapse();
    },
  }, tbCollapsed ? '▾ Toolbar' : '▴');
  toolbar.append(collapseBtn);

  function applyToolbarCollapse() {
    toolbar.classList.toggle('collapsed', tbCollapsed);
    collapseBtn.setAttribute('aria-expanded', String(!tbCollapsed));
    const dom = toolbar.dataset.domain;
    collapseBtn.textContent = tbCollapsed
      ? (dom === 'science' ? '▾ Science toolbar' : dom === 'math' ? '▾ Math toolbar' : '▾ Toolbar')
      : '▴';
    if (tbCollapsed) {
      paletteBar.closePopover();
      if (tablePop) closeTablePopover();
    }
  }
  applyToolbarCollapse();

  // ---------- 3. Side-by-Side Split View Reference Pane (T4.1 + T4.2 right zoom) ----------
  const SPLIT_EMPTY_TITLE = 'Click a document in the Binder to view it here';
  let splitOpen = false;
  let splitCustomMode = false;
  const splitTitleEl = h('span', { class: 'desk-split-title is-empty', title: SPLIT_EMPTY_TITLE }, SPLIT_EMPTY_TITLE);
  const splitBody = h('div', { class: 'desk-split-body' });
  const splitSwapBtn = h('button', {
    type: 'button', class: 'desk-mini-btn', title: 'Swap with active document',
    onclick: () => {
      if (!splitRel || !S.rel) return;
      const prevMain = S.rel;
      const nextMain = splitRel;
      openDoc(nextMain);
      openSplit(prevMain);
    },
  }, '⇄ Swap');
  const splitPane = h('aside', { class: 'desk-split hidden', 'aria-label': 'Split view reference document' });
  const rightZoom = makeZoomControl({
    cls: 'desk-right-zoom',
    storageKey: 'desk_right_zoom',
    label: 'reference pane',
    wheelEls: [splitPane],
    onApply: (pct) => {
      splitPane.style.setProperty('--desk-right-zoom', String(pct / 100));
      splitBody.dataset.zoom = String(pct);
    },
  });
  const splitHead = h('div', { class: 'desk-split-head' },
    h('span', { class: 'desk-split-badge' }, 'Reference'),
    splitTitleEl,
    rightZoom.el,
    splitSwapBtn,
    h('button', {
      type: 'button', class: 'desk-mini-btn', title: 'Close split view', 'aria-label': 'Close split view',
      onclick: () => closeSplit(),
    }, '✕'),
  );
  const rightDockSlot = h('div', { class: 'desk-right-dock-slot hidden' });
  splitPane.append(splitHead, splitBody, rightDockSlot);
  const savedSplitW = Number(fs.kvGet('desk_split_w', 420)) || 420;
  const initMaxSplit = Math.max(220, Math.round((window.innerWidth || 1366) * 0.75));
  splitPane.style.width = `${Math.max(220, Math.min(initMaxSplit, savedSplitW))}px`;
  const splitSplitter = makeSplitter(splitPane, {
    side: 'right',
    min: 220,
    max: () => {
      const wsW = workspace ? workspace.getBoundingClientRect().width : window.innerWidth;
      const panesW = editorPanes ? editorPanes.getBoundingClientRect().width : wsW;
      const byWorkspace = Math.round((wsW || window.innerWidth) * 0.75);
      const byPanes = Math.max(220, Math.round((panesW || wsW || window.innerWidth) - 220));
      return Math.max(220, Math.min(byWorkspace, byPanes));
    },
    storageKey: 'desk_split_w',
  });
  splitSplitter.classList.add('hidden');

  function clearSplitImages() {
    for (const u of splitImgUrls.values()) URL.revokeObjectURL(u);
    splitImgUrls.clear();
  }

  function setSplitTitle(text, isEmpty = false) {
    const label = text || SPLIT_EMPTY_TITLE;
    splitTitleEl.textContent = label;
    splitTitleEl.title = label;
    splitTitleEl.classList.toggle('is-empty', !!isEmpty);
  }

  function renderSplit(rel) {
    clearSplitImages();
    splitCustomMode = false;
    splitBody.classList.remove('has-viewer');
    splitRel = rel || null;
    if (!splitRel) {
      setSplitTitle(SPLIT_EMPTY_TITLE, true);
      splitSwapBtn.disabled = true;
      splitBody.replaceChildren(h('p', { class: 'muted small' }, 'Click any document in the Binder to read it beside your draft.'));
      return;
    }
    setSplitTitle(docTitle(splitRel.split('/').pop()), false);
    splitSwapBtn.disabled = !S.rel;
    const md = L.readDoc(pid, splitRel);
    if (md == null) {
      splitBody.replaceChildren(h('p', { class: 'muted small' }, 'Document not found.'));
      return;
    }
    const frag = markdownToElement(md);
    // Resolve project images in the reference pane
    for (const img of frag.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      if (!src || /^(?:https?:|data:|blob:)/i.test(src)) continue;
      const e = L.pictureEntry(pid, splitRel, src);
      if (e && e.blob) {
        if (!splitImgUrls.has(e.path)) splitImgUrls.set(e.path, URL.createObjectURL(e.blob));
        img.src = splitImgUrls.get(e.path);
      }
    }
    splitBody.replaceChildren(frag);
    splitBody.scrollTop = 0;
  }

  // Unified Right-Hand Dock Coordinator: Split View, Chat, Gallery, AI Picture, Prompts, Models, Shortcuts & Step Checker
  // all share ONE single right pane. Docking a new window closes/hides any previously docked window (never jumps it to floating).
  let dockedTool = null; // { id, el, onReplace, onUndock }
  function replaceDockedTool() {
    if (!dockedTool) return;
    const prev = dockedTool;
    dockedTool = null;
    try {
      if (typeof prev.onReplace === 'function') prev.onReplace();
      else prev.onUndock?.('replace');
    } catch {}
    if (prev.el && prev.el.parentElement === rightDockSlot) prev.el.remove();
  }
  function dockInRightPane(id, el, { onReplace, onUndock } = {}) {
    if (!isDesktopViewport()) return false;
    if (dockedTool && dockedTool.id !== id) {
      replaceDockedTool();
    }
    dockedTool = { id, el, onReplace, onUndock };
    splitHead.classList.add('hidden');
    splitBody.classList.add('hidden');
    rightDockSlot.classList.remove('hidden');
    if (el.parentElement !== rightDockSlot) rightDockSlot.replaceChildren(el);
    splitPane.classList.add('has-docked-tool');
    splitPane.classList.remove('hidden');
    splitSplitter.classList.remove('hidden');
    syncToolbar();
    return true;
  }
  function undockFromRightPane(id) {
    if (!id || !dockedTool || dockedTool.id !== id) return;
    const cur = dockedTool;
    dockedTool = null;
    if (cur.el && cur.el.parentElement === rightDockSlot) cur.el.remove();
    rightDockSlot.classList.add('hidden');
    splitPane.classList.remove('has-docked-tool');
    splitHead.classList.remove('hidden');
    splitBody.classList.remove('hidden');
    if (!splitOpen) {
      splitPane.classList.add('hidden');
      splitSplitter.classList.add('hidden');
    }
    syncToolbar();
  }
  const rightDockApi = {
    dock: dockInRightPane,
    undock: undockFromRightPane,
    current: () => dockedTool?.id || null,
  };
  window.__KALAMO_RIGHT_DOCK__ = rightDockApi;

  function openSplit(rel) {
    if (!isDesktopViewport()) {
      toast('Split view is available on widescreen desktop displays.');
      return;
    }
    if (dockedTool) {
      replaceDockedTool();
      rightDockSlot.classList.add('hidden');
      splitPane.classList.remove('has-docked-tool');
      splitHead.classList.remove('hidden');
      splitBody.classList.remove('hidden');
    }
    const docs = L.docsInOrder(pid);
    const target = rel || docs.find((d) => d !== S.rel) || S.rel || null;
    splitOpen = true;
    splitPane.classList.remove('hidden');
    splitSplitter.classList.remove('hidden');
    renderSplit(target);
    syncToolbar();
  }

  function setSplitViewer(nodeOrNull, titleText = '') {
    if (!nodeOrNull) {
      splitCustomMode = false;
      splitBody.classList.remove('has-viewer');
      if (splitOpen && !dockedTool) renderSplit(splitRel);
      syncToolbar();
      return;
    }
    if (!isDesktopViewport()) return;
    if (dockedTool) {
      replaceDockedTool();
      rightDockSlot.classList.add('hidden');
      splitPane.classList.remove('has-docked-tool');
      splitHead.classList.remove('hidden');
      splitBody.classList.remove('hidden');
    }
    clearSplitImages();
    splitRel = null;
    splitCustomMode = true;
    splitOpen = true;
    splitPane.classList.remove('hidden');
    splitSplitter.classList.remove('hidden');
    const label = titleText || nodeOrNull.dataset?.title || nodeOrNull.getAttribute?.('data-title') || 'Preview';
    setSplitTitle(label, false);
    splitSwapBtn.disabled = true;
    splitBody.classList.add('has-viewer');
    splitBody.replaceChildren(nodeOrNull);
    syncToolbar();
  }

  function closeSplit() {
    splitOpen = false;
    splitRel = null;
    splitCustomMode = false;
    clearSplitImages();
    splitBody.classList.remove('has-viewer');
    setSplitTitle(SPLIT_EMPTY_TITLE, true);
    if (!dockedTool) {
      splitPane.classList.add('hidden');
      splitSplitter.classList.add('hidden');
    }
    syncToolbar();
  }

  function toggleSplit() {
    if (splitOpen && !dockedTool) closeSplit();
    else openSplit(null);
  }

  function isSplitOpen() {
    return splitOpen;
  }

  function getSplitRel() {
    return splitRel;
  }

  // ---------- 4. Docked, Floating & Separate-Tab AI Chat (T4.5 / B3.4) ----------
  const FLOAT_RECT_KEY = 'kalamo.deskChatFloatRect';
  let activeChatEl = null;
  let chatMode = 'docked'; // 'docked' | 'float'
  let chatFull = false;
  let chatFloatResizeObs = null;

  function toggleChat() {
    if (document.body.classList.contains('chat-on')) {
      closeChat();
    } else if (S.rel) {
      openChat(ctx());
    } else {
      toast('Open a document first.');
    }
    setTimeout(syncToolbar, 30);
  }

  function loadFloatRect() {
    try {
      const raw = sessionStorage.getItem(FLOAT_RECT_KEY);
      if (raw) return JSON.parse(raw);
    } catch { /* ignore */ }
    return null;
  }

  function saveFloatRect(chatEl) {
    if (!chatEl || !chatEl.classList.contains('desk-chat-float') || chatFull) return;
    try {
      const r = chatEl.getBoundingClientRect();
      if (r.width >= 300 && r.height >= 300) {
        sessionStorage.setItem(FLOAT_RECT_KEY, JSON.stringify({
          left: Math.round(r.left),
          top: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
        }));
      }
    } catch { /* ignore */ }
  }

  function clampFloatRect(rect, { avoidRight = false } = {}) {
    const vw = window.innerWidth || 1366;
    const vh = window.innerHeight || 860;
    const width = Math.max(340, Math.min(vw - 16, Number(rect?.width) || 440));
    const height = Math.max(360, Math.min(vh - 16, Number(rect?.height) || Math.min(600, vh - 96)));
    const maxL = Math.max(8, vw - width - 8);
    const maxT = Math.max(8, vh - height - 8);
    const rawL = Number(rect?.left);
    const rawT = Number(rect?.top);
    let left = Math.max(8, Math.min(maxL, Number.isFinite(rawL) ? rawL : vw - width - 24));
    if (avoidRight && !splitPane.classList.contains('hidden')) {
      const sr = splitPane.getBoundingClientRect();
      if (sr.width > 0 && left + width > sr.left - 8) {
        left = Math.max(16, Math.min(maxL, Math.round(sr.left - width - 16)));
      }
    }
    const top = Math.max(8, Math.min(maxT, Number.isFinite(rawT) ? rawT : 64));
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
  }

  function applyFloatRect(chatEl, rect, opts = {}) {
    const r = clampFloatRect(rect, opts);
    chatEl.style.left = `${r.left}px`;
    chatEl.style.top = `${r.top}px`;
    chatEl.style.width = `${r.width}px`;
    chatEl.style.height = `${r.height}px`;
    chatEl.style.right = 'auto';
    chatEl.style.bottom = 'auto';
  }

  function stopChatFloatObs() {
    if (chatFloatResizeObs) {
      chatFloatResizeObs.disconnect();
      chatFloatResizeObs = null;
    }
  }

  function syncChatHeadButtons(chatEl) {
    const floatBtn = chatEl?.querySelector('.desk-chat-float-btn');
    if (floatBtn) {
      const floating = chatMode === 'float' && !chatFull;
      floatBtn.textContent = floating ? 'Dock' : 'Float';
      floatBtn.title = floating ? 'Dock chat to right edge' : 'Float chat in a draggable window';
      floatBtn.setAttribute('aria-label', floating ? 'Dock chat panel' : 'Float chat window');
      floatBtn.classList.toggle('on', floating);
    }
    const expBtn = chatEl?.querySelector('.desk-chat-expand');
    if (expBtn) {
      expBtn.textContent = chatFull ? '⇥' : '⇤';
      expBtn.classList.toggle('on', chatFull);
    }
  }

  function applyChatDocked(chatEl) {
    stopChatFloatObs();
    chatMode = 'docked';
    chatFull = false;
    chatEl.classList.remove('desk-chat-float', 'desk-chat-full');
    chatEl.classList.add('desk-chat-docked');
    chatEl.style.left = '';
    chatEl.style.top = '';
    chatEl.style.right = '';
    chatEl.style.bottom = '';
    chatEl.style.width = '';
    chatEl.style.height = '';
    dockInRightPane('chat', chatEl, {
      onReplace: () => {
        if (activeChatEl === chatEl && chatMode === 'docked') {
          activeChatEl = null;
          chatMode = 'docked';
          chatFull = false;
          closeChat();
        }
      },
    });
    syncChatHeadButtons(chatEl);
  }

  function applyChatFloat(chatEl, { avoidRight = false } = {}) {
    stopChatFloatObs();
    chatMode = 'float';
    chatFull = false;
    undockFromRightPane('chat');
    if (chatEl.parentElement !== document.body) document.body.append(chatEl);
    chatEl.classList.remove('desk-chat-docked', 'desk-chat-full');
    chatEl.classList.add('desk-chat-float');
    applyFloatRect(chatEl, loadFloatRect(), { avoidRight });
    if (typeof ResizeObserver !== 'undefined') {
      chatFloatResizeObs = new ResizeObserver(() => saveFloatRect(chatEl));
      chatFloatResizeObs.observe(chatEl);
    }
    syncChatHeadButtons(chatEl);
  }

  function applyChatFull(chatEl, on) {
    chatFull = !!on;
    if (chatFull) {
      stopChatFloatObs();
      undockFromRightPane('chat');
      if (chatEl.parentElement !== document.body) document.body.append(chatEl);
      chatEl.classList.remove('desk-chat-float');
      chatEl.classList.add('desk-chat-docked', 'desk-chat-full');
      chatEl.style.left = '';
      chatEl.style.top = '';
      chatEl.style.right = '';
      chatEl.style.bottom = '';
      chatEl.style.width = '';
      chatEl.style.height = '';
      syncChatHeadButtons(chatEl);
    } else if (chatMode === 'float') {
      applyChatFloat(chatEl);
    } else {
      applyChatDocked(chatEl);
    }
  }

  function detachChatDesktop() {
    stopChatFloatObs();
    undockFromRightPane('chat');
    activeChatEl = null;
    chatMode = 'docked';
    chatFull = false;
  }

  function wireDesktopChat(chatEl) {
    chatEl.dataset.deskWired = '1';

    const head = chatEl.querySelector('.bar');
    if (head && !head.querySelector('.desk-chat-expand')) {
      const floatBtn = h('button', {
        type: 'button',
        class: 'desk-chat-head-btn desk-chat-float-btn',
        title: 'Float chat in a draggable window',
        'aria-label': 'Float chat window',
        onclick: () => {
          if (chatMode === 'float' && !chatFull) applyChatDocked(chatEl);
          else applyChatFloat(chatEl);
        },
      }, 'Float');

      const popoutBtn = h('button', {
        type: 'button',
        class: 'icon-btn desk-chat-popout',
        title: 'Open AI Chat in a new browser tab',
        'aria-label': 'Open chat in new tab',
        onclick: () => {
          const url = `${location.origin}${location.pathname}#/chat/${encodeURIComponent(pid)}`;
          window.open(url, '_blank', 'noopener');
          closeChat();
        },
      }, '↗');

      const expBtn = h('button', {
        type: 'button',
        class: 'icon-btn desk-chat-expand',
        title: 'Toggle full-screen chat',
        'aria-label': 'Toggle full-screen chat',
        onclick: () => applyChatFull(chatEl, !chatFull),
      }, '⇤');

      const closeBtn = head.querySelector('.chat-x') || head.lastElementChild;
      if (closeBtn) {
        head.insertBefore(floatBtn, closeBtn);
        head.insertBefore(popoutBtn, closeBtn);
        head.insertBefore(expBtn, closeBtn);
      } else {
        head.append(floatBtn, popoutBtn, expBtn);
      }

      // Draggable header bar when floating
      head.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (!chatEl.classList.contains('desk-chat-float') || chatFull) return;
        if (e.target.closest('button, a, input, select, textarea')) return;
        e.preventDefault();
        head.setPointerCapture(e.pointerId);
        const startX = e.clientX;
        const startY = e.clientY;
        const startR = chatEl.getBoundingClientRect();
        document.body.classList.add('desk-chat-dragging');
        const onMove = (ev) => {
          const curR = chatEl.getBoundingClientRect();
          const maxL = Math.max(8, window.innerWidth - curR.width - 8);
          const maxT = Math.max(8, window.innerHeight - curR.height - 8);
          const nextL = Math.max(8, Math.min(maxL, startR.left + (ev.clientX - startX)));
          const nextT = Math.max(8, Math.min(maxT, startR.top + (ev.clientY - startY)));
          chatEl.style.left = `${Math.round(nextL)}px`;
          chatEl.style.top = `${Math.round(nextT)}px`;
        };
        const onUp = () => {
          document.body.classList.remove('desk-chat-dragging');
          head.removeEventListener('pointermove', onMove);
          head.removeEventListener('pointerup', onUp);
          head.removeEventListener('pointercancel', onUp);
          saveFloatRect(chatEl);
        };
        head.addEventListener('pointermove', onMove);
        head.addEventListener('pointerup', onUp);
        head.addEventListener('pointercancel', onUp);
      });
    }

    applyChatDocked(chatEl);
  }

  function syncChat() {
    const chatEl = document.querySelector('.chat-screen:not(.desk-chat-standalone)');
    if (!chatEl) {
      if (activeChatEl) detachChatDesktop();
      syncToolbar();
      return;
    }
    activeChatEl = chatEl;
    if (isDesktopViewport()) {
      if (!chatEl.dataset.deskWired) {
        wireDesktopChat(chatEl);
      } else if (!chatEl.classList.contains('desk-chat-docked') && !chatEl.classList.contains('desk-chat-float')) {
        if (chatFull) applyChatFull(chatEl, true);
        else if (chatMode === 'float') applyChatFloat(chatEl);
        else applyChatDocked(chatEl);
      }
    }
    syncToolbar();
  }

  const onWindowResizeChat = () => {
    if (activeChatEl && activeChatEl.isConnected && activeChatEl.classList.contains('desk-chat-float') && !chatFull) {
      applyFloatRect(activeChatEl, activeChatEl.getBoundingClientRect());
    }
  };
  window.addEventListener('resize', onWindowResizeChat);

  const chatObserver = new MutationObserver(() => syncChat());
  chatObserver.observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] });

  // ---------- 5. Desktop Top Project Bar (Row 1), Document Header Bar (Row 2) & Status Bar ----------
  // Helper to open Desktop Settings directly on a tab (and optionally click an inline subview item like Prompts / Model collections)
  async function openSettingsAt(group = 'folders', subLabel = null) {
    try {
      const mod = await import('./settingsui.js');
      if (typeof mod.openDesktopSettings === 'function') {
        const modal = mod.openDesktopSettings(group);
        if (subLabel && modal && modal.dlg) {
          const hit = [...modal.dlg.querySelectorAll('button.item')].find(
            (btn) => btn.querySelector('b')?.textContent?.trim() === subLabel,
          );
          if (hit) hit.click();
        }
        return;
      }
    } catch { /* fall back to settings route */ }
    if (flush) await flush();
    if (subLabel === 'Prompts') go('#/settings/prompts');
    else if (subLabel === 'Model collections') go('#/settings/collections');
    else go(group && group !== 'folders' ? `#/settings/${group}` : '#/settings');
  }

  // 5a. Back to Projects button next to Binder toggle
  const backProjectsBtn = h('button', {
    type: 'button',
    class: 'desk-back-projects',
    title: 'Back to all projects',
    'aria-label': 'All projects',
    onclick: async () => {
      if (goProjects) await goProjects();
      else { if (flush) await flush(); go('#/'); }
    },
  }, '‹ Projects');
  if (headerBar.firstElementChild) headerBar.firstElementChild.after(backProjectsBtn);
  else headerBar.prepend(backProjectsBtn);

  // 5b. Project Name & clickable Document Name + Lock slider right inside Bar A (matching LDA owl layout — no Bar B!)
  const showBinderBtn = h('button', {
    type: 'button',
    class: 'desk-doc-icon-btn desk-show-binder-btn hidden',
    title: 'Show binder (Ctrl+\\)',
    'aria-label': 'Show binder',
    onclick: () => toggleBinder(),
  }, deskSvg('M3.5 5h17v14h-17zM9 5v14'));

  const projCrumb = h('span', { class: 'desk-crumb-proj' }, L.tree(pid).title);
  const crumbSep = h('span', { class: 'desk-crumb-sep', 'aria-hidden': 'true' }, '|');
  const docLockText = h('span', { class: 'desk-lock-label' }, 'Unlocked');
  const docLockBtn = h('button', {
    type: 'button',
    class: 'desk-lock-toggle hidden',
    role: 'switch',
    'aria-checked': 'false',
    'aria-label': 'Lock document',
    title: 'Unlocked (click to lock)',
    onclick: () => { if (toggleLock) toggleLock(); },
  },
  h('span', { class: 'desk-lock-track', 'aria-hidden': 'true' }, h('span', { class: 'desk-lock-thumb' })),
  docLockText);

  const crumbWrap = h('div', { class: 'desk-crumb' }, showBinderBtn, projCrumb, crumbSep);
  const resolvedTitle = titleEl || headerBar.querySelector('h1');
  if (resolvedTitle && resolvedTitle.parentElement === headerBar) {
    headerBar.insertBefore(crumbWrap, resolvedTitle);
    resolvedTitle.title = 'Click to rename document';
    resolvedTitle.addEventListener('click', () => {
      if (isDesktopViewport() && S.rel && renameDoc) renameDoc();
    });
    crumbWrap.append(resolvedTitle, docLockBtn);
  }
  function syncBreadcrumb() {
    const desk = isDesktopViewport();
    projCrumb.textContent = L.tree(pid).title;
    projCrumb.classList.toggle('hidden', !desk);
    crumbSep.classList.toggle('hidden', !desk || !S.rel);
    crumbWrap.classList.toggle('desk-crumb-nodoc', desk && !S.rel);
  }

  // 5c. Single Clean Bar A Right Actions (1:1 LDA): [Optional Mode 3/4] [Markdown] [Split view] | [✨ AI ▾] [Gallery] [Install] [⌨️] [⚙️]
  const topBtn = (id, ic, label, title, onClick, extraCls = '') => {
    const b = h('button', {
      type: 'button',
      class: `desk-top-btn${extraCls ? ' ' + extraCls : ''}`,
      title,
      'aria-label': title,
      dataset: { cmd: id },
      onclick: onClick,
    }, ic, label ? h('span', {}, label) : null);
    tbButtons[id] = b;
    return b;
  };

  const savedTimeEl = h('span', { class: 'desk-saved-time', role: 'status', 'aria-live': 'polite' }, '');
  const docHistBtn = h('button', {
    type: 'button',
    class: 'desk-doc-icon-btn desk-footer-hist-btn desk-tb-btn',
    dataset: { cmd: 'history' },
    title: 'Version history',
    'aria-label': 'Version history',
    onclick: () => showHistory(),
  }, icon('history', 'ic tiny'));
  tbButtons.history = docHistBtn;

  const docPipelineBtn = typeof openPipeline === 'function'
    ? topBtn('pipeline', icon('steps', 'ic tiny'), 'Chapter pipeline', 'Open Chapter pipeline', () => openPipeline(), 'desk-tb-btn desk-pipeline-btn hidden')
    : null;
  const docWorksheetBtn = typeof toggleWorksheet === 'function'
    ? topBtn('worksheet', icon('worksheet', 'ic tiny'), 'Worksheet', 'Toggle Story Worksheet', () => toggleWorksheet(), 'desk-tb-btn desk-worksheet-btn hidden')
    : null;

  const topMdBtn = topBtn('mdsource', null, 'Markdown', 'Markdown source view (Ctrl+Shift+M)', () => toggleMdSource(), 'desk-tb-btn');
  const topSplitBtn = topBtn('split', icon('columns', 'ic tiny'), 'Split view', 'Toggle side-by-side reference pane (Ctrl+Shift+S)', () => toggleSplit(), 'desk-tb-btn');

  // Unified ✨ AI ▾ dropdown menu (Run prompt, Chat, AI Picture — Prompts & Model collections live in Settings -> AI & Keys with dockable pop-out)
  let aiMenuPop = null;
  function closeAiMenu() {
    if (!aiMenuPop) return;
    aiMenuPop.remove();
    aiMenuPop = null;
    topAiMenuBtn.setAttribute('aria-expanded', 'false');
    topAiMenuBtn.classList.remove('on');
    document.removeEventListener('mousedown', onDocDownAiMenu);
    document.removeEventListener('keydown', onKeyAiMenu);
  }
  const onDocDownAiMenu = (e) => {
    if (aiMenuPop && !aiMenuPop.contains(e.target) && !topAiMenuBtn.contains(e.target)) closeAiMenu();
  };
  const onKeyAiMenu = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeAiMenu(); } };
  function openAiMenu() {
    if (aiMenuPop) { closeAiMenu(); return; }
    const items = [
      { id: 'run', icon: 'sparkle', label: 'Run prompt', run: () => { if (S.rel && !mdSourceOn && !blocked() && aiAction) aiAction(); } },
      { id: 'chat', icon: 'chat', label: 'Chat', run: () => toggleChat() },
      { id: 'picture', icon: 'image', label: 'AI Picture', run: () => runAction('image') },
    ];
    aiMenuPop = h('div', { class: 'desk-ai-menu', role: 'menu', 'aria-label': 'AI tools' },
      ...items.map((it) => h('button', {
        type: 'button',
        role: 'menuitem',
        class: 'desk-ai-menu-item',
        dataset: { aiItem: it.id },
        onclick: () => { closeAiMenu(); it.run(); },
      }, icon(it.icon, 'ic tiny'), h('span', {}, it.label))));
    document.body.append(aiMenuPop);
    const r = topAiMenuBtn.getBoundingClientRect();
    const mw = aiMenuPop.offsetWidth || 190;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8));
    aiMenuPop.style.left = `${Math.round(left)}px`;
    aiMenuPop.style.top = `${Math.round(r.bottom + 5)}px`;
    topAiMenuBtn.setAttribute('aria-expanded', 'true');
    topAiMenuBtn.classList.add('on');
    document.addEventListener('mousedown', onDocDownAiMenu);
    document.addEventListener('keydown', onKeyAiMenu);
  }

  const topAiMenuBtn = h('button', {
    type: 'button',
    class: 'desk-top-btn desk-ai-menu-btn',
    dataset: { cmd: 'ai' },
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    title: 'AI tools (Run prompt, Chat, AI Picture)',
    onclick: () => openAiMenu(),
  }, icon('sparkle', 'ic tiny'), h('span', {}, 'AI'), h('span', { class: 'desk-ai-caret', 'aria-hidden': 'true' }, '▾'));
  tbButtons.ai = topAiMenuBtn;

  const topGalleryBtn = topBtn('pictures', icon('gallery', 'ic tiny'), 'Gallery', 'All pictures in this project', () => runAction('pictures'));

  const topShortcutsBtn = typeof openShortcuts === 'function'
    ? h('button', {
      type: 'button',
      class: 'icon-btn desk-shortcuts-btn',
      dataset: { cmd: 'shortcuts' },
      'aria-label': 'Keyboard shortcuts',
      title: 'Keyboard shortcuts (Ctrl+/)',
      onclick: () => openShortcuts(),
    }, icon('keyboard'))
    : null;
  if (topShortcutsBtn) tbButtons.shortcuts = topShortcutsBtn;

  const settingsBtn = h('button', {
    type: 'button',
    class: 'icon-btn desk-settings-btn',
    'aria-label': 'Settings',
    title: 'Settings',
    onclick: () => openSettingsAt('folders'),
  }, icon('gear'));

  const installBtn = createInstallButton();
  const topActions = h('div', { class: 'desk-top-actions', role: 'group', 'aria-label': 'Workspace actions' },
    docPipelineBtn, docWorksheetBtn, topMdBtn, topSplitBtn,
    h('span', { class: 'desk-top-sep', 'aria-hidden': 'true' }),
    topAiMenuBtn, topGalleryBtn, installBtn, topShortcutsBtn, settingsBtn);

  const anchorMore = moreBtn || headerBar.lastElementChild;
  if (anchorMore && anchorMore.parentElement === headerBar) headerBar.insertBefore(topActions, anchorMore);
  else headerBar.append(topActions);

  const leftZoom = makeZoomControl({
    cls: 'desk-left-zoom',
    storageKey: 'desk_left_zoom',
    label: 'editor',
    wheelEls: [pageEl],
    onApply: (pct) => {
      pageEl.style.setProperty('--desk-left-zoom', String(pct / 100));
      if (pageHost) pageHost.dataset.zoom = String(pct);
    },
  });

  function syncDocHeader() {
    const hasDoc = !!S.rel;
    const locked = !!S.locked;
    const desk = isDesktopViewport();
    docLockBtn.classList.toggle('hidden', !desk || !hasDoc);
    docLockBtn.classList.toggle('is-locked', locked);
    docLockBtn.setAttribute('aria-checked', String(locked));
    docLockBtn.title = locked ? 'Locked (click to unlock)' : 'Unlocked (click to lock)';
    docLockText.textContent = locked ? 'Locked' : 'Unlocked';
    showBinderBtn.classList.toggle('hidden', !desk || !binderCollapsed);
  }

  function onSaved() {
    if (!S.rel) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    savedTimeEl.textContent = `Saved ${hh}:${mm}:${ss}`;
  }

  // 5e. Desktop Left Binder hint (phone .drawer-foot is hidden on desktop via CSS; Binder toolbar & footer live in binder.js)
  const binderHint = h('p', { class: 'desk-binder-hint' }, 'Right-click any item for options');
  const phoneHint = binder.el.querySelector('.drawer-hint');
  if (phoneHint) phoneHint.after(binderHint);

  // 5f. Assemble Desktop Workspace & Left Editor Footer Status Bar (matching owl e4567ff + LDA)
  const pageCountEl = wordsEl.nextElementSibling?.classList.contains('pagecount') ? wordsEl.nextElementSibling : null;
  const statusLeft = h('div', { class: 'desk-status-left' });
  const statusCenter = h('div', { class: 'desk-status-center' }, savedTimeEl, docHistBtn);
  const statusRight = h('div', { class: 'desk-status-right' }, leftZoom.el);
  const statusBar = h('footer', { class: 'desk-statusbar' }, statusLeft, statusCenter, statusRight);

  const editorPaneCol = h('div', { class: 'desk-editor-pane' }, pageEl, statusBar);
  const editorPanes = h('div', { class: 'desk-panes' }, editorPaneCol, splitSplitter, splitPane);
  const mainCol = h('div', { class: 'desk-main-col' }, toolbar, findSlot, editorPanes);
  const workspace = h('div', { class: 'desk-workspace' }, binderCol, binderSplitter, mainCol);

  // Insert workspace into screen before wordsEl, then place wordsEl & pageCountEl inside Left Editor Footer
  screen.insertBefore(workspace, wordsEl);
  statusLeft.append(wordsEl);
  if (pageCountEl) statusLeft.append(pageCountEl);

  // Sync binder placement between desktop docked column and mobile body drawer
  function applyLayoutMode() {
    const desk = isDesktopViewport();
    backProjectsBtn.classList.toggle('hidden', !desk);
    topActions.classList.toggle('hidden', !desk);
    settingsBtn.classList.toggle('hidden', !desk);
    binderHint.classList.toggle('hidden', !desk);
    syncBreadcrumb();
    syncDocHeader();
    if (desk) {
      if (moreBtn && moreBtn.parentElement !== toolbar) {
        moreBtn.classList.add('desk-tb-btn', 'desk-more-btn');
        moreBtn.title = 'Document & project actions';
        toolbar.insertBefore(moreBtn, collapseBtn);
      }
      if (binder.el.parentElement !== binderCol) {
        binderCol.append(binder.el);
      }
      binder.el.classList.add('desk-docked');
      binder.el.setAttribute('aria-hidden', String(binderCollapsed));
      binderCol.classList.toggle('collapsed', binderCollapsed);
      binderSplitter.classList.toggle('hidden', binderCollapsed);
      if (!binderCollapsed) binder.refresh();
      if (activeChatEl && activeChatEl.isConnected) {
        if (!activeChatEl.dataset.deskWired) wireDesktopChat(activeChatEl);
        else if (chatFull) applyChatFull(activeChatEl, true);
        else if (chatMode === 'float') applyChatFloat(activeChatEl);
        else applyChatDocked(activeChatEl);
      }
    } else {
      if (moreBtn && moreBtn.parentElement !== headerBar) {
        moreBtn.classList.remove('desk-tb-btn', 'desk-more-btn');
        headerBar.append(moreBtn);
      }
      binder.el.classList.remove('desk-docked');
      if (binder.el.parentElement !== document.body) {
        document.body.append(binder.el);
      }
      if (splitOpen) closeSplit();
      if (mdSourceOn) exitMdSource({ flushToEditor: true, focusEditor: false });
      closeTablePopover();
      paletteBar.setDomain(null);
      if (activeChatEl && activeChatEl.isConnected) {
        stopChatFloatObs();
        undockFromRightPane('chat');
        activeChatEl.classList.remove('desk-chat-docked', 'desk-chat-float', 'desk-chat-full');
        activeChatEl.style.width = '';
        activeChatEl.style.height = '';
        activeChatEl.style.left = '';
        activeChatEl.style.top = '';
        activeChatEl.style.right = '';
        activeChatEl.style.bottom = '';
        if (activeChatEl.parentElement !== document.body) document.body.append(activeChatEl);
      }
    }
    syncToolbar();
  }

  function toggleBinder() {
    if (!isDesktopViewport()) {
      if (binder.isOpen()) binder.close();
      else binder.open();
      return;
    }
    binderCollapsed = !binderCollapsed;
    fs.kvSet('desk_binder_collapsed', binderCollapsed);
    applyLayoutMode();
  }

  function syncToolbar() {
    if (!isDesktopViewport()) return;
    const hasDoc = !!S.rel;
    const isLocked = !!S.locked;
    const richDisabled = !hasDoc || isLocked || mdSourceOn;
    if (mdSourceOn) mdArea.readOnly = isLocked;
    syncDocHeader();

    const a = hasDoc ? ed.active() : {};
    const fmtMap = {
      bold: !!a.bold,
      italic: !!a.italic,
      underline: !!a.underline,
      strike: !!a.strike,
      link: !!a.link,
      h1: !!a.h1,
      h2: !!a.h2,
      h3: !!a.h3,
      bulletList: !!a.bullet,
      orderedList: !!a.ordered,
      blockquote: !!a.quote,
    };
    for (const [k, on] of Object.entries(fmtMap)) {
      const b = tbButtons[k];
      if (!b) continue;
      b.disabled = richDisabled;
      b.classList.toggle('on', !mdSourceOn && on);
    }

    const alignMap = { alignLeft: 'left', alignCenter: 'center', alignRight: 'right', alignJustify: 'justify' };
    for (const [k, val] of Object.entries(alignMap)) {
      const b = tbButtons[k];
      if (!b) continue;
      b.disabled = richDisabled;
      b.classList.toggle('on', !mdSourceOn && (a.align || 'left') === val);
    }

    // Inline font family & size selectors
    fontSelect.disabled = richDisabled;
    sizeSelect.disabled = richDisabled;
    if (hasDoc && ed.fontAt && !mdSourceOn) {
      const f = ed.fontAt();
      if (document.activeElement !== fontSelect) {
        const fam = f.family || '';
        const match = DESK_FONTS.find(([v]) => v && v.toLowerCase() === fam.toLowerCase());
        fontSelect.value = match ? match[0] : '';
      }
      if (document.activeElement !== sizeSelect) {
        const sz = f.size ? String(f.size) : '';
        sizeSelect.value = DESK_SIZES.includes(sz) ? sz : '';
      }
    } else {
      if (document.activeElement !== fontSelect) fontSelect.value = '';
      if (document.activeElement !== sizeSelect) sizeSelect.value = '';
    }

    for (const k of ['font', 'hr', 'math', 'science', 'graph', 'diagram', 'draw', 'table', 'dictate']) {
      if (tbButtons[k]) tbButtons[k].disabled = richDisabled;
    }
    if (tbButtons.undo) tbButtons.undo.disabled = richDisabled || !a.undo;
    if (tbButtons.redo) tbButtons.redo.disabled = richDisabled || !a.redo;
    if (tbButtons.dictate) {
      const listening = !!(isDictating && isDictating());
      tbButtons.dictate.classList.toggle('on', listening);
      tbButtons.dictate.setAttribute('aria-pressed', String(listening));
    }
    if (tbButtons.table) {
      tbButtons.table.setAttribute('aria-haspopup', 'menu');
      tbButtons.table.classList.toggle('on', !mdSourceOn && (!!a.inTable || !!tablePop));
    }
    if (tbButtons.pages) {
      const pagesOn = !!(isPagesOn ? isPagesOn() : (ed.pageInfo && ed.pageInfo().on));
      tbButtons.pages.classList.toggle('on', pagesOn);
      tbButtons.pages.setAttribute('aria-pressed', String(pagesOn));
    }
    for (const k of ['find', 'pages', 'read', 'mdsource', 'chat', 'history', 'share', 'workcheck']) {
      if (tbButtons[k]) tbButtons[k].disabled = !hasDoc;
    }
    if (tbButtons.mdsource) {
      tbButtons.mdsource.classList.toggle('on', mdSourceOn);
      tbButtons.mdsource.setAttribute('aria-pressed', String(mdSourceOn));
    }
    if (tbButtons.split) {
      tbButtons.split.classList.toggle('on', splitOpen);
      tbButtons.split.setAttribute('aria-pressed', String(splitOpen));
    }
    if (tbButtons.chat) {
      const chatOn = document.body.classList.contains('chat-on');
      tbButtons.chat.classList.toggle('on', chatOn);
      tbButtons.chat.setAttribute('aria-pressed', String(chatOn));
    }
    syncPalette();
  }

  function syncPalette() {
    if (!isDesktopViewport()) {
      paletteBar.setDomain(null);
      return;
    }
    paletteBar.syncFromEditor();
    applyToolbarCollapse();
  }

  // ---------- 6. Desktop Keyboard Shortcuts ----------
  const onKeydown = (e) => {
    if (!isDesktopViewport()) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'f' && !e.shiftKey && !e.altKey) {
      if (S.rel) { e.preventDefault(); findbar.open(); }
      return;
    }
    if (k === '\\' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      toggleBinder();
      return;
    }
    if (k === '/' && !e.shiftKey && !e.altKey && typeof openShortcuts === 'function') {
      e.preventDefault();
      openShortcuts();
      return;
    }
    if (e.shiftKey && !e.altKey) {
      if (k === 'f' && typeof openSuperSearch === 'function') { e.preventDefault(); openSuperSearch(); return; }
      if (k === 'm') { e.preventDefault(); toggleMdSource(); return; }
      if (k === 's') { e.preventDefault(); toggleSplit(); return; }
      if (k === 'c') { e.preventDefault(); toggleChat(); return; }
      if (k === 'l') { e.preventDefault(); execFmt('alignLeft'); return; }
      if (k === 'e') { e.preventDefault(); execFmt('alignCenter'); return; }
      if (k === 'r') { e.preventDefault(); execFmt('alignRight'); return; }
      if (k === 'j') { e.preventDefault(); execFmt('alignJustify'); return; }
    }
  };
  document.addEventListener('keydown', onKeydown);

  const onModeChange = () => applyLayoutMode();
  const onToggleBinder = () => toggleBinder();
  window.addEventListener('kalamo:desktop-mode', onModeChange);
  window.addEventListener('kalamo:toggle-binder', onToggleBinder);
  applyLayoutMode();

  return {
    syncToolbar,
    syncPalette,
    onSaved,
    onDocChanged() {
      closeTablePopover();
      paletteBar.setDomain(null);
      if (mdSourceOn) exitMdSource({ flushToEditor: S.rel === mdDocRel, focusEditor: false });
      savedTimeEl.textContent = '';
      syncBreadcrumb();
      syncDocHeader();
      if (isDesktopViewport() && !binderCollapsed) binder.refresh();
      if (splitOpen && splitRel && !splitCustomMode) {
        if (L.readDoc(pid, splitRel) == null) renderSplit(null);
        else {
          setSplitTitle(docTitle(splitRel.split('/').pop()), false);
          splitSwapBtn.disabled = !S.rel;
        }
      }
      syncToolbar();
    },
    openSplit,
    closeSplit,
    toggleSplit,
    isSplitOpen,
    getSplitRel,
    setSplitViewer,
    getLeftZoom: () => leftZoom.get(),
    setLeftZoom: (pct) => leftZoom.set(pct),
    getRightZoom: () => rightZoom.get(),
    setRightZoom: (pct) => rightZoom.set(pct),
    toggleBinder,
    toggleMdSource,
    destroy() {
      closeAiMenu();
      closeTablePopover();
      closeWorkCheck();
      if (dockedTool) {
        replaceDockedTool();
      }
      if (moreBtn && moreBtn.parentElement === toolbar) {
        moreBtn.classList.remove('desk-tb-btn', 'desk-more-btn');
        headerBar.append(moreBtn);
      }
      if (window.__KALAMO_RIGHT_DOCK__ === rightDockApi) delete window.__KALAMO_RIGHT_DOCK__;
      paletteBar.destroy();
      collapseBtn.remove();
      if (mdSourceOn) {
        syncMdSoon.flush();
        flushMdToEditor();
      }
      mdArea.remove();
      leftZoom.destroy();
      rightZoom.destroy();
      pageEl.style.removeProperty('--desk-left-zoom');
      splitPane.style.removeProperty('--desk-right-zoom');
      if (pageHost) delete pageHost.dataset.zoom;
      document.removeEventListener('keydown', onKeydown);
      window.removeEventListener('kalamo:desktop-mode', onModeChange);
      window.removeEventListener('kalamo:toggle-binder', onToggleBinder);
      window.removeEventListener('resize', onWindowResizeChat);
      chatObserver.disconnect();
      if (activeChatEl && activeChatEl.isConnected) {
        closeChat();
      }
      detachChatDesktop();
      clearSplitImages();
      topActions.remove();
      docLockBtn.remove();
      showBinderBtn.remove();
      binderHint.remove();
      binder.el.classList.remove('desk-docked');
    },
  };
}
