// All the project's pictures (matching LDA kalamo/static/js/gallery.js 1:1 on Desktop >= 960px,
// and keeping the full-screen phone UX on < 960px):
//   - Desktop: floating, draggable, resizable window (.desk-gallery-win) with Dock right / Float toggle
//     wired to the Unified Right Dock (Split View slot — never overlaps Chat or Split View!).
//   - Every Desktop card shows thumbnail, file name, editable Description textarea (autosaves),
//     prompt details, usage metadata, and ALL 6 LDA inline buttons:
//     Insert at cursor, Open, Start from this, Change part…, Rename…, Delete.
import { h, icon, toast, pushLayer, popLayer, ask, confirmSheet, docTitle } from './util.js';
import { galleryList, matches, setPictureInfo, renamePicture, deletePicture } from './picturegen.js';
import * as L from './library.js';
import { requestSync } from './main.js';
import { isDesktopViewport } from './desktop_shell.js';

const DESK_RECT_KEY = 'kalamo.deskGalleryRect';
const DESK_TOP_MIN = 46;
const DESK_DEFAULT_W = 720;
const DESK_DEFAULT_H = 600;

let openNow = null;
export const galleryOpen = () => !!openNow;
export function closeGallery() { if (openNow) openNow.close('nav'); }

function ensureDeskGalleryStyles() {
  if (document.getElementById('desk-gallery-styles')) return;
  const style = document.createElement('style');
  style.id = 'desk-gallery-styles';
  style.textContent = `
.gal-screen.desk-gallery-win {
  position: fixed;
  inset: auto;
  padding-top: 0;
  z-index: 48;
  display: flex;
  flex-direction: column;
  background: var(--raised);
  color: var(--text);
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  box-shadow: 0 16px 44px rgba(0, 0, 0, .28), 0 2px 10px rgba(0, 0, 0, .12);
  resize: both;
  overflow: hidden;
  min-width: 320px;
  min-height: 280px;
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 54px);
}
.gal-screen.desk-gallery-win.is-docked {
  position: static !important;
  inset: auto !important;
  width: 100% !important;
  height: 100% !important;
  max-width: none;
  max-height: none;
  min-width: 0;
  min-height: 0;
  resize: none;
  border-radius: 0;
  border: 0;
  box-shadow: none;
  z-index: 1;
}
.desk-gallery-win > .desk-gal-head {
  position: relative;
  min-height: 44px;
  padding: 0 6px 0 14px;
  gap: 6px;
  background: var(--bg);
  border-bottom: 1px solid var(--line);
  user-select: none;
  cursor: grab;
  flex: none;
}
.desk-gallery-win > .desk-gal-head:active { cursor: grabbing; }
.desk-gallery-win.is-docked > .desk-gal-head { cursor: default; }
.desk-gallery-win > .desk-gal-head h1 { font: 600 .9375rem/1.2 var(--ui); }
.desk-gal-dock-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--line-strong);
  background: var(--raised);
  color: var(--text);
  font: 550 .8125rem/1 var(--ui);
  cursor: pointer;
  flex: none;
}
.desk-gal-dock-btn:hover { border-color: var(--accent); background: var(--accent-soft); }
.desk-gallery-win > .desk-gal-head .icon-btn { width: 34px; height: 34px; }
.desk-gallery-win .gal-top { padding: 10px 12px 6px; background: var(--raised); flex: none; }
.desk-gallery-win .gal-search { min-height: 36px; padding: 6px 11px; border-radius: 9px; font-size: .875rem; }
.desk-gallery-win .gal-grid {
  display: grid;
  padding: 8px 12px 16px;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 12px;
  overflow-y: auto;
  flex: 1 1 auto;
  align-content: start;
}
.desk-gallery-win.is-docked .gal-grid { grid-template-columns: 1fr; }
.desk-gallery-win .desk-gal-card {
  margin: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--bg);
  overflow: hidden;
}
.desk-gallery-win .desk-gal-card img {
  width: 100%;
  height: 170px;
  object-fit: contain;
  background: rgba(0, 0, 0, .06);
  border-bottom: 1px solid var(--line);
  cursor: pointer;
}
.desk-gal-cap {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.desk-gal-name {
  font: 600 .86rem/1.25 var(--ui);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.desk-gal-desc {
  width: 100%;
  min-height: 52px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: var(--raised);
  color: var(--text);
  font: 400 .82rem/1.35 var(--ui);
  resize: vertical;
  box-sizing: border-box;
}
.desk-gal-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 2px;
}
.desk-gal-acts .btn {
  min-height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  font-size: .78rem;
}
.desk-gal-acts .btn.danger {
  border-color: color-mix(in srgb, var(--danger) 55%, var(--line));
  color: var(--danger);
}
.desk-gal-acts .btn.danger:hover {
  background: var(--danger);
  color: #fff;
}
`;
  document.head.append(style);
}

