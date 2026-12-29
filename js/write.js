// The writing screen: a bare page. A small bar appears under selected text (B, I, H, ✦ AI); typing "/" at the start
// of a line opens the list of formatting and prompts; the binder comes in from the left (swipe, ☰, or Back).
// Everything saves by itself to the phone's copy; the sync takes it to Google Drive or OneDrive when there is one.
import { createEditor } from '../vendor/kalamo-editor.js';
import { initPages, pagesSheet } from './pages.js';   // heron-2: page view on the phone
import { h, icon, toast, fmtWords, countWords, docTitle, debounce, actionSheet, sheet, ask, go, closeAllSheets, setScreenBack } from './util.js';
import * as L from './library.js';
import * as fs from './vfs.js';
import * as ai from './ai.js';
import { createBinder } from './binder.js';
import { runPrompt, pickPrompt } from './runner.js';
import { syncChip } from './projects.js';
import { requestSync } from './main.js';
import { setPriority } from './sync.js';
import { provider } from './storage.js';
import { openChat, closeChat, putInDocument, pictureStyleSheet } from './chat.js';
import { openCamera, pickImages } from './camera.js';
import { savePicture, shrinkPhoto, stampStem, linkFrom } from './pictures.js';
import { startImport, onImported, importQuickCameraPhotos } from './imports.js';
import { sortedQuickActions, recordQuickAction, nextNumberedName, extractFirstThreeWords, countPlainTextWords } from './quick_actions.js';
import { openGallery, closeGallery } from './gallery.js';
import { openAiPictureDialog, closeAiPictureDialog } from './aipicture_dlg.js';
import { startJob, JOBS } from './textjobs.js';
import { openShare } from './share.js';
import { spellcheckOn, spellLang, uiMode, toolOn, optionalToolOn } from './settings.js';
import * as INS from './insert.js';
import { openDictation } from './dictate.js';
import { startProseDictation, stopProseDictation, isDictating, insertDictatedIntoEditor } from './dictate_prose.js';
import { readAloud, stopReading, isReading } from './readaloud.js';
import { createFindBar } from './findbar.js';
import { pickFont, applyDocFont } from './fontpick.js';
import { openHistory, saveVersion, AUTO_GAP } from './history.js';
import { printDocument } from './print.js';
import { openDraw, closeDraw } from './draw.js';
import { createLinkBar, editLink } from './links.js';
import { createLockController, setCanUnlock } from './write_lock.js';
import { createWriteBars } from './write_bars.js';
import { mountDesktopShell, isDesktopViewport } from './desktop_shell.js';
import { openPipelineDialog } from './pipeline.js';
import { openSuperSearch } from './supersearch.js';
import { openProjectRestore } from './milestones.js';
import { openShortcutsDialog, matchShortcut } from './shortcuts.js';
import { closeWorkCheck } from './workcheck_ui.js';

export { setCanUnlock };

let current = null;   // the mounted screen (for flush before sync / leaving)
export const flushWrite = () => (current ? current.flush() : Promise.resolve());
export function unmountWrite() { if (current) { current.destroy(); current = null; } }

