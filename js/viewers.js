// Embedded inline file viewers for PDF (.pdf) and offline HTML (.html, .htm).
// PDF renders onto a HiDPI <canvas> using the bundled vendor/pdfjs/ build (same path as pdfread.js).
// HTML renders inside a strict offline sandboxed <iframe sandbox="" srcdoc="..."> with scripts and
// external network subresources stripped for complete offline safety.
import { h } from './util.js';
import * as fs from './vfs.js';

const PDFJS_BASE = new URL('../vendor/pdfjs/', import.meta.url).href;
const VIEWER_STYLE_ID = 'desk-viewer-styles';
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.25;

let pdfjsLoader = null;

async function loadPdfJs() {
  if (!pdfjsLoader) {
    pdfjsLoader = (async () => {
      let lib;
      try {
        lib = await import(PDFJS_BASE + 'pdf.min.mjs');
        lib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.mjs';
      } catch (_err) {
        lib = await import(PDFJS_BASE + 'pdf.mjs');
        lib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.mjs';
      }
      return lib;
    })();
  }
  return pdfjsLoader;
}

/** True when `rel` is a PDF or HTML file that opens in the inline viewer. */
export function isViewerFile(rel) {
  return typeof rel === 'string' && /\.(pdf|html?)$/i.test(rel.trim());
}

