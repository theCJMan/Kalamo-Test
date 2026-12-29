// Send to on the phone (the desktop's Send to / Share, DECISIONS 47): selected text, the open document, a document, a
// folder, the switched-on documents or the whole project go to the phone's own share sheet (WhatsApp, e-mail, Drive…)
// through the Web Share API. Formats as on the desktop, text in the message first; Markdown (.md) or plain text
// (.txt) files, one for all or one per document, optionally packed in one ZIP (zip.js), plus client-side
// Word (.docx, export_docx.js), OpenDocument (.odt, export_odt.js) and E-book (.epub, export_epub.js) exports that download directly.
// Only more than 5 MB together asks "Send anyway / Go back" first (owner, 18 Nov 2026). Chrome's share sheet refuses .md
// and .zip files, so those are saved to Downloads instead.
// Without the Web Share API the text is copied to the clipboard instead. The text is built the way the desktop's
// kalamo/export.py merge_text and md_to_text build it.
import { h, icon, sheet, button, toast, confirmSheet, cleanName, docTitle } from './util.js';
import { isDesktopViewport } from './desktop_shell.js';
import * as fs from './vfs.js';
import * as L from './library.js';
import { safeStem } from './pictures.js';
import { selectedDocs } from './runner.js';
import { filesUnder } from './textjobs.js';
import { makeZip } from './zip.js';
import { buildDocx } from './export_docx.js';
import { buildOdt } from './export_odt.js';
import { buildEpub } from './export_epub.js';

export const MAX_ITEMS = 4;                 // as kalamo/share.py
export const MAX_BYTES = 5 * 1024 * 1024;
const size = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const stem = (p) => docTitle(p.split('/').pop());

