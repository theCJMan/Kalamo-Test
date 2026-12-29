// Keyboard Shortcuts Viewer & Customizer (Desktop PWA):
// Lists all Kalamo Desktop keyboard shortcuts grouped by category, allows live
// rebinding with conflict detection persisted in fs.kvSet('custom_shortcuts', map),
// and exports getShortcut(id) / matchShortcut(e, id) for unified key handling.
import { h, icon, button, toast, confirmSheet, pushLayer, popLayer } from './util.js';
import * as fs from './vfs.js';

const STYLE_ID = 'desk-sc-styles';
const KV_KEY = 'custom_shortcuts';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

export const CATEGORIES = [
  'Writing & Formatting',
  'Navigation & View',
  'AI & Search',
  'Documents & Settings',
];

export const SHORTCUTS = [
  // Writing & Formatting
  { id: 'save', category: 'Writing & Formatting', label: 'Save current document', defaultKey: 'Ctrl+S', customizable: true },
  { id: 'bold', category: 'Writing & Formatting', label: 'Bold text', defaultKey: 'Ctrl+B', customizable: false },
  { id: 'italic', category: 'Writing & Formatting', label: 'Italic text', defaultKey: 'Ctrl+I', customizable: false },
  { id: 'underline', category: 'Writing & Formatting', label: 'Underline text', defaultKey: 'Ctrl+U', customizable: false },
  { id: 'link', category: 'Writing & Formatting', label: 'Add or edit link', defaultKey: 'Ctrl+K', customizable: true },
  { id: 'undo', category: 'Writing & Formatting', label: 'Undo', defaultKey: 'Ctrl+Z', customizable: false },
  { id: 'redo', category: 'Writing & Formatting', label: 'Redo', defaultKey: 'Ctrl+Y', customizable: false },
  { id: 'align_left', category: 'Writing & Formatting', label: 'Align left', defaultKey: 'Ctrl+Shift+L', customizable: true },
  { id: 'align_center', category: 'Writing & Formatting', label: 'Align center', defaultKey: 'Ctrl+Shift+E', customizable: true },
  { id: 'align_right', category: 'Writing & Formatting', label: 'Align right', defaultKey: 'Ctrl+Shift+R', customizable: true },
  { id: 'align_justify', category: 'Writing & Formatting', label: 'Align justify', defaultKey: 'Ctrl+Shift+J', customizable: true },
  { id: 'page_break', category: 'Writing & Formatting', label: 'Insert page break', defaultKey: 'Ctrl+Enter', customizable: false },

  // Navigation & View
  { id: 'toggle_binder', category: 'Navigation & View', label: 'Toggle Binder sidebar', defaultKey: 'Ctrl+\\', customizable: true },
  { id: 'toggle_split', category: 'Navigation & View', label: 'Toggle Split View', defaultKey: 'Ctrl+Shift+S', customizable: true },
  { id: 'toggle_md_source', category: 'Navigation & View', label: 'Toggle Markdown Source View', defaultKey: 'Ctrl+Shift+M', customizable: true },
  { id: 'toggle_pages', category: 'Navigation & View', label: 'Toggle Page Layout', defaultKey: 'Ctrl+Shift+P', customizable: true },
  { id: 'shortcuts', category: 'Navigation & View', label: 'Keyboard Shortcuts', defaultKey: 'Ctrl+/', customizable: true },

  // AI & Search
  { id: 'find', category: 'AI & Search', label: 'Find in document', defaultKey: 'Ctrl+F', customizable: true },
  { id: 'find_replace', category: 'AI & Search', label: 'Find and replace', defaultKey: 'Ctrl+H', customizable: true },
  { id: 'project_search', category: 'AI & Search', label: 'Project Search & AI Super Search', defaultKey: 'Ctrl+Shift+F', customizable: true },
  { id: 'toggle_chat', category: 'AI & Search', label: 'Toggle AI Chat pane', defaultKey: 'Ctrl+Shift+C', customizable: true },
  { id: 'open_pipeline', category: 'AI & Search', label: 'Open Chapter Pipeline', defaultKey: 'Ctrl+Shift+G', customizable: true },
  { id: 'run_ai', category: 'AI & Search', label: 'Run AI prompt picker', defaultKey: 'Ctrl+Shift+A', customizable: true },

  // Documents & Settings
  { id: 'new_doc', category: 'Documents & Settings', label: 'New document', defaultKey: 'Ctrl+Alt+N', customizable: true },
  { id: 'project_restore', category: 'Documents & Settings', label: 'Project Milestones & Restore', defaultKey: 'Ctrl+Shift+H', customizable: true },
  { id: 'doc_history', category: 'Documents & Settings', label: 'Document Version History', defaultKey: 'Ctrl+Alt+H', customizable: true },
  { id: 'print', category: 'Documents & Settings', label: 'Print / Export PDF', defaultKey: 'Ctrl+P', customizable: true },
  { id: 'settings', category: 'Documents & Settings', label: 'Open Settings', defaultKey: 'Ctrl+,', customizable: true },
];

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));
const MOD_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph']);

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const css = `
.desk-sc-win {
  position: fixed; z-index: 56;
  display: flex; flex-direction: column;
  background: var(--raised, #fffdf8); color: var(--text, #2c2117);
  border: 1px solid var(--line-strong, #cdbb9f);
  border-radius: 12px; box-shadow: var(--shadow, 0 18px 50px rgba(0, 0, 0, .32));
  resize: both; overflow: hidden;
  min-width: 340px; min-height: 320px;
  max-width: calc(100vw - 16px); max-height: calc(100vh - 54px);
}
.desk-sc-win.is-docked {
  position: static !important; inset: auto !important;
  width: 100% !important; height: 100% !important;
  min-width: 0 !important; min-height: 0 !important;
  max-width: none !important; max-height: none !important;
  resize: none !important; border: 0 !important; border-radius: 0 !important;
  box-shadow: none !important; z-index: 1 !important;
}
.desk-sc-head {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 10px 10px 14px; border-bottom: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5);
  cursor: grab; user-select: none; flex: none;
}
.desk-sc-head:active { cursor: grabbing; }
.desk-sc-win.is-docked .desk-sc-head { cursor: default; }
.desk-sc-head h2 {
  margin: 0; flex: 1; font: 600 .98rem/1.25 var(--serif, Georgia, serif);
}
.desk-sc-dock-btn {
  display: inline-flex; align-items: center; gap: 5px;
  height: 28px; padding: 0 9px; border-radius: 7px;
  border: 1px solid var(--line-strong, #cdbb9f);
  background: var(--raised, #fffdf8); color: var(--text, #2c2117);
  font: 550 .78rem/1 var(--ui, sans-serif); cursor: pointer; flex: none;
}
.desk-sc-dock-btn:hover { border-color: var(--accent, #8a5a2b); background: var(--accent-soft, rgba(138, 90, 43, .14)); }
.desk-sc-filter {
  padding: 10px 18px; border-bottom: 1px solid var(--line, #e3d7c4);
  display: flex; align-items: center; gap: 10px;
}
.desk-sc-filter input {
  flex: 1; min-height: 36px; padding: 6px 12px; border-radius: 9px;
  border: 1px solid var(--line-strong, #cdbb9f); background: var(--page, #fbf7f0);
  color: var(--text, #2c2117); font-size: .88rem;
}
.desk-sc-filter input:focus {
  outline: none; border-color: var(--accent, #8a5a2b);
  box-shadow: 0 0 0 3px var(--accent-soft, rgba(138, 90, 43, .14));
}
.desk-sc-warn {
  margin: 10px 18px 0; padding: 10px 12px; border-radius: 10px;
  border: 1px solid var(--danger, #a3402a);
  background: rgba(163, 64, 42, .08); color: var(--text, #2c2117);
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  font-size: .84rem;
}
.desk-sc-warn-acts { display: flex; align-items: center; gap: 6px; }
.desk-sc-warn-acts .btn { min-height: 30px; padding: 0 11px; border-radius: 7px; font-size: .78rem; }
.desk-sc-body {
  flex: 1; overflow-y: auto; padding: 14px 18px;
  display: flex; flex-direction: column; gap: 18px;
}
.desk-sc-cat h3 {
  margin: 0 0 8px; font-size: .78rem; text-transform: uppercase; letter-spacing: .05em;
  color: var(--muted, #7a6650);
}
.desk-sc-list {
  border: 1px solid var(--line, #e3d7c4); border-radius: 11px; overflow: hidden;
  background: var(--page, #fbf7f0);
}
.desk-sc-row {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 12px; border-bottom: 1px solid var(--line, #e3d7c4);
  font-size: .88rem;
}
.desk-sc-row:last-child { border-bottom: 0; }
.desk-sc-row.recording {
  background: var(--accent-soft, rgba(138, 90, 43, .14));
}
.desk-sc-label { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; }
.desk-sc-custom-tag {
  font-size: .68rem; font-weight: 700; text-transform: uppercase; letter-spacing: .03em;
  padding: 2px 6px; border-radius: 999px;
  background: var(--accent-soft, rgba(138, 90, 43, .16)); color: var(--accent, #8a5a2b);
}
.desk-sc-kbd-wrap { display: inline-flex; align-items: center; gap: 4px; }
.desk-sc-kbd {
  display: inline-block; padding: 3px 8px; border-radius: 6px;
  border: 1px solid var(--line-strong, #cdbb9f);
  background: var(--raised, #fffdf8); color: var(--text, #2c2117);
  font: 600 .78rem/1.2 ui-monospace, "Cascadia Mono", Menlo, monospace;
  box-shadow: 0 1px 0 var(--line, #e3d7c4);
}
.desk-sc-kbd.unbound {
  border-style: dashed; color: var(--faint, #a8957d); font-weight: 500;
}
.desk-sc-kbd.listening {
  border-color: var(--accent, #8a5a2b); color: var(--accent, #8a5a2b);
  animation: desk-sc-pulse 1s ease-in-out infinite;
}
@keyframes desk-sc-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }
.desk-sc-acts { display: inline-flex; align-items: center; gap: 4px; min-width: 112px; justify-content: flex-end; }
.desk-sc-btn {
  min-height: 28px; padding: 0 9px; border-radius: 7px;
  border: 1px solid var(--line-strong, #cdbb9f); background: var(--raised, #fffdf8);
  color: var(--text, #2c2117); font-size: .76rem; font-weight: 500;
}
.desk-sc-btn:hover { border-color: var(--accent, #8a5a2b); color: var(--accent, #8a5a2b); }
.desk-sc-btn.ghost { border-color: transparent; background: transparent; color: var(--muted, #7a6650); }
.desk-sc-builtin { font-size: .74rem; color: var(--faint, #a8957d); padding-right: 4px; }
.desk-sc-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 11px 18px; border-top: 1px solid var(--line, #e3d7c4); background: var(--bg, #f6f0e5);
}
.desk-sc-foot .btn { min-height: 34px; padding: 0 15px; border-radius: 8px; font-size: .85rem; }
`;
  document.head.append(h('style', { id: STYLE_ID }, css));
}

