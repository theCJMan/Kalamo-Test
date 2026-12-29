// Importing on the phone (DECISIONS 55.1-55.5, 55.12): press and hold a folder → Import… → Images (the gallery),
// Photos (Kalamo's camera) or Documents (files on the phone). Imports run one by one in the background: a small card
// at the top shows how far each one is, with Stop; the writer goes on writing meanwhile.
//   * Photos of notes → ONE document for all the photos chosen together, read by the import model (the desktop's
//     prompt for printed or handwritten notes); the cost is estimated first; Stop keeps what was read.
//   * Photos taken in Kalamo are kept in <project>/originals; gallery photos are not copied (the gallery has them).
//   * Documents: PDF (own text free; pages without text read by the import model when ticked), .docx, .doc, .xlsx,
//     .pptx, .odt, .ods, .odp, .html/.htm, .rtf, .txt, .md → one document per file; pictures in them go to
//     <project>/images.
import { resolveNotes } from './footnotes.js';
import { h, icon, toast, sheet, button, actionSheet, cleanName, fmtWords, countWords } from './util.js';
import * as fs from './vfs.js';
import * as L from './library.js';
import * as ai from './ai.js';
import { getKey, importModel } from './settings.js';
import { shrinkPhoto, dataUrl, saveOriginal, savePicture, stampStem, safeStem } from './pictures.js';
import { openCamera, pickImages, pickFiles } from './camera.js';
import { requestSync } from './main.js';
import { nextNumberedName, extractFirstThreeWords } from './quick_actions.js';
import { convertDrawioToExcalidraw, isDrawioFile } from './drawio.js';

export const PHOTO_PROMPT = 'This is a photo of notes (printed or handwritten; a page of class notes, a whiteboard or a slide). Write out ' +
  'all the text in it exactly as it is, as pure Markdown ONLY: headings with #, bullet lists with "- ", numbered lists ' +
  'with "1. ", "2. ", tables as Markdown tables. NEVER output HTML tags such as <ul>, <ol>, <li>, <p>, or <br> ' +
  '(even inside lists or tables). Convert ALL mathematical formulas, equations, fractions, roots, powers, trigonometry, ' +
  'and scientific expressions into LaTeX between $...$ (inline, e.g. $\\frac{3}{4}$, $\\sqrt{x+1}$, $x^{2}+3x=0$) or ' +
  '$$...$$ on its own line (display equations); write chemical equations with $\\ce{...}$ (e.g. $\\ce{2H2 + O2 -> 2H2O}$). ' +
  'Keep every word; do not summarise, translate or add anything, and correct nothing. ' +
  'Where a word cannot be read, write [?]. Where there is a drawing, diagram, graph or chart, write ' +
  '[Diagram: y1, x1, y2, x2 | short description] on its own line using normalized 0-1000 coordinates ' +
  '(y1=top, x1=left, y2=bottom, x2=right of the diagram in the photo; e.g. [Diagram: 200, 120, 650, 880 | labeled plant cell]). ' +
  'Ignore what is only around the paper (the desk, fingers, shadows). If there is no text, reply with nothing.';
export const PAGE_PROMPT = 'This is page {page} of a document. Write out all its text exactly as it is, as pure Markdown ONLY: ' +
  'headings with #, bullet lists with "- ", numbered lists with "1. ", "2. ", tables as Markdown tables, bold and italics ' +
  'where the page shows them. NEVER output HTML tags such as <ul>, <ol>, <li>, <p>, or <br>. Convert ALL mathematical ' +
  'formulas, equations, fractions, roots, powers, trigonometry, and scientific expressions into LaTeX between $...$ ' +
  '(inline, e.g. $\\frac{3}{4}$, $\\sqrt{x+1}$) or $$...$$ on its own line (display equations); write chemical equations ' +
  'with $\\ce{...}$ (e.g. $\\ce{2H2 + O2 -> 2H2O}$). Keep every word; do not summarise, ' +
  'translate, correct or add anything. Leave out page numbers and running headers or footers. Nothing after the last | of a ' +
  'table row. If the page has a picture, chart or diagram, write [Picture] where it is. If the page has no text, reply with nothing.';
export const DOC_ACCEPT = '.pdf,.docx,.doc,.epub,.xlsx,.pptx,.odt,.ods,.odp,.html,.htm,.rtf,.txt,.md,.markdown,.drawio,.dio,.zip,.scriv,' +
  'application/pdf,application/epub+zip,application/zip,application/x-zip-compressed,text/plain,text/markdown,text/html,application/rtf,text/rtf,application/msword,' +
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document,' +
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,' +
  'application/vnd.openxmlformats-officedocument.presentationml.presentation,' +
  'application/vnd.oasis.opendocument.text,application/vnd.oasis.opendocument.spreadsheet,' +
  'application/vnd.oasis.opendocument.presentation,application/xml,text/xml';
const DOC_EXT = ['pdf', 'docx', 'doc', 'epub', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'html', 'htm', 'rtf', 'txt', 'md', 'markdown', 'drawio', 'dio', 'zip', 'scriv'];
const ARCHIVE_ACCEPT = '.zip,.scriv,application/zip,application/x-zip-compressed';
const MEDIA_COPY_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf']);
const FOLDER_CONVERT_EXT = new Set(['md', 'markdown', 'txt', 'rtf', 'html', 'htm', 'docx', 'odt', 'drawio', 'dio']);
/** What the card says while a file is read (by kind). */
const READING = {
  pptx: 'Reading the slides, their notes, tables and pictures…', odp: 'Reading the slides, their notes, tables and pictures…',
  xlsx: 'Reading the sheets…', ods: 'Reading the sheets…', html: 'Reading the web page (nothing is fetched)…',
  htm: 'Reading the web page (nothing is fetched)…', rtf: 'Reading the text, tables and pictures…', doc: 'Reading the old Word file…',
  epub: 'Reading the e-book chapters…', zip: 'Reading the archive…', scriv: 'Reading the Scrivener archive…',
};
const extOf = (name) => (String(name).match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
const today = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Notes the phone adds after the shared readers (owner, test round 18 Nov 2026; the readers stay the desktop's own):
 * a web page with 3D views, videos, frames or programs keeps only its words and pictures; an old .doc with pictures
 * does not bring them in yet (BACKLOG: .doc pictures, desktop and phone together).
 */
export function phoneNotes(ext, buf) {
  const notes = [];
  const bytes = new Uint8Array(buf);
  if (ext === 'html' || ext === 'htm') {
    const text = new TextDecoder('latin1').decode(bytes.subarray(0, 8 * 1024 * 1024)).toLowerCase();
    const live = (text.match(/<(canvas|video|audio|iframe|object|embed|model-viewer)\b/g) || []).length;
    if (live || /<script\b/.test(text)) {
      notes.push('This page also had ' + (live ? `${live} moving or interactive part(s) (3D views, videos, frames)` : 'programs (scripts)') +
        '. Kalamo keeps only the words and pictures, so what the page draws while it runs is not imported.');
    }
  } else if (ext === 'doc') {
    // picture data inside the file: PNG, JPEG or EMF (Word keeps pictures whole in its "Data" part)
    const marks = [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x20, 0x45, 0x4d, 0x46]];
    const has = marks.some((m) => { for (let i = 0; i + m.length <= bytes.length; i++) { let k = 0; while (k < m.length && bytes[i + k] === m[k]) k++; if (k === m.length) return true; } return false; });
    if (has) notes.push('Pictures in old .doc files are not imported yet: open the file in Word and save it as .docx to keep them.');
  }
  return notes;
}

// ---------- listeners (the writing screen refreshes its binder) ----------
const doneListeners = new Set();
export function onImported(fn) { doneListeners.add(fn); return () => doneListeners.delete(fn); }

// ---------- the queue and its cards ----------
const queue = [];
let active = null;
let tray = null;
function cardTray() {
  if (!tray || !tray.isConnected) {
    tray = h('div', { class: 'bg-tasks', role: 'region', 'aria-label': 'Imports running in the background' });
    document.body.append(tray);
  }
  return tray;
}

function task(name) {
  const msg = h('div', { class: 'bg-msg' }, 'Waiting for the import before it…');
  const bar = h('progress', { max: 100, value: 0 });
  const stopBtn = h('button', { type: 'button', class: 'bg-stop', 'aria-label': `Stop importing ${name}` }, icon('stop'), 'Stop');
  const card = h('div', { class: 'bg-task' }, h('div', { class: 'bg-row' }, h('b', { class: 'bg-name' }, name), stopBtn), msg, bar);
  const T = {
    name, stopped: false, run: null, stopNote: 'Stopping…',
    set(m, pct) { msg.textContent = m; if (pct != null) bar.value = pct; },
    close() { card.remove(); if (tray && !tray.children.length) { tray.remove(); tray = null; } },
  };
  stopBtn.addEventListener('click', () => {
    if (T.stopped) return;
    T.stopped = true;
    stopBtn.disabled = true;
    const i = queue.findIndex((j) => j.T === T);
    if (i >= 0) { queue.splice(i, 1); T.close(); toast(`${name}: not imported.`); return; }
    T.set(T.stopNote);
    if (T.run) T.run.stop();
  });
  cardTray().append(card);
  return T;
}

function enqueue(name, fn) {
  const T = task(name);
  queue.push({ T, fn });
  pump();
}
async function pump() {
  if (active || !queue.length) return;
  active = queue.shift();
  const { T, fn } = active;
  try { await fn(T); } catch (e) { console.error(e); toast(`${T.name}: ${e.message}`, 'error'); }
  finally { T.close(); active = null; pump(); }
}
export const busy = () => !!active || queue.length > 0;

/** Convert any stray HTML list/break tags from AI OCR into clean Markdown bullets/lists so <ol><li> never leaks. */
export function cleanOcrMarkdown(raw) {
  let s = String(raw || '').replace(/^```(?:markdown)?\s*|\s*```$/g, '').trim();
  if (!s || !/<(?:ul|ol|li|br|p)\b/i.test(s)) return s;
  const decode = (t) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  // Convert <ul>...</ul> and <ol>...</ol> blocks to Markdown bullets ('- ')
  const convertList = (tag, ordered) => {
    const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
    s = s.replace(re, (_, inner) => {
      const items = [];
      inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (__, body) => {
        const clean = decode(body.replace(/<br\s*\/?>/gi, ' ').replace(/<\/?p\b[^>]*>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
        if (clean) items.push(clean);
        return '';
      });
      if (!items.length) return '';
      // If items already start with a bullet glyph or are unordered, emit '- '; for <ol> emit '- ' if bullet-like else '1. '
      return '\n' + items.map((it, idx) => {
        const stripped = it.replace(/^[•●▪◦‣–—*-]\s+/, '');
        if (!ordered || /^[•●▪◦‣–—*-]\s+/.test(it)) return `- ${stripped}`;
        return `${idx + 1}. ${it}`;
      }).join('\n') + '\n';
    });
  };
  // Handle nested lists inside-out (up to 3 passes)
  for (let pass = 0; pass < 3 && /<(?:ul|ol)\b/i.test(s); pass++) {
    convertList('ul', false);
    convertList('ol', true);
  }
  // Catch any orphaned <li>...</li> tags outside a list wrapper
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, body) => {
    const clean = decode(body.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
    return clean ? `\n- ${clean}` : '';
  });
  s = s.replace(/<\/?(?:ul|ol)\b[^>]*>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_, body) => `\n${decode(body.trim())}\n`);
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Crop any [Diagram: y1, x1, y2, x2 | description] regions out of a photo (0-1000 normalized coordinates),
 * save each cutout into <project>/images/, and replace the tag in place with ![description](images/...).
 */
async function cropPhotoDiagrams(pid, rel, blob, md, stemBase) {
  const re = /\[Diagram:\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:\|\s*([^\]]*))?\]/gi;
  const matches = [...String(md || '').matchAll(re)];
  if (!matches.length) return md;
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { return md; }
  let out = md;
  let idx = 0;
  try {
    const W = bmp.width, H = bmp.height;
    for (const m of matches) {
      const y1 = Math.max(0, Math.min(1000, Number(m[1])));
      const x1 = Math.max(0, Math.min(1000, Number(m[2])));
      const y2 = Math.max(0, Math.min(1000, Number(m[3])));
      const x2 = Math.max(0, Math.min(1000, Number(m[4])));
      const desc = (m[5] || 'Diagram').trim();
      if (y2 <= y1 + 10 || x2 <= x1 + 10) {
        out = out.replace(m[0], `*[Diagram: ${desc}]*`);
        continue;
      }
      // Add 2% padding around the bounding box so labels near edges are never clipped
      const padX = Math.round(W * 0.02), padY = Math.round(H * 0.02);
      const sx = Math.max(0, Math.floor((x1 / 1000) * W) - padX);
      const sy = Math.max(0, Math.floor((y1 / 1000) * H) - padY);
      const ex = Math.min(W, Math.ceil((x2 / 1000) * W) + padX);
      const ey = Math.min(H, Math.ceil((y2 / 1000) * H) + padY);
      const cw = Math.max(16, ex - sx), ch = Math.max(16, ey - sy);
      const c = document.createElement('canvas');
      c.width = cw; c.height = ch;
      c.getContext('2d').drawImage(bmp, sx, sy, cw, ch, 0, 0, cw, ch);
      const cutBlob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.90));
      if (cutBlob) {
        idx++;
        const pic = await savePicture(pid, rel, cutBlob, `${stemBase}_diag${idx}`);
        out = out.replace(m[0], `![${desc.replace(/[\[\]]/g, '')}](${pic.src})`);
      } else {
        out = out.replace(m[0], `*[Diagram: ${desc}]*`);
      }
    }
  } finally {
    bmp.close?.();
  }
  return out;
}