export function mountWrite(root, pid) {
  if (!fs.isFolder(pid) || !fs.exists(pid)) { toast('That project is not on this phone.', 'error'); go('#/'); return; }
  const lastKey = `last_doc:${pid}`;
  fs.kvSet('last_project', pid);   // Settings → Start with: the project open last time
  let openingDoc = false;
  let lockedState = false;
  let chatBridge = null;
  let chatBridgeClosed = false;
  const S = {
    rel: null, savedText: '', saving: null, typingTimer: null, lockBusy: false, autoName: false, emptyFolder: '',
    get locked() { return lockedState; },
    set locked(v) {
      const next = !!v;
      const changed = next !== lockedState;
      lockedState = next;
      if (changed && !openingDoc) broadcastEditorState();
    },
  };
  function broadcastEditorState() {
    if (!chatBridge || chatBridgeClosed) return;
    try {
      chatBridge.postMessage({
        type: 'pong',
        pid,
        rel: S.rel || '',
        docTitle: S.rel ? docTitle(S.rel.split('/').pop()) : '',
        locked: !!S.locked,
      });
    } catch { /* ignore */ }
  }
  function closeChatBridge() {
    if (!chatBridge || chatBridgeClosed) return;
    chatBridgeClosed = true;
    try { chatBridge.postMessage({ type: 'editor-closed', pid }); } catch { /* ignore */ }
    try { chatBridge.close(); } catch { /* ignore */ }
  }
  const lockedNote = () => toast(L.LOCKED_MESSAGE);
  /** true (and says so) when the open document is locked: nothing may go into it. */
  const blocked = () => { if (!S.locked) return false; lockedNote(); return true; };

  // ---------- layout ----------
  const title = h('h1', {}, '');
  const chip = syncChip();
  const docNameInput = h('input', {
    type: 'text',
    class: 'doc-name-input hidden',
    placeholder: 'Doc name',
    'aria-label': 'Document name',
    maxlength: '80',
  });
  const host = h('div', { class: 'page-host', style: { flex: '1', display: 'flex', flexDirection: 'column', position: 'relative' } });
  const noDocMsg = h('p', { class: 'no-doc-msg' }, 'This project has no documents yet.');
  const noDocBtns = h('div', { class: 'no-doc-actions' });
  const noDoc = h('div', { class: 'no-doc hidden' }, noDocMsg, noDocBtns);
  const words = h('div', { class: 'wordcount', 'aria-live': 'off' });
  const findSlot = h('div', { class: 'find-slot' });
  const headerBar = h('header', { class: 'bar' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Open binder', title: 'Toggle binder (Ctrl+\\)', onclick: () => (deskShell ? deskShell.toggleBinder() : binder.open()) }, icon('menu')),
    title, chip);
  const moreBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'More', onclick: () => more() }, icon('more'));
  const pageEl = h('main', { class: 'page' }, docNameInput, host, noDoc);
  const screen = h('div', { class: 'screen write' },
    headerBar,
    findSlot,
    pageEl,
    words);
  root.replaceChildren(screen);

  // ---------- the editor ----------
  const pictureUrls = new Map();
  let linkbar = null;
  let bars = null;
  let deskShell = null;
  let wsCtrl = null;
  const isViewerFile = (rel) => /\.(pdf|html?)$/i.test(String(rel || ''));
  let activeViewer = null;
  let activeSplitViewerDestroy = null;

  function clearInlineViewer() {
    if (!activeViewer) return;
    const prev = activeViewer;
    activeViewer = null;
    try { prev.destroy?.(); } catch { /* ignore */ }
    prev.el?.remove();
  }
  function clearSplitViewer() {
    if (!activeSplitViewerDestroy) return;
    const fn = activeSplitViewerDestroy;
    activeSplitViewerDestroy = null;
    try { fn(); } catch { /* ignore */ }
  }
  async function buildViewerNode(rel, { onClose } = {}) {
    const filePath = `${pid}/${rel}`;
    const entry = fs.get(filePath);
    try {
      const mod = await import('./viewers.js');
      const isPdf = /\.pdf$/i.test(rel);
      let res = null;
      if (typeof mod.renderFileViewer === 'function') {
        res = await mod.renderFileViewer({ pid, rel, blob: entry?.blob || null, text: entry?.text ?? null, onClose });
      } else if (typeof mod.createFileViewer === 'function') {
        res = await mod.createFileViewer({ pid, rel, entry, onClose });
      } else if (typeof mod.createViewer === 'function') {
        res = await mod.createViewer({ pid, rel, entry, onClose });
      } else if (typeof mod.renderViewer === 'function') {
        res = mod.renderViewer.length >= 2
          ? await mod.renderViewer(pid, rel, { entry, onClose })
          : await mod.renderViewer({ pid, rel, entry, onClose });
      } else if (isPdf && typeof mod.createPdfViewer === 'function') {
        res = await mod.createPdfViewer({ pid, rel, entry, onClose });
      } else if (!isPdf && typeof mod.createHtmlViewer === 'function') {
        res = await mod.createHtmlViewer({ pid, rel, entry, onClose });
      } else if (isPdf && typeof mod.renderPdfViewer === 'function') {
        res = await mod.renderPdfViewer({ pid, rel, entry, onClose });
      } else if (!isPdf && typeof mod.renderHtmlViewer === 'function') {
        res = await mod.renderHtmlViewer({ pid, rel, entry, onClose });
      } else if (typeof mod.default === 'function') {
        res = await mod.default({ pid, rel, entry, onClose });
      }
      if (res instanceof Node) {
        return {
          el: res,
          destroy: () => {
            try { if (typeof res.destroy === 'function') res.destroy(); } catch { /* ignore */ }
            res.remove();
          },
        };
      }
      if (res && res.el instanceof Node) {
        return {
          el: res.el,
          destroy: () => {
            try { res.destroy?.(); } catch { /* ignore */ }
            res.el.remove();
          },
        };
      }
    } catch { /* fallback preview below */ }

    const name = rel.split('/').pop();
    const wrap = h('div', { class: 'desk-inline-viewer', style: { flex: '1', display: 'flex', flexDirection: 'column', minHeight: '0', height: '100%' } });
    let blobUrl = null;
    if (/\.pdf$/i.test(rel)) {
      const blob = entry?.blob instanceof Blob
        ? entry.blob
        : (entry?.text != null ? new Blob([entry.text], { type: 'application/pdf' }) : null);
      if (blob) {
        blobUrl = URL.createObjectURL(blob);
        wrap.append(h('iframe', {
          src: blobUrl,
          title: name,
          style: { flex: '1', width: '100%', minHeight: '480px', border: '0', background: '#fff' },
        }));
      } else {
        wrap.append(h('p', { class: 'muted', style: { padding: '24px' } }, `Could not load ${name}.`));
      }
    } else {
      const htmlText = entry?.text != null ? entry.text : (entry?.blob ? await entry.blob.text() : '');
      wrap.append(h('iframe', {
        sandbox: 'allow-same-origin',
        srcdoc: htmlText,
        title: name,
        style: { flex: '1', width: '100%', minHeight: '480px', border: '0', background: '#fff' },
      }));
    }
    return {
      el: wrap,
      destroy: () => {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        wrap.remove();
      },
    };
  }
  async function openInSplit(rel) {
    if (!deskShell) return;
    clearSplitViewer();
    if (isViewerFile(rel)) {
      const viewer = await buildViewerNode(rel, { onClose: () => deskShell?.closeSplit() });
      activeSplitViewerDestroy = viewer.destroy;
      deskShell.setSplitViewer(viewer.el, rel.split('/').pop());
      return;
    }
    deskShell.openSplit(rel);
  }
  async function openInlineViewer(rel) {
    stopDocDictation();
    if (S.rel) saveSoon.flush();
    if (bars) { bars.hideSelbar(); bars.hidePicbar(); bars.hideSlash(); }
    clearInlineViewer();
    const viewer = await buildViewerNode(rel, {
      onClose: () => {
        clearInlineViewer();
        host.classList.toggle('hidden', !S.rel);
        noDoc.classList.toggle('hidden', !!S.rel || L.docsInOrder(pid).length > 0);
        title.textContent = S.rel ? docTitle(S.rel.split('/').pop()) : L.tree(pid).title;
        if (binder) binder.refresh();
      },
    });
    activeViewer = { rel, ...viewer };
    host.classList.add('hidden');
    noDoc.classList.add('hidden');
    pageEl.append(viewer.el);
    title.textContent = rel.split('/').pop();
    window.scrollTo(0, 0);
  }
  function resolveDocImage(src) {
    const e = S.rel ? L.pictureEntry(pid, S.rel, src) : null;
    if (!e || !e.blob) return '';
    if (!pictureUrls.has(e.path)) pictureUrls.set(e.path, URL.createObjectURL(e.blob));
    return pictureUrls.get(e.path);
  }
  const ed = createEditor(host, {
    label: 'Document text',
    onLinkKey: async () => { if (!S.rel || blocked()) return; if (await editLink(ed)) saveSoon(); if (deskShell) deskShell.syncToolbar(); },
    resolveImage: resolveDocImage,
    onChange: () => { scheduleSave(); typing(); updateWords(); if (bars) bars.checkSlash(); if (deskShell) { deskShell.syncToolbar(); deskShell.syncPalette?.(); } },
    onSelection: () => { if (bars) { bars.updateSelbar(); bars.updatePicbar(); bars.checkSlash(); } if (linkbar) linkbar.update(); if (deskShell) { deskShell.syncToolbar(); deskShell.syncPalette?.(); } },
    onKeydown: (e) => (bars ? bars.slashKeys(e) : false),
  });
  const pm = host.querySelector('.pm-surface');
  const onInlineMathDesk = () => { if (deskShell) deskShell.syncPalette?.(); };
  ed.view.dom.addEventListener('kalamo-math-inline-change', onInlineMathDesk);
  const findbar = createFindBar({ ed, host: findSlot, locked: () => S.locked, changed: () => saveSoon() });
  pm.setAttribute('autocapitalize', 'sentences');
  pm.setAttribute('autocorrect', 'on');
  function syncSpellcheck() {
    const on = spellcheckOn();
    pm.spellcheck = on;
    pm.setAttribute('spellcheck', on ? 'true' : 'false');
    const lang = spellLang();
    if (lang) pm.setAttribute('lang', lang); else pm.removeAttribute('lang');
  }
  syncSpellcheck();
  window.addEventListener('kalamo:spell-changed', syncSpellcheck);
  let lockToastAt = 0;
  pm.addEventListener('click', () => { if (S.locked && Date.now() - lockToastAt > 4000) { lockToastAt = Date.now(); lockedNote(); } });

  function updateWords() { words.textContent = S.rel ? fmtWords(countWords(ed.getMarkdown())) : ''; }
  function typing() {
    document.body.classList.add('typing');
    clearTimeout(S.typingTimer);
    S.typingTimer = setTimeout(() => document.body.classList.remove('typing'), 2500);
  }
  const onBodyScroll = () => document.body.classList.remove('typing');
  addEventListener('scroll', onBodyScroll, { passive: true });

  // ---------- saving & inline Doc name ----------
  let renamingDoc = false;
  async function renameCurrentDoc(rawName, { keepAuto = false } = {}) {
    if (!S.rel || S.locked || renamingDoc) return;
    const clean = String(rawName || '').trim();
    if (!clean) return;
    const curStem = docTitle(S.rel.split('/').pop());
    if (clean === curStem) { if (!keepAuto) S.autoName = false; return; }
    renamingDoc = true;
    try {
      const parent = fs.parent(S.rel);
      const dir = parent ? `${pid}/${parent}/` : `${pid}/`;
      let target = clean;
      for (let n = 2; fs.exists(`${dir}${target}.md`) && `${parent ? parent + '/' : ''}${target}.md` !== S.rel; n++) {
        target = `${clean} (${n})`;
      }
      const nr = await L.renameNode(pid, S.rel, target);
      S.rel = nr;
      S.autoName = !!keepAuto;
      const shown = docTitle(nr.split('/').pop());
      title.textContent = shown;
      if (!keepAuto) docNameInput.value = shown;
      fs.kvSet(lastKey, nr);
      lock.refreshLock(false);
      if (binder.isOpen() || isDesktopViewport()) binder.refresh();
      if (deskShell) deskShell.onDocChanged();
      broadcastEditorState();
    } catch (e) { toast(e.message, 'error'); } finally { renamingDoc = false; }
  }

  async function maybeAutoName(md, force = false) {
    if (!S.autoName || !S.rel || S.locked || renamingDoc || docNameInput.value.trim()) return;
    const wc = countPlainTextWords(md);
    if (wc === 0) return; // keep 0001, 0002... when there is no text (e.g. images only)
    const candidate = extractFirstThreeWords(md);
    if (candidate) await renameCurrentDoc(candidate, { keepAuto: wc < 3 && !force });
  }

  docNameInput.addEventListener('blur', () => {
    const v = docNameInput.value.trim();
    if (v) renameCurrentDoc(v);
  });
  docNameInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = docNameInput.value.trim();
      if (v) await renameCurrentDoc(v);
      ed.focus();
    }
  });

  const save = async (forceAutoName = false) => {
    if (!S.rel || S.locked) return;
    const relAtStart = S.rel;
    const md = ed.getMarkdown();
    if (md !== S.savedText) {
      try {
        await L.saveDoc(pid, relAtStart, md);
        if (S.rel !== relAtStart) return;
        S.savedText = md;
        if (deskShell) deskShell.onSaved();
        setPriority(pid, relAtStart);
        requestSync();
        saveVersion(pid, relAtStart, 'auto', '', { minGap: AUTO_GAP }).catch(() => {});
      } catch (e) { toast(`Not saved: ${e.message}`, 'error'); return; }
    }
    if (S.rel !== relAtStart) return;
    await maybeAutoName(md, forceAutoName);
  };
  const saveSoon = debounce(() => { S.saving = save(false); }, 700);
  function scheduleSave() { saveSoon(); }
  async function flush() { saveSoon.flush(); if (S.saving) await S.saving; await save(true); }

  // ---------- Cross-tab AI Chat bridge (BroadcastChannel) ----------
  chatBridge = typeof BroadcastChannel === 'function' ? new BroadcastChannel('kalamo-chat-bridge') : null;
  if (chatBridge) {
    chatBridge.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || msg.pid !== pid || chatBridgeClosed) return;
      if (msg.type === 'ping') {
        broadcastEditorState();
        return;
      }
      if (msg.type === 'insert') {
        const reply = (payload) => {
          if (!chatBridge || chatBridgeClosed) return;
          try { chatBridge.postMessage({ type: 'insert-result', pid, reqId: msg.reqId, ...payload }); } catch { /* ignore */ }
        };
        if (!S.rel) {
          reply({ ok: false, docTitle: '', reason: 'No document is open in the editor tab.' });
          return;
        }
        const titleStr = docTitle(S.rel.split('/').pop());
        if (S.locked) {
          reply({ ok: false, docTitle: titleStr, reason: 'The open document is locked.' });
          return;
        }
        try {
          const inserted = putInDocument(ed, msg.text, !!msg.atEnd);
          if (!inserted) {
            reply({ ok: false, docTitle: titleStr, reason: !ed.view.editable ? 'The open document is locked.' : 'Nothing to insert.' });
            return;
          }
          saveSoon();
          toast('Inserted from AI Chat tab.');
          reply({ ok: true, docTitle: titleStr, reason: '' });
        } catch (err) {
          reply({ ok: false, docTitle: titleStr, reason: err?.message || 'Could not insert into the document.' });
        }
      }
    };
  }
  window.addEventListener('pagehide', closeChatBridge);
  window.addEventListener('beforeunload', closeChatBridge);

  // ---------- Unified Prose Dictation (Phone header 🎙 + ⋮ menu + Desktop ribbon 🎙, with spoken punctuation) ----------
  let dictSession = null;
  let dictState = 'idle';
  const micBtn = h('button', {
    type: 'button',
    class: 'icon-btn write-mic-btn',
    'aria-label': 'Dictate into document',
    'aria-pressed': 'false',
    title: 'Dictate into document (with spoken punctuation)',
    onclick: () => toggleDictation(),
  }, icon('mic'));
  function stopDocDictation() {
    if (isDictating()) stopProseDictation();
    dictSession = null;
  }
  async function toggleDictation() {
    if (!S.rel) return;
    if (S.locked) { blocked(); return; }
    if (dictSession) { dictSession.send(); return; }
    dictSession = await startProseDictation({
      onFinal: (t) => {
        if (!S.rel || S.locked) { stopDocDictation(); return; }
        insertDictatedIntoEditor(ed, t);
        saveSoon();
      },
      onState: (st) => {
        dictState = st === 'listening' ? 'recording' : (st === 'writing' ? 'transcribing' : st);
        const on = st !== 'idle';
        micBtn.classList.toggle('on', on);
        micBtn.setAttribute('aria-pressed', String(on));
        const deskBtn = screen.querySelector('.desk-tb-btn[data-cmd="dictate"]');
        if (deskBtn) {
          deskBtn.classList.toggle('is-transcribing', dictState === 'transcribing');
          deskBtn.dataset.dictState = dictState;
          deskBtn.title = dictState === 'recording'
            ? 'Listening / Recording… click to finish dictation'
            : (dictState === 'transcribing' ? 'Transcribing recording… click to cancel' : 'Dictate into document (with spoken punctuation)');
        }
        if (!on) dictSession = null;
        if (deskShell) deskShell.syncToolbar();
      },
    });
  }
  const syncMicBtn = () => micBtn.classList.toggle('hidden', !S.rel || S.locked);

  // ---------- Document Lock ----------
  const lock = createLockController({
    pid, S, ed, pm, screen, flush,
    onLock: () => { docNameInput.readOnly = !!S.locked; if (bars) { bars.hideSelbar(); bars.hideSlash(); } stopDocDictation(); syncMicBtn(); if (deskShell) deskShell.syncToolbar(); },
  });
  headerBar.append(micBtn, lock.lockBtn, moreBtn);

  function syncWorksheetBtn() {
    const btn = screen.querySelector('.desk-worksheet-btn');
    if (btn && wsCtrl && typeof wsCtrl.isActive === 'function') {
      const active = !!wsCtrl.isActive();
      btn.classList.toggle('on', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function paintNoDoc() {
    const folder = S.emptyFolder && fs.isFolder(`${pid}/${S.emptyFolder}`) ? S.emptyFolder : '';
    noDocMsg.textContent = folder ? `"${folder.split('/').pop()}" is empty.` : 'This project has no documents yet.';
    noDocBtns.replaceChildren(...sortedQuickActions().map((act) => h('button', {
      type: 'button',
      class: 'btn no-doc-btn',
      onclick: () => {
        recordQuickAction(act.id);
        runQuickAction(act.id, folder);
      },
    }, icon(act.icon), h('span', {}, act.label))));
  }

  function openDoc(rel, { isNew = false, emptyFolder = '' } = {}) {
    openingDoc = true;
    try {
      stopDocDictation();
      clearInlineViewer();
      if (wsCtrl && wsCtrl.isActive()) {
        wsCtrl.exit({ save: true });
        syncWorksheetBtn();
      }
      if (S.rel) {
        saveSoon.flush();
        const was = S.rel;
        Promise.resolve(S.saving)
          .then(() => (rel !== was ? saveVersion(pid, was, 'switch') : null))
          .catch(() => {});
      }
      if (bars) { bars.hideSelbar(); bars.hidePicbar(); bars.hideSlash(); }
      const text = rel ? L.readDoc(pid, rel) : null;
      if (rel && text == null) { rel = null; }
      S.rel = rel;
      S.savedText = text || '';
      S.autoName = !!(rel && isNew);
      S.emptyFolder = rel ? '' : (emptyFolder || '');
      for (const u of pictureUrls.values()) URL.revokeObjectURL(u);
      pictureUrls.clear();
      ed.setMarkdown(text || '');
      applyDocFont(ed, pid, rel);
      findbar.refresh();
      lock.applyLock(!!rel && L.isLocked(pid, rel));
      lock.lockBtn.classList.toggle('hidden', !rel);
      syncMicBtn();
      const shownTitle = rel ? (isNew ? 'Doc name' : docTitle(rel.split('/').pop())) : (S.emptyFolder ? S.emptyFolder.split('/').pop() : L.tree(pid).title);
      title.textContent = shownTitle;
      docNameInput.classList.toggle('hidden', !rel);
      docNameInput.value = rel ? (isNew ? '' : docTitle(rel.split('/').pop())) : '';
      docNameInput.readOnly = !!S.locked;
      host.classList.toggle('hidden', !rel);
      const showEmpty = !rel && (!!S.emptyFolder || L.docsInOrder(pid).length === 0);
      noDoc.classList.toggle('hidden', !showEmpty);
      if (showEmpty) paintNoDoc();
      if (rel) fs.kvSet(lastKey, rel);
      updateWords();
      if (wsCtrl) {
        if (typeof wsCtrl.onDocChanged === 'function') wsCtrl.onDocChanged();
        else if (typeof wsCtrl.refresh === 'function') wsCtrl.refresh();
      }
      if (deskShell) deskShell.onDocChanged();
      window.scrollTo(0, 0);
    } finally {
      openingDoc = false;
    }
    broadcastEditorState();
  }

  async function createQuickDoc(parent = '', { dictate = false } = {}) {
    const dir = parent && fs.isFolder(`${pid}/${parent}`) ? parent : '';
    const numStem = nextNumberedName(pid, dir);
    try {
      const rel = await L.createNode(pid, dir, 'file', numStem, '');
      binder.selectFolder(dir);
      binder.close();
      openDoc(rel, { isNew: true });
      setTimeout(() => {
        ed.focus();
        if (dictate) toggleDictation();
      }, 60);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function runQuickAction(actionId, targetFolder = '') {
    const dir = targetFolder && fs.isFolder(`${pid}/${targetFolder}`) ? targetFolder : '';
    if (actionId === 'document') {
      await createQuickDoc(dir, { dictate: false });
    } else if (actionId === 'dictate') {
      await createQuickDoc(dir, { dictate: true });
    } else if (actionId === 'camera') {
      binder.close();
      await importQuickCameraPhotos(pid, dir, {
        onCreated: (rel) => {
          binder.selectFolder(dir);
          openDoc(rel, { isNew: false });
          if (binder.isOpen() || isDesktopViewport()) binder.refresh();
        },
        onUpdated: (oldRel, newRel, md) => {
          if (S.rel === oldRel || S.rel === newRel) {
            S.rel = newRel;
            S.savedText = md;
            ed.setMarkdown(md);
            const shown = docTitle(newRel.split('/').pop());
            title.textContent = shown;
            docNameInput.value = shown;
            fs.kvSet(lastKey, newRel);
            updateWords();
            if (deskShell) deskShell.onDocChanged();
            broadcastEditorState();
          }
          if (binder.isOpen() || isDesktopViewport()) binder.refresh();
        },
      });
    } else if (actionId === 'folder') {
      const created = await binder.newFolder(dir);
      if (created) {
        binder.close();
        openDoc(null, { emptyFolder: created });
      }
    } else if (actionId === 'import') {
      binder.close();
      startImport(pid, dir);
    }
  }

  async function newDoc() {
    await createQuickDoc(binder.selectedFolder(), { dictate: false });
  }

  // a document changed on Drive while open: show Drive's version when nothing here is waiting to be saved
  const offChange = fs.onChange((path, why) => {
    if (path === `${pid}/.kalamo/locks.json`) { lock.refreshLock(why === 'pull').then(() => { if (deskShell) deskShell.syncToolbar(); }); if (binder.isOpen()) binder.refresh(); return; }
    if (why !== 'pull') { if (why === 'remove' && S.rel && (path === `${pid}/${S.rel}` || `${pid}/${S.rel}`.startsWith(path + '/'))) openDoc(null); return; }
    if (!S.rel || path !== `${pid}/${S.rel}`) { if (binder.isOpen()) binder.refresh(); return; }
    if (saveSoon.pending() || ed.getMarkdown() !== S.savedText) return;
    const text = L.readDoc(pid, S.rel);
    if (text != null && text !== S.savedText) { S.savedText = text; ed.setMarkdown(text); updateWords(); toast(`Updated from ${provider()?.label || 'the cloud'}.`); }
  });

  const openPipelineAction = () => openPipelineDialog({
    pid,
    currentRel: S.rel,
    onUpdated: (rel, txt) => {
      if (rel === S.rel) {
        S.savedText = txt;
        ed.setMarkdown(txt);
        applyDocFont(ed, pid, rel);
        updateWords();
      }
      binder.refresh();
      requestSync();
    },
  });
  const openSuperSearchAction = () => {
    if (document.querySelector('.desk-ss-backdrop')) return;
    openSuperSearch({
      pid,
      onOpenDoc: async (rel, q) => {
        await openDoc(rel);
        if (q) {
          findbar.open(q);
          const inp = findbar.el.querySelector('.find-q');
          if (inp && inp.value !== q) {
            inp.value = q;
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      },
    });
  };
  const openShortcutsAction = () => {
    openShortcutsDialog();
  };
  const openRestoreAction = async () => {
    if (document.querySelector('.desk-ms-backdrop')) return;
    await flush();
    openProjectRestore({
      pid,
      currentRel: S.rel,
      onRestored: async () => {
        binder.refresh();
        if (S.rel) {
          const fresh = L.readDoc(pid, S.rel);
          if (fresh != null) {
            S.savedText = fresh;
            ed.setMarkdown(fresh);
          }
          await openDoc(S.rel);
        } else {
          await openDoc(L.docsInOrder(pid)[0] || null);
        }
        requestSync();
      },
      onOpenDocHistory: () => showHistory(),
    });
  };

  async function printDoc(item = null) {
    const rel = typeof item === 'string' ? item : (item && typeof item.path === 'string' ? item.path : null);
    const isFolderOrProject = !!(item && (item.type === 'folder' || item.type === 'project' || (rel === '' && item.type !== 'file')));
    if (!isFolderOrProject && (!rel || rel === S.rel)) {
      if (!S.rel) return;
      await flush();
      printDocument(ed, docTitle(S.rel.split('/').pop()));
      return;
    }
    await flush();
    const allDocs = L.docsInOrder(pid);
    const targets = isFolderOrProject
      ? (rel ? allDocs.filter((p) => p.startsWith(rel + '/')) : allDocs)
      : (L.readDoc(pid, rel) != null ? [rel] : []);
    if (!targets.length) { toast('There are no documents to print here.'); return; }
    const merged = targets.map((p) => {
      const body = (L.readDoc(pid, p) || '').trim();
      return targets.length > 1 ? `## ${docTitle(p.split('/').pop())}\n\n${body}` : body;
    }).join('\n\n* * *\n\n');
    const printTitle = !isFolderOrProject
      ? docTitle(rel.split('/').pop())
      : (rel ? docTitle(rel.split('/').pop()) : L.tree(pid).title);
    const baseRel = targets[0];
    const tmpHost = h('div', { style: { position: 'fixed', left: '-99999px', top: '0', width: '760px', visibility: 'hidden' } });
    document.body.append(tmpHost);
    const tmpEd = createEditor(tmpHost, {
      label: 'Print preview',
      resolveImage: (src) => {
        const e = L.pictureEntry(pid, baseRel, src);
        if (!e || !e.blob) return '';
        if (!pictureUrls.has(e.path)) pictureUrls.set(e.path, URL.createObjectURL(e.blob));
        return pictureUrls.get(e.path);
      },
    });
    try {
      tmpEd.setMarkdown(merged);
      applyDocFont(tmpEd, pid, baseRel);
      printDocument(tmpEd, printTitle);
    } finally {
      tmpEd.destroy();
      tmpHost.remove();
    }
  }

  async function openExport(item) {
    const mod = await import('./share.js');
    const fn = mod.openExportDialog || mod.openShare;
    fn({ pid, item, beforeSend: flush, onPrint: () => printDoc(item) });
  }

  // ---------- binder ----------
  const binder = createBinder({
    pid,
    current: () => activeViewer?.rel || S.rel,
    open: (rel) => {
      if (isDesktopViewport() && deskShell?.isSplitOpen?.() && S.rel && rel !== S.rel) {
        openInSplit(rel);
        return;
      }
      if (isViewerFile(rel)) {
        openInlineViewer(rel);
        return;
      }
      openDoc(rel);
    },
    renamed: (o, n) => {
      if (S.rel === o) { S.rel = n; const shown = docTitle(n.split('/').pop()); title.textContent = shown; docNameInput.value = shown; S.autoName = false; fs.kvSet(lastKey, n); }
      else if (S.rel && S.rel.startsWith(o + '/')) { S.rel = n + S.rel.slice(o.length); fs.kvSet(lastKey, S.rel); }
      lock.refreshLock(false);
      if (deskShell) deskShell.onDocChanged();
      broadcastEditorState();
    },
    deleted: (rel) => { if (S.rel && (S.rel === rel || S.rel.startsWith(rel + '/'))) { S.rel = null; openDoc(L.docsInOrder(pid)[0] || null); } },
    onOpen: () => { if (bars) { bars.hideSelbar(); bars.hidePicbar(); bars.hideSlash(); } flush(); },
    onFolderSelect: (folderPath, isEmpty) => {
      if (isEmpty) {
        openDoc(null, { emptyFolder: folderPath });
      } else if (!S.rel) {
        S.emptyFolder = '';
        paintNoDoc();
      }
    },
    onQuickAction: (actionId, targetFolder) => runQuickAction(actionId, targetFolder),
    pictures: () => showPictures(),
    onHistory: () => openRestoreAction(),
    onDocHistory: (rel) => showHistory(rel),
    onPrint: (item) => printDoc(item),
    onExport: (item) => openExport(item),
    openSplit: (rel) => openInSplit(rel),
    job: (cmd, preset) => startJob(cmd, ctx(), { preset }),
    share: (item) => openShare({ pid, item, beforeSend: flush }),
  });
  document.body.append(binder.shade, binder.el);

  const onBack = () => {
    if (binder.isOpen()) { binder.close(); flush(); return false; }
    binder.open();
    return true;
  };
  setScreenBack(onBack, () => (binder.isOpen() ? 0 : 1));

  // a swipe that starts near the left edge drags the binder in
  let edge = null;
  const tStart = (e) => {
    const t = e.touches[0];
    if (binder.isOpen() || t.clientX > 44 || document.querySelector('.sheet, .chat-screen, .camera, .gal-screen, .mask-screen, .draw-screen')) return;
    edge = { x: t.clientX, y: t.clientY, on: false };
  };
  const tMove = (e) => {
    if (!edge) return;
    const t = e.touches[0];
    if (!edge.on) {
      if (Math.abs(t.clientY - edge.y) > 24) { edge = null; return; }
      if (t.clientX - edge.x > 14) { edge.on = true; binder.dragStart(edge.x); }
    }
    if (edge && edge.on) binder.dragMove(t.clientX);
  };
  const tEnd = (e) => { if (edge && edge.on) binder.dragEnd(e.changedTouches[0].clientX); edge = null; };
  addEventListener('touchstart', tStart, { passive: true });
  addEventListener('touchmove', tMove, { passive: true });
  addEventListener('touchend', tEnd);

  const ctx = () => ({ pid, rel: S.rel, editor: ed, currentText: () => ed.getMarkdown(), changed: () => saveSoon(), locked: () => S.locked,
    refresh: () => { if (binder.isOpen() || isDesktopViewport()) binder.refresh(); } });

  // ---------- chat, pictures, alignment & inserts ----------
  function textForReadAloud() {
    const sel = ed.getSelectedMarkdown?.() || '';
    if (sel) return { text: sel, title: 'Selected text' };
    const ba = ed.getBeforeAfter?.();
    const title = docTitle(S.rel.split('/').pop());
    if (ba && ba.before.trim() && ba.after.trim()) return { text: ba.after, title: `${title} (from cursor)` };
    return { text: ed.getMarkdown(), title };
  }

  function runAction(key) {
    if (key === 'chat') return openChat(ctx());
    if (key === 'find') return findbar.open();
    if (key === 'read') { const r = textForReadAloud(); return readAloud(r.text, { title: r.title }); }
    if (key === 'font') { if (!blocked()) pickFont(ed, { hasSelection: false, onDone: () => saveSoon() }); return; }
    if (key === 'align') { if (!blocked()) alignSheet(); return; }
    if (key === 'chapter') return openPipelineAction();
    if (key === 'worksheet') return toggleWorksheetAction();
    if (key === 'milestones') return openRestoreAction();
    if (JOBS[key]) return startJob(key, ctx());
    if (blocked()) return;
    if (key === 'image') {
      if (isDesktopViewport()) return openAiPictureHere();
      return openChat(ctx(), { picture: true });
    }
    if (key === 'camera') return cameraPhotos();
    if (key === 'photo') return galleryPhotos();
    if (key === 'pictures') return showPictures();
  }
  function openAiPictureHere(extra = {}) {
    openAiPictureDialog({
      pid,
      docRel: () => S.rel || '',
      canInsert: () => !!S.rel && !S.locked,
      onInsert: (src, alt) => {
        if (!S.rel || blocked()) return;
        putInDocument(ed, `![${alt}](${src})`, false);
        saveSoon();
      },
      onChangePart: (path) => openChat(ctx(), { picture: true, edit: path }),
      onGallery: () => showPictures(),
      ...extra,
    });
  }
  function showPictures() {
    if (bars) { bars.hideSelbar(); bars.hidePicbar(); }
    flush();
    openGallery({ pid,
      canInsert: () => !!S.rel && !S.locked,
      onChanged: () => {
        const t = S.rel ? L.readDoc(pid, S.rel) : null;
        if (t != null && t !== S.savedText) { S.savedText = t; ed.setMarkdown(t); applyDocFont(ed, pid, S.rel); updateWords(); }
        if (binder.isOpen()) binder.refresh();
      },
      onInsert: (path, alt) => {
        if (!S.rel) return;
        putInDocument(ed, `![${alt}](${linkFrom(S.rel, path)})`, false);
        saveSoon();
        toast('Picture inserted.');
      },
      onChangePart: (path) => openChat(ctx(), { picture: true, edit: path }),
      onStartFrom: (path) => (isDesktopViewport() ? openAiPictureHere({ startFrom: [path] }) : openChat(ctx(), { picture: true, startFrom: [path] })) });
  }
  async function insertPictures(blobs, stem) {
    if (!S.rel || !blobs.length || blocked()) return;
    const links = [];
    for (const b of blobs) {
      try { links.push(`![](${(await savePicture(pid, S.rel, b, stem)).src})`); } catch (e) { toast(`A picture could not be saved: ${e.message}`, 'error'); }
    }
    if (!links.length) return;
    putInDocument(ed, links.join('\n\n'), false);
    saveSoon();
    toast(links.length === 1 ? 'Photo inserted.' : `${links.length} photos inserted.`);
  }
  async function cameraPhotos() {
    if (blocked()) return;
    const shots = await openCamera({ title: 'Insert photos' });
    if (shots) await insertPictures(shots.map((x) => x.blob), stampStem('photo'));
  }
  async function galleryPhotos() {
    if (blocked()) return;
    const files = await pickImages();
    if (!files.length) return;
    const blobs = [];
    for (const f of files) {
      try { blobs.push(await shrinkPhoto(f)); } catch (e) { toast(`${f.name}: this picture could not be opened.`, 'error'); }
    }
    await insertPictures(blobs, files.length === 1 ? files[0].name : stampStem('photo'));
  }
  function chatOnSelection() {
    const selection = ed.getSelectedMarkdown();
    bars.hideSelbar();
    openChat(ctx(), { selection });
  }
  async function aiOnSelection() {
    if (blocked()) { bars.hideSelbar(); return; }
    try { await ai.loadLibrary(); } catch (e) { toast(e.message, 'error'); return; }
    const selection = ed.getSelectedMarkdown();
    const hasSel = !!selection.trim();
    const sel = hasSel ? ai.lib.prompts.filter((p) => ai.usesVar(p, 'selected_text')) : ai.lib.prompts;
    bars.hideSelbar();
    const jobs = ['summarise', 'past', 'present', 'future'].map((k) => ({
      label: JOBS[k].name,
      hint: hasSel
        ? (k === 'summarise' ? 'a summary of the selection' : `rewrite the selection in the ${JOBS[k].tense} tense`)
        : (k === 'summarise' ? 'a summary of this document' : `rewrite this document in the ${JOBS[k].tense} tense`),
      run: () => startJob(k, ctx(), hasSel ? { selection } : {}),
    }));
    pickPrompt(hasSel ? 'Prompts for the selection' : 'Run an AI prompt', sel.length ? sel : ai.lib.prompts, (p) => runPrompt(ctx(), p).then(() => saveSoon()), jobs);
  }

  // ---------- Live prose dictation & read aloud helpers (Desktop formatting ribbon) ----------
  function toggleDocDictation() {
    if (dictState === 'transcribing') { stopDocDictation(); toast('AI dictation cancelled.'); return; }
    toggleDictation();
  }
  function readAloudSelectionOrDoc() {
    if (isReading()) { stopReading(); return; }
    if (!S.rel) return;
    const r = textForReadAloud();
    readAloud(r.text, { title: r.title });
  }
  function alignSheet({ picture = false } = {}) {
    if (!S.rel || blocked()) return;
    bars.hideSelbar(); bars.hidePicbar();
    const a = ed.active();
    const cur = a.align || 'left';
    const isPic = picture || !!bars.pictureAt();
    const opts = [
      ['left', 'Left', 'align-left', 'alignLeft'],
      ['center', 'Centre', 'align-center', 'alignCenter'],
      ['right', 'Right', 'align-right', 'alignRight'],
      ...(a.inTable || isPic ? [] : [['justify', 'Justify', 'align-justify', 'alignJustify']]),
    ];
    let s;
    const body = h('div', {},
      a.inTable ? h('p', { class: 'align-sec', style: { marginTop: '0' } }, 'Column text') : null,
      h('div', { class: 'align-grid' }, opts.map(([k, label, ic, cmd]) => h('button', {
        type: 'button', class: `align-opt${cur === k ? ' on' : ''}`, 'aria-pressed': String(cur === k),
        onclick: () => { ed.exec(cmd); saveSoon(); s.close('done'); },
      }, icon(ic), h('span', {}, label)))),
      ...(a.inTable ? [
        h('p', { class: 'align-sec' }, 'Whole table'),
        h('div', { class: 'align-grid' }, [['left', 'Left', 'align-left'], ['center', 'Centre', 'align-center'], ['right', 'Right', 'align-right']].map(([k, label, ic]) => h('button', {
          type: 'button', class: `align-opt${(a.tableAlign || 'left') === k ? ' on' : ''}`, 'aria-pressed': String((a.tableAlign || 'left') === k),
          onclick: () => { ed.setTableAlign(k); saveSoon(); s.close('done'); },
        }, icon(ic), h('span', {}, label)))),
      ] : []));
    s = sheet({ title: isPic ? 'Align picture' : 'Alignment', body });
  }
  function moreOnSelection() {
    const text = ed.getSelectedMarkdown();
    bars.hideSelbar();
    if (!text.trim()) return;
    actionSheet('Selected text', [
      { label: 'Font and size…', icon: 'edit', run: () => { if (!blocked()) pickFont(ed, { hasSelection: true, onDone: () => saveSoon() }); } },
      { label: 'Alignment…', icon: 'align-left', run: () => alignSheet() },
      { label: 'Read aloud', icon: 'chat', run: () => readAloud(text, { title: 'Selected text' }) },
      { label: 'Send to…', icon: 'send', run: () => openShare({ pid, selection: { text, title: docTitle(S.rel.split('/').pop()) } }) },
      { label: 'Copy', icon: 'doc', run: async () => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch (e) { toast('Could not copy.', 'error'); } } },
      ...(S.locked ? [] : [{ label: ed.active().link ? 'Edit link…' : 'Add a link…', icon: 'send', run: async () => { if (await editLink(ed)) saveSoon(); } }]),
    ]);
  }

  const mathTools = () => ({
    dictate: () => dictateHere('maths'), graph: () => INS.pickGraph(ed), science: () => INS.pickScience(ed, sciOpts('chemistry')),
    geometry: () => insertMd(INS.GEOMETRY_TABLE), tariff: () => insertMd(INS.TARIFF_TABLE), guide: () => INS.openGuide('math'),
  });
  const sciOpts = (tab) => ({ tab, dictate: () => dictateHere(tab === 'physics' ? 'physics' : 'chemistry'), guide: () => INS.openGuide('sci') });
  function insertMd(md) { ed.insertMarkdown(md); saveSoon(); }
  function drawHere(picture) {
    if (!S.rel || blocked()) return;
    bars.hidePicbar(); bars.hideSelbar();
    openDraw({ pid, rel: S.rel, picture, onSaved: ({ src, path, alt, replaced }) => {
      if (replaced) {
        const full = `${pid}/${path}`;
        const old = pictureUrls.get(full);
        pictureUrls.delete(full);
        const e = L.pictureEntry(pid, S.rel, src);
        const now = e && e.blob ? URL.createObjectURL(e.blob) : '';
        if (now) pictureUrls.set(e.path, now);
        let n = 0;
        if (old && now) for (const img of pm.querySelectorAll('img')) if (img.getAttribute('src') === old) { img.src = now; n++; }
        if (!n) { ed.setMarkdown(ed.getMarkdown()); applyDocFont(ed, pid, S.rel); }
        if (old) URL.revokeObjectURL(old);
      } else { ed.insertImage(src, alt); saveSoon(); }
      requestSync();
    } });
  }
  function dictateHere(subject) {
    INS.keyboardDown();
    openDictation((latex, block) => { if (block) ed.insertMath(latex); else ed.insertMathInline(latex); saveSoon(); }, { subject });
  }
  function runInsert(key, typed = '') {
    if (blocked()) return;
    switch (key) {
      case 'table': INS.insertTable(ed); break;
      case 'math': INS.pickMath(ed, mathTools()); break;
      case 'drawgraph': INS.pickGraph(ed); break;
      case 'geometry': insertMd(INS.GEOMETRY_TABLE); break;
      case 'tariff': insertMd(INS.TARIFF_TABLE); break;
      case 'dictatemath': dictateHere('maths'); break;
      case 'mathguide': INS.openGuide('math'); break;
      case 'science': INS.pickScience(ed, sciOpts(/^ph/.test(typed) ? 'physics' : 'chemistry')); break;
      case 'periodic': INS.pickScience(ed, sciOpts('table')); break;
      case 'molecule': INS.pickMolecule(ed); break;
      case 'circuit': INS.pickCircuit(ed); break;
      case 'forces': INS.pickForces(ed); break;
      case 'motiongraph': INS.pickMotion(ed); break;
      case 'dictatescience': dictateHere(/phys/.test(typed) ? 'physics' : 'chemistry'); break;
      case 'sciguide': INS.openGuide('sci'); break;
      case 'diagram': INS.pickDiagram(ed); break;
      case 'draw': drawHere(null); return;
      default: return;
    }
    saveSoon();
  }

  bars = createWriteBars({
    pid, S, ed, binder, blocked, ctx, alignSheet, showPictures, drawHere,
    runAction, runInsert, aiOnSelection, chatOnSelection, moreOnSelection, saveSoon,
  });
  linkbar = createLinkBar(ed, { allowed: () => !!S.rel && !S.locked && !binder.isOpen() && !document.body.classList.contains('chat-on'), changed: () => saveSoon() });

  function showHistory(targetRel = null) {
    const rel = targetRel || S.rel;
    if (!rel) return;
    const isCurrent = rel === S.rel;
    openHistory({
      pid,
      rel,
      title: docTitle(rel.split('/').pop()),
      flush: isCurrent ? flush : async () => {},
      locked: () => (isCurrent ? S.locked : L.isLocked(pid, rel)),
      restored: (text) => {
        if (rel === S.rel) {
          S.savedText = text;
          ed.setMarkdown(text);
          applyDocFont(ed, pid, S.rel);
          updateWords();
        }
        binder.refresh();
        requestSync();
      },
    });
  }

  async function promptRenameCurrentDoc() {
    if (!S.rel) return;
    const n = await ask('Rename', { value: docTitle(S.rel.split('/').pop()), ok: 'Rename' });
    if (n == null) return;
    await renameCurrentDoc(n);
  }

  let moreMenuPop = null;
  function closeMoreMenu() {
    if (!moreMenuPop) return;
    moreMenuPop.remove();
    moreMenuPop = null;
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.classList.remove('on');
    document.removeEventListener('mousedown', onDocDownMore);
    document.removeEventListener('keydown', onKeyMore);
  }
  const onDocDownMore = (e) => {
    if (moreMenuPop && !moreMenuPop.contains(e.target) && !moreBtn.contains(e.target)) closeMoreMenu();
  };
  const onKeyMore = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeMoreMenu(); } };

  function more() {
    const items = [
      { label: 'Binder', icon: 'list', run: () => (deskShell ? deskShell.toggleBinder() : binder.open()) },
      ...(S.rel ? [{ label: 'Rename document', icon: 'edit', run: () => promptRenameCurrentDoc() }] : []),
      { label: 'New document', icon: 'plus', run: () => newDoc() },
      ...(S.rel ? [{ label: 'Chat', icon: 'chat', run: () => openChat(ctx()) }] : []),
      ...(S.rel ? [{ label: 'Find in this document', icon: 'search', run: () => findbar.open() }] : []),
      ...(S.rel && !S.locked ? [{ label: isDictating() ? 'Stop dictation' : 'Dictate', icon: 'mic', run: () => toggleDictation() }] : []),
      ...(S.rel ? [{ label: 'Read aloud', icon: 'speaker', run: () => { const r = textForReadAloud(); readAloud(r.text, { title: r.title }); } }] : []),
      ...(S.rel && !S.locked ? [{ label: 'Font and size', icon: 'edit', run: () => pickFont(ed, { hasSelection: ed.hasSelection(), onDone: () => saveSoon() }) }] : []),
      ...(S.rel && !S.locked ? [{ label: 'Alignment', icon: 'align-left', run: () => alignSheet() }] : []),
      ...(S.rel ? [{ label: 'Pages', icon: 'doc', run: () => pagesSheet(pages) }] : []),
      ...(S.rel ? [{ label: 'Version history', icon: 'history', run: () => showHistory() }] : []),
      ...(S.rel ? [{ label: 'Print or save as PDF', icon: 'doc', run: async () => { await flush(); printDocument(ed, docTitle(S.rel.split('/').pop())); } }] : []),
      ...(S.rel ? [{ label: 'Send to…', icon: 'send', run: () => openShare({ pid, item: { path: S.rel, type: 'file' }, beforeSend: flush }) }] : []),
      { label: 'Import into this project…', icon: 'upload', run: () => startImport(pid, '') },
      { label: 'All pictures', icon: 'image', run: () => showPictures() },
      { label: 'Picture style', icon: 'image', run: () => pictureStyleSheet(pid) },
      { label: 'All projects', icon: 'book', run: async () => { await flush(); go('#/'); } },
      { label: 'Recycle bin', icon: 'trash', run: () => binder.showTrash() },
      { label: 'Settings', icon: 'gear', run: async () => { await flush(); go('#/settings'); } },
    ];
    if (isDesktopViewport()) {
      if (moreMenuPop) { closeMoreMenu(); return; }
      moreMenuPop = h('div', { class: 'desk-ai-menu desk-more-menu', role: 'menu', 'aria-label': 'More actions' },
        ...items.map((it) => h('button', {
          type: 'button',
          role: 'menuitem',
          class: 'desk-ai-menu-item',
          onclick: () => { closeMoreMenu(); it.run(); },
        }, icon(it.icon, 'ic tiny'), h('span', {}, it.label))));
      document.body.append(moreMenuPop);
      const r = moreBtn.getBoundingClientRect();
      const mw = moreMenuPop.offsetWidth || 220;
      const mh = moreMenuPop.offsetHeight || 360;
      const left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
      const maxH = Math.max(180, window.innerHeight - r.bottom - 14);
      moreMenuPop.style.left = `${Math.round(left)}px`;
      moreMenuPop.style.top = `${Math.round(r.bottom + 5)}px`;
      moreMenuPop.style.maxHeight = `${Math.round(Math.min(mh + 16, maxH))}px`;
      moreMenuPop.style.overflowY = 'auto';
      moreBtn.setAttribute('aria-expanded', 'true');
      moreBtn.classList.add('on');
      document.addEventListener('mousedown', onDocDownMore);
      document.addEventListener('keydown', onKeyMore);
      return;
    }
    actionSheet(S.rel ? docTitle(S.rel.split('/').pop()) : 'Project', items);
  }

  // ---------- start ----------
  const pages = initPages(ed, words);
  const origPagesApply = pages.apply.bind(pages);
  pages.apply = (next) => {
    origPagesApply(next);
    if (deskShell) deskShell.syncToolbar();
  };
  // Desktop customizable keyboard shortcuts (registered before mountDesktopShell so custom & Wave 2 bindings fire once)
  const onDeskKeydown = (e) => {
    if (e.defaultPrevented || !isDesktopViewport()) return;
    if (matchShortcut(e, 'project_search')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openSuperSearchAction();
      return;
    }
    if (matchShortcut(e, 'shortcuts')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openShortcutsAction();
      return;
    }
    if (matchShortcut(e, 'open_pipeline')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!document.querySelector('.desk-pipe-backdrop')) openPipelineAction();
      return;
    }
    if (matchShortcut(e, 'project_restore')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openRestoreAction();
      return;
    }
    if (matchShortcut(e, 'doc_history')) {
      if (S.rel) { e.preventDefault(); e.stopImmediatePropagation(); showHistory(); }
      return;
    }
    if (matchShortcut(e, 'run_ai')) {
      if (S.rel) { e.preventDefault(); e.stopImmediatePropagation(); aiOnSelection(); }
      return;
    }
    if (matchShortcut(e, 'new_doc')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      newDoc();
      return;
    }
    if (matchShortcut(e, 'save')) {
      if (S.rel) { e.preventDefault(); e.stopImmediatePropagation(); flush(); }
      return;
    }
    if (matchShortcut(e, 'print')) {
      if (S.rel) {
        e.preventDefault();
        e.stopImmediatePropagation();
        flush().then(() => printDocument(ed, docTitle(S.rel.split('/').pop())));
      }
      return;
    }
    if (matchShortcut(e, 'toggle_pages')) {
      if (S.rel) { e.preventDefault(); e.stopImmediatePropagation(); pagesSheet(pages); }
      return;
    }
    if (matchShortcut(e, 'find_replace')) {
      if (S.rel) {
        e.preventDefault();
        e.stopImmediatePropagation();
        findbar.open();
        const replBtn = findbar.el.querySelector('.find-more');
        const replRow = findbar.el.querySelector('.find-repl');
        if (replBtn && replRow && replRow.classList.contains('hidden')) replBtn.click();
      }
      return;
    }
    if (matchShortcut(e, 'settings')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      screen.querySelector('.desk-settings-btn')?.click();
      return;
    }
  };
  document.addEventListener('keydown', onDeskKeydown);

  async function toggleWorksheetAction() {
    try {
      const mod = await import('./worksheet.js');
      if (!wsCtrl) wsCtrl = mod.createWorksheetController({ pageHost: host, ed, S, saveSoon, resolveImage: resolveDocImage });
      wsCtrl.toggle();
      syncWorksheetBtn();
    } catch (e) {
      toast(`Worksheet mode could not be opened: ${e.message}`, 'error');
    }
  }

  deskShell = mountDesktopShell({
    pid, screen, headerBar, titleEl: title, moreBtn, findSlot, pageEl, wordsEl: words, binder, ed, S, ctx,
    openDoc, runAction, runInsert, showHistory,
    printDoc: (item) => printDoc(item),
    shareDoc: () => { if (!S.rel) return; openExport({ path: S.rel, type: 'file' }); },
    renameDoc: () => promptRenameCurrentDoc(),
    togglePages: () => { if (!S.rel) return; pagesSheet(pages); },
    isPagesOn: () => pages.prefs().on,
    pickFontAction: () => pickFont(ed, { hasSelection: ed.hasSelection(), onDone: () => saveSoon() }),
    editLinkAction: async () => { if (!S.rel || blocked()) return; if (await editLink(ed)) saveSoon(); },
    toggleLock: async () => { await lock.toggleLock(); if (deskShell) deskShell.syncToolbar(); },
    dictateAction: () => toggleDocDictation(),
    isDictating: () => isDictating() || dictState === 'recording' || dictState === 'transcribing',
    readAloudAction: () => readAloudSelectionOrDoc(),
    aiAction: () => aiOnSelection(),
    openPipeline: () => openPipelineAction(),
    openSuperSearch: () => openSuperSearchAction(),
    openShortcuts: () => openShortcutsAction(),
    openGuide: (key) => INS.openGuide((key === 'sciguide' || key === 'sci' || key === 'science') ? 'sci' : 'math'),
    toggleWorksheet: () => toggleWorksheetAction(),
    findbar, blocked, saveSoon, flush,
    goProjects: async () => { await flush(); go('#/'); },
  });

  // Adapt Desktop Writing toolbar & "/" menu live to Modes 1-4 and Extra Tools (math, sci, graph, draw)
  const deskToolbar = screen.querySelector('.desk-toolbar');
  function resolveWritingMode() {
    const raw = String(document.documentElement.dataset.mode || uiMode() || '2').trim().toLowerCase();
    if (raw === '1' || raw === 'novice') return 'novice';
    if (raw === '2' || raw === 'writer') return 'writer';
    if (raw === '3' || raw === 'scientist') return 'scientist';
    if (raw === '4' || raw === 'master' || raw === 'book master') return 'master';
    return 'writer';
  }
  function applyWritingModeAndTools() {
    const mode = resolveWritingMode();
    screen.dataset.writingMode = mode;
    const isNovice = mode === 'novice';
    const isMode34 = mode === 'scientist' || mode === 'master';
    const vis = {
      split: !isNovice,
      mdsource: !isNovice,
      table: !isNovice,
      pages: !isNovice,
      history: !isNovice,
      pipeline: isMode34 && optionalToolOn('pipeline'),
      worksheet: isMode34 && optionalToolOn('worksheet'),
      math: !isNovice && toolOn('math'),
      science: !isNovice && toolOn('sci'),
      workcheck: !isNovice && (toolOn('math') || toolOn('sci')),
      graph: !isNovice && toolOn('graph'),
      diagram: !isNovice && toolOn('graph'),
      draw: !isNovice && toolOn('draw'),
    };
    for (const [cmd, show] of Object.entries(vis)) {
      const b = screen.querySelector(`.desk-tb-btn[data-cmd="${cmd}"]`);
      if (b) b.classList.toggle('hidden', !show);
    }
    if (deskToolbar) {
      for (const grp of deskToolbar.querySelectorAll('.desk-tb-group')) {
        const anyShown = [...grp.querySelectorAll('.desk-tb-btn, select')].some((b) => !b.classList.contains('hidden'));
        grp.classList.toggle('hidden', !anyShown);
      }
    }
    if (deskShell) deskShell.syncToolbar();
    if (bars && !bars.slash.classList.contains('hidden')) bars.checkSlash();
  }
  const onModeChanged = () => applyWritingModeAndTools();
  window.addEventListener('kalamo:mode-changed', onModeChanged);
  window.addEventListener('kalamo:desktop-mode', onModeChanged);
  applyWritingModeAndTools();
  ai.loadLibrary().catch(() => {});
  let autoDictateRel = null;
  try {
    const raw = sessionStorage.getItem('kalamo.autostart_dictate');
    if (raw) {
      sessionStorage.removeItem('kalamo.autostart_dictate');
      const d = JSON.parse(raw);
      if (d && d.pid === pid && d.rel && Date.now() - (d.at || 0) < 60000) autoDictateRel = d.rel;
    }
  } catch (e) { /* ignore */ }
  const last = fs.kvGet(lastKey);
  const first = autoDictateRel && L.readDoc(pid, autoDictateRel) != null
    ? autoDictateRel
    : (last && L.readDoc(pid, last) != null ? last : L.docsInOrder(pid)[0] || null);
  openDoc(first, { isNew: !!autoDictateRel });
  if (autoDictateRel) {
    setTimeout(() => { ed.focus(); toggleDictation(); }, 150);
  }

  const offImported = onImported((ipid, rel) => {
    if (ipid !== pid) return;
    if (binder.isOpen() || isDesktopViewport()) binder.refresh();
    // When a single imported document finishes while the user is in the binder, open it directly
    if (rel && /\.(md|txt)$/i.test(rel) && L.readDoc(pid, rel) != null && binder.isOpen()) {
      openDoc(rel);
      binder.close();
    }
  });
  const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
  document.addEventListener('visibilitychange', onHide);

  current = {
    flush,
    destroy() {
      if (wsCtrl && wsCtrl.isActive()) wsCtrl.exit({ save: true });
      saveSoon.flush();
      offChange();
      offImported();
      window.removeEventListener('pagehide', closeChatBridge);
      window.removeEventListener('beforeunload', closeChatBridge);
      closeChatBridge();
      closeChat();
      stopProseDictation();
      setScreenBack(null);
      removeEventListener('scroll', onBodyScroll);
      removeEventListener('touchstart', tStart); removeEventListener('touchmove', tMove); removeEventListener('touchend', tEnd);
      document.removeEventListener('visibilitychange', onHide);
      document.removeEventListener('keydown', onDeskKeydown);
      window.removeEventListener('kalamo:mode-changed', onModeChanged);
      window.removeEventListener('kalamo:desktop-mode', onModeChanged);
      window.removeEventListener('kalamo:spell-changed', syncSpellcheck);
      ed.view.dom.removeEventListener('kalamo-math-inline-change', onInlineMathDesk);
      clearInlineViewer();
      clearSplitViewer();
      if (wsCtrl && typeof wsCtrl.destroy === 'function') wsCtrl.destroy();
      if (deskShell) deskShell.destroy();
      binder.close();
      binder.el.remove(); binder.shade.remove(); linkbar.el.remove(); bars.destroy();
      stopDocDictation();
      stopReading();
      closeGallery();
      closeAiPictureDialog();
      closeMoreMenu();
      closeDraw();
      closeWorkCheck();
      for (const u of pictureUrls.values()) URL.revokeObjectURL(u);
      ed.destroy();
      document.body.classList.remove('typing');
      closeAllSheets();
    },
  };
}