// ---------- Markdown -> plain text (kalamo/export.py md_to_text) ----------
const RULE = /^[ \t]*(?:\*[ \t]*){3,}$|^[ \t]*(?:-[ \t]*){3,}$|^[ \t]*(?:_[ \t]*){3,}$/;
const ESCAPED = /\\([\\`*_{}[\]()#+\-.!<>&~|])/g;
const TAG = /(?<!\\)<(\/?)([A-Za-z]+)([^<>]*)>/g;
const pictureText = (alt) => ((alt || '').trim() ? `[Picture: ${alt.trim()}]` : '[Picture]');
function unescapeHtml(s) {
  const t = document.createElement('textarea');
  t.innerHTML = s;   // a detached textarea: entities only, nothing is shown or run
  return t.value;
}
function htmlToText(fragment) {
  return fragment.replace(TAG, (m, close, name, attrs) => {
    const n = name.toLowerCase();
    if (n === 'br') return ' / ';
    if (n === 'img' && !close) { const a = /alt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs); return pictureText(a ? unescapeHtml(a[1] ?? a[2] ?? '') : ''); }
    return '';
  }).replace(/&[a-z#0-9]+;/gi, (e) => unescapeHtml(e)).trim();
}
export function mdToText(md) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  const src = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    if (!inCode && /^\s*<table[\s>]/i.test(lines[i])) {
      let j = i;
      while (j < lines.length && !/<\/table>\s*$/i.test(lines[j]) && lines[j].trim()) j++;
      src.push(['table', lines.slice(i, j + 1).join('\n')]);
      i = j;
      continue;
    }
    if (lines[i].trim().startsWith('```')) inCode = !inCode;
    src.push(['line', lines[i]]);
  }
  const out = [];
  inCode = false;
  for (const [kind, raw] of src) {
    if (kind === 'table') {
      for (const tr of raw.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) out.push('| ' + [...tr[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => htmlToText(c[1])).join(' | ') + ' |');
      continue;
    }
    let line = raw;
    if (line.trim().startsWith('```')) { inCode = !inCode; continue; }
    if (inCode) { out.push(line); continue; }
    if (RULE.test(line)) { out.push('* * *'); continue; }
    line = line.replace(/^(\s*)#{1,6}\s+/, '$1').replace(/^(\s*)(?:>\s?)+/, '$1')
      .replace(/^(\s*)[-+*]\s+\[([ xX])\]\s+/, (m, sp, x) => sp + (x !== ' ' ? '[x] ' : '[ ] '))
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, (m, alt) => pictureText(alt))
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    if (TAG.test(line)) { TAG.lastIndex = 0; line = line.replace(TAG, (m, c, name) => (['br', 'img'].includes(name.toLowerCase()) ? (name.toLowerCase() === 'br' ? ' / ' : htmlToText(m)) : m)); }
    TAG.lastIndex = 0;
    line = line.replace(/(?<!\\)(\*\*\*|\*\*|~~|`)/g, '')
      .replace(/(?<![\\\p{L}\p{N}_])\*(?=\S)|(?<=\S)(?<!\\)\*(?![\p{L}\p{N}_])/gu, '')
      .replace(/(?<![\\\p{L}\p{N}_])_(?=\S)|(?<=\S)(?<!\\)_(?![\p{L}\p{N}_])/gu, '');
    if (line.endsWith('\\')) line = line.slice(0, -1);
    out.push(line.replace(ESCAPED, '$1'));
  }
  return out.join('\n');
}

/** [[title, markdown]] -> one text (kalamo/export.py merge_text): Markdown ('md') or plain text ('txt'). */
export function mergeText(items, fmt, headings = true, separator = true) {
  const parts = items.map(([title, text], i) => {
    let t = String(text).replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
    if (fmt === 'txt') t = mdToText(t);
    const chunk = [];
    if (i && separator) chunk.push('* * *');
    if (headings && items.length > 1) chunk.push(fmt === 'md' ? `## ${title}` : title.toUpperCase());
    chunk.push(t);
    return chunk.join('\n\n');
  });
  return parts.join('\n\n') + '\n';
}

/** One .md or .txt file (kalamo/export.py merged_file): a .txt has Windows line ends and a BOM, as the desktop's. */
function mergedFile(label, items, fmt) {
  const body = mergeText(items, fmt);
  if (fmt === 'txt') return new File(['﻿' + body.replace(/\n/g, '\r\n')], `${label}.txt`, { type: 'text/plain' });
  return new File([body], `${label}.md`, { type: 'text/markdown' });
}
const labelOf = (title) => { try { return cleanName(title).slice(0, 80) || 'Kalamo'; } catch (e) { return 'Kalamo'; } };

/** kalamo/share.py warning(): many or big -> ask first. */
export function warning(sizes) {
  const count = sizes.length, total = sizes.reduce((a, b) => a + b, 0);
  return { many: count > MAX_ITEMS, big: total > MAX_BYTES, count, total };
}

/**
 * What to send -> {title, text, files}. scope: {what: 'sel', text, title} | {what: 'paths', paths: [binder paths, '' = project]}
 * fmt: 'text' | 'md' | 'txt' | 'docx' | 'odt' | 'epub'; split: one file per document; zip: pack the files in one ZIP.
 */
export function buildShare(pid, scope, fmt, split = false, zip = false) {
  const t = L.tree(pid);
  let items, title;
  if (scope.what === 'sel') {
    if (!String(scope.text || '').trim()) throw new Error('There is no selected text to send.');
    title = scope.title || 'Selected text';
    items = [[title, scope.text]];
  } else {
    const files = [];
    for (const p of scope.paths) {
      const type = !p ? 'project' : L.readDoc(pid, p) != null ? 'file' : 'folder';
      for (const f of filesUnder(pid, p, type)) if (!files.includes(f)) files.push(f);
    }
    if (!files.length) throw new Error('There are no documents to send here.');
    const p0 = scope.paths[0] || '';
    title = scope.paths.length === 1 ? (!p0 ? t.title : stem(p0)) : files.length === 1 ? stem(files[0]) : `${t.title} (${files.length} documents)`;
    items = files.map((f) => [stem(f), L.readDoc(pid, f) || '']);
  }
  const label = labelOf(title);
  if (fmt === 'text') return { title, text: mergeText(items, 'txt').replace(/^\n+|\n+$/g, ''), files: [] };
  if (fmt === 'docx') {
    const bytes = buildDocx({ title, docs: items.map(([docName, markdown]) => ({ title: docName, markdown })) });
    const f = new File([bytes], `${label}.docx`, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    return { title, text: mergeText(items, 'txt').replace(/^\n+|\n+$/g, ''), files: [f], zipNow: false, label };
  }
  if (fmt === 'odt') {
    const { bytes } = buildOdt({ title, docs: items.map(([docName, markdown]) => ({ title: docName, markdown })) });
    const f = new File([bytes], `${label}.odt`, { type: 'application/vnd.oasis.opendocument.text' });
    return { title, text: mergeText(items, 'txt').replace(/^\n+|\n+$/g, ''), files: [f], zipNow: false, label };
  }
  if (fmt === 'epub') {
    const bytes = buildEpub({ title, docs: items.map(([docName, markdown]) => ({ title: docName, markdown })) });
    const f = new File([bytes], `${label}.epub`, { type: 'application/epub+zip' });
    return { title, text: mergeText(items, 'txt').replace(/^\n+|\n+$/g, ''), files: [f], zipNow: false, label };
  }
  let files = split && items.length > 1 ? items.map((it) => mergedFile(labelOf(it[0]), [it], fmt)) : [mergedFile(label, items, fmt)];
  return { title, text: mergeText(items, 'txt').replace(/^\n+|\n+$/g, ''), files, zipNow: zip && files.length > 1, label };
}

async function zipped(r) {
  if (!r.zipNow) return r.files;
  const data = await Promise.all(r.files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
  return [new File([makeZip(data)], `${r.label}.zip`, { type: 'application/zip' })];
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* no permission: the old way */ }
  const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
  ta.value = text;
  document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}
export const canShare = () => typeof navigator.share === 'function';

function saveFiles(files) {
  for (const f of files) {
    const a = h('a', { href: URL.createObjectURL(f), download: f.name, style: { display: 'none' } });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
}

/** Only a large send asks first (owner, test round 18 Nov 2026: over 5 MB together; the number of files does not matter). */
function warnFirst(w) {
  if (!w.big) return Promise.resolve(true);
  return confirmSheet('Check before sending', `You are about to send ${w.count} file${w.count === 1 ? '' : 's'}, ${size(w.total)} together. ` +
    `That is more than ${MAX_BYTES / 1048576} MB. Many email services refuse attachments over about ${MAX_BYTES / 1048576} MB. ` +
    'Consider one ZIP, or fewer documents.', { ok: 'Send anyway' });
}

/** Chrome's share sheet refuses .md and .zip files ("Permission denied", owner's phone 18 Nov 2026): those are saved. */
export const SHARE_TYPES = ['txt'];
export const sharable = (fmt, zip) => fmt === 'text' || (SHARE_TYPES.includes(fmt) && !zip);

// ---------- Desktop 2-column LDA Export dialog (floating, draggable, resizable) ----------
const DESK_EXPORT_RECT_KEY = 'kalamo.deskExportRect';
const OFFICE_FONTS = ['Aptos', 'Calibri', 'Arial', 'Georgia', 'Verdana'];
const PIC_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
let activeDeskExport = null;

function mimeFromPath(p) {
  const ext = String(p || '').split('.').pop().toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'svg') return 'image/svg+xml';
  return 'application/octet-stream';
}

function listProjectPictures(pid) {
  const pre = `${pid}/`;
  const out = [];
  for (const e of fs.under(pid)) {
    if (!e || e.kind !== 'file' || !e.path.startsWith(pre)) continue;
    const rel = e.path.slice(pre.length);
    if (!rel || !PIC_RE.test(rel)) continue;
    if (rel.split('/').some((seg) => seg.startsWith('.'))) continue;
    out.push({ path: rel, name: rel.startsWith('images/') ? rel.slice(7) : rel });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return out;
}

async function readVfsImageBytes(pid, rel) {
  if (!rel) return { coverBytes: null, coverMime: '' };
  const fullPath = `${pid}/${rel}`;
  const fallbackMime = mimeFromPath(rel);
  if (typeof fs.readBlob === 'function') {
    const b = await fs.readBlob(fullPath);
    if (b) {
      const buf = b instanceof Blob ? new Uint8Array(await b.arrayBuffer())
        : b instanceof Uint8Array ? b
          : b instanceof ArrayBuffer ? new Uint8Array(b) : null;
      if (buf) return { coverBytes: buf, coverMime: (b instanceof Blob && b.type) || fallbackMime };
    }
  }
  const entry = fs.get(fullPath);
  if (!entry) return { coverBytes: null, coverMime: '' };
  const entryMime = entry.mime || fallbackMime;
  if (entry.blob instanceof Blob) {
    return { coverBytes: new Uint8Array(await entry.blob.arrayBuffer()), coverMime: entry.blob.type || entryMime };
  }
  if (entry.blob instanceof Uint8Array) {
    return { coverBytes: entry.blob, coverMime: entryMime };
  }
  if (entry.blob instanceof ArrayBuffer) {
    return { coverBytes: new Uint8Array(entry.blob), coverMime: entryMime };
  }
  if (typeof entry.text === 'string') {
    return { coverBytes: new TextEncoder().encode(entry.text), coverMime: entryMime };
  }
  return { coverBytes: null, coverMime: '' };
}

function ensureDeskExportStyles() {
  if (typeof document === 'undefined' || document.getElementById('desk-export-styles')) return;
  const st = document.createElement('style');
  st.id = 'desk-export-styles';
  st.textContent = `
    body.is-desktop .sheet.in.desk-export-sheet.desk-export-float,
    .sheet.in.desk-export-sheet.desk-export-float {
      position: fixed;
      z-index: 39;
      margin: 0;
      padding: 0;
      width: min(860px, calc(100vw - 32px));
      min-width: 640px;
      min-height: 440px;
      max-width: calc(100vw - 16px);
      max-height: calc(100vh - 32px);
      resize: both;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      background: var(--bg);
      color: var(--text);
      border: 1.5px solid var(--accent);
      border-radius: 12px;
      box-shadow: 0 18px 54px rgba(0, 0, 0, .34), 0 4px 16px rgba(0, 0, 0, .18);
      transform: none;
      opacity: 1;
      transition: none;
    }
    .sheet.desk-export-float.dragging {
      user-select: none;
      -webkit-user-select: none;
    }
    .sheet.desk-export-float .sheet-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 12px 10px 20px;
      min-height: 46px;
      background: var(--raised);
      border-bottom: 1px solid var(--line);
      flex: none;
      cursor: move;
      user-select: none;
      -webkit-user-select: none;
    }
    .sheet.desk-export-float .sheet-head h2 {
      margin: 0;
      font: 600 1.08rem/1.25 var(--serif);
      color: var(--text);
    }
    .sheet.desk-export-float .sheet-head .sheet-x {
      cursor: pointer;
    }
    .sheet.desk-export-float .sheet-body {
      flex: 1;
      min-height: 0;
      padding: 16px 22px;
      overflow-y: auto;
      background: var(--bg);
    }
    .sheet.desk-export-float .sheet-foot {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 10px;
      padding: 10px 18px;
      background: var(--raised);
      border-top: 1px solid var(--line);
      flex: none;
    }
    .sheet.desk-export-float .sheet-foot .btn {
      flex: 0 0 auto;
      min-height: 36px;
      padding: 0 18px;
      border-radius: 8px;
      font-size: .875rem;
    }
    body.is-desktop .sheet.desk-export-sheet:not(.desk-export-float) {
      width: min(860px, 88vw);
      max-width: 88vw;
      height: auto;
      max-height: 86vh;
    }
    .desk-export-sheet .export-grid {
      display: grid;
      grid-template-columns: minmax(250px, 1fr) minmax(280px, 1.35fr);
      gap: 16px 22px;
      align-items: start;
    }
    @media (max-width: 760px) {
      .desk-export-sheet .export-grid { grid-template-columns: 1fr; }
    }
    .desk-export-sheet fieldset {
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 10px 14px 12px;
      margin: 0 0 12px;
      background: var(--bg);
    }
    .desk-export-sheet fieldset legend {
      padding: 0 6px;
      font-size: .8125rem;
      font-weight: 600;
      color: var(--muted);
    }
    .desk-export-sheet .check {
      display: grid;
      grid-template-columns: auto 1fr;
      column-gap: 9px;
      row-gap: 2px;
      align-items: start;
      padding: 6px 0;
    }
    .desk-export-sheet .check input[type="radio"],
    .desk-export-sheet .check input[type="checkbox"] {
      margin-top: 3px;
      width: 16px;
      height: 16px;
      accent-color: var(--accent);
      cursor: pointer;
    }
    .desk-export-sheet .check label {
      font-size: .92rem;
      font-weight: 500;
      color: var(--text);
      cursor: pointer;
    }
    .desk-export-sheet .check small {
      grid-column: 2;
      font-size: .78rem;
      line-height: 1.35;
      color: var(--muted);
    }
    .desk-export-sheet .field {
      margin: 6px 0 10px;
      min-width: 0;
    }
    .desk-export-sheet .field label {
      display: block;
      font-size: .82rem;
      font-weight: 600;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .desk-export-sheet .field select,
    .desk-export-sheet .field input[type="text"] {
      width: 100%;
      box-sizing: border-box;
      padding: 7px 10px;
      border: 1px solid var(--line-strong);
      border-radius: 7px;
      background: var(--raised);
      color: var(--text);
      font: inherit;
      font-size: .88rem;
    }
    .desk-export-sheet .field small.muted {
      display: block;
      margin-top: 3px;
      font-size: .78rem;
      line-height: 1.35;
      color: var(--muted);
    }
    .desk-export-sheet .office-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 10px;
      align-items: start;
    }
    .desk-export-sheet .office-row.epub-meta-row {
      grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.35fr);
    }
    .desk-export-sheet .office-row .field {
      margin-bottom: 4px;
    }
    .desk-export-sheet .office-note {
      display: block;
      margin: 0 0 10px;
      font-size: .78rem;
      line-height: 1.35;
      color: var(--muted);
    }
    .desk-export-sheet .epub-cover-row {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .desk-export-sheet .epub-cover-row select {
      flex: 1;
      min-width: 0;
    }
    .desk-export-sheet .epub-upload-btn {
      flex: none;
      min-height: 33px;
      padding: 0 10px;
      border: 1px solid var(--line-strong);
      border-radius: 7px;
      background: var(--raised);
      color: var(--text);
      font: inherit;
      font-size: .8rem;
      font-weight: 500;
      white-space: nowrap;
      cursor: pointer;
    }
    .desk-export-sheet .epub-upload-btn:hover {
      border-color: var(--accent);
      background: var(--accent-soft);
    }
    .desk-export-sheet .epub-cover-preview {
      margin-top: 8px;
      max-height: 120px;
      display: flex;
      align-items: center;
    }
    .desk-export-sheet .epub-cover-preview.hidden,
    .desk-export-sheet input[type="file"].hidden {
      display: none;
    }
    .desk-export-sheet .epub-cover-preview img {
      max-height: 112px;
      max-width: 88px;
      border-radius: 4px;
      border: 1px solid var(--line-strong);
      background: var(--raised);
      object-fit: contain;
    }
    .desk-export-sheet .epub-compat-note {
      display: block;
      margin-top: 8px;
      font-size: .78rem;
      line-height: 1.4;
      color: var(--muted);
    }
    .desk-export-sheet .note-box {
      margin: 10px 0 0;
      padding: 9px 12px;
      border-left: 3px solid var(--accent);
      background: var(--raised);
      border-radius: 6px;
      font-size: .83rem;
      line-height: 1.45;
      color: var(--text);
    }
    .desk-export-sheet .export-foot-note {
      margin: 4px 2px 0;
      font-size: .8rem;
      line-height: 1.4;
      color: var(--muted);
    }
    .desk-export-sheet .export-opt-col [hidden] {
      display: none !important;
    }
    @media print {
      .desk-print-title-page {
        min-height: 82vh;
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: center;
        text-align: center;
        page-break-after: always;
        break-after: page;
      }
      .desk-print-title-page h1 { font-size: 2rem; margin: 0 0 .6rem; }
      .desk-print-title-page p { color: #555; font-size: 1rem; margin: 0; }
      .desk-print-doc-break { page-break-before: always; break-before: page; }
    }
  `;
  document.head.append(st);
}

async function printExportItems(title, items, { newPage = false, names = false, titlePage = false } = {}) {
  const { markdownToElement } = await import('../vendor/kalamo-editor.js');
  const view = h('div', { class: 'print-view' });
  if (titlePage) {
    const today = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
    view.append(h('section', { class: 'desk-print-title-page' }, h('h1', {}, title), h('p', {}, today)));
  }
  items.forEach(([docName, md], idx) => {
    const sec = h('section', { class: idx > 0 && newPage ? 'print-doc desk-print-doc-break' : 'print-doc' });
    if (names && items.length > 1) sec.append(h('h1', { class: 'print-title' }, docName));
    else if (items.length === 1 && !titlePage) sec.append(h('h1', { class: 'print-title' }, docName));
    sec.append(markdownToElement(md || ''));
    view.append(sec);
  });
  document.body.append(view);
  document.body.classList.add('printing');
  const oldTitle = document.title;
  document.title = title;
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    document.body.classList.remove('printing');
    view.remove();
    document.title = oldTitle;
  };
  addEventListener('afterprint', end, { once: true });
  setTimeout(() => {
    try { window.print(); } catch (e) { toast('Cannot print from this browser.', 'error'); end(); return; }
    setTimeout(() => { if (!matchMedia('print').matches) end(); }, 1500);
  }, 60);
}

/**
 * Desktop 2-column LDA Export dialog (matches kalamo/static/js/backup.js exportDialog 1:1).
 * On Desktop (>= 960px), renders as a Settings-matching floating, draggable, resizable non-blocking window.
 * item: { path, type } | null (null or type === 'project' exports the whole project).
 */
export function openExportDialog({ pid, item = null, selection = null, beforeSend = null, beforePrint = null, onPrint = null }) {
  ensureDeskExportStyles();
  const projectTitle = L.tree(pid).title;
  const uid = 'exp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  let idSeq = 0;
  const nextId = () => `${uid}_${++idSeq}`;

  const isSingleDoc = !!(selection || (item && item.path && item.type !== 'folder' && item.type !== 'project'));
  const wholeProject = !selection && (!item || item.type === 'project' || !item.path);
  const selLabel = selection
    ? `Selected text from "${selection.title || 'document'}"`
    : item && item.path && item.type !== 'project'
      ? `${item.type === 'folder' ? 'Folder' : 'Document'} "${stem(item.path)}"`
      : null;

  const check = (label, hint, checked = false) => {
    const box = h('input', { type: 'checkbox', id: nextId(), checked });
    return {
      box,
      el: h('div', { class: 'check' }, box, h('label', { for: box.id }, label), hint ? h('small', {}, hint) : null),
    };
  };
  const radio = (name, value, label, checked, hint) => {
    const r = h('input', { type: 'radio', name, value, id: nextId(), checked });
    return h('div', { class: 'check' }, r, h('label', { for: r.id }, label), hint ? h('small', {}, hint) : null);
  };
  const field = (label, input, hint) => {
    const ctrl = input.matches?.('input, select, textarea') ? input : (input.querySelector?.('select, input, textarea') || input);
    if (!ctrl.id) ctrl.id = nextId();
    return h('div', { class: 'field' }, h('label', { for: ctrl.id }, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
  };

  // Left column: Format fieldset (matches LDA backup.js; ZIP hidden for single document)
  const fmtName = `${uid}_fmt`;
  const FORMATS = [
    { value: 'pdf', label: 'PDF (Print to PDF)', hint: 'With tables and pictures; saves via browser print dialog.' },
    { value: 'docx', label: 'Word document (.docx)', hint: 'With tables and pictures; opens in Word, Google Docs, Pages and LibreOffice.' },
    { value: 'odt', label: 'OpenDocument (.odt)', hint: 'With tables and pictures; for LibreOffice and OpenOffice.' },
    { value: 'epub', label: 'E-book (.epub)', hint: 'For e-readers and reading apps, with cover and table of contents.' },
    { value: 'md', label: 'Markdown, one file (.md)', hint: 'Keeps headings, bold, italic and scene breaks.' },
    { value: 'txt', label: 'Plain text, one file (.txt)', hint: 'No formatting marks; opens anywhere.' },
    { value: 'zip', label: 'Markdown files in a ZIP, with folders', hint: 'One .md file per document, as on disk.' },
  ].filter((f) => !isSingleDoc || f.value !== 'zip');

  const formatList = h('fieldset', {}, h('legend', {}, 'Format'),
    FORMATS.map((f, i) => radio(fmtName, f.value, f.label, i === 0, f.hint)));

  // Right column — 1) PDF Options
  const pdfNewPage = check('Start each document on a new page', 'Good for chapters and worksheets.', !isSingleDoc);
  const pdfNames = check("Print each document's name as a heading", 'Leave this off when the documents already start with their own title.', false);
  const pdfTitlePage = check('Begin with a title page', "The document/project name and today's date.", false);
  const pdfOptions = h('fieldset', { class: 'pdf-options' }, h('legend', {}, 'PDF Options'),
    !isSingleDoc ? pdfNewPage.el : null,
    !isSingleDoc ? pdfNames.el : null,
    pdfTitlePage.el,
    h('p', { class: 'note-box' }, 'Clicking "Export PDF…" opens your browser\'s print dialog. Choose ', h('strong', {}, 'Save as PDF'), ' as the printer Destination, then click Save.'));

  // Right column — 2) Word (.docx) & OpenDocument (.odt) Options (1:1 LDA backup.js lines 56-96)
  let savedOffice = {};
  let savedLayout = 'normal';
  try { savedOffice = JSON.parse(localStorage.getItem('kalamo.office')) || {}; } catch (e) { /* private window */ }
  try { savedLayout = localStorage.getItem(`kalamo.office.layout.${pid}`) === 'manuscript' ? 'manuscript' : 'normal'; } catch (e) { /* ignore */ }
  const isLetterLocale = /^(en-US|en-CA|es-MX|es-US|fr-CA|en-PH|es-CL|es-CO|es-VE|es-PR)$/i.test(navigator.language || '');
  const layoutName = `${uid}_lay`;
  const fontSelect = h('select', { class: 'office-font' },
    OFFICE_FONTS.map((f) => h('option', { value: f }, f === 'Aptos' ? "Aptos (Word's current font)" : f)));
  fontSelect.value = OFFICE_FONTS.includes(savedOffice.font) ? savedOffice.font : 'Aptos';
  const paperSelect = h('select', { class: 'office-paper' }, h('option', { value: 'a4' }, 'A4'), h('option', { value: 'letter' }, 'Letter (US)'));
  paperSelect.value = savedOffice.paper === 'a4' || savedOffice.paper === 'letter' ? savedOffice.paper : isLetterLocale ? 'letter' : 'a4';
  const officeAuthor = h('input', { type: 'text', autocomplete: 'name', maxlength: 120, placeholder: 'For example: Jane Smith', class: 'office-author' });
  officeAuthor.value = typeof savedOffice.author === 'string' ? savedOffice.author : '';
  const officeNewPage = check('Start each document on a new page', 'When several documents go into one file. Good for chapters.', true);
  const officeNames = check("Put each document's name above it as a heading", 'Leave this off when the documents already start with their own title.', false);
  const officeTitlePage = check('Begin with a title page', "Normal: the name and today's date. Manuscript: your name, the word count, the title and 'by' your name.", false);
  const officeOptions = h('fieldset', { class: 'office-options' }, h('legend', {}, 'Word and OpenDocument'),
    radio(layoutName, 'normal', 'Normal document', savedLayout !== 'manuscript', 'Looks like the editor and Print: block paragraphs, page numbers at the bottom.'),
    radio(layoutName, 'manuscript', 'Manuscript (for an editor, agent or publisher)', savedLayout === 'manuscript', 'Double-spaced, first lines indented, # between scenes, your name, the title and the page number at the top of every page.'),
    h('div', { class: 'office-row' }, field('Font', fontSelect), field('Paper', paperSelect)),
    h('small', { class: 'muted office-note' }, 'The file names the font; a computer without it shows a look-alike.'),
    field('Your name', officeAuthor, 'Used in the manuscript header and on the title page. Optional.'),
    officeNewPage.el,
    officeNames.el,
    officeTitlePage.el);

  // Right column — 3) E-book (.epub) Options (1:1 LDA epub.js lines 30-95)
  let savedEpub = {};
  try { savedEpub = JSON.parse(localStorage.getItem(`kalamo.epub.${pid}`)) || {}; } catch (e) { /* private window */ }
  const epubTitle = h('input', { type: 'text', maxlength: 200, class: 'epub-title' });
  epubTitle.value = wholeProject && typeof savedEpub.title === 'string' ? savedEpub.title : '';
  const epubAuthor = h('input', { type: 'text', autocomplete: 'name', maxlength: 120, placeholder: 'For example: Jane Smith', class: 'epub-author' });
  epubAuthor.value = typeof savedEpub.author === 'string' ? savedEpub.author : '';
  const epubCover = h('select', { class: 'epub-cover' }, h('option', { value: '' }, 'No cover'));
  for (const p of listProjectPictures(pid)) {
    epubCover.append(h('option', { value: p.path }, p.name));
  }
  if (savedEpub.cover && [...epubCover.options].some((o) => o.value === savedEpub.cover)) {
    epubCover.value = savedEpub.cover;
  }
  const epubCoverPreview = h('div', { class: 'epub-cover-preview hidden' });
  let coverPreviewUrl = null;
  const revokeCoverPreview = () => {
    if (coverPreviewUrl) {
      try { URL.revokeObjectURL(coverPreviewUrl); } catch (e) { /* ignore */ }
      coverPreviewUrl = null;
    }
  };
  const updateCoverPreview = () => {
    revokeCoverPreview();
    const rel = epubCover.value;
    if (!rel) {
      epubCoverPreview.classList.add('hidden');
      epubCoverPreview.replaceChildren();
      return;
    }
    const entry = fs.get(`${pid}/${rel}`);
    let blob = null;
    if (entry?.blob instanceof Blob) blob = entry.blob;
    else if (entry?.blob instanceof Uint8Array || entry?.blob instanceof ArrayBuffer) blob = new Blob([entry.blob], { type: entry.mime || mimeFromPath(rel) });
    else if (typeof entry?.text === 'string') blob = new Blob([entry.text], { type: entry.mime || mimeFromPath(rel) });
    if (blob) {
      coverPreviewUrl = URL.createObjectURL(blob);
      epubCoverPreview.classList.remove('hidden');
      epubCoverPreview.replaceChildren(h('img', { src: coverPreviewUrl, alt: 'Cover preview' }));
    } else {
      epubCoverPreview.classList.add('hidden');
      epubCoverPreview.replaceChildren();
    }
  };
  epubCover.addEventListener('change', updateCoverPreview);
  const epubUploadInput = h('input', { type: 'file', accept: '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp', class: 'hidden' });
  const epubUploadBtn = h('button', {
    type: 'button',
    class: 'epub-upload-btn',
    title: 'Choose an image from disk to upload as the book cover',
    onclick: () => epubUploadInput.click(),
  }, 'Upload / Browse…');
  epubUploadInput.addEventListener('change', async () => {
    const file = epubUploadInput.files?.[0];
    if (!file) return;
    try {
      const extMatch = /\.([a-z0-9]+)$/i.exec(file.name || '');
      const mimeMap = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };
      const ext = (extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : '') || mimeMap[file.type] || 'png';
      const stemName = safeStem(file.name || 'cover');
      let rel = `images/${stemName}.${ext}`;
      for (let n = 2; fs.exists(`${pid}/${rel}`); n++) rel = `images/${stemName}-${n}.${ext}`;
      const mime = file.type || mimeFromPath(rel);
      await fs.write(`${pid}/${rel}`, { blob: file, mime });
      const labelName = rel.slice('images/'.length);
      epubCover.append(h('option', { value: rel }, labelName));
      epubCover.value = rel;
      updateCoverPreview();
      toast(`Cover image uploaded: ${labelName}`);
    } catch (e) {
      toast('Upload failed: ' + e.message, 'error');
    } finally {
      epubUploadInput.value = '';
    }
  });
  updateCoverPreview();
  const epubStyle = h('select', { class: 'epub-style' },
    h('option', { value: 'book' }, 'Indented, like a printed book'),
    h('option', { value: 'spaced' }, 'A space between paragraphs, like the editor'));
  epubStyle.value = savedEpub.style === 'spaced' ? 'spaced' : 'book';
  const epubTitlePage = check('Begin with a title page', 'The title and the author.', savedEpub.titlePage ?? true);
  const epubPartPages = check('Give each folder its own page, like "Part One"', 'Folders are always part headings in the table of contents.', savedEpub.partPages ?? true);
  const epubNames = check("Put each document's name above it as a heading", 'Leave this off when the documents already start with their own title.', savedEpub.names ?? false);
  const coverBox = h('div', {},
    h('div', { class: 'epub-cover-row' }, epubCover, epubUploadBtn, epubUploadInput),
    epubCoverPreview);
  const epubOptions = h('fieldset', { class: 'epub-options' }, h('legend', {}, 'E-book'),
    field('Title', epubTitle, 'Leave empty to use the name of what you export.'),
    h('div', { class: 'office-row epub-meta-row' }, field('Author', epubAuthor), field('Cover picture', coverBox)),
    h('small', { class: 'muted office-note' }, "The cover comes from the project's pictures or upload a new one directly above."),
    field('Paragraphs', epubStyle),
    epubTitlePage.el,
    epubPartPages.el,
    epubNames.el,
    h('small', { class: 'muted block epub-compat-note' }, "Opens in Apple Books, Google Play Books, Kobo and most e-reader apps. For a Kindle: send it with Amazon's Send to Kindle, or open it in Calibre (free) and convert it to AZW3."));

  // Right column — 4) Markdown / Plain text / ZIP Options
  const mdHeadings = check('Start each document with its title', 'Only when several documents are put into one file.', true);
  const mdSeparator = check('Put a scene break (* * *) between documents', null, true);
  const mdOptions = h('fieldset', { class: 'md-options' }, h('legend', {}, 'Text & Markdown Options'),
    mdHeadings.el,
    mdSeparator.el);

  const primaryBtn = button('Export PDF…', () => runExport(), 'primary');

  const body = h('div', { class: 'export-grid' },
    h('div', { class: 'export-fmt-col' }, formatList),
    h('div', { class: 'export-opt-col' },
      pdfOptions, officeOptions, epubOptions, mdOptions,
      h('p', { class: 'export-foot-note' }, "Documents follow the binder order. The file goes to your browser's Downloads folder.")));

  const currentFmt = () => body.querySelector(`input[name="${fmtName}"]:checked`)?.value || 'pdf';
  const showOptions = () => {
    const f = currentFmt();
    pdfOptions.hidden = f !== 'pdf';
    officeOptions.hidden = !(f === 'docx' || f === 'odt');
    epubOptions.hidden = f !== 'epub';
    mdOptions.hidden = !(f === 'md' || f === 'txt' || f === 'zip');
    primaryBtn.textContent = f === 'pdf' ? 'Export PDF…' : 'Export';
  };
  body.addEventListener('change', showOptions);
  showOptions();

  const exportTitle = selLabel ? `Export ${selLabel}` : `Export Project "${projectTitle}"`;
  let dlgRef = null;

  if (isDesktopViewport()) {
    // Singleton-replace if already open
    if (activeDeskExport) activeDeskExport.close('replace');

    const prevFocus = document.activeElement;
    const clampRect = (left, top, width, height) => {
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const minW = Math.min(640, vw - 16);
      const minH = Math.min(440, vh - 32);
      const maxW = Math.max(minW, vw - 16);
      const maxH = Math.max(minH, vh - 32);
      const w = Math.max(minW, Math.min(width, maxW));
      const hgt = Math.max(minH, Math.min(height, maxH));
      const l = Math.max(8, Math.min(Math.max(8, vw - w - 8), left));
      const t = Math.max(8, Math.min(Math.max(8, vh - 48), top));
      return { left: Math.round(l), top: Math.round(t), width: Math.round(w), height: Math.round(hgt) };
    };
    const defaultRect = () => {
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const w = Math.min(860, vw - 32);
      const hgt = Math.min(680, vh - 32);
      return clampRect((vw - w) / 2, (vh - hgt) / 2, w, hgt);
    };
    const loadRect = () => {
      try {
        const raw = sessionStorage.getItem(DESK_EXPORT_RECT_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Number.isFinite(parsed.left) && Number.isFinite(parsed.top)
              && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
            return clampRect(parsed.left, parsed.top, parsed.width, parsed.height);
          }
        }
      } catch (e) { /* ignore storage errors */ }
      return defaultRect();
    };
    const saveRect = (r) => {
      try { sessionStorage.setItem(DESK_EXPORT_RECT_KEY, JSON.stringify(r)); } catch (e) { /* ignore */ }
    };

    let curRect = loadRect();
    let drag = null;
    let resizeObs = null;
    let closed = false;

    const xBtn = h('button', {
      type: 'button',
      class: 'icon-btn sheet-x',
      'aria-label': 'Close',
      title: 'Close (Esc)',
      onclick: () => closeWin('x'),
    }, icon('close'));
    const head = h('header', {
      class: 'sheet-head',
      title: 'Drag to move · Double-click to center',
    }, h('h2', {}, exportTitle), xBtn);
    const bodyWrap = h('div', { class: 'sheet-body' }, body);
    const foot = h('footer', { class: 'sheet-foot' },
      button('Cancel', () => closeWin('cancel'), 'ghost'),
      primaryBtn);

    const winEl = h('section', {
      class: 'sheet in desk-export-sheet desk-export-float',
      role: 'dialog',
      'aria-modal': 'false',
      'aria-label': exportTitle,
    }, head, bodyWrap, foot);

    const applyRect = (r, { save = false } = {}) => {
      curRect = clampRect(r.left, r.top, r.width, r.height);
      winEl.style.left = `${curRect.left}px`;
      winEl.style.top = `${curRect.top}px`;
      winEl.style.width = `${curRect.width}px`;
      winEl.style.height = `${curRect.height}px`;
      winEl.style.right = 'auto';
      winEl.style.bottom = 'auto';
      if (save) saveRect(curRect);
    };

    const centerWindow = () => {
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const r = winEl.getBoundingClientRect();
      const w = r.width || curRect.width;
      const hgt = r.height || curRect.height;
      applyRect({ left: (vw - w) / 2, top: (vh - hgt) / 2, width: w, height: hgt }, { save: true });
    };

    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const r = winEl.getBoundingClientRect();
      drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origLeft: r.left, origTop: r.top, width: r.width, height: r.height };
      winEl.classList.add('dragging');
      try { head.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
    });
    head.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      applyRect({
        left: drag.origLeft + (e.clientX - drag.startX),
        top: drag.origTop + (e.clientY - drag.startY),
        width: drag.width,
        height: drag.height,
      });
    });
    const endDrag = (e) => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      winEl.classList.remove('dragging');
      try { head.releasePointerCapture(drag.id); } catch (err) { /* ignore */ }
      drag = null;
      applyRect(curRect, { save: true });
    };
    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);
    head.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      centerWindow();
    });

    const onKeydown = (e) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.shade.in')) return;
      e.preventDefault();
      closeWin('esc');
    };
    const onWinResize = () => {
      if (!winEl.isConnected) return;
      const r = winEl.getBoundingClientRect();
      applyRect({ left: r.left, top: r.top, width: r.width || curRect.width, height: r.height || curRect.height });
    };
    const onModeChange = (e) => {
      if (e.detail && !e.detail.desktop) closeWin('mode');
    };

    function closeWin() {
      if (closed) return;
      closed = true;
      const r = winEl.getBoundingClientRect();
      if (r.width >= 640 && r.height >= 440) {
        saveRect(clampRect(r.left, r.top, r.width, r.height));
      }
      if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
      revokeCoverPreview();
      window.removeEventListener('keydown', onKeydown);
      window.removeEventListener('resize', onWinResize);
      window.removeEventListener('kalamo:desktop-mode', onModeChange);
      winEl.classList.remove('in');
      winEl.remove();
      if (activeDeskExport === dlgRef) activeDeskExport = null;
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus(); } catch (e) { /* ignore */ }
      }
    }

    applyRect(curRect);
    document.body.append(winEl);
    if (typeof ResizeObserver !== 'undefined') {
      let firstResize = true;
      resizeObs = new ResizeObserver(() => {
        if (firstResize) { firstResize = false; return; }
        if (closed || drag || !winEl.isConnected) return;
        const r = winEl.getBoundingClientRect();
        if (r.width >= 640 && r.height >= 440) {
          curRect = clampRect(r.left, r.top, r.width, r.height);
          saveRect(curRect);
        }
      });
      resizeObs.observe(winEl);
    }
    window.addEventListener('keydown', onKeydown);
    window.addEventListener('resize', onWinResize);
    window.addEventListener('kalamo:desktop-mode', onModeChange);

    dlgRef = { el: winEl, close: closeWin };
    activeDeskExport = dlgRef;
  } else {
    dlgRef = sheet({
      title: exportTitle,
      cls: 'desk-export-sheet',
      tall: true,
      body,
      onClose: () => revokeCoverPreview(),
      actions: [button('Cancel', () => dlgRef.close('done'), 'ghost'), primaryBtn],
    });
  }

  function resolveItems() {
    if (selection) {
      if (!String(selection.text || '').trim()) throw new Error('There is no selected text to export.');
      const title = selection.title || 'Selected text';
      return { title, items: [[title, selection.text, `${labelOf(title)}.md`]] };
    }
    const p = item && item.type !== 'project' && item.path ? item.path : '';
    const type = !p ? 'project' : (item?.type || (L.readDoc(pid, p) != null ? 'file' : 'folder'));
    const files = filesUnder(pid, p, type);
    if (!files.length) throw new Error('There are no documents to export here.');
    const title = !p ? projectTitle : stem(p);
    return { title, items: files.map((f) => [stem(f), L.readDoc(pid, f) || '', f]) };
  }

  async function runExport() {
    primaryBtn.disabled = true;
    try {
      const before = beforePrint || beforeSend;
      if (before) await before();
      const format = currentFmt();
      const { title, items } = resolveItems();
      const label = labelOf(title);
      const many = !isSingleDoc;
      const docs = items.map(([docName, markdown, relPath]) => ({
        title: docName,
        markdown,
        path: relPath || '',
        folder: relPath && relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '',
      }));

      if (format === 'pdf') {
        const opts = {
          newPage: many && pdfNewPage.box.checked,
          names: many && pdfNames.box.checked,
          titlePage: pdfTitlePage.box.checked,
        };
        dlgRef.close('done');
        if (onPrint) {
          await onPrint(opts);
        } else {
          await printExportItems(title, items, opts);
        }
        return;
      }

      let outFile;
      if (format === 'docx' || format === 'odt') {
        const layout = officeOptions.querySelector(`input[name="${layoutName}"]:checked`)?.value === 'manuscript' ? 'manuscript' : 'normal';
        const font = fontSelect.value;
        const paper = paperSelect.value;
        const author = officeAuthor.value.trim();
        const newPage = many && officeNewPage.box.checked;
        const names = many && officeNames.box.checked;
        const titlePage = officeTitlePage.box.checked;
        try {
          localStorage.setItem('kalamo.office', JSON.stringify({ font, author, paper }));
          localStorage.setItem(`kalamo.office.layout.${pid}`, layout);
        } catch (e) { /* private window */ }
        const officePayload = { title, docs, layout, font, paper, author, newPage, names, titlePage };
        if (format === 'docx') {
          const res = await buildDocx(officePayload);
          const bytes = res instanceof Uint8Array ? res : res.bytes;
          outFile = new File([bytes], `${label}.docx`, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
        } else {
          const res = await buildOdt(officePayload);
          const bytes = res instanceof Uint8Array ? res : res.bytes;
          outFile = new File([bytes], `${label}.odt`, { type: 'application/vnd.oasis.opendocument.text' });
        }
      } else if (format === 'epub') {
        const customTitle = epubTitle.value.trim();
        const bookTitle = customTitle || title;
        const bookLabel = labelOf(bookTitle);
        const author = epubAuthor.value.trim();
        const cover = epubCover.value;
        const style = epubStyle.value === 'spaced' ? 'spaced' : 'book';
        const titlePage = epubTitlePage.box.checked;
        const partPages = many && epubPartPages.box.checked;
        const names = many && epubNames.box.checked;
        try {
          localStorage.setItem(`kalamo.epub.${pid}`, JSON.stringify({
            title: wholeProject ? customTitle : (typeof savedEpub.title === 'string' ? savedEpub.title : ''),
            author,
            cover,
            style,
            titlePage,
            partPages: epubPartPages.box.checked,
            names: epubNames.box.checked,
          }));
        } catch (e) { /* private window */ }
        const { coverBytes, coverMime } = await readVfsImageBytes(pid, cover);
        const res = await buildEpub({
          title: bookTitle,
          author,
          docs,
          coverBytes,
          coverMime,
          style,
          titlePage,
          partPages,
          names,
        });
        const bytes = res instanceof Uint8Array ? res : res.bytes;
        outFile = new File([bytes], `${bookLabel}.epub`, { type: 'application/epub+zip' });
      } else if (format === 'md') {
        const text = mergeText(items, 'md', mdHeadings.box.checked, mdSeparator.box.checked);
        outFile = new File([text], `${label}.md`, { type: 'text/markdown' });
      } else if (format === 'txt') {
        const text = mergeText(items, 'txt', mdHeadings.box.checked, mdSeparator.box.checked);
        outFile = new File(['\uFEFF' + text.replace(/\n/g, '\r\n')], `${label}.txt`, { type: 'text/plain' });
      } else if (format === 'zip') {
        const entries = items.map(([docName, markdown, relPath]) => {
          const name = relPath ? (relPath.endsWith('.md') || relPath.endsWith('.txt') ? relPath : `${relPath}.md`) : `${labelOf(docName)}.md`;
          const content = mdHeadings.box.checked && !/^\s*#\s/.test(markdown) ? `# ${docName}\n\n${markdown}` : markdown;
          return { name, data: content };
        });
        outFile = new File([makeZip(entries)], `${label}.zip`, { type: 'application/zip' });
      }

      if (outFile) {
        saveFiles([outFile]);
        dlgRef.close('done');
        toast(`Exported "${outFile.name}" (${size(outFile.size)}) to your Downloads folder.`);
      }
    } catch (e) {
      toast(e.message, 'error');
      primaryBtn.disabled = false;
    }
  }
  return dlgRef;
}