/** Prominent persistent modal alert for import / AI failures so the user never misses an out-of-credit or OCR error. */
function showImportErrorSheet({ title = 'Import failed', message = 'Nothing was imported.', detail = '', creditError = false } = {}) {
  const actions = [];
  if (creditError) {
    actions.push(button('Load Credit', () => {
      window.open('https://openrouter.ai/settings/credits', '_blank', 'noopener');
    }, 'primary'));
  }
  const s = sheet({
    title,
    body: h('div', {},
      h('p', { style: { color: 'var(--danger)', fontWeight: '600', marginBottom: '8px' } }, message),
      detail ? h('p', { class: 'note' }, detail) : null,
      creditError ? h('p', { class: 'note' }, 'Add credit to your AI provider account, or switch to a free model in Settings → AI & keys, then try importing again.') : null,
    ),
    actions: [
      ...actions,
      button('OK', () => s.close('done'), creditError ? 'ghost' : 'primary'),
    ],
  });
}

// ---------- one AI reading (a photo or a page) ----------
async function aiRead(T, img, prompt, model, info) {
  let text = '', error = null, cost = 0, finished = false;
  const run = ai.startRun({ model, temperature: 0, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: img } }] }] },
    info, (e) => {
      if (e.type === 'delta') text += e.text;
      else if (e.type === 'error') error = e.message;
      else if (e.type === 'done') { cost = e.cost || 0; finished = !e.stopped && e.finish_reason !== 'error'; }
    });
  T.run = run;
  await run.done;
  T.run = null;
  return { text: cleanOcrMarkdown(text), cost, finished, error };
}

/** What one picture costs to read, roughly (the desktop's estimate: 1,500 tokens in, 900 out). */
async function perPicture(model) {
  const info = await ai.infoFor(model).catch(() => null);
  return { info, each: info?.prompt_price != null && info?.completion_price != null ? info.prompt_price * 1500 + info.completion_price * 900 : null };
}