function baseNameOf(rel) {
  const clean = String(rel || '').replace(/\\/g, '/');
  return clean.split('/').pop() || 'file';
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function injectViewerStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById(VIEWER_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = VIEWER_STYLE_ID;
  style.textContent = `
.desk-file-viewer {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 360px;
  background: var(--bg, #f6f0e5);
  color: var(--text, #2c2117);
  font-family: var(--ui, system-ui, -apple-system, sans-serif);
  overflow: hidden;
}
.desk-viewer-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--raised, #fffdf8);
  border-bottom: 1px solid var(--line, #e3d7c4);
  flex: none;
}
.desk-viewer-title {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 180px;
}
.desk-viewer-name {
  font-weight: 600;
  font-size: 0.9375rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.desk-viewer-sub {
  font-size: 0.78rem;
  color: var(--muted, #7a6650);
}
.desk-viewer-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.desk-viewer-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--line-strong, #cdbb9f);
  background: var(--raised, #fffdf8);
  color: var(--text, #2c2117);
  font-size: 0.8125rem;
  font-weight: 500;
  cursor: pointer;
}
.desk-viewer-btn:hover:not(:disabled) {
  background: var(--accent-soft, rgba(138, 90, 43, 0.1));
}
.desk-viewer-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.desk-viewer-btn.primary {
  background: var(--accent, #8a5a2b);
  border-color: var(--accent, #8a5a2b);
  color: var(--accent-ink, #fff8ec);
}
.desk-viewer-page,
.desk-viewer-zoom {
  font-size: 0.8125rem;
  color: var(--muted, #7a6650);
  padding: 0 4px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.desk-viewer-sep {
  width: 1px;
  height: 20px;
  background: var(--line, #e3d7c4);
  margin: 0 2px;
}
.desk-viewer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  padding: 16px;
  background: var(--desk, #d9c8ad);
}
.desk-viewer-body.html-mode {
  padding: 0;
  background: #ffffff;
}
.desk-viewer-canvas-wrap {
  display: flex;
  justify-content: center;
  width: 100%;
}
.desk-viewer-canvas {
  display: block;
  background: #ffffff;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.18);
  max-width: none;
}
.desk-viewer-status {
  margin: 32px auto;
  padding: 12px 18px;
  border-radius: 10px;
  background: var(--raised, #fffdf8);
  color: var(--muted, #7a6650);
  border: 1px solid var(--line, #e3d7c4);
  font-size: 0.9rem;
  max-width: 480px;
  text-align: center;
}
.desk-viewer-status.error {
  color: var(--danger, #a3402a);
}
.desk-viewer-iframe {
  width: 100%;
  height: 100%;
  flex: 1 1 auto;
  border: 0;
  background: #ffffff;
}
`;
  document.head.appendChild(style);
}

/**
 * Strip scripts, active embeds, inline event handlers, and external http(s):// / protocol-relative
 * subresource URLs so the rendered HTML is strictly offline and CSP-safe.
 */
export function sanitizeOfflineHtml(rawHtml) {
  const src = String(rawHtml ?? '');
  const cspMeta = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; media-src data: blob:;">';

  if (typeof DOMParser !== 'function') {
    const stripped = src
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<script\b[^>]*\/?>/gi, '')
      .replace(/<(?:iframe|object|embed|applet|base)\b[^>]*>[\s\S]*?<\/(?:iframe|object|embed|applet|base)>/gi, '')
      .replace(/<(?:iframe|object|embed|applet|base)\b[^>]*\/?>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(href|src|action|poster|data)\s*=\s*(["'])\s*(?:https?:\/\/|\/\/|javascript:|vbscript:)[^"']*\2/gi, '$1=$2#$2');
    return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}</head><body>${stripped}</body></html>`;
  }

  const doc = new DOMParser().parseFromString(src, 'text/html');
  const blockedTags = 'script, iframe, object, embed, applet, base, form[action^="http"], form[action^="//"]';
  doc.querySelectorAll(blockedTags).forEach((el) => el.remove());

  // Remove meta refresh and external <link> resources (stylesheets/icons/preloads)
  doc.querySelectorAll('meta[http-equiv]').forEach((el) => {
    const eq = (el.getAttribute('http-equiv') || '').toLowerCase();
    if (eq === 'refresh' || eq === 'content-security-policy') el.remove();
  });
  doc.querySelectorAll('link[href]').forEach((el) => {
    const href = (el.getAttribute('href') || '').trim();
    if (/^(?:https?:|\/\/|ftp:)/i.test(href)) el.remove();
  });

  // Strip external URLs inside <style> blocks
  doc.querySelectorAll('style').forEach((st) => {
    if (st.textContent) {
      st.textContent = st.textContent
        .replace(/@import\s+(?:url\([^)]*\)|["'][^"']*["'])[^;]*;?/gi, '')
        .replace(/url\(\s*(['"]?)\s*(?:https?:|\/\/)[^)]*\1\s*\)/gi, 'none');
    }
  });

  const isExternal = (v) => /^(?:https?:|\/\/|ftp:)/i.test(v.trim());
  const isScriptUri = (v) => /^(?:javascript|vbscript):/i.test(v.trim());

  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const val = attr.value || '';
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'style' && /url\(\s*['"]?\s*(?:https?:|\/\/)/i.test(val)) {
        el.setAttribute('style', val.replace(/url\(\s*(['"]?)\s*(?:https?:|\/\/)[^)]*\1\s*\)/gi, 'none'));
        continue;
      }
      if (name === 'src' || name === 'poster' || name === 'data' || name === 'background') {
        if (isExternal(val) || isScriptUri(val)) el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'srcset') {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === 'href' || name === 'action' || name === 'xlink:href') {
        if (isScriptUri(val)) el.setAttribute(attr.name, '#');
        else if (name === 'action' && isExternal(val)) el.removeAttribute(attr.name);
      }
    }
  });

  // Ensure head has UTF-8 + strict CSP meta tag first
  const head = doc.head || doc.documentElement.insertBefore(doc.createElement('head'), doc.documentElement.firstChild);
  const metaCsp = doc.createElement('meta');
  metaCsp.setAttribute('http-equiv', 'Content-Security-Policy');
  metaCsp.setAttribute('content', "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:;");
  head.insertBefore(metaCsp, head.firstChild);

  return '<!doctype html>\n' + doc.documentElement.outerHTML;
}

async function resolveBinary({ pid, rel, blob }) {
  if (blob instanceof Uint8Array) return { bytes: blob, blob: new Blob([blob], { type: 'application/pdf' }) };
  if (blob instanceof ArrayBuffer) return { bytes: new Uint8Array(blob), blob: new Blob([blob], { type: 'application/pdf' }) };
  if (blob && typeof blob.arrayBuffer === 'function') {
    const ab = await blob.arrayBuffer();
    return { bytes: new Uint8Array(ab), blob };
  }
  const path = pid && rel ? `${pid}/${rel}` : rel;
  const entry = path ? fs.get(path) : null;
  if (entry?.blob) {
    const ab = await entry.blob.arrayBuffer();
    return { bytes: new Uint8Array(ab), blob: entry.blob };
  }
  return null;
}

async function resolveHtmlText({ pid, rel, blob, text }) {
  if (typeof text === 'string') return text;
  if (blob && typeof blob.text === 'function') return await blob.text();
  if (blob instanceof Uint8Array || blob instanceof ArrayBuffer) {
    return new TextDecoder('utf-8').decode(blob instanceof Uint8Array ? blob : new Uint8Array(blob));
  }
  const path = pid && rel ? `${pid}/${rel}` : rel;
  const entry = path ? fs.get(path) : null;
  if (entry?.text != null) return entry.text;
  if (entry?.blob && typeof entry.blob.text === 'function') return await entry.blob.text();
  return null;
}

/**
 * Render an inline viewer container (`.desk-file-viewer`) for a PDF or HTML file.
 * Cleans up PDF.js tasks/documents automatically when unmounted or when `el.destroy()` is called.
 */
export function renderFileViewer({ pid = '', rel = '', blob = null, text = null, onClose = null } = {}) {
  injectViewerStyles();

  const filename = baseNameOf(rel);
  const isPdf = /\.pdf$/i.test(filename);
  const root = h('div', { class: 'desk-file-viewer', 'data-viewer-kind': isPdf ? 'pdf' : 'html', 'data-rel': rel });

  const cleanups = [];
  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { fn(); } catch (_e) { /* best-effort cleanup */ }
    }
  };
  root.destroy = destroy;

  // Auto-cleanup when detached from DOM after being mounted
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
    let wasConnected = false;
    const obs = new MutationObserver(() => {
      if (root.isConnected) {
        wasConnected = true;
      } else if (wasConnected) {
        obs.disconnect();
        destroy();
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    cleanups.push(() => obs.disconnect());
  }

  const closeBtn = typeof onClose === 'function'
    ? h('button', {
      type: 'button',
      class: 'desk-viewer-btn',
      'aria-label': 'Close viewer',
      onclick: () => { destroy(); onClose(); },
    }, 'Close')
    : null;

  if (isPdf) {
    buildPdfViewer(root, { pid, rel, blob, filename, closeBtn, cleanups, isDestroyed: () => destroyed });
  } else {
    buildHtmlViewer(root, { pid, rel, blob, text, filename, closeBtn, isDestroyed: () => destroyed });
  }

  return root;
}

function buildPdfViewer(root, { pid, rel, blob, filename, closeBtn, cleanups, isDestroyed }) {
  let pdfDoc = null;
  let pageNum = 1;
  let totalPages = 0;
  let zoom = 1.25;
  let activeRender = null;
  let downloadBlob = null;

  const prevBtn = h('button', { type: 'button', class: 'desk-viewer-btn', disabled: true, 'aria-label': 'Previous page' }, 'Prev');
  const pageLabel = h('span', { class: 'desk-viewer-page' }, 'Page 0 of 0');
  const nextBtn = h('button', { type: 'button', class: 'desk-viewer-btn', disabled: true, 'aria-label': 'Next page' }, 'Next');
  const zoomOutBtn = h('button', { type: 'button', class: 'desk-viewer-btn', disabled: true, 'aria-label': 'Zoom out' }, 'Zoom -');
  const zoomLabel = h('span', { class: 'desk-viewer-zoom' }, `${Math.round(zoom * 100)}%`);
  const zoomInBtn = h('button', { type: 'button', class: 'desk-viewer-btn', disabled: true, 'aria-label': 'Zoom in' }, 'Zoom +');
  const dlBtn = h('button', { type: 'button', class: 'desk-viewer-btn primary', disabled: true }, 'Download PDF');

  const bar = h('div', { class: 'desk-viewer-bar' },
    h('div', { class: 'desk-viewer-title' },
      h('span', { class: 'desk-viewer-name', title: filename }, filename),
      h('span', { class: 'desk-viewer-sub' }, 'Inline PDF Viewer')),
    h('div', { class: 'desk-viewer-controls' },
      prevBtn, pageLabel, nextBtn,
      h('span', { class: 'desk-viewer-sep', 'aria-hidden': 'true' }),
      zoomOutBtn, zoomLabel, zoomInBtn,
      h('span', { class: 'desk-viewer-sep', 'aria-hidden': 'true' }),
      dlBtn, closeBtn));

  const status = h('div', { class: 'desk-viewer-status' }, 'Loading PDF…');
  const canvas = h('canvas', { class: 'desk-viewer-canvas hidden', 'aria-label': `PDF page preview of ${filename}` });
  const wrap = h('div', { class: 'desk-viewer-canvas-wrap' }, canvas);
  const body = h('div', { class: 'desk-viewer-body', tabindex: '0' }, status, wrap);

  root.append(bar, body);

  function syncControls() {
    prevBtn.disabled = !pdfDoc || pageNum <= 1;
    nextBtn.disabled = !pdfDoc || pageNum >= totalPages;
    zoomOutBtn.disabled = !pdfDoc || zoom <= MIN_ZOOM + 1e-6;
    zoomInBtn.disabled = !pdfDoc || zoom >= MAX_ZOOM - 1e-6;
    dlBtn.disabled = !downloadBlob;
    pageLabel.textContent = totalPages ? `Page ${pageNum} of ${totalPages}` : 'Page 0 of 0';
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }

  async function renderPage() {
    if (!pdfDoc || isDestroyed()) return;
    if (activeRender) {
      try { activeRender.cancel(); } catch (_e) { /* ignore */ }
      activeRender = null;
    }
    syncControls();
    try {
      const page = await pdfDoc.getPage(pageNum);
      if (isDestroyed()) return;
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      const viewport = page.getViewport({ scale: zoom });
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const task = page.render({ canvasContext: ctx, viewport });
      activeRender = task;
      await task.promise;
      if (activeRender === task) activeRender = null;
      if (!isDestroyed()) {
        status.classList.add('hidden');
        canvas.classList.remove('hidden');
      }
    } catch (err) {
      if (err && (err.name === 'RenderingCancelledException' || /cancel/i.test(String(err.message || '')))) return;
      if (!isDestroyed()) {
        status.textContent = `Could not render page ${pageNum}: ${err?.message || err}`;
        status.className = 'desk-viewer-status error';
        canvas.classList.add('hidden');
      }
    }
  }

  prevBtn.addEventListener('click', () => {
    if (pageNum > 1) { pageNum--; renderPage(); }
  });
  nextBtn.addEventListener('click', () => {
    if (pageNum < totalPages) { pageNum++; renderPage(); }
  });
  zoomOutBtn.addEventListener('click', () => {
    zoom = Math.max(MIN_ZOOM, Math.round((zoom - ZOOM_STEP) * 100) / 100);
    renderPage();
  });
  zoomInBtn.addEventListener('click', () => {
    zoom = Math.min(MAX_ZOOM, Math.round((zoom + ZOOM_STEP) * 100) / 100);
    renderPage();
  });
  dlBtn.addEventListener('click', () => {
    if (downloadBlob) triggerDownload(downloadBlob, filename);
  });

  const onKeyDown = (e) => {
    if (!pdfDoc) return;
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      if (pageNum > 1) { e.preventDefault(); pageNum--; renderPage(); }
    } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      if (pageNum < totalPages) { e.preventDefault(); pageNum++; renderPage(); }
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoom = Math.min(MAX_ZOOM, Math.round((zoom + ZOOM_STEP) * 100) / 100);
      renderPage();
    } else if (e.key === '-') {
      e.preventDefault();
      zoom = Math.max(MIN_ZOOM, Math.round((zoom - ZOOM_STEP) * 100) / 100);
      renderPage();
    }
  };
  root.addEventListener('keydown', onKeyDown);

  cleanups.push(() => {
    root.removeEventListener('keydown', onKeyDown);
    if (activeRender) {
      try { activeRender.cancel(); } catch (_e) { /* ignore */ }
      activeRender = null;
    }
    if (pdfDoc) {
      try { pdfDoc.destroy(); } catch (_e) { /* ignore */ }
      pdfDoc = null;
    }
  });

  (async () => {
    try {
      const resolved = await resolveBinary({ pid, rel, blob });
      if (isDestroyed()) return;
      if (!resolved) {
        status.textContent = `PDF data for "${filename}" could not be found.`;
        status.className = 'desk-viewer-status error';
        return;
      }
      downloadBlob = resolved.blob;
      dlBtn.disabled = false;
      const pdfjs = await loadPdfJs();
      if (isDestroyed()) return;
      const loadingTask = pdfjs.getDocument({ data: resolved.bytes.slice() });
      cleanups.push(() => { try { loadingTask.destroy(); } catch (_e) { /* ignore */ } });
      pdfDoc = await loadingTask.promise;
      if (isDestroyed()) {
        try { pdfDoc.destroy(); } catch (_e) { /* ignore */ }
        pdfDoc = null;
        return;
      }
      totalPages = pdfDoc.numPages || 1;
      pageNum = 1;
      await renderPage();
    } catch (err) {
      if (!isDestroyed()) {
        status.textContent = `Could not open PDF "${filename}": ${err?.message || err}`;
        status.className = 'desk-viewer-status error';
        syncControls();
      }
    }
  })();
}

function buildHtmlViewer(root, { pid, rel, blob, text, filename, closeBtn, isDestroyed }) {
  let rawHtml = null;

  const dlBtn = h('button', { type: 'button', class: 'desk-viewer-btn primary', disabled: true }, 'Download HTML');
  const bar = h('div', { class: 'desk-viewer-bar' },
    h('div', { class: 'desk-viewer-title' },
      h('span', { class: 'desk-viewer-name', title: filename }, filename),
      h('span', { class: 'desk-viewer-sub' }, 'Offline HTML Viewer (scripts disabled for safety)')),
    h('div', { class: 'desk-viewer-controls' }, dlBtn, closeBtn));

  const status = h('div', { class: 'desk-viewer-status' }, 'Loading HTML…');
  const body = h('div', { class: 'desk-viewer-body html-mode' }, status);
  root.append(bar, body);

  dlBtn.addEventListener('click', () => {
    if (rawHtml != null) {
      triggerDownload(new Blob([rawHtml], { type: 'text/html;charset=utf-8' }), filename);
    }
  });

  (async () => {
    try {
      const content = await resolveHtmlText({ pid, rel, blob, text });
      if (isDestroyed()) return;
      if (content == null) {
        status.textContent = `HTML content for "${filename}" could not be found.`;
        status.className = 'desk-viewer-status error';
        return;
      }
      rawHtml = content;
      dlBtn.disabled = false;
      const safeSrcdoc = sanitizeOfflineHtml(content);
      const iframe = h('iframe', {
        class: 'desk-viewer-iframe',
        title: filename,
        sandbox: '',
        referrerpolicy: 'no-referrer',
      });
      iframe.srcdoc = safeSrcdoc;
      body.replaceChildren(iframe);
    } catch (err) {
      if (!isDestroyed()) {
        status.textContent = `Could not open HTML "${filename}": ${err?.message || err}`;
        status.className = 'desk-viewer-status error';
      }
    }
  })();
}
