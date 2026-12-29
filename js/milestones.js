// Project-Level Restore & Named Milestones (B20, Desktop PWA):
// Stores whole-project named snapshots in <project>/.kalamo/milestones/<timestamp>_<slug>.json
// as plain JSON inside VFS so they sync cleanly via Cloud Sync and Local Folder.
// Also provides a second tab delegating to per-document Version History.
import { h, icon, button, toast, confirmSheet, docTitle, countWords, fmtWords, stamp, nowIso, pushLayer, popLayer } from './util.js';
import * as fs from './vfs.js';
import * as L from './library.js';
import * as history from './history.js';
import { markdownToElement } from '../vendor/kalamo-editor.js';

const STYLE_ID = 'desk-ms-styles';

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const css = `
.desk-ms-backdrop {
  position: fixed; inset: 0; z-index: 95;
  background: var(--shade, rgba(0, 0, 0, .45));
  display: flex; align-items: center; justify-content: center;
  padding: 20px;
}
.desk-ms-dlg {
  width: min(820px, 96vw); max-height: min(88vh, 840px);
  display: flex; flex-direction: column;
  background: var(--raised, #fffdf8); color: var(--text, #2c2117);
  border: 1px solid var(--line-strong, #cdbb9f);
  border-radius: 16px; box-shadow: var(--shadow, 0 18px 50px rgba(0, 0, 0, .25));
  overflow: hidden;
}
.desk-ms-head {
  display: flex; align-items: center; gap: 10px;
  padding: 12px 16px; border-bottom: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5);
}
.desk-ms-tabs {
  display: inline-flex; gap: 4px; padding: 3px; border-radius: 10px;
  background: var(--line, #e3d7c4);
}
.desk-ms-tab {
  border: 0; border-radius: 8px; padding: 6px 14px;
  background: transparent; color: var(--muted, #7a6650);
  font-size: .85rem; font-weight: 600;
}
.desk-ms-tab[aria-selected="true"] {
  background: var(--raised, #fffdf8); color: var(--text, #2c2117);
  box-shadow: 0 1px 3px rgba(0, 0, 0, .1);
}
.desk-ms-spacer { flex: 1; }
.desk-ms-body {
  flex: 1; overflow-y: auto; padding: 16px 18px;
  display: flex; flex-direction: column; gap: 14px;
}
.desk-ms-toolbar {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
}
.desk-ms-toolbar .btn { min-height: 36px; padding: 0 15px; border-radius: 9px; font-size: .86rem; }
.desk-ms-summary { font-size: .84rem; color: var(--muted, #7a6650); }
.desk-ms-create {
  padding: 14px; border-radius: 12px; border: 1px solid var(--accent, #8a5a2b);
  background: var(--page, #fbf7f0); display: flex; flex-direction: column; gap: 10px;
}
.desk-ms-create label { display: block; font-size: .78rem; font-weight: 600; color: var(--muted, #7a6650); margin-bottom: 4px; }
.desk-ms-create input, .desk-ms-create textarea {
  width: 100%; padding: 8px 11px; border-radius: 8px;
  border: 1px solid var(--line-strong, #cdbb9f); background: var(--raised, #fffdf8);
  color: var(--text, #2c2117); font-size: .88rem;
}
.desk-ms-create-acts { display: flex; justify-content: flex-end; gap: 8px; }
.desk-ms-create-acts .btn { min-height: 34px; padding: 0 14px; border-radius: 8px; font-size: .84rem; }
.desk-ms-list { display: flex; flex-direction: column; gap: 10px; }
.desk-ms-card {
  border: 1px solid var(--line, #e3d7c4); border-radius: 12px;
  background: var(--bg, #f6f0e5); overflow: hidden;
}
.desk-ms-card-top {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
  padding: 12px 14px; flex-wrap: wrap;
}
.desk-ms-info { flex: 1; min-width: 220px; }
.desk-ms-name { font: 600 .98rem/1.3 var(--serif, Georgia, serif); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.desk-ms-tag {
  font: 600 .7rem/1 var(--ui, sans-serif); text-transform: uppercase; letter-spacing: .04em;
  padding: 3px 7px; border-radius: 999px;
  background: var(--accent-soft, rgba(138, 90, 43, .14)); color: var(--accent, #8a5a2b);
}
.desk-ms-meta { font-size: .79rem; color: var(--muted, #7a6650); margin-top: 3px; }
.desk-ms-note { font-size: .84rem; color: var(--text, #2c2117); margin-top: 5px; font-style: italic; }
.desk-ms-acts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.desk-ms-acts .btn { min-height: 32px; padding: 0 11px; border-radius: 8px; font-size: .8rem; }
.desk-ms-cmp {
  border-top: 1px solid var(--line, #e3d7c4); padding: 12px 14px;
  background: var(--page, #fbf7f0); display: flex; flex-direction: column; gap: 10px;
}
.desk-ms-pills { display: flex; flex-wrap: wrap; gap: 6px; font-size: .78rem; }
.desk-ms-pill {
  padding: 3px 9px; border-radius: 999px; font-weight: 600;
  border: 1px solid var(--line, #e3d7c4); background: var(--raised, #fffdf8);
}
.desk-ms-pill.added { color: var(--ok, #4f6a24); border-color: var(--ok, #4f6a24); }
.desk-ms-pill.changed { color: var(--accent, #8a5a2b); border-color: var(--accent, #8a5a2b); }
.desk-ms-pill.removed { color: var(--danger, #a3402a); border-color: var(--danger, #a3402a); }
.desk-ms-files { display: flex; flex-direction: column; gap: 4px; max-height: 220px; overflow-y: auto; }
.desk-ms-file-row {
  display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: 7px;
  background: var(--raised, #fffdf8); border: 1px solid var(--line, #e3d7c4); font-size: .81rem;
}
.desk-ms-fbadge {
  font-size: .7rem; font-weight: 700; text-transform: uppercase; min-width: 62px; text-align: center;
  padding: 2px 6px; border-radius: 5px; background: var(--bg, #f6f0e5);
}
.desk-ms-fbadge.added { color: var(--ok, #4f6a24); }
.desk-ms-fbadge.changed { color: var(--accent, #8a5a2b); }
.desk-ms-fbadge.removed { color: var(--danger, #a3402a); }
.desk-ms-fpath { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.desk-ms-fdelta { font-size: .76rem; color: var(--muted, #7a6650); white-space: nowrap; }
.desk-ms-fpreview {
  margin-top: 6px; padding: 10px 12px; border-radius: 8px;
  border: 1px solid var(--line, #e3d7c4); background: var(--raised, #fffdf8);
  max-height: 200px; overflow-y: auto; font-size: .86rem; line-height: 1.5;
}
.desk-ms-empty {
  padding: 36px 16px; text-align: center; color: var(--muted, #7a6650);
  border: 1px dashed var(--line-strong, #cdbb9f); border-radius: 12px; font-size: .9rem;
}
.desk-ms-hist-panel {
  padding: 22px 18px; border-radius: 12px; border: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5); display: flex; flex-direction: column; align-items: flex-start; gap: 12px;
}
.desk-ms-hist-panel h3 { margin: 0; font: 600 1.05rem/1.3 var(--serif, Georgia, serif); }
.desk-ms-hist-panel p { margin: 0; font-size: .88rem; color: var(--muted, #7a6650); line-height: 1.5; }
.desk-ms-hist-panel .btn { min-height: 38px; padding: 0 18px; border-radius: 9px; font-size: .88rem; }
.desk-ms-foot {
  display: flex; align-items: center; justify-content: flex-end; gap: 8px;
  padding: 10px 16px; border-top: 1px solid var(--line, #e3d7c4); background: var(--bg, #f6f0e5);
}
.desk-ms-foot .btn { min-height: 34px; padding: 0 16px; border-radius: 8px; font-size: .85rem; }
`;
  document.head.append(h('style', { id: STYLE_ID }, css));
}