// ---------- writing the result ----------
const plain = (title) => { try { return cleanName(String(title).replace(/[\\*_`~[\]]/g, '')).slice(0, 80); } catch (e) { return 'Imported'; } };
/** A new document in folder `parent`, never over another one: "Name", "Name (2)"… Returns its path in the project. */
async function newDoc(pid, parent, stem, text, ext = '.md') {
  const base = plain(stem) || 'Imported';
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} (${n})`;
    const path = (parent ? `${pid}/${parent}/` : `${pid}/`) + name + ext;
    if (fs.exists(path)) continue;
    return L.createNode(pid, parent, 'file', name + ext, text);
  }
}
/** Picture links were written relative to the project; make them right for a document in folder `parent`. */
const relink = (md, parent) => {
  const depth = String(parent || '').split('/').filter(Boolean).length;
  return depth ? md.replace(/\]\(images\//g, '](' + '../'.repeat(depth) + 'images/') : md;
};
async function noteOriginals(pid, top, originals) {
  const p = `${pid}/.kalamo/imports.json`;
  let m = {};
  try { m = JSON.parse(fs.read(p) || '{}'); } catch (e) { m = {}; }
  m[top] = { original: originals[0], originals, split: false };
  await fs.write(p, JSON.stringify(m, null, 2));
}
function finished(pid, rel, message) {
  for (const fn of doneListeners) { try { fn(pid, rel); } catch (e) { console.error(e); } }
  requestSync();
  toast(message);
}

// ---------- "Import what?" ----------
/** Ask what to import into folder `parent` ('' = the top of the project), then start it. */
export function startImport(pid, parent) {
  actionSheet('Import what?', [
    { label: 'Images from the gallery', icon: 'image', run: () => importImages(pid, parent) },
    { label: 'Photos with the camera', icon: 'camera', run: () => importCameraPhotos(pid, parent) },
    { label: 'Documents (PDF, Word, EPUB, Excel, PowerPoint, OpenDocument, web page, RTF, text)', icon: 'doc', run: () => importDocuments(pid, parent) },
    { label: 'Import a folder…', icon: 'folder', run: () => importFolder(pid, parent) },
    { label: 'Reedsy / Scrivener archive (.zip, .scriv)', icon: 'book', run: () => importArchive(pid, parent) },
  ]);
}

function needKey() {
  if (ai.hasKeyFor(importModel())) return false;
  toast('Reading photos needs an AI API key: Settings → AI & keys.', 'error');
  return true;
}

export async function importImages(pid, parent) {
  if (needKey()) return;
  const files = await pickImages();
  if (!files.length) return;
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const base = sorted[0].name.replace(/\.[^.]+$/, '');
  const photos = sorted.map((f) => ({ blob: f, name: f.name, fromGallery: true }));
  const choice = await confirmPhotos(photos, sorted.length > 1 ? `${base} and ${sorted.length - 1} more` : base);
  if (choice) enqueue(choice.name, (T) => readPhotos(T, pid, parent, photos, choice.name, false, choice.pictures));
}

export async function importCameraPhotos(pid, parent) {
  if (needKey()) return;
  const shots = await openCamera({ title: 'Photos of notes' });
  if (!shots || !shots.length) return;
  const d = new Date();
  const name = `Notes ${today()} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  const photos = shots.map((s, i) => ({ blob: s.blob, name: `${name} ${i + 1}.jpg` }));
  const choice = await confirmPhotos(photos, name);
  if (choice) enqueue(choice.name, (T) => readPhotos(T, pid, parent, photos.map((p, i) => ({ ...p, name: `${choice.name} ${i + 1}.jpg` })), choice.name, true, choice.pictures));
}

/** The photos chosen, the name of the document, diagram mode, and the cost; resolves {name, pictures} or null. */
async function confirmPhotos(photos, defaultName) {
  const model = importModel();
  const { info, each } = await perPicture(model);
  return new Promise((resolve) => {
    const urls = photos.slice(0, 12).map((p) => URL.createObjectURL(p.blob));
    const name = h('input', { type: 'text', class: 'field-input', value: defaultName, maxlength: '80', 'aria-label': 'Name of the document' });
    const picSel = h('select', { class: 'field-input', 'aria-label': 'Diagrams and pictures' },
      h('option', { value: 'cut', selected: true }, 'Cut out diagrams & place in text (recommended)'),
      h('option', { value: 'page' }, 'Keep full photo alongside text'),
      h('option', { value: 'none' }, 'Text only (no pictures)'),
    );
    let out = null;
    const s = sheet({
      title: 'Import photos of notes',
      body: h('div', {},
        h('p', {}, `${photos.length} photo(s). The AI writes out the text in each (printed or handwritten), in this order, into one document.`),
        h('div', { class: 'thumbs' }, urls.map((u, i) => h('img', { src: u, alt: `Photo ${i + 1}` })), photos.length > 12 ? h('span', { class: 'muted' }, `+${photos.length - 12}`) : null),
        h('p', { class: 'cost-line' }, h('b', {}, `${info?.name || model}: `), each != null ? `about ${ai.money(each * photos.length)} for all of them.` : 'the cost is shown when it is done.'),
        h('label', { class: 'field-label' }, 'Name'), name,
        h('label', { class: 'field-label' }, 'Diagrams & pictures'), picSel,
        h('p', { class: 'muted small' }, 'It runs in the background: you can go on writing. Stop keeps the photos already read.')),
      onClose: () => { urls.forEach((u) => URL.revokeObjectURL(u)); resolve(out); },
      actions: [button('Cancel', () => s.close('done'), 'ghost'), button('Import', () => { out = { name: name.value.trim() || defaultName, pictures: picSel.value }; s.close('done'); }, 'primary')],
    });
  });
}

async function readPhotos(T, pid, parent, photos, docName, keep, picturesMode = 'cut') {
  const model = importModel();
  const { info } = await perPicture(model);
  T.stopNote = 'Stopping… the photos already read are kept.';
  let cost = 0, sentNotDone = null, lastError = null;
  const parts = [];
  for (const [i, p] of photos.entries()) {
    if (T.stopped) break;
    T.set(`Reading photo ${i + 1} of ${photos.length}…${cost ? ' ' + ai.money(cost) + ' so far' : ''}`, 5 + 85 * i / photos.length);
    let img;
    try { img = await dataUrl(p.fromGallery ? await shrinkPhoto(p.blob) : p.blob); } catch (e) {
      if (/hei[cf]$/i.test(p.name) && model.startsWith('google/') && p.blob.size < 14e6) img = (await dataUrl(p.blob)).replace(/^data:[^;]*;/, `data:image/${extOf(p.name)};`);
      else { toast(`${p.name}: this picture could not be opened; it is left out.`, 'error'); continue; }
    }
    const r = await aiRead(T, img, PHOTO_PROMPT, model, info);
    cost += r.cost;
    if (r.error || (T.stopped && !r.finished)) {
      if (r.error) lastError = r.error;
      sentNotDone = i + 1;
      break;
    }
    parts.push({ p, text: r.text || `*(No text was found on photo ${i + 1}.)*` });
  }
  if (!parts.length) {
    showImportErrorSheet({
      title: isCreditError(lastError) ? 'AI Credit Needed — Nothing Imported' : 'Nothing Was Imported',
      message: lastError || `${docName}: nothing was imported${cost ? ` (${ai.money(cost)} spent)` : ''}.`,
      detail: lastError ? `Document "${docName}" was not created because AI reading failed.` : '',
      creditError: isCreditError(lastError),
    });
    return;
  }
  if (lastError) {
    showImportErrorSheet({
      title: isCreditError(lastError) ? 'AI Credit Ran Out Mid-Import' : 'AI Error Mid-Import',
      message: lastError,
      detail: `${parts.length} of ${photos.length} photo(s) were read and saved; remaining photos were skipped.`,
      creditError: isCreditError(lastError),
    });
  }
  T.set('Writing the document…', 95);
  const originals = [];
  if (keep) for (const { p } of parts) originals.push(await saveOriginal(pid, p.blob, p.name));
  const rel = await newDoc(pid, parent, docName, '');
  const stemBase = stampStem('photo');
  const renderedParts = [];
  for (let i = 0; i < parts.length; i++) {
    const { p, text } = parts[i];
    if (picturesMode === 'page') {
      const pic = await savePicture(pid, rel, p.blob, `${stemBase}_${i + 1}`);
      const cleaned = text.replace(/\[Diagram:\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:\|\s*([^\]]*))?\]/gi, (_, d) => `*[Diagram: ${(d || 'Diagram').trim()}]*`);
      renderedParts.push(`![](${pic.src})\n\n${cleaned}`);
    } else if (picturesMode === 'cut') {
      renderedParts.push(await cropPhotoDiagrams(pid, rel, p.blob, text, `${stemBase}_${i + 1}`));
    } else {
      renderedParts.push(text.replace(/\[Diagram:\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:\|\s*([^\]]*))?\]/gi, (_, d) => `*[Diagram: ${(d || 'Diagram').trim()}]*`));
    }
  }
  const label = `${parts.length} photo${parts.length === 1 ? '' : 's'}`;
  const md = `*Imported from ${label} on ${today()}.*\n\n` + renderedParts.join('\n\n') + '\n' +
    (parts.length < photos.length ? `\n*(Stopped after photo ${parts.length} of ${photos.length}; import the other photos again to add them.)*\n` : '');
  await L.saveDoc(pid, rel, md);
  if (originals.length) await noteOriginals(pid, rel, originals);
  finished(pid, rel, `Imported "${docName}": ${parts.length} of ${photos.length} photo(s), ${ai.money(cost)}.` +
    (sentNotDone ? ` Photo ${sentNotDone} was sent but not finished (not kept, may still be billed).` : '') +
    (originals.length ? ' The photos are kept in "originals".' : ''));
}

// ---------- documents ----------
export async function importDocuments(pid, parent) {
  const files = (await pickFiles(DOC_ACCEPT, { multiple: true })).filter((f) => {
    if (isDrawioFile(f.name) || DOC_EXT.includes(extOf(f.name))) return true;
    toast(`${f.name}: the phone imports PDF, Word (.docx, .doc), Excel (.xlsx), PowerPoint (.pptx), OpenDocument (.odt, .ods, .odp), draw.io (.drawio, .dio), web pages (.html), Rich Text (.rtf), text and Markdown files.`, 'error');
    return false;
  });
  if (!files.length) return;
  // Skip redundant confirmation popup — import immediately in the background
  const pref = fs.kvGet('import_mode_default', '');
  const useAi = pref === 'free' ? false : ai.hasKeyFor(importModel());
  toast(files.length === 1 ? `Importing "${files[0].name}" in the background…` : `Importing ${files.length} files in the background…`);
  for (const f of files) {
    const ext = extOf(f.name);
    if (ext === 'zip' || ext === 'scriv') enqueue(f.name, (T) => importArchiveFile(T, pid, parent, f));
    else enqueue(f.name, (T) => readDocument(T, pid, parent, f, useAi));
  }
}

async function importDrawioToProject(pid, parent, file) {
  const stem = file.name.replace(/\.(?:drawio\.xml|drawio\.svg|drawio|dio)$/i, '') || 'Diagram';
  const pages = await convertDrawioToExcalidraw(await file.text(), stem);
  const sections = [];
  for (let i = 0; i < pages.length; i++) {
    const pg = pages[i];
    const base = safeStem(pages.length > 1 ? `${stem}-${pg.name}` : stem);
    let path = `${pid}/images/${base}.excalidraw.svg`;
    for (let n = 2; fs.exists(path); n++) path = `${pid}/images/${base}-${n}.excalidraw.svg`;
    await fs.write(path, { blob: new Blob([pg.svg], { type: 'image/svg+xml' }), mime: 'image/svg+xml' });
    const imgRel = path.slice(pid.length + 1);
    const heading = pages.length > 1 ? `## ${pg.name}\n\n` : '';
    sections.push(`${heading}![${pg.name}](${imgRel})`);
  }
  const md = relink(`# ${stem}\n\n*Imported from draw.io (${file.name}) as editable Excalidraw drawing${pages.length > 1 ? 's' : ''}. Tap the diagram to edit.*\n\n${sections.join('\n\n')}\n`, parent);
  const rel = await newDoc(pid, parent, stem, md);
  return { rel, count: pages.length };
}

async function readDocument(T, pid, parent, file, useAi, opts = {}) {
  const ext = extOf(file.name);
  const stem = file.name.replace(/\.[^.]+$/, '');
  if (isDrawioFile(file.name)) {
    T.set('Converting draw.io diagram to Excalidraw…', 50);
    const { rel, count } = await importDrawioToProject(pid, parent, file);
    finished(pid, rel, `Imported "${file.name}" (${count} editable Excalidraw diagram${count === 1 ? '' : 's'}).`);
    return;
  }
  if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
    T.set('Reading…', 50);
    const text = await file.text();
    const rel = await newDoc(pid, parent, stem, text, ext === 'txt' ? '.txt' : '.md');
    finished(pid, rel, `Imported "${file.name}" (${fmtWords(countWords(text))}).`);
    return;
  }
  if (ext === 'epub') {
    T.set(READING.epub, 40);
    const buf = await file.arrayBuffer();
    if (T.stopped) { toast(`${file.name}: stopped; nothing was imported.`); return; }
    const md = await epubToMarkdown(buf, stem);
    if (T.stopped) { toast(`${file.name}: stopped; nothing was imported.`); return; }
    const rel = await newDoc(pid, parent, stem, `*Imported from ${file.name} on ${today()}.*\n\n` + (md.trim() || '(This e-book had no readable text.)') + '\n');
    finished(pid, rel, `Imported "${file.name}".`);
    return;
  }
  const off = await import('./office.js');
  const pics = new off.Pictures(stem, (rel) => fs.exists(`${pid}/${rel}`));
  let md, warnings = [], extra = '';
  let savedViewerRel = null;
  if (opts.keepOriginal && (ext === 'pdf' || ext === 'html' || ext === 'htm')) {
    savedViewerRel = await saveViewerFile(pid, parent, file);
  }
  if (ext === 'pdf') {
    ({ md, extra } = await readPdf(T, pid, file, pics, useAi));
    if (md == null) return;
  } else {
    T.set(READING[ext] || 'Reading the text, headings, lists, tables and pictures…', 40);
    const buf = await file.arrayBuffer();
    if (T.stopped) { toast(`${file.name}: stopped; nothing was imported.`); return; }
    let r;
    if (['docx', 'pptx', 'xlsx'].includes(ext)) r = await (ext === 'docx' ? off.docxToMd(buf, pics) : ext === 'pptx' ? off.pptxToMd(buf, pics) : off.xlsxToMd(buf));
    else if (ext === 'doc') r = (await import('./olddoc.js')).docToMd(buf);
    else {
      const more = await import('./moredocs.js');
      r = await (ext === 'odt' ? more.odtToMd(buf, pics) : ext === 'odp' ? more.odpToMd(buf, pics) : ext === 'ods' ? more.odsToMd(buf)
        : ext === 'rtf' ? more.rtfToMd(buf, pics) : more.htmlToMd(buf, pics));
    }
    if (T.stopped) { toast(`${file.name}: stopped; nothing was imported.`); return; }
    md = r.md; warnings = [...r.warnings, ...phoneNotes(ext, buf)];
  }
  T.set('Saving the document and its pictures…', 92);
  for (const p of pics.list) await fs.write(`${pid}/images/${p.name}`, { blob: p.blob, mime: p.blob.type });
  const body = resolveNotes(md.trim() ? md : '(This file had no text that could be read.)\n');   // B25, as the desktop's write_import
  const rel = await newDoc(pid, parent, stem, `*Imported from ${file.name} on ${today()}.*\n\n` + relink(body, parent));
  if (savedViewerRel) await noteOriginals(pid, rel, [savedViewerRel]);
  finished(pid, rel, `Imported "${file.name}"${extra}.${savedViewerRel ? ' Original kept for inline viewer.' : ''}${warnings.length ? ' ' + warnings.join(' ') : ''}`);
}

async function readPdf(T, pid, file, pics, useAi) {
  const { openPdf, pagesToMarkdown } = await import('./pdfread.js');
  T.stopNote = 'Stopping… nothing is imported yet.';
  const pdf = await openPdf(await file.arrayBuffer(), { onPage: (n, total) => T.set(`Reading page ${n} of ${total}…`, 2 + 40 * n / total), stopped: () => T.stopped });
  try {
    if (T.stopped) { toast(`${file.name}: stopped before anything was read. Nothing was imported.`); return { md: null }; }
    const model = importModel();
    const { info } = await perPicture(model);
    const scans = useAi && ai.hasKeyFor(model) ? pdf.pages.filter((p) => p.scanned) : [];
    T.stopNote = 'Stopping… the pages already read are kept.';
    let cost = 0, cut = pdf.total, done = 0;
    for (const [i, p] of scans.entries()) {
      if (T.stopped) { cut = p.n - 1; break; }
      T.set(`AI is reading page ${p.n} (${i + 1} of ${scans.length})…${cost ? ' ' + ai.money(cost) + ' so far' : ''}`, 45 + 40 * i / scans.length);
      const r = await aiRead(T, await dataUrl(await pdf.picture(p.n, 1600, 0.8)), PAGE_PROMPT.replace('{page}', p.n), model, info);
      cost += r.cost;
      if (r.error || (T.stopped && !r.finished)) {
        if (r.error) toast(`${file.name}, page ${p.n}: ${r.error} Nothing was retried; the pages read so far are kept.`, 'error');
        cut = p.n - 1; break;
      }
      p.aiText = r.text;
      p.aiPicture = /\[Picture\]/i.test(r.text);
      done++;
    }
    const keep = pdf.pages.filter((p) => p.n <= cut);
    if (!keep.length) { toast(`${file.name}: stopped before the first page was read${cost ? ` (${ai.money(cost)} spent)` : ''}. Nothing was imported.`); return { md: null }; }
    // page pictures: pages with a figure, and pages without text that the AI did not read
    const pictures = {};
    const wanted = keep.filter((p) => (p.hasImage && (p.aiText == null ? !p.scanned : p.aiPicture)) || (p.scanned && p.aiText == null && p.hasImage));
    for (const [i, p] of wanted.entries()) {
      T.set(`Saving a picture of page ${p.n} (${i + 1} of ${wanted.length})…`, 85 + 7 * i / Math.max(1, wanted.length));
      const blob = await pdf.picture(p.n);
      const md = pics.add(new Uint8Array(await blob.arrayBuffer()), 'jpg', `Page ${p.n} of ${file.name}${p.scanned && p.aiText == null ? ' (no text on this page)' : ''}`);
      if (md) pictures[p.n] = md.trim();
      if (p.aiText) p.aiText = p.aiText.replace(/\[Picture\]/gi, '');
    }
    let md = pagesToMarkdown(pdf.pages, keep, pictures);
    if (cut < pdf.total) md += `\n*(Stopped after page ${cut} of ${pdf.total}. Import the PDF again for the rest.)*\n`;
    const extra = ` (${keep.length} of ${pdf.total} page(s)${scans.length ? `; the AI read ${done} page(s) for ${ai.money(cost)}` : ''})`;
    return { md, extra };
  } finally { pdf.close(); }
}

// ---------- pure-JS RTF -> Markdown converter ----------
const RTF_SKIP_DEST = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr',
  'headerf', 'footerf', 'footnote', 'listtable', 'listoverridetable', 'revtbl', 'rsidtbl', 'generator',
  'xmlnstbl', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'fldinst', 'filetbl', 'pgdsctbl',
  'nonshppict', 'objdata', 'object', 'pict', 'bkmkstart', 'bkmkend',
]);
const RTF_TOKEN = /\\([a-zA-Z]+)(-?\d+)? ?|\\'([0-9a-fA-F]{2})|\\([^\n])|([{}])|(\r\n|\r|\n)|([^\\{}\r\n]+)/g;
const RTF_CODEPAGES = {
  874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5',
  10000: 'macintosh', 20866: 'koi8-r', 28591: 'iso-8859-1', 65001: 'utf-8',
};