function readDeskRect() {
  try {
    const raw = sessionStorage.getItem(DESK_RECT_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch { return null; }
}

function writeDeskRect(rect) {
  try { sessionStorage.setItem(DESK_RECT_KEY, JSON.stringify(rect)); } catch {}
}

function clampDeskRect(rect) {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const maxW = Math.max(320, vw - 16);
  const maxH = Math.max(280, vh - DESK_TOP_MIN - 8);
  const width = Math.max(Math.min(340, maxW), Math.min(maxW, Math.round(rect.width || Math.min(DESK_DEFAULT_W, vw * 0.62))));
  const height = Math.max(Math.min(300, maxH), Math.min(maxH, Math.round(rect.height || Math.min(DESK_DEFAULT_H, vh * 0.72))));
  const left = Math.max(8, Math.min(Math.max(8, vw - width - 8), Math.round(rect.left ?? (vw - width) / 2)));
  const top = Math.max(DESK_TOP_MIN, Math.min(Math.max(DESK_TOP_MIN, vh - height - 8), Math.round(rect.top ?? (vh - height) / 2)));
  return { left, top, width, height, docked: !!rect.docked };
}

export function openGallery(opts) {
  if (openNow) {
    if (openNow.focus) openNow.focus();
    return openNow;
  }
  const desktop = isDesktopViewport();
  if (desktop) ensureDeskGalleryStyles();

  const { pid } = opts;
  const urls = new Map();
  const urlOf = (p) => { if (!urls.has(p.path)) urls.set(p.path, URL.createObjectURL(p.blob)); return urls.get(p.path); };
  let pics = [];
  const search = h('input', { type: 'search', class: 'field-input gal-search', placeholder: 'Search descriptions and file names', 'aria-label': 'Search the pictures', enterkeyhint: 'search' });
  const count = h('p', { class: 'muted small gal-count', role: 'status' });
  const grid = h('div', { class: 'gal-grid', 'aria-label': "The project's pictures" });

  let el;
  let deskState = null;
  let dockBtn = null;
  let resizeObs = null;
  let onWinResize = null;
  let onKeyDown = null;

  if (desktop) {
    const saved = readDeskRect();
    deskState = clampDeskRect(saved || { docked: false });
    dockBtn = h('button', {
      type: 'button',
      class: 'desk-gal-dock-btn',
      onclick: () => setDocked(!deskState.docked),
    }, deskState.docked ? 'Float' : 'Dock right');
    const head = h('header', { class: 'bar desk-gal-head' },
      h('h1', {}, opts.title || 'All pictures in this project'),
      dockBtn,
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close pictures', title: 'Close pictures', onclick: () => close() }, icon('close')));
    el = h('section', { class: 'gal-screen desk-gallery-win', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'All pictures' },
      head,
      h('div', { class: 'gal-top' }, search, count),
      grid);

    const applyDeskGeom = () => {
      deskState = clampDeskRect(deskState);
      el.classList.toggle('is-docked', deskState.docked);
      dockBtn.textContent = deskState.docked ? 'Float' : 'Dock right';
      dockBtn.setAttribute('aria-pressed', String(deskState.docked));
      dockBtn.title = deskState.docked ? 'Undock to a floating window' : 'Dock into the right Split View pane';
      if (!deskState.docked) {
        if (el.parentElement !== document.body) document.body.append(el);
        el.style.left = `${deskState.left}px`;
        el.style.top = `${deskState.top}px`;
        el.style.width = `${deskState.width}px`;
        el.style.height = `${deskState.height}px`;
      } else {
        el.style.left = '';
        el.style.top = '';
        el.style.width = '';
        el.style.height = '';
        if (window.__KALAMO_RIGHT_DOCK__) {
          window.__KALAMO_RIGHT_DOCK__.dock('gallery', el, {
            onReplace: () => {
              deskState.docked = false;
              close();
            },
          });
        } else if (el.parentElement !== document.body) {
          document.body.append(el);
        }
      }
      writeDeskRect(deskState);
    };

    const setDocked = (docked, fromCoordinator = false) => {
      if (!deskState.docked && docked && el.isConnected) {
        const r = el.getBoundingClientRect();
        if (r.width >= 300 && r.height >= 280) {
          deskState.left = Math.round(r.left);
          deskState.top = Math.round(r.top);
          deskState.width = Math.round(r.width);
          deskState.height = Math.round(r.height);
        }
      }
      if (deskState.docked && !docked && !fromCoordinator) {
        window.__KALAMO_RIGHT_DOCK__?.undock('gallery');
      }
      deskState.docked = !!docked;
      applyDeskGeom();
    };

    // Drag floating window by header bar
    head.addEventListener('pointerdown', (e) => {
      if (deskState.docked) return;
      if (e.button !== 0 || e.target.closest('button, input, a')) return;
      e.preventDefault();
      head.setPointerCapture(e.pointerId);
      const r = el.getBoundingClientRect();
      const ox = e.clientX - r.left;
      const oy = e.clientY - r.top;
      const w = r.width;
      const hgt = r.height;
      const onMove = (ev) => {
        const next = clampDeskRect({ ...deskState, left: ev.clientX - ox, top: ev.clientY - oy, width: w, height: hgt });
        deskState.left = next.left;
        deskState.top = next.top;
        el.style.left = `${next.left}px`;
        el.style.top = `${next.top}px`;
      };
      const onUp = () => {
        head.removeEventListener('pointermove', onMove);
        head.removeEventListener('pointerup', onUp);
        head.removeEventListener('pointercancel', onUp);
        writeDeskRect(deskState);
      };
      head.addEventListener('pointermove', onMove);
      head.addEventListener('pointerup', onUp);
      head.addEventListener('pointercancel', onUp);
    });

    if (typeof ResizeObserver !== 'undefined') {
      resizeObs = new ResizeObserver(() => {
        if (deskState.docked || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        if (r.width >= 300 && r.height >= 280) {
          const nw = Math.round(r.width), nh = Math.round(r.height);
          if (nw !== deskState.width || nh !== deskState.height) {
            deskState.width = nw;
            deskState.height = nh;
            writeDeskRect(deskState);
          }
        }
      });
      resizeObs.observe(el);
    }

    onWinResize = () => { if (el.isConnected && !deskState.docked) applyDeskGeom(); };
    window.addEventListener('resize', onWinResize);

    onKeyDown = (e) => {
      if (e.key === 'Escape' && el.contains(document.activeElement)) {
        e.preventDefault();
        close('x');
      }
    };
    el.addEventListener('keydown', onKeyDown);

    applyDeskGeom();
  } else {
    el = h('div', { class: 'gal-screen', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'All pictures' },
      h('header', { class: 'bar' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close pictures', onclick: () => close() }, icon('close')),
        h('h1', {}, opts.title || 'All pictures')),
      h('div', { class: 'gal-top' }, search, count),
      grid);
    document.body.append(el);
  }

  const layer = pushLayer((reason) => close(reason));
  let big = null;
  openNow = { close, focus: () => { try { search.focus(); } catch {} } };

  const altFor = (p, descText) => (descText || p.description || p.alt || p.name.replace(/\.[^.]*$/, '')).replace(/[[\]\\]/g, '').slice(0, 120);

  async function renameIt(p, saveDescFn) {
    const n = await ask('Rename picture', { value: p.name.replace(/\.[^.]*$/, ''), ok: 'Rename',
      note: p.used_in.length ? `The links in ${p.used_in.length} document${p.used_in.length === 1 ? '' : 's'} change too.` : '' });
    if (n == null) return;
    try {
      if (saveDescFn) await saveDescFn();
      const r = await renamePicture(pid, p.path, n);
      requestSync();
      if (big) big.close('done');
      load();
      opts.onChanged?.();
      toast(r.changed.length ? `Renamed to ${r.name}; ${r.changed.length} document${r.changed.length === 1 ? '' : 's'} updated.` : `Renamed to ${r.name || p.name}.`);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function deleteIt(p) {
    const ok = await confirmSheet(`Delete ${p.name}?`, `${p.used_in.length ? `It is used in ${p.used_in.length} document${p.used_in.length === 1 ? '' : 's'}: those show a missing picture until you restore it. ` : ''}It goes to the project's trash (the binder's Trash restores it).`, { ok: 'Delete', danger: true });
    if (!ok) return;
    try {
      await deletePicture(pid, p.path, L.deleteNode);
      requestSync();
      if (big) big.close('done');
      load();
      opts.onChanged?.();
      toast('Picture moved to the trash.');
    } catch (e) { toast(e.message, 'error'); }
  }

  function load() { pics = galleryList(pid); draw(); }

  function renderDesktopCard(p, canIns) {
    const u = urlOf(p);
    const desc = h('textarea', { class: 'desk-gal-desc', rows: 2, placeholder: p.alt || 'Add a description (what the picture shows)', 'aria-label': `Description for ${p.name}` });
    desc.value = p.description || (p.ai ? p.prompt : '') || '';
    const saved = h('small', { class: 'muted', role: 'status' });
    const saveDesc = async () => {
      const v = desc.value.replace(/\s+/g, ' ').trim();
      if (v === (p.description || '')) return;
      try {
        await setPictureInfo(pid, p.path, { description: v });
        p.description = v;
        p.shown = v || p.alt || p.prompt;
        saved.textContent = 'Description saved.';
        requestSync();
      } catch (e) { toast(e.message, 'error'); }
    };
    desc.addEventListener('change', saveDesc);

    const meta = [
      p.ai ? `Made by AI${p.model ? ` (${p.model})` : ''}` : '',
      p.edit_of ? `changed from ${p.edit_of.replace(/^images\//, '')}` : '',
      p.used_in.length ? `in ${p.used_in.length} document${p.used_in.length === 1 ? '' : 's'}` : 'not in a document yet',
    ].filter(Boolean).join(' · ');

    const b = (label, onclick, extra = {}) => h('button', { type: 'button', class: 'btn small', onclick, ...extra }, label);

    return h('figure', { class: 'desk-gal-card', dataset: { path: p.path } },
      h('img', { src: u, alt: p.shown || p.name, loading: 'lazy', title: 'Click to open full picture in a new tab', onclick: () => window.open(u, '_blank', 'noopener') }),
      h('figcaption', { class: 'desk-gal-cap' },
        h('div', { class: 'desk-gal-name', title: p.path }, p.name),
        desc,
        saved,
        p.prompt && p.prompt !== desc.value ? h('details', { class: 'small' }, h('summary', {}, 'What the AI was asked'), h('p', { class: 'muted small' }, p.prompt)) : null,
        h('div', { class: 'muted small', title: p.used_in.join('\n') }, meta),
        h('div', { class: 'desk-gal-acts' },
          b('Insert at cursor', async () => {
            await saveDesc();
            opts.onInsert(p.path, altFor(p, desc.value));
          }, { class: 'btn small primary', disabled: !canIns, title: canIns ? 'Insert at the cursor in the open document' : 'Open an unlocked document to insert' }),
          b('Open', () => window.open(u, '_blank', 'noopener'), { title: 'Show the picture on its own in a new tab' }),
          b('Start from this', async () => {
            await saveDesc();
            close('done');
            opts.onStartFrom(p.path);
          }, { disabled: p.svg, title: 'Make a new picture that starts from this one' }),
          b('Change part…', async () => {
            await saveDesc();
            close('done');
            opts.onChangePart(p.path);
          }, { disabled: p.svg, title: 'Paint over part of the picture and say what should change' }),
          b('Rename…', () => renameIt(p, saveDesc)),
          b('Delete', () => deleteIt(p), { class: 'btn small danger' }))));
  }

  function draw() {
    const shown = pics.filter((p) => matches(p, search.value));
    const canIns = opts.canInsert ? opts.canInsert() : false;
    count.textContent = pics.length ? `${shown.length} of ${pics.length} picture${pics.length === 1 ? '' : 's'}` : '';
    grid.replaceChildren(...shown.map((p) => (
      desktop
        ? renderDesktopCard(p, canIns)
        : h('button', { type: 'button', class: 'gal-card', dataset: { path: p.path }, onclick: () => showBig(p) },
          h('img', { src: urlOf(p), alt: p.shown || p.name, loading: 'lazy' }),
          h('span', { class: 'gal-cap' }, p.shown || p.name))
    )));
    if (!pics.length) grid.append(h('p', { class: 'muted gal-empty' }, 'This project has no pictures yet. Make one with AI Picture, or add one with /photo or /camera.'));
    else if (!shown.length) grid.append(h('p', { class: 'muted gal-empty' }, 'No picture matches the search.'));
  }
  search.addEventListener('input', draw);

  // ---------- Phone big view (< 960px, untouched) ----------
  function showBig(p) {
    if (big) return;
    const desc = h('textarea', { class: 'field-input gal-desc', rows: '2', 'aria-label': 'Description', placeholder: p.alt || 'Add a description (what the picture shows)' });
    desc.value = p.description || (p.ai ? p.prompt : '') || '';
    const saved = h('small', { class: 'muted gal-saved', role: 'status' });
    const saveDesc = async () => {
      const v = desc.value.replace(/\s+/g, ' ').trim();
      if (v === (p.description || '')) return;
      try {
        await setPictureInfo(pid, p.path, { description: v });
        p.description = v; p.shown = v || p.alt || p.prompt;
        saved.textContent = 'Description saved.';
        requestSync();
        draw();
      } catch (e) { toast(e.message, 'error'); }
    };
    desc.addEventListener('change', saveDesc);
    const meta = [p.ai ? `Made by AI${p.model ? ` (${p.model})` : ''}` : '', p.edit_of ? `changed from ${p.edit_of.replace(/^images\//, '')}` : '',
      p.used_in.length ? `in ${p.used_in.length} document${p.used_in.length === 1 ? '' : 's'}` : 'not in a document yet'].filter(Boolean).join(' · ');
    const canInsert = opts.canInsert ? opts.canInsert() : false;
    const act = async (fn) => { await saveDesc(); close('done'); fn(); };
    const altText = () => altFor(p, desc.value);

    const actionsEl = h('div', { class: 'gal-actions' },
      h('button', { type: 'button', class: 'btn small primary gal-insert', disabled: !canInsert, onclick: () => act(() => opts.onInsert(p.path, altText())) }, icon('insert'), 'Insert in document'),
      h('button', { type: 'button', class: 'btn small gal-change', disabled: p.svg, onclick: () => act(() => opts.onChangePart(p.path)) }, 'Change part…'),
      h('button', { type: 'button', class: 'btn small gal-start', disabled: p.svg, onclick: () => act(() => opts.onStartFrom(p.path)) }, 'New picture from this'),
      h('button', { type: 'button', class: 'btn small gal-rename', onclick: () => renameIt(p, saveDesc) }, 'Rename…'),
      h('button', { type: 'button', class: 'btn small ghost gal-delete', onclick: () => deleteIt(p) }, icon('trash'), 'Delete'));

    const box = h('div', { class: 'gal-big', role: 'dialog', 'aria-modal': 'true', 'aria-label': p.name },
      h('header', { class: 'bar' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Back to all pictures', onclick: () => closeBig() }, icon('back')),
        h('h1', {}, p.name)),
      h('div', { class: 'gal-big-main' },
        h('div', { class: 'gal-big-pic' }, h('img', { src: urlOf(p), alt: p.shown || p.name })),
        h('div', { class: 'gal-big-side' },
          h('label', { class: 'field-label' }, 'Description'), desc, saved,
          p.prompt && p.prompt !== desc.value ? h('details', { class: 'small gal-prompt' }, h('summary', {}, 'What the AI was asked'), h('p', {}, p.prompt)) : null,
          h('p', { class: 'muted small gal-meta', title: p.used_in.join('\n') }, meta),
          p.used_in.length ? h('details', { class: 'small gal-used' }, h('summary', {}, 'Where it is used'),
            h('ul', {}, p.used_in.map((d) => h('li', {}, docTitle(d))))) : null,
          actionsEl,
          canInsert ? null : h('p', { class: 'muted small' }, 'Open a document to insert a picture.'),
          p.svg ? h('p', { class: 'muted small' }, 'A drawing (SVG) cannot be sent to a picture model.') : null)));

    document.body.append(box);
    const bigLayer = pushLayer((reason) => closeBig(reason));
    big = { close: closeBig };
    function closeBig(reason) {
      if (!big) return;
      big = null;
      if (reason !== 'back') popLayer(bigLayer);
      saveDesc();
      box.remove();
    }
  }

  function close(reason) {
    if (!openNow) return;
    if (big) big.close(reason === 'back' ? 'nav' : reason);
    openNow = null;
    if (desktop && deskState?.docked) window.__KALAMO_RIGHT_DOCK__?.undock('gallery');
    if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
    if (onWinResize) { window.removeEventListener('resize', onWinResize); onWinResize = null; }
    if (onKeyDown) { el.removeEventListener('keydown', onKeyDown); onKeyDown = null; }
    if (reason !== 'back') popLayer(layer);
    el.remove();
    setTimeout(() => { for (const u of urls.values()) URL.revokeObjectURL(u); }, 1000);
    opts.onClose?.();
  }
  load();
  return { close };
}