function readOverrides() {
  try {
    const raw = fs.kvGet(KV_KEY, null);
    return raw && typeof raw === 'object' ? { ...raw } : {};
  } catch (e) {
    return {};
  }
}

async function writeOverrides(map) {
  const clean = {};
  for (const [id, val] of Object.entries(map || {})) {
    const def = BY_ID.get(id);
    if (!def || !def.customizable) continue;
    const norm = val === '' ? '' : normalizeCombo(val);
    if (norm !== normalizeCombo(def.defaultKey)) clean[id] = norm;
  }
  await fs.kvSet(KV_KEY, clean);
  return clean;
}

function normalizeKeyName(key) {
  if (!key) return '';
  if (key === ' ') return 'Space';
  if (key === 'Esc') return 'Escape';
  if (key.length === 1) return key.toUpperCase();
  if (/^f\d{1,2}$/i.test(key)) return key.toUpperCase();
  return key[0].toUpperCase() + key.slice(1);
}

/** Normalize a shortcut string like "ctrl+shift+f" -> "Ctrl+Shift+F". */
export function normalizeCombo(combo) {
  if (!combo) return '';
  const parts = String(combo).split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return '';
  let ctrl = false, alt = false, shift = false, main = '';
  for (const p of parts) {
    const lo = p.toLowerCase();
    if (lo === 'ctrl' || lo === 'control' || lo === 'cmd' || lo === 'meta' || lo === 'mod') ctrl = true;
    else if (lo === 'alt' || lo === 'option') alt = true;
    else if (lo === 'shift') shift = true;
    else main = normalizeKeyName(p);
  }
  if (!main) return '';
  const out = [];
  if (ctrl) out.push('Ctrl');
  if (alt) out.push('Alt');
  if (shift) out.push('Shift');
  out.push(main);
  return out.join('+');
}