function rtfBinaryString(input) {
  if (typeof input === 'string') return input;
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return s;
}

function rtfByteDecoder(cp) {
  let td;
  const label = RTF_CODEPAGES[cp] || (cp >= 1250 && cp <= 1258 ? `windows-${cp}` : 'windows-1252');
  try { td = new TextDecoder(label); } catch (_e) { td = new TextDecoder('windows-1252'); }
  const fix1252 = td.encoding === 'windows-1252';
  return (str) => {
    if (!/[\x80-\xff]/.test(str)) return str;
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
    const decoded = td.decode(bytes);
    return fix1252 ? decoded.replace(/[\x81\x8d\x8f\x90\x9d]/g, '\ufffd') : decoded;
  };
}

function formatMdRuns(runs) {
  const merged = [];
  for (const [text, b, i, s] of runs) {
    if (!text) continue;
    const last = merged[merged.length - 1];
    if (last && last[1] === b && last[2] === i && last[3] === s) last[0] += text;
    else merged.push([text, b, i, s]);
  }
  const out = [];
  for (const [text, b, i, s] of merged) {
    const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    if (!core) { out.push(text); continue; }
    let formatted = core;
    if (s) formatted = `~~${formatted}~~`;
    if (i) formatted = `*${formatted}*`;
    if (b) formatted = `**${formatted}**`;
    out.push(lead + formatted + trail);
  }
  return out.join('').replace(/[ \t]+/g, ' ').trim();
}

/**
 * Pure-JS RTF-to-Markdown parser.
 * Strips RTF headers/control groups and preserves paragraphs, bold (\b), italic (\i),
 * strikethrough (\strike), \'xx hex escapes, and \uN unicode escapes.
 */
export function rtfToMarkdown(input) {
  const data = rtfBinaryString(input);
  if (!data.trimStart().startsWith('{\\rtf')) {
    return data.replace(/\r\n?/g, '\n').trim() + '\n';
  }
  const cpm = /\\ansicpg(\d+)/.exec(data.slice(0, 2048));
  const decode = rtfByteDecoder(cpm ? parseInt(cpm[1], 10) : 1252);

  let st = { b: false, i: false, s: false, skip: false, uc: 1 };
  const stack = [];
  const paragraphs = [];
  let runs = [];
  let skipChars = 0;

  const pushText = (raw) => {
    if (st.skip || !raw) return;
    let t = raw;
    if (skipChars > 0) {
      const cut = Math.min(skipChars, t.length);
      t = t.slice(cut);
      skipChars -= cut;
      if (!t) return;
    }
    runs.push([t, st.b, st.i, st.s]);
  };

  const flushPara = () => {
    const line = formatMdRuns(runs);
    runs = [];
    if (line) paragraphs.push(line);
  };

  for (const m of data.matchAll(RTF_TOKEN)) {
    const [, word, num, hexch, sym, brace, nl, text] = m;
    if (brace === '{') { stack.push({ ...st }); continue; }
    if (brace === '}') { if (stack.length) st = stack.pop(); continue; }
    if (nl) continue;
    if (text != null) { pushText(decode(text)); continue; }
    if (hexch) { pushText(decode(String.fromCharCode(parseInt(hexch, 16)))); continue; }
    if (sym != null) {
      if (sym === '*') st.skip = true;
      else if (sym === '\\' || sym === '{' || sym === '}') pushText(sym);
      else if (sym === '~') pushText('\u00a0');
      else if (sym === '_') pushText('-');
      else if (sym === '\r') flushPara();
      continue;
    }
    const n = num != null ? parseInt(num, 10) : null;
    if (RTF_SKIP_DEST.has(word)) { st.skip = true; continue; }
    if (st.skip) continue;
    if (word === 'b') st.b = n !== 0;
    else if (word === 'i') st.i = n !== 0;
    else if (word === 'strike' || word === 'striked') st.s = n !== 0;
    else if (word === 'plain') { st.b = false; st.i = false; st.s = false; }
    else if (word === 'uc') st.uc = n != null ? Math.max(0, n) : 1;
    else if (word === 'u' && n != null) {
      skipChars = 0;
      pushText(String.fromCharCode(n < 0 ? n + 65536 : n));
      skipChars = st.uc;
    } else if (word === 'par' || word === 'sect') flushPara();
    else if (word === 'line') pushText('  \n');
    else if (word === 'tab') pushText('\t');
    else if (word === 'emdash') pushText('—');
    else if (word === 'endash') pushText('–');
    else if (word === 'lquote') pushText('‘');
    else if (word === 'rquote') pushText('’');
    else if (word === 'ldblquote') pushText('“');
    else if (word === 'rdblquote') pushText('”');
    else if (word === 'bullet') pushText('•');
  }
  flushPara();
  return paragraphs.length ? paragraphs.join('\n\n') + '\n' : '';
}

// ---------- DOMParser HTML -> Markdown converter ----------
const HTML_DROP = new Set([
  'script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'canvas',
  'video', 'audio', 'head', 'nav', 'button', 'select', 'input', 'textarea', 'form',
]);