const msDir = (pid) => `${pid}/.kalamo/milestones`;
const msPath = (pid, id) => `${msDir(pid)}/${id}.json`;

function slugify(name) {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || 'milestone';
}

function fmtDate(iso) {
  if (!iso) return 'Unknown date';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  const today = new Date();
  const yest = new Date(today);
  yest.setDate(today.getDate() - 1);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === today.toDateString()) return `Today ${hm}`;
  if (d.toDateString() === yest.toDateString()) return `Yesterday ${hm}`;
  return `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })} ${d.getFullYear()} ${hm}`;
}

/** List all saved milestones for `pid`, newest first. */
export function listMilestones(pid) {
  const out = [];
  for (const e of fs.list(msDir(pid))) {
    if (e.kind !== 'file' || !e.name.endsWith('.json')) continue;
    try {
      const obj = JSON.parse(fs.read(e.path) || 'null');
      if (!obj || typeof obj !== 'object' || typeof obj.files !== 'object') continue;
      const id = obj.id || e.name.replace(/\.json$/i, '');
      out.push({
        id,
        name: String(obj.name || id),
        note: String(obj.note || ''),
        created: String(obj.created || ''),
        totalWords: Number(obj.totalWords) || 0,
        docCount: Number(obj.docCount) || Object.keys(obj.files || {}).length,
        files: obj.files || {},
      });
    } catch (err) { /* skip corrupted json */ }
  }
  return out.sort((a, b) => String(b.created || b.id).localeCompare(String(a.created || a.id)));
}