/** Convert a KeyboardEvent to a canonical combo string, or '' if bare modifier. */
function eventToCombo(e) {
  if (!e || !e.key || MOD_KEYS.has(e.key)) return '';
  const out = [];
  if (e.ctrlKey || e.metaKey) out.push('Ctrl');
  if (e.altKey) out.push('Alt');
  if (e.shiftKey) out.push('Shift');
  out.push(normalizeKeyName(e.key));
  return out.join('+');
}

/** Format a canonical combo string for display on the current OS (⌘ on macOS). */
export function formatShortcut(combo) {
  if (!combo) return 'Unassigned';
  const norm = normalizeCombo(combo);
  if (!IS_MAC) return norm;
  return norm.replace(/\bCtrl\+/g, '⌘+').replace(/\bAlt\+/g, '⌥+').replace(/\bShift\+/g, '⇧+');
}

/**
 * Get the active shortcut string (e.g. "Ctrl+Shift+F") for shortcut `id`.
 * Returns '' if unknown or explicitly unbound.
 */
export function getShortcut(id) {
  const def = BY_ID.get(id);
  if (!def) return '';
  if (def.customizable) {
    const overrides = readOverrides();
    if (Object.prototype.hasOwnProperty.call(overrides, id)) {
      return overrides[id] ? normalizeCombo(overrides[id]) : '';
    }
  }
  return normalizeCombo(def.defaultKey);
}