function decodeHtmlInput(input) {
  if (typeof input === 'string') return input;
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  let raw = new TextDecoder('utf-8').decode(data);
  let headStr = '';
  const limit = Math.min(data.length, 4096);
  for (let i = 0; i < limit; i++) headStr += String.fromCharCode(data[i]);
  const m = /charset\s*=\s*["']?([\w-]+)/i.exec(headStr);
  if (m && !['utf-8', 'utf8'].includes(m[1].toLowerCase())) {
    try { raw = new TextDecoder(m[1]).decode(data); } catch (_e) { /* keep utf-8 */ }
  }
  return raw;
}

/**
 * Pure-JS DOMParser HTML-to-Markdown converter (completely inert: no scripts run, nothing fetched).
 * Preserves headings, paragraphs, bold, italic, strikethrough, inline code, fenced code,
 * nested lists, links, blockquotes, horizontal rules, and simple tables.
 */
export function htmlToMarkdown(input, { title = '' } = {}) {
  const raw = decodeHtmlInput(input);
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const blocks = [];

  const renderInline = (node, ctx = { b: false, i: false, s: false }) => {
    if (node.nodeType === 3) return node.data.replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const tag = node.localName.toLowerCase();
    if (HTML_DROP.has(tag)) return '';
    if (tag === 'br') return '\n';
    if (tag === 'img') {
      const alt = (node.getAttribute('alt') || '').trim();
      return alt ? `[Picture: ${alt}]` : '';
    }
    if (tag === 'code') {
      const txt = node.textContent || '';
      return txt ? `\`${txt.replace(/`/g, "'")}\`` : '';
    }
    if (tag === 'a') {
      const inner = [...node.childNodes].map((c) => renderInline(c, ctx)).join('').trim();
      const href = (node.getAttribute('href') || '').trim();
      if (/^(?:https?:|mailto:)/i.test(href)) {
        const safeHref = href.replace(/\)/g, '%29').replace(/ /g, '%20');
        return inner ? `[${inner}](${safeHref})` : `<${safeHref}>`;
      }
      return inner;
    }
    const nextCtx = {
      b: ctx.b || tag === 'b' || tag === 'strong',
      i: ctx.i || tag === 'i' || tag === 'em' || tag === 'cite',
      s: ctx.s || tag === 's' || tag === 'del' || tag === 'strike',
    };
    const inner = [...node.childNodes].map((c) => renderInline(c, nextCtx)).join('');
    if (!inner.trim()) return inner;
    const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    if ((tag === 'b' || tag === 'strong') && !ctx.b) return `${lead}**${core}**${trail}`;
    if ((tag === 'i' || tag === 'em' || tag === 'cite') && !ctx.i) return `${lead}*${core}*${trail}`;
    if ((tag === 's' || tag === 'del' || tag === 'strike') && !ctx.s) return `${lead}~~${core}~~${trail}`;
    return inner;
  };

  const renderList = (listEl, depth = 0, quotePrefix = '') => {
    const ordered = listEl.localName.toLowerCase() === 'ol';
    const lines = [];
    let num = parseInt(listEl.getAttribute('start') || '1', 10) || 1;
    for (const child of listEl.children) {
      if (child.localName.toLowerCase() !== 'li') continue;
      const inlineParts = [];
      const subLists = [];
      for (const n of child.childNodes) {
        if (n.nodeType === 1 && (n.localName.toLowerCase() === 'ul' || n.localName.toLowerCase() === 'ol')) {
          subLists.push(n);
        } else {
          inlineParts.push(renderInline(n));
        }
      }
      const text = inlineParts.join('').replace(/[ \t]+/g, ' ').trim();
      const indent = '  '.repeat(depth);
      const bullet = ordered ? `${num++}. ` : '- ';
      if (text) lines.push(`${quotePrefix}${indent}${bullet}${text}`);
      for (const sub of subLists) lines.push(...renderList(sub, depth + 1, quotePrefix));
    }
    return lines;
  };

  const renderTable = (tableEl) => {
    const rows = [];
    for (const tr of tableEl.querySelectorAll('tr')) {
      const cells = [...tr.children]
        .filter((c) => { const t = c.localName.toLowerCase(); return t === 'td' || t === 'th'; })
        .map((c) => renderInline(c).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim());
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const cols = Math.max(...rows.map((r) => r.length));
    const norm = rows.map((r) => [...r, ...Array(cols - r.length).fill('')]);
    const fmt = (r) => '| ' + r.map((c) => c || ' ').join(' | ') + ' |';
    return [fmt(norm[0]), '| ' + Array(cols).fill('---').join(' | ') + ' |', ...norm.slice(1).map(fmt)].join('\n');
  };

  const walkBlock = (container, quotePrefix = '') => {
    let inlineBuf = [];
    const flushInline = () => {
      if (!inlineBuf.length) return;
      const joined = inlineBuf.join('').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
      inlineBuf = [];
      if (joined) {
        blocks.push(quotePrefix ? joined.split('\n').map((l) => `${quotePrefix}${l}`).join('\n') : joined);
      }
    };

    for (const child of container.childNodes) {
      if (child.nodeType === 3) {
        if (child.data.trim()) inlineBuf.push(child.data.replace(/\s+/g, ' '));
        else if (inlineBuf.length) inlineBuf.push(' ');
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.localName.toLowerCase();
      if (HTML_DROP.has(tag)) continue;

      if (/^h[1-6]$/.test(tag)) {
        flushInline();
        const lv = parseInt(tag[1], 10);
        const text = renderInline(child).replace(/\s+/g, ' ').trim();
        if (text) blocks.push(`${quotePrefix}${'#'.repeat(lv)} ${text}`);
      } else if (tag === 'p') {
        flushInline();
        const text = renderInline(child).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
        if (text) blocks.push(quotePrefix ? text.split('\n').map((l) => `${quotePrefix}${l}`).join('\n') : text);
      } else if (tag === 'hr') {
        flushInline();
        blocks.push(`${quotePrefix}* * *`);
      } else if (tag === 'pre') {
        flushInline();
        const code = (child.textContent || '').replace(/^\n+|\n+$/g, '');
        if (code.trim()) blocks.push('```\n' + code.replaceAll('```', 'ʼʼʼ') + '\n```');
      } else if (tag === 'blockquote') {
        flushInline();
        walkBlock(child, quotePrefix + '> ');
      } else if (tag === 'ul' || tag === 'ol') {
        flushInline();
        const listLines = renderList(child, 0, quotePrefix);
        if (listLines.length) blocks.push(listLines.join('\n'));
      } else if (tag === 'table') {
        flushInline();
        const tbl = renderTable(child);
        if (tbl) blocks.push(tbl);
      } else if (['div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'figure', 'figcaption', 'body', 'dl', 'dd', 'dt'].includes(tag)) {
        flushInline();
        walkBlock(child, quotePrefix);
      } else {
        inlineBuf.push(renderInline(child));
      }
    }
    flushInline();
  };

  walkBlock(doc.body || doc.documentElement);
  const pageTitle = ((doc.title || '').trim() || (title || '').trim());
  if (pageTitle && !blocks.some((b) => b.startsWith('# '))) {
    blocks.unshift(`# ${pageTitle}`);
  }
  return blocks.length ? blocks.join('\n\n') + '\n' : '';
}

// ---------- EPUB -> Markdown helper ----------
async function epubToMarkdown(buf, fallbackTitle = '') {
  const { openZip } = await import('./office.js');
  const z = openZip(buf);
  const normMap = new Map(z.names.map((n) => [n.replace(/\\/g, '/'), n]));
  const hasEntry = (p) => normMap.has(p);
  const readEntryText = (p) => z.text(normMap.get(p));

  const sections = [];
  if (hasEntry('META-INF/container.xml')) {
    const cDoc = new DOMParser().parseFromString(await readEntryText('META-INF/container.xml'), 'application/xml');
    const rf = cDoc.querySelector('rootfile');
    const opfPath = rf?.getAttribute('full-path')?.replace(/\\/g, '/');
    if (opfPath && hasEntry(opfPath)) {
      const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
      const opfDoc = new DOMParser().parseFromString(await readEntryText(opfPath), 'application/xml');
      const manifest = new Map();
      for (const item of opfDoc.getElementsByTagName('*')) {
        if (item.localName === 'item') {
          const id = item.getAttribute('id');
          const href = item.getAttribute('href');
          const mt = item.getAttribute('media-type') || '';
          if (id && href) manifest.set(id, { href: decodeURIComponent(href), mt });
        }
      }
      const spineHrefs = [];
      for (const ref of opfDoc.getElementsByTagName('*')) {
        if (ref.localName === 'itemref') {
          const idref = ref.getAttribute('idref');
          const entry = idref ? manifest.get(idref) : null;
          if (entry && /html|xml/i.test(entry.mt)) spineHrefs.push(opfDir + entry.href);
        }
      }
      for (const href of spineHrefs) {
        if (!hasEntry(href)) continue;
        const md = htmlToMarkdown(await readEntryText(href));
        if (md.trim()) sections.push(md.trim());
      }
    }
  }
  if (!sections.length) {
    const htmlNames = [...normMap.keys()]
      .filter((n) => /\.(xhtml|html|htm)$/i.test(n) && !/(?:^|\/)(?:nav|toc)\./i.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    for (const n of htmlNames) {
      const md = htmlToMarkdown(await readEntryText(n));
      if (md.trim()) sections.push(md.trim());
    }
  }
  if (!sections.length && fallbackTitle) return `# ${fallbackTitle}\n`;
  return sections.join('\n\n* * *\n\n') + '\n';
}

// ---------- helpers for raw/viewer files & folder hierarchy ----------
function mimeForExt(ext) {
  const m = {
    pdf: 'application/pdf', html: 'text/html', htm: 'text/html',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  };
  return m[ext] || 'application/octet-stream';
}

/** Save an original binary/viewer file (.pdf, .html, image) cleanly into `pid`/`parent` without overwriting. */
export async function saveViewerFile(pid, parent, file) {
  const ext = extOf(file.name);
  const stem = file.name.replace(/\.[^.]+$/, '');
  const base = plain(stem) || 'File';
  const suffix = ext ? `.${ext}` : '';
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base}${suffix}` : `${base} (${n})${suffix}`;
    const rel = parent ? `${parent}/${name}` : name;
    const full = `${pid}/${rel}`;
    if (fs.exists(full)) continue;
    if (ext === 'html' || ext === 'htm') {
      await fs.write(full, await file.text());
    } else {
      await fs.write(full, { blob: file, mime: file.type || mimeForExt(ext) });
    }
    return rel;
  }
}

/** Ensure every folder segment exists inside `pid` (updating binder order.json). Returns relative folder path. */
async function ensureFolderPath(pid, baseParent, segments) {
  let cur = baseParent || '';
  for (const rawSeg of segments) {
    const name = plain(rawSeg);
    if (!name) continue;
    const nextRel = cur ? `${cur}/${name}` : name;
    const absPath = `${pid}/${nextRel}`;
    if (!fs.exists(absPath)) {
      await L.createNode(pid, cur, 'folder', name);
    } else if (!fs.isFolder(absPath)) {
      // Avoid colliding with an existing file of the same name
      let alt = name;
      for (let k = 2; fs.exists(`${pid}/${cur ? `${cur}/${alt}` : alt}`); k++) alt = `${name} (${k})`;
      const created = await L.createNode(pid, cur, 'folder', alt);
      cur = created;
      continue;
    }
    cur = nextRel;
  }
  return cur;
}

/** Pick an entire folder via `<input type="file" webkitdirectory multiple>`. Resolves to `[File]`. */
export function pickFolder() {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', multiple: true, class: 'hidden', 'aria-hidden': 'true' });
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    let done = false;
    const finish = (files) => { if (done) return; done = true; input.remove(); resolve(files); };
    input.addEventListener('change', () => finish([...(input.files || [])]));
    input.addEventListener('cancel', () => finish([]));
    document.body.append(input);
    input.click();
  });
}

function isIgnoredEntry(relPath) {
  const parts = String(relPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length) return true;
  return parts.some((p) => p.startsWith('.') || p === '__MACOSX' || /^(?:thumbs\.db|desktop\.ini)$/i.test(p));
}

// ---------- Whole-Folder Import ----------
export async function importFolder(pid, parent = '') {
  const picked = await pickFolder();
  if (!picked.length) return;
  const usable = picked.filter((f) => !isIgnoredEntry(f.webkitRelativePath || f.name));
  if (!usable.length) {
    toast('No supported files were found in that folder.', 'error');
    return;
  }
  const convertible = usable.filter((f) => FOLDER_CONVERT_EXT.has(extOf(f.name)));
  const media = usable.filter((f) => MEDIA_COPY_EXT.has(extOf(f.name)));
  const skipped = usable.length - convertible.length - media.length;
  if (!convertible.length && !media.length) {
    toast('That folder has no Markdown, text, RTF, HTML, Word, PDF, or image files to import.', 'error');
    return;
  }
  const firstRel = (usable[0].webkitRelativePath || usable[0].name).replace(/\\/g, '/');
  const rootLabel = firstRel.includes('/') ? firstRel.split('/')[0] : 'Folder';
  const hasHtml = convertible.some((f) => ['html', 'htm'].includes(extOf(f.name)));

  const choice = await new Promise((resolve) => {
    const keepHtmlBox = h('input', { type: 'checkbox', checked: false });
    let out = null;
    const summaryParts = [];
    if (convertible.length) summaryParts.push(`${convertible.length} document${convertible.length === 1 ? '' : 's'} (converted to Markdown/text)`);
    if (media.length) summaryParts.push(`${media.length} PDF/image file${media.length === 1 ? '' : 's'} (copied as-is)`);
    if (skipped) summaryParts.push(`${skipped} unsupported file${skipped === 1 ? '' : 's'} skipped`);

    const s = sheet({
      title: `Import folder "${rootLabel}"`,
      body: h('div', {},
        h('p', {}, `Subfolder hierarchy will be preserved inside this project: ${summaryParts.join(', ')}.`),
        hasHtml ? h('label', { class: 'check' }, keepHtmlBox, h('span', {}, 'Also keep original .html files for the inline viewer',
          h('small', { class: 'muted' }, 'Saves the original HTML alongside each converted Markdown document.'))) : null,
        h('p', { class: 'muted small' }, 'It runs in the background: you can go on writing.')),
      onClose: () => resolve(out),
      actions: [
        button('Cancel', () => s.close('done'), 'ghost'),
        button('Import folder', () => { out = { keepOriginalHtml: keepHtmlBox.checked }; s.close('done'); }, 'primary'),
      ],
    });
  });
  if (!choice) return;
  enqueue(`Folder: ${rootLabel}`, (T) => importFolderFiles(pid, parent, usable, { T, keepOriginalHtml: choice.keepOriginalHtml }));
}

/**
 * Import an array of Files (from `<input webkitdirectory>` or drag-and-drop), preserving subfolder hierarchy.
 * Converts .md, .txt, .rtf, .html/.htm, .docx, .odt and copies .png/.jpg/.webp/.gif/.pdf cleanly.
 */
export async function importFolderFiles(pid, parent, files, opts = {}) {
  const T = opts.T || { stopped: false, set() {} };
  const keepOriginalHtml = Boolean(opts.keepOriginalHtml);
  const sorted = [...files]
    .filter((f) => !isIgnoredEntry(f.webkitRelativePath || f.name))
    .filter((f) => {
      const ext = extOf(f.name);
      return FOLDER_CONVERT_EXT.has(ext) || MEDIA_COPY_EXT.has(ext);
    })
    .sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, undefined, { numeric: true, sensitivity: 'base' }));

  if (!sorted.length) {
    toast('No supported files to import from that folder.', 'error');
    return { imported: 0, lastRel: null };
  }

  let off = null;
  let more = null;
  let imported = 0;
  let lastRel = null;

  for (const [idx, file] of sorted.entries()) {
    if (T.stopped) break;
    const relPath = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
    const parts = relPath.split('/').filter(Boolean);
    const dirSegments = parts.slice(0, -1);
    const ext = extOf(file.name);
    const stem = file.name.replace(/\.[^.]+$/, '');
    T.set(`Importing ${idx + 1} of ${sorted.length}: ${file.name}…`, Math.round(((idx + 0.5) / sorted.length) * 95));

    const targetFolder = await ensureFolderPath(pid, parent, dirSegments);

    if (MEDIA_COPY_EXT.has(ext)) {
      lastRel = await saveViewerFile(pid, targetFolder, file);
      imported++;
      continue;
    }

    if (ext === 'md' || ext === 'markdown' || ext === 'txt') {
      const text = await file.text();
      lastRel = await newDoc(pid, targetFolder, stem, text, ext === 'txt' ? '.txt' : '.md');
      imported++;
    } else if (ext === 'rtf') {
      const md = rtfToMarkdown(await file.arrayBuffer());
      lastRel = await newDoc(pid, targetFolder, stem, md || '(Empty RTF document)\n', '.md');
      imported++;
    } else if (ext === 'html' || ext === 'htm') {
      const buf = await file.arrayBuffer();
      const md = htmlToMarkdown(buf, { title: stem });
      lastRel = await newDoc(pid, targetFolder, stem, md || '(Empty HTML document)\n', '.md');
      if (keepOriginalHtml) await saveViewerFile(pid, targetFolder, file);
      imported++;
    } else if (ext === 'docx') {
      if (!off) off = await import('./office.js');
      const pics = new off.Pictures(stem, (rel) => fs.exists(`${pid}/${rel}`));
      const r = await off.docxToMd(await file.arrayBuffer(), pics);
      for (const p of pics.list) await fs.write(`${pid}/images/${p.name}`, { blob: p.blob, mime: p.blob.type });
      const body = resolveNotes(r.md.trim() ? r.md : '(This file had no text that could be read.)\n');
      lastRel = await newDoc(pid, targetFolder, stem, relink(body, targetFolder), '.md');
      imported++;
    } else if (ext === 'odt') {
      if (!off) off = await import('./office.js');
      if (!more) more = await import('./moredocs.js');
      const pics = new off.Pictures(stem, (rel) => fs.exists(`${pid}/${rel}`));
      const r = await more.odtToMd(await file.arrayBuffer(), pics);
      for (const p of pics.list) await fs.write(`${pid}/images/${p.name}`, { blob: p.blob, mime: p.blob.type });
      const body = resolveNotes(r.md.trim() ? r.md : '(This file had no text that could be read.)\n');
      lastRel = await newDoc(pid, targetFolder, stem, relink(body, targetFolder), '.md');
      imported++;
    }
  }

  finished(pid, lastRel, `Imported ${imported} file${imported === 1 ? '' : 's'} from folder${T.stopped ? ' (stopped early)' : ''}.`);
  return { imported, lastRel };
}

// ---------- Reedsy / Scrivener Archive (.zip / .scriv) Import ----------
export async function importArchive(pid, parent = '') {
  const files = (await pickFiles(ARCHIVE_ACCEPT, { multiple: true })).filter((f) => {
    const ext = extOf(f.name);
    if (ext === 'zip' || ext === 'scriv') return true;
    toast(`${f.name}: choose a .zip or .scriv archive.`, 'error');
    return false;
  });
  if (!files.length) return;
  for (const f of files) {
    enqueue(f.name, (T) => importArchiveFile(T, pid, parent, f));
  }
}

function reedsyFolderWeight(path) {
  const low = path.toLowerCase();
  if (/(?:^|\/)front[-_ ]?matter\//.test(low)) return 0;
  if (/(?:^|\/)(?:body|chapters|manuscript|draft)\//.test(low)) return 1;
  if (/(?:^|\/)back[-_ ]?matter\//.test(low)) return 2;
  return 1;
}

function firstLineTitle(md, fallback) {
  const lines = String(md || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return fallback;
  const first = lines[0].replace(/^#+\s*/, '').replace(/[*_`~]/g, '').trim();
  return first ? first.slice(0, 60) : fallback;
}