/** Create and store a named whole-project milestone snapshot of every document in `pid`. */
export async function createMilestone(pid, name, note = '') {
  const cleanTitle = String(name || '').trim() || 'Milestone';
  const cleanNote = String(note || '').trim().slice(0, 400);
  const docs = L.docsInOrder(pid);
  const files = {};
  let totalWords = 0;
  for (const rel of docs) {
    const content = L.readDoc(pid, rel);
    if (content == null) continue;
    files[rel] = content;
    totalWords += countWords(content);
  }
  const baseId = `${stamp()}_${slugify(cleanTitle)}`;
  let id = baseId;
  for (let n = 2; fs.exists(msPath(pid, id)); n++) id = `${baseId}-${n}`;
  const milestone = {
    id,
    name: cleanTitle,
    note: cleanNote,
    created: nowIso(),
    totalWords,
    docCount: Object.keys(files).length,
    files,
  };
  await fs.write(msPath(pid, id), JSON.stringify(milestone, null, 2));
  return milestone;
}

/** Compare a milestone's files against the current project documents. */
export function compareMilestone(pid, milestone) {
  const snap = milestone?.files || {};
  const curDocs = L.docsInOrder(pid);
  const curMap = new Map();
  for (const rel of curDocs) curMap.set(rel, L.readDoc(pid, rel) || '');

  const added = [];     // in milestone, missing from current project (will be recreated on restore)
  const changed = [];   // exists in both, content differs
  const removed = [];   // in current project, not in milestone
  let unchanged = 0;

  for (const [rel, snapText] of Object.entries(snap)) {
    if (!curMap.has(rel)) {
      added.push({ rel, words: countWords(snapText) });
    } else {
      const curText = curMap.get(rel);
      if (curText !== snapText) {
        const snapWords = countWords(snapText);
        const curWords = countWords(curText);
        changed.push({ rel, snapWords, curWords, delta: snapWords - curWords });
      } else {
        unchanged++;
      }
    }
  }
  for (const rel of curDocs) {
    if (!(rel in snap)) {
      removed.push({ rel, words: countWords(curMap.get(rel) || '') });
    }
  }
  return { added, changed, removed, unchanged };
}

/** Restore all documents from milestone `id`, creating an automatic "Before restore" safety milestone first. */
export async function restoreMilestone(pid, id) {
  const raw = fs.read(msPath(pid, id));
  if (!raw) throw new Error('Milestone not found.');
  const ms = JSON.parse(raw);
  if (!ms || typeof ms.files !== 'object') throw new Error('Milestone file is invalid.');

  const safety = await createMilestone(pid, `Before restore`, `Automatic safety snapshot before restoring “${ms.name}”`);
  let restoredCount = 0;
  for (const [rel, content] of Object.entries(ms.files)) {
    if (!rel || rel.includes('..') || rel.startsWith('/')) continue;
    await fs.write(`${pid}/${rel}`, String(content ?? ''));
    restoredCount++;
  }
  return { milestone: ms, safety, restoredCount };
}