/**
 * Check whether a KeyboardEvent `e` matches the active binding for shortcut `id`.
 */
export function matchShortcut(e, id) {
  const active = getShortcut(id);
  if (!active || !e) return false;
  const pressed = eventToCombo(e);
  return !!pressed && pressed === active;
}

/** Find another shortcut currently bound to `combo`, if any. */
function findConflict(combo, excludeId) {
  const target = normalizeCombo(combo);
  if (!target) return null;
  for (const s of SHORTCUTS) {
    if (s.id === excludeId) continue;
    if (getShortcut(s.id) === target) return s;
  }
  return null;
}

let openShortcutsWin = null;
const SC_RECT_KEY = 'kalamo.deskShortcutsRect';

function clampScRect(r) {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const maxW = Math.max(360, vw - 24);
  const maxH = Math.max(320, vh - 60);
  const width = Math.max(Math.min(460, maxW), Math.min(maxW, Math.round(r?.width || Math.min(720, vw * 0.62))));
  const height = Math.max(Math.min(360, maxH), Math.min(maxH, Math.round(r?.height || Math.min(620, vh * 0.78))));
  const left = Math.max(12, Math.min(Math.max(12, vw - width - 12), Math.round(r?.left ?? (vw - width) / 2)));
  const top = Math.max(48, Math.min(Math.max(48, vh - height - 12), Math.round(r?.top ?? (vh - height) / 2)));
  return { left, top, width, height };
}