/**
 * Extract ordered documents from a Scrivener (.scriv/.zip) or Reedsy/generic .zip archive.
 * Supports Scrivener binder.scrivx / *.scrivx titles + Files/Data/*\/content.rtf + Files/Docs/*.rtf,
 * and Reedsy chapter folders (.md, .txt, .rtf, .html, .docx).
 */
export async function importArchiveFile(T, pid, parent, file) {
  T.set(`Unpacking ${file.name}…`, 15);
  const off = await import('./office.js');
  const buf = await file.arrayBuffer();
  if (T.stopped) { toast(`${file.name}: stopped; nothing was imported.`); return; }

  let z;
  try {
    z = off.openZip(buf);
  } catch (_err) {
    toast(`${file.name}: could not open as a ZIP archive.`, 'error');
    return;
  }

  // Map normalized paths -> original ZIP entry names (skipping directories & macOS junk)
  const normToRaw = new Map();
  const lowerToRaw = new Map();
  for (const rawName of z.names) {
    const norm = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!norm || norm.endsWith('/') || isIgnoredEntry(norm)) continue;
    normToRaw.set(norm, rawName);
    lowerToRaw.set(norm.toLowerCase(), rawName);
  }

  const allPaths = [...normToRaw.keys()];
  if (!allPaths.length) {
    toast(`${file.name}: the archive is empty.`, 'error');
    return;
  }

  const archiveStem = file.name.replace(/\.(?:zip|scriv)$/i, '') || 'Imported Archive';
  const rootFolder = await ensureFolderPath(pid, parent, [archiveStem]);
  let imported = 0;
  let lastRel = null;

  const convertEntryToMd = async (rawZipName, docTitle, targetFolder) => {
    const ext = extOf(rawZipName);
    const bytes = await z.bytes(rawZipName);
    if (ext === 'rtf') return rtfToMarkdown(bytes);
    if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return htmlToMarkdown(bytes, { title: docTitle });
    if (ext === 'docx') {
      const pics = new off.Pictures(docTitle, (rel) => fs.exists(`${pid}/${rel}`));
      const r = await off.docxToMd(bytes, pics);
      for (const p of pics.list) await fs.write(`${pid}/images/${p.name}`, { blob: p.blob, mime: p.blob.type });
      return relink(resolveNotes(r.md), targetFolder);
    }
    return new TextDecoder('utf-8').decode(bytes);
  };

  // --- Path 1: Scrivener project with *.scrivx binder ---
  const scrivxPath = allPaths.find((p) => /\.scrivx$/i.test(p));
  if (scrivxPath) {
    T.set('Reading Scrivener binder structure…', 25);
    const scrivPrefix = scrivxPath.includes('/') ? scrivxPath.slice(0, scrivxPath.lastIndexOf('/') + 1) : '';
    const xmlStr = await z.text(normToRaw.get(scrivxPath));
    const xmlDoc = new DOMParser().parseFromString(xmlStr, 'application/xml');
    const binderEl = xmlDoc.querySelector('Binder');

    const findScrivContent = (uuid, id) => {
      const candidates = [];
      if (uuid) {
        const u = uuid.toLowerCase();
        const pfx = scrivPrefix.toLowerCase();
        candidates.push(
          `${pfx}files/data/${u}/content.rtf`,
          `${pfx}files/data/${u}/content.txt`,
          `${pfx}files/data/${u}/content.md`,
          `${pfx}files/data/${u}/content.html`,
          `files/data/${u}/content.rtf`,
        );
      }
      if (id) {
        const pfx = scrivPrefix.toLowerCase();
        candidates.push(
          `${pfx}files/docs/${id}.rtf`,
          `${pfx}files/docs/${id}.txt`,
          `files/docs/${id}.rtf`,
        );
      }
      for (const c of candidates) {
        if (lowerToRaw.has(c)) return lowerToRaw.get(c);
      }
      return null;
    };

    const plan = [];
    const walkBinder = (container, folderSegs) => {
      for (const item of container.children) {
        if (item.localName !== 'BinderItem') continue;
        const type = item.getAttribute('Type') || '';
        if (type === 'TrashFolder') continue;
        const titleEl = [...item.children].find((c) => c.localName === 'Title');
        const title = (titleEl?.textContent || '').trim() || item.getAttribute('ID') || 'Untitled';
        const uuid = item.getAttribute('UUID') || '';
        const id = item.getAttribute('ID') || '';
        const childrenEl = [...item.children].find((c) => c.localName === 'Children');
        const hasKids = Boolean(childrenEl && [...childrenEl.children].some((c) => c.localName === 'BinderItem'));
        const contentRaw = findScrivContent(uuid, id);
        const isFolderType = /Folder$/i.test(type) || hasKids;

        if (isFolderType) {
          const nextSegs = [...folderSegs, title];
          if (contentRaw) plan.push({ folderSegs: nextSegs, title, rawZipName: contentRaw });
          if (childrenEl) walkBinder(childrenEl, nextSegs);
        } else if (contentRaw) {
          plan.push({ folderSegs, title, rawZipName: contentRaw });
        }
      }
    };

    if (binderEl) walkBinder(binderEl, []);

    if (plan.length) {
      for (const [idx, entry] of plan.entries()) {
        if (T.stopped) break;
        T.set(`Importing "${entry.title}" (${idx + 1} of ${plan.length})…`, 30 + Math.round(((idx + 1) / plan.length) * 65));
        const targetFolder = await ensureFolderPath(pid, rootFolder, entry.folderSegs);
        const md = await convertEntryToMd(entry.rawZipName, entry.title, targetFolder);
        if (md.trim()) {
          lastRel = await newDoc(pid, targetFolder, entry.title, md, '.md');
          imported++;
        }
      }
      finished(pid, lastRel, `Imported ${imported} document${imported === 1 ? '' : 's'} from Scrivener archive "${file.name}".`);
      return;
    }
  }

  // --- Path 2: Scrivener Files/Data/*/content.rtf or Files/Docs/*.rtf without .scrivx ---
  const scrivDataEntries = allPaths
    .filter((p) => /(?:^|\/)files\/data\/[^/]+\/content\.(?:rtf|txt|md|html?)$/i.test(p) || /(?:^|\/)files\/docs\/[^/]+\.(?:rtf|txt)$/i.test(p))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  if (scrivDataEntries.length) {
    for (const [idx, normPath] of scrivDataEntries.entries()) {
      if (T.stopped) break;
      T.set(`Importing Scrivener document ${idx + 1} of ${scrivDataEntries.length}…`, 25 + Math.round(((idx + 1) / scrivDataEntries.length) * 70));
      const md = await convertEntryToMd(normToRaw.get(normPath), `Document ${idx + 1}`, rootFolder);
      if (!md.trim()) continue;
      const docTitle = firstLineTitle(md, `Document ${idx + 1}`);
      lastRel = await newDoc(pid, rootFolder, docTitle, md, '.md');
      imported++;
    }
    finished(pid, lastRel, `Imported ${imported} document${imported === 1 ? '' : 's'} from Scrivener archive "${file.name}".`);
    return;
  }

  // --- Path 3: Reedsy export / generic ZIP of .md, .txt, .rtf, .html, .docx ---
  const supported = allPaths
    .filter((p) => /\.(?:md|markdown|txt|rtf|html|htm|xhtml|docx)$/i.test(p))
    .sort((a, b) => {
      const wa = reedsyFolderWeight(a), wb = reedsyFolderWeight(b);
      if (wa !== wb) return wa - wb;
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    });

  if (!supported.length) {
    toast(`${file.name}: no .md, .txt, .rtf, .html, or .docx documents were found inside the archive.`, 'error');
    return;
  }

  // Strip a single common wrapper folder if all supported files share it
  const firstTop = supported[0].includes('/') ? supported[0].split('/')[0] : null;
  const stripTop = Boolean(firstTop && supported.every((p) => p.startsWith(firstTop + '/')));

  for (const [idx, normPath] of supported.entries()) {
    if (T.stopped) break;
    const rel = stripTop ? normPath.slice(firstTop.length + 1) : normPath;
    const parts = rel.split('/').filter(Boolean);
    const filename = parts.pop() || `Document ${idx + 1}`;
    const stem = filename.replace(/\.[^.]+$/, '');
    T.set(`Importing "${stem}" (${idx + 1} of ${supported.length})…`, 25 + Math.round(((idx + 1) / supported.length) * 70));
    const targetFolder = await ensureFolderPath(pid, rootFolder, parts);
    const md = await convertEntryToMd(normToRaw.get(normPath), stem, targetFolder);
    lastRel = await newDoc(pid, targetFolder, stem, md.trim() ? md : '(Empty document)\n', '.md');
    imported++;
  }

  finished(pid, lastRel, `Imported ${imported} document${imported === 1 ? '' : 's'} from "${file.name}".`);
}