/** Delete milestone `id` from the project. */
export async function deleteMilestone(pid, id) {
  const p = msPath(pid, id);
  if (fs.exists(p)) await fs.remove(p);
}

/**
 * Open the Project-Level Restore & Named Milestones dialog.
 * @param {{ pid: string, currentRel?: string|null, onRestored?: (ms: object) => void, onOpenDocHistory?: () => void }} opts
 */
export function openProjectRestore({ pid, currentRel = null, onRestored, onOpenDocHistory } = {}) {
  if (!pid) { toast('Open a project first.'); return null; }
  ensureStyles();

  let activeTab = 'milestones'; // 'milestones' | 'doc_history'
  let creating = false;
  let expandedCompareId = null;
  let previewFile = null; // { id, rel }
  let closed = false;
  let layerId = 0;

  // ---------- Header & Tabs ----------
  const tabMs = h('button', {
    type: 'button', role: 'tab', class: 'desk-ms-tab', 'aria-selected': 'true',
    onclick: () => switchTab('milestones'),
  }, 'Project Milestones & Restore');
  const tabDoc = h('button', {
    type: 'button', role: 'tab', class: 'desk-ms-tab', 'aria-selected': 'false',
    onclick: () => switchTab('doc_history'),
  }, 'Document Version History');
  const xBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close('x') }, icon('close'));

  const bodyEl = h('div', { class: 'desk-ms-body' });
  const closeFootBtn = button('Close', () => close('btn'), 'ghost');

  const dlg = h('section', {
    class: 'desk-ms-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Project Milestones & Restore',
  },
  h('header', { class: 'desk-ms-head' },
    h('div', { class: 'desk-ms-tabs', role: 'tablist' }, tabMs, tabDoc),
    h('span', { class: 'desk-ms-spacer' }),
    xBtn),
  bodyEl,
  h('footer', { class: 'desk-ms-foot' }, closeFootBtn));

  const backdrop = h('div', { class: 'desk-ms-backdrop' }, dlg);

  function close(reason) {
    if (closed) return;
    closed = true;
    if (reason !== 'back') popLayer(layerId);
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }

  function switchTab(tab) {
    activeTab = tab;
    tabMs.setAttribute('aria-selected', String(tab === 'milestones'));
    tabDoc.setAttribute('aria-selected', String(tab === 'doc_history'));
    render();
  }

  function buildCreateForm() {
    const nameIn = h('input', {
      type: 'text', placeholder: 'e.g. First Draft Complete, Before Act 2 Rewrite',
      'aria-label': 'Milestone name', autocomplete: 'off',
    });
    const noteIn = h('textarea', {
      rows: '2', placeholder: 'Optional note about this milestone…', 'aria-label': 'Milestone note',
    });
    const doSave = async () => {
      const name = nameIn.value.trim();
      if (!name) { toast('Enter a name for this milestone.'); nameIn.focus(); return; }
      try {
        const ms = await createMilestone(pid, name, noteIn.value);
        creating = false;
        toast(`Milestone “${ms.name}” saved (${ms.docCount} docs, ${fmtWords(ms.totalWords)}).`);
        render();
      } catch (e) {
        toast(`Could not save milestone: ${e.message}`, 'error');
      }
    };
    const form = h('form', {
      class: 'desk-ms-create',
      onsubmit: (e) => { e.preventDefault(); doSave(); },
    },
    h('div', {}, h('label', {}, 'Milestone name'), nameIn),
    h('div', {}, h('label', {}, 'Note (optional)'), noteIn),
    h('div', { class: 'desk-ms-create-acts' },
      button('Cancel', () => { creating = false; render(); }, 'ghost'),
      button('Save milestone', doSave, 'primary')));
    setTimeout(() => nameIn.focus(), 20);
    return form;
  }

  function buildComparePanel(ms) {
    const cmp = compareMilestone(pid, ms);
    const pills = h('div', { class: 'desk-ms-pills' },
      h('span', { class: `desk-ms-pill${cmp.added.length ? ' added' : ''}` }, `${cmp.added.length} missing now (would restore)`),
      h('span', { class: `desk-ms-pill${cmp.changed.length ? ' changed' : ''}` }, `${cmp.changed.length} changed`),
      h('span', { class: `desk-ms-pill${cmp.removed.length ? ' removed' : ''}` }, `${cmp.removed.length} newer in project`),
      h('span', { class: 'desk-ms-pill' }, `${cmp.unchanged} unchanged`));

    const rows = [];
    const makePreviewBtn = (rel) => {
      const active = previewFile && previewFile.id === ms.id && previewFile.rel === rel;
      return button(active ? 'Hide' : 'Preview', () => {
        previewFile = active ? null : { id: ms.id, rel };
        render();
      }, 'ghost');
    };

    for (const f of cmp.added) {
      rows.push(h('div', { class: 'desk-ms-file-row' },
        h('span', { class: 'desk-ms-fbadge added' }, 'restore'),
        h('span', { class: 'desk-ms-fpath', title: f.rel }, f.rel),
        h('span', { class: 'desk-ms-fdelta' }, fmtWords(f.words)),
        makePreviewBtn(f.rel)));
    }
    for (const f of cmp.changed) {
      const sign = f.delta > 0 ? `+${f.delta}` : String(f.delta);
      rows.push(h('div', { class: 'desk-ms-file-row' },
        h('span', { class: 'desk-ms-fbadge changed' }, 'changed'),
        h('span', { class: 'desk-ms-fpath', title: f.rel }, f.rel),
        h('span', { class: 'desk-ms-fdelta' }, `${sign} words (${f.curWords} → ${f.snapWords})`),
        makePreviewBtn(f.rel)));
    }
    for (const f of cmp.removed) {
      rows.push(h('div', { class: 'desk-ms-file-row' },
        h('span', { class: 'desk-ms-fbadge removed' }, 'newer'),
        h('span', { class: 'desk-ms-fpath', title: f.rel }, f.rel),
        h('span', { class: 'desk-ms-fdelta' }, `${fmtWords(f.words)} (kept on restore)`)));
    }

    let previewBox = null;
    if (previewFile && previewFile.id === ms.id && previewFile.rel in ms.files) {
      previewBox = h('div', { class: 'desk-ms-fpreview' });
      const text = ms.files[previewFile.rel] || '';
      if (text.trim()) {
        try { previewBox.append(...markdownToElement(text).childNodes); } catch (e) { previewBox.textContent = text; }
      } else {
        previewBox.append(h('span', { class: 'muted' }, '(Empty document in this milestone)'));
      }
    }

    return h('div', { class: 'desk-ms-cmp' },
      pills,
      rows.length
        ? h('div', { class: 'desk-ms-files' }, ...rows)
        : h('p', { class: 'muted small', style: { margin: '0' } }, 'This milestone matches the current project identically.'),
      previewBox);
  }

  function renderMilestonesTab() {
    const t = L.tree(pid);
    const list = listMilestones(pid);

    const toolbar = h('div', { class: 'desk-ms-toolbar' },
      h('span', { class: 'desk-ms-summary' }, `Current project: ${t.files} document${t.files === 1 ? '' : 's'} · ${fmtWords(t.words)}`),
      button([icon('plus'), 'Create milestone…'], () => { creating = !creating; render(); }, 'primary'));

    const cards = list.length ? list.map((ms) => {
      const isSafety = ms.name.toLowerCase().startsWith('before restore');
      const isComparing = expandedCompareId === ms.id;

      const cmpBtn = button(isComparing ? 'Hide compare' : 'Preview / Compare', () => {
        expandedCompareId = isComparing ? null : ms.id;
        previewFile = null;
        render();
      }, 'ghost');

      const restoreBtn = button('Restore project', async () => {
        const cmp = compareMilestone(pid, ms);
        const detail = `${cmp.changed.length} changed, ${cmp.added.length} missing doc(s) will be restored from “${ms.name}”. ` +
          'An automatic “Before restore” safety milestone of your current project is saved first, so you can always undo.';
        const ok = await confirmSheet(`Restore “${ms.name}”?`, detail, { ok: 'Restore project' });
        if (!ok) return;
        try {
          const res = await restoreMilestone(pid, ms.id);
          toast(`Restored “${ms.name}” (${res.restoredCount} docs). Safety milestone saved.`);
          if (onRestored) onRestored(ms);
          expandedCompareId = null;
          previewFile = null;
          render();
        } catch (e) {
          toast(`Could not restore milestone: ${e.message}`, 'error');
        }
      }, 'primary');

      const delBtn = button(icon('trash'), async () => {
        const ok = await confirmSheet('Delete this milestone?', `Remove “${ms.name}” permanently? Your current project documents will not be affected.`, { ok: 'Delete', danger: true });
        if (!ok) return;
        try {
          await deleteMilestone(pid, ms.id);
          if (expandedCompareId === ms.id) expandedCompareId = null;
          toast('Milestone deleted.');
          render();
        } catch (e) {
          toast(`Could not delete milestone: ${e.message}`, 'error');
        }
      }, 'ghost', { 'aria-label': `Delete ${ms.name}`, title: 'Delete milestone' });

      return h('article', { class: 'desk-ms-card', dataset: { milestoneId: ms.id } },
        h('div', { class: 'desk-ms-card-top' },
          h('div', { class: 'desk-ms-info' },
            h('div', { class: 'desk-ms-name' }, ms.name, isSafety ? h('span', { class: 'desk-ms-tag' }, 'Safety backup') : null),
            h('div', { class: 'desk-ms-meta' }, `${fmtDate(ms.created)} · ${ms.docCount} document${ms.docCount === 1 ? '' : 's'} · ${fmtWords(ms.totalWords)}`),
            ms.note ? h('div', { class: 'desk-ms-note' }, ms.note) : null),
          h('div', { class: 'desk-ms-acts' }, cmpBtn, restoreBtn, delBtn)),
        isComparing ? buildComparePanel(ms) : null);
    }) : [h('div', { class: 'desk-ms-empty' },
      'No milestones saved yet. Click “Create milestone…” before a big edit or draft revision to snapshot every document in your project.')];

    bodyEl.replaceChildren(
      toolbar,
      creating ? buildCreateForm() : null,
      h('div', { class: 'desk-ms-list' }, ...cards));
  }

  function renderDocHistoryTab() {
    const hasDoc = !!(currentRel && fs.get(`${pid}/${currentRel}`)?.kind === 'file');
    const title = hasDoc ? docTitle(currentRel.split('/').pop()) : '';
    const vs = hasDoc ? history.versions(pid, currentRel) : [];

    const openBtn = button('Open Document Version History…', () => {
      close('delegate');
      if (onOpenDocHistory) onOpenDocHistory();
    }, 'primary', { disabled: !hasDoc || !onOpenDocHistory });

    bodyEl.replaceChildren(
      h('div', { class: 'desk-ms-hist-panel' },
        h('h3', {}, hasDoc ? `History for “${title}”` : 'Document Version History'),
        h('p', {}, hasDoc
          ? `This document currently has ${vs.length} saved version${vs.length === 1 ? '' : 's'} in its timeline. Kalamo automatically keeps snapshots every 10 minutes while you write, when switching documents, and before AI changes.`
          : 'Open a document in the editor to view and restore its individual version history.'),
        openBtn));
  }

  function render() {
    if (activeTab === 'milestones') renderMilestonesTab();
    else renderDocHistoryTab();
  }

  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close('esc'); }
  };
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close('shade'); });
  document.addEventListener('keydown', onKey);
  document.body.append(backdrop);
  layerId = pushLayer((r) => close(r));

  render();
  return { el: dlg, close: () => close('api'), switchTab };
}