/**
 * openShare({ pid, item: {path, type} | null, selection: {text, title} | null, beforeSend, mode, onPrint })
 *   item: a document or folder (from the binder or the ⋯ menu), type 'project' for the whole project.
 * On Desktop (>= 960px), opens the wide 2-column LDA Export dialog (unless mode === 'share').
 * On Phone (< 960px), keeps the exact phone Send to / Web Share sheet unchanged.
 * Owner, 18 Nov 2026: what was chosen before Send to is not asked again; one tap sends (no "Ready to share" step);
 * a folder or project has no "Text in the message".
 */
export function openShare({ pid, item = null, selection = null, beforeSend = null, mode = null, onPrint = null }) {
  if (isDesktopViewport() && mode !== 'share') {
    return openExportDialog({ pid, item, selection, beforeSend, onPrint });
  }
  const onPaths = selectedDocs(pid);
  const projectTitle = L.tree(pid).title;
  const uid = 'sh' + Date.now().toString(36);
  const radio = (name, value, label, hint) => {
    const r = h('input', { type: 'radio', name: uid + name, value, id: `${uid}${name}-${value}` });
    return h('div', { class: 'check' }, r, h('label', { for: r.id }, label, hint ? h('small', { class: 'muted', style: { display: 'block' } }, hint) : null));
  };
  // what to send: fixed when Send to was opened on a selection, a document, a folder or the project
  const fixed = selection ? 'sel' : item ? (item.type === 'project' ? 'all' : 'item') : null;
  const scopes = [];
  if (!fixed) {
    if (onPaths.length) scopes.push(['on', `The ${onPaths.length} document${onPaths.length === 1 ? '' : 's'} switched on for AI`, null]);
    scopes.push(['all', `The whole project "${projectTitle}"`, null]);
  }
  const whatLabel = fixed === 'sel' ? `The selected text from "${selection.title}"` : fixed === 'all' ? `The whole project "${projectTitle}"`
    : fixed === 'item' ? `${item.type === 'folder' ? 'Folder' : 'Document'} "${stem(item.path)}"` : '';
  const zip = h('input', { type: 'checkbox', id: uid + 'zip' });
  const filesBox = h('fieldset', { class: 'job-src share-files' }, h('legend', {}, 'Files'),
    radio('split', 'one', 'One file with all the documents'),
    radio('split', 'each', 'One file per document'),
    h('div', { class: 'check' }, zip, h('label', { for: zip.id }, 'Put the files in one ZIP', h('small', { class: 'muted', style: { display: 'block' } }, 'Saved to the phone (Downloads): the share sheet does not take ZIP files.'))));
  const textRadio = radio('fmt', 'text', 'Text in the message', 'No attachment: the words go into the message itself.');
  const note = h('p', { class: 'muted small share-note' });
  const body = h('div', { class: 'share-dialog' },
    fixed ? h('p', { class: 'share-what' }, h('b', {}, whatLabel)) : h('fieldset', { class: 'job-src' }, h('legend', {}, 'What to send'), scopes.map(([v, l, hint]) => radio('what', v, l, hint))),
    h('fieldset', { class: 'job-src' }, h('legend', {}, 'Format'),
      textRadio,
      radio('fmt', 'txt', 'Plain text (.txt)', 'No formatting marks; opens anywhere.'),
      radio('fmt', 'md', 'Markdown (.md)', 'Keeps headings, bold and italic as marks. Saved to the phone (Downloads): the share sheet does not take .md files.'),
      radio('fmt', 'docx', 'Word document (.docx)', 'Formatted Microsoft Word document. Saved directly to Downloads.'),
      radio('fmt', 'odt', 'OpenDocument (.odt)', 'LibreOffice / OpenDocument text file. Saved directly to Downloads.'),
      radio('fmt', 'epub', 'E-book (.epub)', 'EPUB 3 e-book with table of contents. Saved directly to Downloads.')),
    filesBox, note);
  const q = (name, v) => body.querySelector(`input[name="${uid}${name}"][value="${v}"]`);
  const val = (name) => (name === 'what' && fixed ? fixed : body.querySelector(`input[name="${uid}${name}"]:checked`)?.value);
  if (!fixed) q('what', scopes[0][0]).checked = true;
  q('split', 'one').checked = true;
  const several = () => { const w = val('what'); return w === 'all' || (w === 'item' && item?.type === 'folder') || (w === 'on' && onPaths.length > 1); };
  q('fmt', several() ? 'txt' : 'text').checked = true;   // text in the message first, as the desktop chose; not for many documents
  const copyBtn = button('Copy text', () => send('copy'), 'ghost');
  const shareBtn = button('Share…', () => send('go'), 'primary');
  const update = () => {
    const many = several();
    textRadio.hidden = many;   // a folder or project would be too much text for one message (owner, 18 Nov 2026)
    if (many && val('fmt') === 'text') q('fmt', 'txt').checked = true;
    const fmt = val('fmt');
    const directDownload = fmt === 'docx' || fmt === 'odt' || fmt === 'epub';
    filesBox.hidden = fmt === 'text' || directDownload || !many;
    zip.disabled = val('split') !== 'each';
    if (zip.disabled) zip.checked = false;
    const saving = directDownload || (canShare() && !sharable(fmt, zip.checked && !zip.disabled));
    shareBtn.textContent = directDownload ? (canShare() ? 'Save to phone' : 'Download')
      : !canShare() ? 'Copy text' : saving ? 'Save to phone' : 'Share…';
    copyBtn.hidden = !canShare() || many;
    note.textContent = directDownload ? 'The file goes straight to Downloads (works on desktop and mobile).'
      : !canShare() ? "This browser cannot open the phone's share sheet, so the text is copied instead. Choose Word (.docx), OpenDocument (.odt) or E-book (.epub) to download a file."
      : saving ? 'The file goes to Downloads on this phone. Attach it from there (e-mail, WhatsApp, Drive…).'
        : "Share… opens your phone's share sheet (WhatsApp, e-mail, Drive and others).";
  };
  body.addEventListener('change', update);

  const scope = () => {
    const w = val('what');
    if (w === 'sel') return { what: 'sel', text: selection.text, title: `Selection from ${selection.title}` };
    return { what: 'paths', paths: w === 'item' ? [item.path] : w === 'on' ? onPaths : [''] };
  };
  const s = sheet({ title: 'Send to…', cls: 'share-sheet', tall: true, body, actions: [button('Cancel', () => s.close('done'), 'ghost'), copyBtn, shareBtn] });
  update();

  async function send(how) {
    try {
      if (beforeSend) await beforeSend();
      const selectedFmt = val('fmt');
      const directDownload = selectedFmt === 'docx' || selectedFmt === 'odt' || selectedFmt === 'epub';
      const fmt = how === 'copy' ? 'text' : (directDownload ? selectedFmt : (!canShare() ? 'text' : selectedFmt));
      const wantZip = zip.checked && !zip.disabled;
      const r = buildShare(pid, scope(), fmt, val('split') === 'each', wantZip);
      if (how === 'copy' || (!directDownload && !canShare())) {
        if (await copyText(r.text)) {
          s.close('done');
          toast(how === 'copy' ? `Copied "${r.title}" to the clipboard.` : `Sharing is not available here, so "${r.title}" was copied to the clipboard.`);
        } else toast('The text could not be copied.', 'error');
        return;
      }
      if (directDownload || !sharable(fmt, wantZip)) {   // .docx, .odt, .epub, .md or ZIP: saved directly to Downloads
        const files = await zipped(r);
        if (!(await warnFirst(warning(files.map((f) => f.size))))) return;
        saveFiles(files);
        s.close('done');
        toast(`Saved ${files.map((f) => f.name).join(', ')} to Downloads.`);
        return;
      }
      const files = r.files;
      if (files.length && !(await warnFirst(warning(files.map((f) => f.size))))) return;   // Go back: the sheet stays
      await shareNow(r, files);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function shareNow(r, files) {
    const data = files.length ? { title: r.title, text: r.title, files } : { title: r.title, text: r.text };
    try {
      await navigator.share(data);
      s.close('done');
      toast(`Sent "${r.title}" to the share sheet.`);
    } catch (err) {
      if (err.name === 'AbortError') return;   // the share sheet was closed
      toast('The share sheet could not open: ' + err.message + (files.length ? ' Try Text in the message, or Markdown to save the file.' : ''), 'error');
    }
  }
}