// ---------- Guided onboarding & direct quick-import actions (lynx) ----------
export const isCreditError = (msg) => /402|credit|balance|insufficient|quota|billing|payment required/i.test(String(msg || ''));

/**
 * Import a single file (document, PDF, or image) into pid/parent for the guided onboarding queue.
 * - mode === 'free': never uses paid AI on images or scanned PDFs (only uses AI if model is explicitly free).
 * - mode === 'ai': uses configured AI import model; on credit/billing error calls onCreditError and moves on cleanly.
 */
export async function importSingleFileGuided(pid, parent, file, { mode = 'free', onProgress = () => {}, onCreditError = () => {} } = {}) {
  const ext = extOf(file.name);
  const stem = file.name.replace(/\.[^.]+$/, '') || 'Imported';
  const model = importModel();
  const modelIsFree = /:free$/i.test(model) || model === 'openrouter/free';
  const allowAi = (mode === 'ai' || modelIsFree) && navigator.onLine && ai.hasKeyFor(model);
  const T = {
    stopped: false,
    stopNote: '',
    set: (label, pct) => onProgress(label, pct),
    onStop: () => {},
  };

  if (isDrawioFile(file.name)) {
    onProgress(`Converting ${file.name} to Excalidraw…`, 50);
    const { rel } = await importDrawioToProject(pid, parent, file);
    return { rel, skippedCredit: false };
  }
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'].includes(ext) || String(file.type || '').startsWith('image/')) {
    const off = await import('./office.js');
    const pics = new off.Pictures(stem, (rel) => fs.exists(`${pid}/${rel}`));
    const raw = new Uint8Array(await file.arrayBuffer());
    const imgMd = pics.add(raw, ext || 'jpg', stem) || '';
    for (const p of pics.list) await fs.write(`${pid}/images/${p.name}`, { blob: p.blob, mime: p.blob.type });
    let body = relink(imgMd.trim(), parent);
    if (allowAi) {
      onProgress(`Reading ${file.name} with AI…`, 45);
      const { info } = await perPicture(model);
      const r = await aiRead(T, await dataUrl(file), PAGE_PROMPT.replace('{page}', '1'), model, info);
      if (r.error) {
        if (isCreditError(r.error)) onCreditError(file.name, r.error);
      } else if (r.text && r.text.trim()) {
        body = r.text.trim() + (body ? '\n\n' + body : '');
      }
    }
    const rel = await newDoc(pid, parent, stem, `*Imported from ${file.name} on ${today()}.*\n\n` + body + '\n');
    return { rel, skippedCredit: false };
  }

  if (DOC_EXT.includes(ext)) {
    if (ext === 'pdf' && allowAi) {
      const { openPdf, pagesToMarkdown } = await import('./pdfread.js');
      const off = await import('./office.js');
      const pics = new off.Pictures(stem, (rel) => fs.exists(`${pid}/${rel}`));
      const pdf = await openPdf(await file.arrayBuffer(), { onPage: (n, total) => onProgress(`Reading ${file.name} (${n}/${total})…`, 10 + 30 * n / total), stopped: () => false });
      try {
        const { info } = await perPicture(model);
        const scans = pdf.pages.filter((p) => p.scanned);
        let creditHit = false;
        for (const [i, p] of scans.entries()) {
          if (creditHit) break;
          onProgress(`AI reading ${file.name} p.${p.n} (${i + 1}/${scans.length})…`, 45 + 40 * i / Math.max(1, scans.length));
          const r = await aiRead(T, await dataUrl(await pdf.picture(p.n, 1600, 0.8)), PAGE_PROMPT.replace('{page}', p.n), model, info);
          if (r.error) {
            if (isCreditError(r.error)) { creditHit = true; onCreditError(file.name, r.error); }
            break;
          }
          p.aiText = r.text;
          p.aiPicture = /\[Picture\]/i.test(r.text);
        }
        const pictures = {};
        const wanted = pdf.pages.filter((p) => (p.hasImage && (p.aiText == null ? !p.scanned : p.aiPicture)) || (p.scanned && p.aiText == null && p.hasImage));
        for (const p of wanted) {
          const blob = await pdf.picture(p.n);
          const md = pics.add(new Uint8Array(await blob.arrayBuffer()), 'jpg', `Page ${p.n} of ${file.name}`);
          if (md) pictures[p.n] = md.trim();
          if (p.aiText) p.aiText = p.aiText.replace(/\[Picture\]/gi, '');
        }
        for (const p of pics.list) await fs.write(`${pid}/images/${p.name}`, { blob: p.blob, mime: p.blob.type });
        const md = pagesToMarkdown(pdf.pages, pdf.pages, pictures);
        const rel = await newDoc(pid, parent, stem, `*Imported from ${file.name} on ${today()}.*\n\n` + relink(resolveNotes(md.trim() || '(No text could be read.)\n'), parent));
        return { rel, skippedCredit: creditHit };
      } finally { pdf.close(); }
    }
    await readDocument(T, pid, parent, file, allowAi);
    return { rel: null, skippedCredit: false };
  }

  return { rel: null, skippedCredit: false };
}