/**
 * Open the floating & dockable Keyboard Shortcuts Viewer & Customizer window.
 */
export function openShortcutsDialog() {
  ensureStyles();
  if (openShortcutsWin && openShortcutsWin.el.isConnected) {
    openShortcutsWin.focus?.();
    return openShortcutsWin;
  }

  let recordingId = null;
  let pendingConflict = null; // { targetId, combo, conflict }
  let filterText = '';
  let closed = false;
  let docked = false;
  let layerId = 0;

  let savedRect = {};
  try { savedRect = JSON.parse(sessionStorage.getItem(SC_RECT_KEY) || '{}') || {}; } catch {}

  const filterInput = h('input', {
    type: 'search',
    placeholder: 'Filter shortcuts by action or key…',
    'aria-label': 'Filter keyboard shortcuts',
    autocomplete: 'off',
  });
  const warnBox = h('div', { class: 'desk-sc-warn hidden', role: 'alert' });
  const bodyEl = h('div', { class: 'desk-sc-body' });
  const resetAllBtn = button('Reset to defaults', async () => {
    const overrides = readOverrides();
    if (!Object.keys(overrides).length) { toast('All shortcuts are already at defaults.'); return; }
    const ok = await confirmSheet('Reset all keyboard shortcuts?', 'All custom bindings will be restored to Kalamo defaults.', { ok: 'Reset all' });
    if (!ok) return;
    recordingId = null;
    pendingConflict = null;
    await fs.kvSet(KV_KEY, {});
    toast('Keyboard shortcuts reset to defaults.');
    render();
  }, 'ghost');
  const closeBtn = button('Close', () => close('btn'), 'primary');
  const xBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close('x') }, icon('close'));

  const dockBtn = h('button', {
    type: 'button',
    class: 'desk-sc-dock-btn',
    title: 'Dock Keyboard Shortcuts to the right side',
    onclick: () => { if (docked) floatWin(); else dockWin(); },
  }, 'Dock right');

  const head = h('header', { class: 'desk-sc-head', title: 'Drag to move' },
    h('h2', {}, 'Keyboard Shortcuts'),
    dockBtn,
    xBtn);

  const dlg = h('section', {
    class: 'desk-float-win desk-sc-win desk-sc-dlg',
    role: 'dialog',
    'aria-modal': 'false',
    'aria-label': 'Keyboard Shortcuts',
  },
  head,
  h('div', { class: 'desk-sc-filter' }, filterInput),
  warnBox,
  bodyEl,
  h('footer', { class: 'desk-sc-foot' }, resetAllBtn, closeBtn));

  function syncDockBtn() {
    dockBtn.classList.toggle('hidden', !window.__KALAMO_RIGHT_DOCK__);
    dockBtn.textContent = docked ? 'Float' : 'Dock right';
    dockBtn.title = docked ? 'Undock into a floating window' : 'Dock Keyboard Shortcuts to the right side';
    dockBtn.setAttribute('aria-pressed', String(docked));
  }

  function applyFloatRect() {
    const r = clampScRect(savedRect);
    Object.assign(dlg.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  function saveFloatRect() {
    if (docked) return;
    const rc = dlg.getBoundingClientRect();
    if (rc.width >= 300 && rc.height >= 260) {
      savedRect = { left: rc.left, top: rc.top, width: rc.width, height: rc.height };
      try { sessionStorage.setItem(SC_RECT_KEY, JSON.stringify(savedRect)); } catch {}
    }
  }

  function dockWin() {
    if (!window.__KALAMO_RIGHT_DOCK__) return;
    saveFloatRect();
    docked = true;
    dlg.classList.add('is-docked');
    dlg.style.left = '';
    dlg.style.top = '';
    dlg.style.width = '';
    dlg.style.height = '';
    window.__KALAMO_RIGHT_DOCK__.dock('shortcuts', dlg, {
      onReplace: () => {
        docked = false;
        close();
      },
    });
    syncDockBtn();
  }

  function floatWin() {
    docked = false;
    window.__KALAMO_RIGHT_DOCK__?.undock('shortcuts');
    dlg.classList.remove('is-docked');
    if (dlg.parentElement !== document.body) document.body.append(dlg);
    applyFloatRect();
    syncDockBtn();
  }

  head.addEventListener('pointerdown', (e) => {
    if (docked || e.button !== 0 || e.target.closest('button, input, select, textarea')) return;
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    const rect = dlg.getBoundingClientRect();
    const ox = e.clientX - rect.left;
    const oy = e.clientY - rect.top;
    const onMove = (ev) => {
      const next = clampScRect({ left: ev.clientX - ox, top: ev.clientY - oy, width: rect.width, height: rect.height });
      dlg.style.left = `${next.left}px`;
      dlg.style.top = `${next.top}px`;
    };
    const onUp = () => {
      head.removeEventListener('pointermove', onMove);
      head.removeEventListener('pointerup', onUp);
      head.removeEventListener('pointercancel', onUp);
      saveFloatRect();
    };
    head.addEventListener('pointermove', onMove);
    head.addEventListener('pointerup', onUp);
    head.addEventListener('pointercancel', onUp);
  });

  function close(reason) {
    if (closed) return;
    closed = true;
    recordingId = null;
    saveFloatRect();
    if (docked) {
      docked = false;
      window.__KALAMO_RIGHT_DOCK__?.undock('shortcuts');
    }
    if (reason !== 'back') popLayer(layerId);
    document.removeEventListener('keydown', onKey, true);
    dlg.remove();
    if (openShortcutsWin?.el === dlg) openShortcutsWin = null;
  }

  async function applyBinding(id, combo, clearConflictId = null) {
    const overrides = readOverrides();
    overrides[id] = combo;
    if (clearConflictId) overrides[clearConflictId] = '';
    await writeOverrides(overrides);
    recordingId = null;
    pendingConflict = null;
    const def = BY_ID.get(id);
    toast(`Updated “${def?.label || id}” to ${formatShortcut(combo)}.`);
    render();
  }

  function renderWarning() {
    if (!pendingConflict) {
      warnBox.classList.add('hidden');
      warnBox.replaceChildren();
      return;
    }
    const { targetId, combo, conflict } = pendingConflict;
    const targetDef = BY_ID.get(targetId);
    const msg = conflict.customizable
      ? `${formatShortcut(combo)} is already assigned to “${conflict.label}”. Reassigning will unbind “${conflict.label}”.`
      : `${formatShortcut(combo)} is used by built-in editor shortcut “${conflict.label}”. Pick a different combination.`;

    const acts = [
      button('Cancel', () => { pendingConflict = null; render(); }, 'ghost'),
    ];
    if (conflict.customizable) {
      acts.push(button(`Assign to ${targetDef?.label || 'shortcut'}`, () => applyBinding(targetId, combo, conflict.id), 'danger'));
    }
    warnBox.replaceChildren(h('span', {}, msg), h('div', { class: 'desk-sc-warn-acts' }, ...acts));
    warnBox.classList.remove('hidden');
  }

  function render() {
    renderWarning();
    const overrides = readOverrides();
    const hasOverrides = Object.keys(overrides).length > 0;
    resetAllBtn.disabled = !hasOverrides;
    const q = filterText.trim().toLowerCase();

    const sections = [];
    for (const cat of CATEGORIES) {
      const items = SHORTCUTS.filter((s) => {
        if (s.category !== cat) return false;
        if (!q) return true;
        const active = formatShortcut(getShortcut(s.id)).toLowerCase();
        return s.label.toLowerCase().includes(q) || active.includes(q) || cat.toLowerCase().includes(q);
      });
      if (!items.length) continue;

      const rows = items.map((s) => {
        const active = getShortcut(s.id);
        const isRecording = recordingId === s.id;
        const isCustom = s.customizable && Object.prototype.hasOwnProperty.call(overrides, s.id);

        const kbdEl = isRecording
          ? h('kbd', { class: 'desk-sc-kbd listening' }, 'Press new key combo… (Esc to cancel)')
          : h('kbd', { class: `desk-sc-kbd${active ? '' : ' unbound'}` }, formatShortcut(active));

        const actEls = [];
        if (s.customizable) {
          if (isRecording) {
            actEls.push(h('button', {
              type: 'button', class: 'desk-sc-btn ghost',
              onclick: () => { recordingId = null; render(); },
            }, 'Cancel'));
          } else {
            actEls.push(h('button', {
              type: 'button', class: 'desk-sc-btn',
              'aria-label': `Rebind ${s.label}`,
              onclick: () => { pendingConflict = null; recordingId = s.id; render(); },
            }, 'Rebind'));
            if (isCustom) {
              actEls.push(h('button', {
                type: 'button', class: 'desk-sc-btn ghost',
                title: `Reset to ${formatShortcut(s.defaultKey)}`,
                'aria-label': `Reset ${s.label} to default`,
                onclick: async () => {
                  const next = readOverrides();
                  delete next[s.id];
                  await writeOverrides(next);
                  toast(`Reset “${s.label}” to ${formatShortcut(s.defaultKey)}.`);
                  render();
                },
              }, 'Reset'));
            }
          }
        } else {
          actEls.push(h('span', { class: 'desk-sc-builtin' }, 'Built-in'));
        }

        return h('div', { class: `desk-sc-row${isRecording ? ' recording' : ''}`, dataset: { shortcutId: s.id } },
          h('span', { class: 'desk-sc-label' }, s.label, isCustom ? h('span', { class: 'desk-sc-custom-tag' }, 'Custom') : null),
          h('span', { class: 'desk-sc-kbd-wrap' }, kbdEl),
          h('span', { class: 'desk-sc-acts' }, ...actEls));
      });

      sections.push(h('section', { class: 'desk-sc-cat' },
        h('h3', {}, cat),
        h('div', { class: 'desk-sc-list' }, ...rows)));
    }

    bodyEl.replaceChildren(...(sections.length
      ? sections
      : [h('p', { class: 'muted', style: { textAlign: 'center', padding: '24px 0' } }, `No shortcuts match “${filterText}”.`)]));
  }

  filterInput.addEventListener('input', () => {
    filterText = filterInput.value;
    render();
  });

  const onKey = (e) => {
    if (recordingId) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        recordingId = null;
        render();
        return;
      }
      if (MOD_KEYS.has(e.key)) return;
      const combo = eventToCombo(e);
      if (!combo) return;
      const hasMod = e.ctrlKey || e.metaKey || e.altKey;
      const isFn = /^F\d{1,2}$/i.test(e.key);
      if (!hasMod && !isFn) {
        toast('Include Ctrl/Cmd, Alt, or a Function key (F1–F12) for a shortcut.');
        return;
      }
      const conflict = findConflict(combo, recordingId);
      if (conflict) {
        pendingConflict = { targetId: recordingId, combo, conflict };
        recordingId = null;
        render();
        return;
      }
      applyBinding(recordingId, combo);
      return;
    }

    if (e.key === 'Escape' && !document.querySelector('.sheet.in, .desk-lang-backdrop')) {
      e.preventDefault();
      close('esc');
    }
  };

  document.addEventListener('keydown', onKey, true);
  applyFloatRect();
  syncDockBtn();
  document.body.append(dlg);
  layerId = pushLayer((r) => close(r));

  render();
  openShortcutsWin = { el: dlg, close: () => close('api'), dock: dockWin, float: floatWin, focus: () => filterInput.focus() };
  return openShortcutsWin;
}