/**
 * Quick Camera action ("+" menu, empty-state screen & Step 4):
 * Allows multiple snaps until the user taps Done, then immediately returns so the user can keep working
 * while saving original photos + running optional AI OCR completely in the background.
 */
export async function importQuickCameraPhotos(pid, parent, { useAi = true, onCreated = () => {}, onUpdated = () => {} } = {}) {
  const shots = await openCamera({ title: 'Take photos' });
  if (!shots || !shots.length) return null;

  toast(shots.length === 1 ? 'Importing photo in the background…' : `Importing ${shots.length} photos in the background…`);
  enqueue(`Camera (${shots.length} photo${shots.length === 1 ? '' : 's'})`, async (T) => {
    T.set('Saving original photos…', 10);
    const numStem = nextNumberedName(pid, parent);
    const rel = await newDoc(pid, parent, numStem, '');
    const saved = [];
    const originals = [];
    const stem = stampStem('photo');
    for (let i = 0; i < shots.length; i++) {
      const pic = await savePicture(pid, rel, shots[i].blob, `${stem}_${i + 1}`);
      saved.push({ blob: shots[i].blob, src: pic.src, name: `${numStem} ${i + 1}.jpg` });
      try { originals.push(await saveOriginal(pid, shots[i].blob, `${numStem} ${i + 1}.jpg`)); } catch (e) { /* keep going */ }
    }
    if (originals.length) await noteOriginals(pid, rel, originals);

    const initialMd = saved.map((s) => `![](${s.src})`).join('\n\n') + '\n';
    await L.saveDoc(pid, rel, initialMd);
    onCreated(rel);

    const model = importModel();
    let aiErr = null;
    if (useAi && navigator.onLine && ai.hasKeyFor(model)) {
      const { info } = await perPicture(model);
      const blocks = [];
      let anyText = '';
      for (let i = 0; i < saved.length; i++) {
        if (T.stopped) { blocks.push(`![](${saved[i].src})`); continue; }
        T.set(`Reading photo ${i + 1} of ${saved.length}…`, 25 + 65 * i / saved.length);
        let ocrText = '';
        try {
          const img = await dataUrl(saved[i].blob);
          const r = await aiRead(T, img, PHOTO_PROMPT, model, info);
          if (r.error) {
            if (!aiErr) aiErr = r.error;
          } else if (r.text && r.text.trim()) {
            ocrText = await cropPhotoDiagrams(pid, rel, saved[i].blob, r.text.trim(), `${stem}_${i + 1}`);
            if (!anyText) anyText = ocrText;
          }
        } catch (e) { if (!aiErr) aiErr = e.message; }
        blocks.push(ocrText ? `![](${saved[i].src})\n\n${ocrText}` : `![](${saved[i].src})`);
      }
      if (aiErr) {
        showImportErrorSheet({
          title: isCreditError(aiErr) ? 'AI Credit Needed — Photo Saved Without Text' : 'AI Reading Failed — Photo Saved Without Text',
          message: aiErr,
          detail: 'Your original photo(s) were still saved safely in the document, but AI could not convert them to text.',
          creditError: isCreditError(aiErr),
        });
      }
      if (anyText && fs.exists(`${pid}/${rel}`)) {
        T.set('Updating document with text…', 95);
        const finalMd = blocks.join('\n\n') + '\n';
        await L.saveDoc(pid, rel, finalMd);
        let finalRel = rel;
        const autoTitle = extractFirstThreeWords(anyText);
        if (autoTitle) {
          try {
            const dir = parent ? `${pid}/${parent}/` : `${pid}/`;
            let target = autoTitle;
            for (let n = 2; fs.exists(`${dir}${target}.md`); n++) target = `${autoTitle} (${n})`;
            finalRel = await L.renameNode(pid, rel, target);
          } catch (e) { /* keep numbered name */ }
        }
        finished(pid, finalRel, 'Photos imported with OCR (originals kept).');
        onUpdated(rel, finalRel, finalMd);
        return;
      }
    }
    finished(pid, rel, saved.length === 1 ? 'Photo imported to new document.' : `${saved.length} photos imported to new document.`);
  });
  return 'queued';
}

/** Browse for a folder on the device, auto-create matching subfolder inside `parent`, and import all files in the background. */
export async function importFolderDirect(pid, parent) {
  const files = await pickFolder();
  const valid = files.filter((f) => f && !f.name.startsWith('.'));
  if (!valid.length) return;
  const rel0 = valid[0].webkitRelativePath || '';
  const rootName = rel0.includes('/') ? rel0.split('/')[0] : '';
  let targetParent = parent || '';
  if (rootName) {
    const targetPath = targetParent ? `${targetParent}/${rootName}` : rootName;
    if (!fs.exists(`${pid}/${targetPath}`)) {
      try { targetParent = await L.createNode(pid, targetParent, 'folder', rootName); } catch (e) { /* keep parent */ }
    } else {
      targetParent = targetPath;
    }
  }
  const pref = fs.kvGet('import_mode_default', '');
  const mode = pref === 'free' ? 'free' : (ai.hasKeyFor(importModel()) ? 'ai' : 'free');
  toast(`Importing ${valid.length} file${valid.length === 1 ? '' : 's'} from "${rootName || 'folder'}" in the background…`);
  for (const file of valid) {
    enqueue(file.name, async (T) => {
      await importSingleFileGuided(pid, targetParent, file, {
        mode,
        onProgress: (lbl, pct) => T.set(lbl, pct),
      });
      finished(pid, targetParent, `Imported "${file.name}".`);
    });
  }
}

/** Pick image(s) from the device gallery and import into one document in the background (no extra confirm popup, keeps originals). */
export async function importGalleryImagesDirect(pid, parent) {
  const files = await pickImages();
  if (!files.length) return;
  const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const pref = fs.kvGet('import_mode_default', '');
  const useAi = pref === 'free' ? false : (navigator.onLine && ai.hasKeyFor(importModel()));
  toast(sorted.length === 1 ? 'Importing image in the background…' : `Importing ${sorted.length} images in the background…`);
  enqueue(sorted.length === 1 ? sorted[0].name : `${sorted.length} images`, async (T) => {
    T.set('Saving images…', 15);
    const base = sorted[0].name.replace(/\.[^.]+$/, '') || nextNumberedName(pid, parent);
    const rel = await newDoc(pid, parent, base, '');
    const saved = [];
    for (let i = 0; i < sorted.length; i++) {
      const small = await shrinkPhoto(sorted[i]);
      const pic = await savePicture(pid, rel, small, sorted[i].name.replace(/\.[^.]+$/, ''));
      saved.push({ blob: small, src: pic.src, name: sorted[i].name });
    }
    const blocks = [];
    const model = importModel();
    const { info } = useAi ? await perPicture(model) : { info: null };
    let aiErr = null;
    for (let i = 0; i < saved.length; i++) {
      let ocrText = '';
      if (useAi && !T.stopped && !aiErr) {
        T.set(`Reading image ${i + 1} of ${saved.length}…`, 30 + 60 * i / saved.length);
        try {
          const r = await aiRead(T, await dataUrl(saved[i].blob), PHOTO_PROMPT, model, info);
          if (r.error) aiErr = r.error;
          else if (r.text && r.text.trim()) {
            ocrText = await cropPhotoDiagrams(pid, rel, saved[i].blob, r.text.trim(), `${stampStem('img')}_${i + 1}`);
          }
        } catch (e) { aiErr = e.message; }
      }
      blocks.push(ocrText ? `![](${saved[i].src})\n\n${ocrText}` : `![](${saved[i].src})`);
    }
    if (aiErr) {
      showImportErrorSheet({
        title: isCreditError(aiErr) ? 'AI Credit Needed — Image Saved Without Text' : 'AI Reading Failed — Image Saved Without Text',
        message: aiErr,
        detail: 'Your original image(s) were still saved safely in the document, but AI could not convert them to text.',
        creditError: isCreditError(aiErr),
      });
    }
    await L.saveDoc(pid, rel, blocks.join('\n\n') + '\n');
    finished(pid, rel, sorted.length === 1 ? `Imported "${sorted[0].name}".` : `Imported ${sorted.length} images.`);
  });
}

/** Browse for audio file(s) and transcribe each into a new Markdown document in the background. */
export async function importAudioFiles(pid, parent) {
  const files = await pickFiles('audio/*,.mp3,.wav,.m4a,.ogg,.webm,.aac,.flac', { multiple: true });
  if (!files.length) return;
  const { transcribeAudioFile } = await import('./dictate_prose.js');
  toast(files.length === 1 ? `Transcribing "${files[0].name}" in the background…` : `Transcribing ${files.length} audio files in the background…`);
  for (const file of files) {
    enqueue(file.name, async (T) => {
      T.set(`Transcribing "${file.name}"…`, 40);
      const text = await transcribeAudioFile(file);
      const stem = file.name.replace(/\.[^.]+$/, '') || nextNumberedName(pid, parent);
      const rel = await newDoc(pid, parent, stem, `*Transcribed from ${file.name} on ${today()}.*\n\n${text || '(No speech detected.)'}\n`);
      finished(pid, rel, `Transcribed "${file.name}".`);
    });
  }
}
