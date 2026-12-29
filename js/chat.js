// The chat on the phone (DECISIONS 55.7-55.10): `/chat` in a document opens a NEW chat, full screen over the document
// (the document stays open underneath). Close: the × button, `/close` or Back.
//   * Select text in the chat → "Insert in doc" puts it at the cursor in the document; the chat stays open.
//   * `/insert` the whole chat at the cursor, `/insert N` the last N turns; `/append`, `/append N` at the end.
//     Both sides go in, labelled **Me:** and **AI:**. A turn is one question plus its answer.
//   * `/image <description>` makes a picture (the picture model, the project's picture style); Reject throws it away;
//     `/insert image` / `/append image` put the last picture that was not rejected in the document.
//   * Pictures (DECISIONS 50 on the phone): while `/image` is typed, a bar shows How many (1-4) with the estimate, the
//     pictures to start from and All pictures… (the gallery); several pictures come one request each, and
//     `/insert image` puts in every picture of the last set that was not rejected. Change part… on a picture paints
//     over the part to change (picturemask.js); the result is a new picture in the chat (the original never changes).
//   * The chat is saved in <library>/.kalamo/chats/ in the desktop's format (kalamo/chat.py), so the desktop lists it.
//   * Chat in the selection bar opens the chat with the selection kept, so {{selected_text}} has text to use; a chat
//     opened without a selection leaves {{selected_text}} out of its {{ list (phone test round 17 Nov 2026).
//   * ☰ Saved chats lists the library's chats (the phone's and the desktop's, which come down with Google Drive) and
//     reopens one to continue it; `/chat` still starts a new chat (DECISIONS 55.7).
//   * `@` references documents, folders and projects as on the desktop (DECISIONS 15, mentions.js).
//   * {{variables}} in a message become "the text in the <name> tags below" with the text after the message, as on
//     the desktop (DECISIONS 16), so a chat continued on either side reads the same to the model.
// Spending rules as everywhere: one request per message, never retried, Stop aborts at once, the cost is shown.
import { pickModel as choose } from './modelpick.js';
import { h, icon, toast, sheet, button, ask, pushLayer, popLayer, nowIso, varHints, go, setLeave } from './util.js';
import * as fs from './vfs.js';
import * as ai from './ai.js';
import { getKey, chatModel, pictureModel, kvSet, kvGet, chatContext } from './settings.js';
import * as PG from './picturegen.js';
import { closeGallery } from './gallery.js';
import { selectedDocs } from './runner.js';
import { markdownToElement, markdownToDoc } from '../vendor/kalamo-editor.js';
import { requestSync } from './main.js';
import { mentionList, findRefs, unknownRefs, expandRefs, loadCandidates } from './mentions.js';
import { fetchChatPicture } from './sync.js';
import { search as projectSearch } from './search.js';
import { readAloud } from './readaloud.js';
import {
  chatToMarkdown, chatFromMarkdown, listChats, readChat, whenText,
  varsIn, rewriteVars, passagesBlock, stampId, hex, saveChatToDisk,
} from './chat_store.js';
import { createChatPictures, pictureStyleSheet } from './chat_pictures.js';

export { chatToMarkdown, chatFromMarkdown, listChats, rewriteVars, pictureStyleSheet };

const contextTurns = () => chatContext();   // Settings → AI & keys → Chat memory (default 6, the desktop's CHAT_CONTEXT)
const COMMANDS = [
  { cmd: '/insert', hint: 'the whole chat at the cursor' },
  { cmd: '/insert 1', hint: 'the last turns at the cursor: change the number, then send', number: true },
  { cmd: '/append', hint: 'the whole chat at the end of the document' },
  { cmd: '/append 1', hint: 'the last turns at the end: change the number, then send', number: true },
  { cmd: '/image ', hint: 'make a picture: describe it after /image' },
  { cmd: '/insert image', hint: 'the last picture at the cursor' },
  { cmd: '/append image', hint: 'the last picture at the end' },
  { cmd: '/gallery', hint: "all the project's pictures: insert, change part, start from" },
  { cmd: '/close', hint: 'close the chat' },
];

// ---------- putting Markdown into the document ----------
/** Insert Markdown at the cursor (after the selection, never replacing it) or at the end of the document. */
export function putInDocument(ed, md, atEnd) {
  const v = ed.view;
  if (!v.editable) return false;   // a locked document (Document Lock)
  const st = v.state;
  const frag = markdownToDoc(String(md || '').replace(/\s+$/, '')).content;
  if (!frag.childCount) return false;
  if (atEnd) {
    v.dispatch(st.tr.insert(st.doc.content.size, frag).scrollIntoView());
    return true;
  }
  const Slice = st.doc.slice(0, 0).constructor;   // ProseMirror's Slice (the bundle does not export it)
  const openStart = frag.firstChild.type.name === 'paragraph' ? 1 : 0;
  const openEnd = frag.lastChild.type.name === 'paragraph' ? 1 : 0;
  const pos = st.selection.to;
  v.dispatch(st.tr.replaceRange(pos, pos, new Slice(frag, openStart, openEnd)).scrollIntoView());
  return true;
}

// ---------- which model ----------
function defaultChatModel() {
  const saved = chatModel();
  if (saved) return saved;
  const home = ai.lib.collections.find((c) => c.standard === 'default') || ai.lib.collections[0];
  return home?.default_model || ai.FREE_MODEL;
}

let openNow = null;
export const chatOpen = () => !!openNow;

/**
 * Open a chat over the document. ctx: { pid, rel, editor, currentText(), changed() }.
 * opts.picture: start with "/image " typed (the editor's /image).
 * opts.selection: the text selected in the document when the chat was opened (Chat in the selection bar): what
 *   {{selected_text}} uses. Without it {{selected_text}} is left out of the {{ list.
 * opts.chatId: reopen that saved chat instead of starting a new one.
 */
export async function openChat(ctx, opts = {}) {
  if (openNow) return;
  await ai.loadLibrary().catch(() => {});
  const ed = ctx.editor;
  const selection = String(opts.selection || '');
  const newChat = () => ({ id: `${stampId()}-${hex(4)}`, title: '', created: nowIso(), updated: nowIso(), model: '', messages: [], reopened: false });
  let chat = newChat();
  const S = { model: defaultChatModel(), run: null, streaming: false, saved: false, pictureUrls: new Map(),
    count: Math.min(PG.MAX_COUNT, Math.max(1, Number(kvGet('picture_count', 1)) || 1)), start: [], batch: 0, picInfo: null };

  const standalone = !!(opts.standalone && opts.host);
  const prevTitle = standalone ? document.title : null;
  if (standalone) document.title = ctx.pid ? `Chat — ${ctx.pid} · Kalamo Bhala` : 'Chat · Kalamo Bhala';

  // ---------- layout ----------
  const modelBtn = h('button', { type: 'button', class: 'chat-model', 'aria-label': 'Chat model', onclick: () => pickModel() });
  const chatsBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Saved chats', onclick: () => savedChats() }, icon('list'));
  const titleEl = h('h1', {}, standalone && ctx.pid ? `Chat · ${ctx.pid}` : 'Chat');
  const backBtn = standalone ? h('button', {
    type: 'button',
    class: 'desk-chat-back-btn',
    title: ctx.pid ? `Open ${ctx.pid}` : 'All projects',
    onclick: () => go(ctx.pid ? `#/write/${encodeURIComponent(ctx.pid)}` : '#/'),
  }, ctx.pid ? '‹ Project' : '‹ Projects') : null;
  const list = h('div', { class: 'chat-list', 'aria-live': 'polite' });
  const status = h('p', { class: 'chat-status', role: 'status' });
  const cmds = h('div', { class: 'chat-cmds hidden', role: 'listbox', 'aria-label': 'Chat commands' });
  const input = h('textarea', { class: 'chat-input', rows: '1', 'aria-label': 'Message', placeholder: 'Message · @ documents · / commands', enterkeyhint: 'send' });
  // {{ shows the document's variables; {{selected_text}} only when the chat was opened with a selection,
  // {{selected_documents}} only while documents are switched on for AI (owner, test round 18 Nov 2026)
  varHints(input, () => ai.VARIABLES.filter(([n]) => n !== 'user_input' && (n !== 'selected_text' || selection)
    && (n !== 'selected_documents' || (ctx.pid && selectedDocs(ctx.pid).length > 0))));
  const mentions = mentionList(input, () => ctx.pid || null);
  const sendBtn = h('button', { type: 'button', class: 'chat-send', 'aria-label': 'Send', onclick: () => send() }, icon('send'));
  const stopBtn = h('button', { type: 'button', class: 'chat-send stop hidden', 'aria-label': 'Stop', onclick: () => S.run?.stop() }, icon('stop'));
  // Search this project (lion, the desktop's switch under the chat input): a word search on the phone, only the best
  // passages go with the message; remembered on this phone
  const searchBox = h('input', { type: 'checkbox', class: 'chat-search', id: 'chat-search' });
  searchBox.checked = kvGet('chat_search', 'off') === 'on';
  searchBox.addEventListener('change', () => kvSet('chat_search', searchBox.checked ? 'on' : 'off'));
  const searchOpt = h('label', { class: `chat-opt${ctx.pid ? '' : ' hidden'}`, for: 'chat-search' }, searchBox,
    h('span', {}, 'Search this project and send the passages that match'));
  // a saved prompt with its own model: this message goes to that model (the desktop's rule, owner 11 Nov 2026)
  const promptModel = h('div', { class: 'chat-prompt-model hidden' });
  const insertPop = h('button', { type: 'button', class: 'chat-insert-pop hidden', onmousedown: (e) => e.preventDefault(), onclick: () => insertSelection() }, icon('insert'), 'Insert in doc');
  const pics = createChatPictures({
    ctx, ed, S, getChat: () => chat, input, draw, setStatus,
    makePicture: (desc, edit) => makePicture(desc, edit), putInDocument,
  });
  const { picBarEl, pictureInfo, paintPicBar, showGallery, pictureMarkdown, insertPicture, lastPicture, changePartOf, changePart } = pics;

  const elAttrs = standalone
    ? { class: 'chat-screen desk-chat-standalone', 'aria-label': 'Chat' }
    : { class: 'chat-screen', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Chat' };
  const el = h('div', elAttrs,
    h('header', { class: 'bar' },
      backBtn, titleEl, opts.bridgeBadge || null, chatsBtn, modelBtn,
      // ✕ (Close) at the top right, like every pop-up (owner, 18 Nov 2026)
      h('button', { type: 'button', class: 'icon-btn chat-x', 'aria-label': standalone ? 'Close tab' : 'Close', title: standalone ? 'Close tab' : 'Close', onclick: () => close() }, icon('close'))),
    list,
    h('footer', { class: 'chat-foot' }, cmds, picBarEl(), promptModel, status, h('div', { class: 'chat-row' }, input, sendBtn, stopBtn), searchOpt));
  let layer = null;
  if (standalone) {
    opts.host.replaceChildren(el);
    setLeave(() => close('leave'));
  } else {
    document.body.append(el, insertPop);
    document.body.classList.add('chat-on');
    layer = pushLayer((reason) => close(reason));
  }
  openNow = { close };
  if (ctx.onRemoteChange) {
    ctx.onRemoteChange(() => {
      if (openNow && !S.streaming && chat.messages.length) draw();
    });
  }
  paintModel();
  draw();
  if (opts.startFrom?.length) S.start = opts.startFrom.slice(0, PG.MAX_START);
  if (opts.chatId && loadChat(opts.chatId)) { /* reopened */ }
  else if (opts.picture) { input.value = '/image '; setStatus(S.start.length ? 'Describe the new picture after /image, then send.' : 'Describe the picture after /image, then send.'); }
  else if (selection) setStatus('A new chat with the selected text: {{selected_text}} brings it into a message.');
  else if (standalone) setStatus(ctx.pid ? `AI Chat for “${ctx.pid}” in its own browser tab. Type @ to reference project documents.` : 'AI Chat in its own browser tab.');
  else setStatus(ctx.rel ? 'A new chat. The document stays open below; /insert and /append put the chat in it.' : 'A new chat.');
  paintPicBar();
  if (opts.edit) setTimeout(() => changePart(opts.edit), 0);
  else if (opts.gallery) setTimeout(() => showGallery(), 0);
  else setTimeout(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }, 80);

  // ---------- saved chats: list and reopen ----------
  /** Show a saved chat in this screen, to continue it. Its pictures come from the phone, or from Drive when needed. */
  function loadChat(id) {
    let c;
    try { c = readChat(id); } catch (e) { toast(`That chat could not be read: ${e.message}`, 'error'); return false; }
    if (!c) { toast('That chat is no longer on this phone.', 'error'); return false; }
    for (const u of S.pictureUrls.values()) URL.revokeObjectURL(u);
    S.pictureUrls.clear();
    const mine = { ...c, reopened: true };
    chat = mine;
    for (const m of mine.messages) {
      if (!m.picture || !m.picture.file) continue;
      const e = fs.get(`.kalamo/chats/pictures/${m.picture.file}`);
      if (e && e.blob) { m.picture.blob = e.blob; continue; }
      fetchChatPicture(m.picture.file).then((got) => { if (got && got.blob) { m.picture.blob = got.blob; if (chat === mine) draw(); } });
    }
    S.saved = true;
    S.touched = false;
    draw();
    setStatus(`Reopened “${c.title}”. New messages continue it.`);
    return true;
  }
  function savedChats() {
    if (S.streaming) { toast('Wait for the reply (or Stop it) first.'); return; }
    const all = listChats();
    const s = sheet({
      title: 'Saved chats',
      tall: true,
      body: h('div', { class: 'chat-saved' },
        h('button', { type: 'button', class: 'choice', onclick: () => { s.close('done'); startNew(); } }, icon('plus'),
          h('div', {}, h('b', {}, 'New chat'), h('span', {}, 'Start an empty chat.'))),
        all.length ? null : h('p', { class: 'muted small' }, 'No saved chats yet. Chats made on the desktop come here with Google Drive.'),
        ...all.map((c) => h('button', { type: 'button', class: `choice${c.id === chat.id ? ' on' : ''}`, dataset: { chat: c.id }, onclick: async () => {
          s.close('done');
          if (c.id === chat.id) return;
          await saveIfChanged();
          loadChat(c.id);
        } }, icon('chat'), h('div', {}, h('b', {}, c.title || 'Chat'),
          h('span', {}, `${whenText(c.updated)}${c.updated ? ' · ' : ''}${c.messages} message${c.messages === 1 ? '' : 's'}${c.id === chat.id ? ' · open now' : ''}`))))),
    });
  }
  async function startNew() {
    await saveIfChanged();
    for (const u of S.pictureUrls.values()) URL.revokeObjectURL(u);
    S.pictureUrls.clear();
    chat = newChat();
    S.saved = false;
    S.touched = false;
    draw();
    setStatus('A new chat.');
  }

  function setStatus(t, note) {
    status.classList.toggle('note', !!note);
    if (S.streaming && !note && t) {
      status.replaceChildren(h('span', { class: 'busy-row' }, h('span', { class: 'busy-spin', 'aria-hidden': 'true' }), h('span', {}, t)));
    } else {
      status.textContent = t || '';
    }
  }
  function paintModel() { modelBtn.replaceChildren(h('span', {}, S.model.split('/').pop()), icon('down', 'ic tiny')); }

  // ---------- drawing ----------
  function bodyOf(m) {
    const b = h('div', { class: 'chat-body' });
    try { b.replaceChildren(...markdownToElement(m.content || '').childNodes); } catch (e) { b.textContent = m.content; }
    return b;
  }
  function pictureUrl(m) {
    if (!S.pictureUrls.has(m)) S.pictureUrls.set(m, URL.createObjectURL(m.picture.blob));
    return S.pictureUrls.get(m);
  }
  function bubble(m, i) {
    const last = i === chat.messages.length - 1;
    if (m.picture && !m.picture.blob) {   // a desktop chat's picture that is not on this phone (yet)
      return h('article', { class: 'chat-msg assistant' },
        h('div', { class: 'chat-meta' }, `${m.model || 'Picture'}${m.cost != null ? ' · ' + ai.money(m.cost) : ''}`),
        h('div', { class: 'chat-body muted' }, `A picture: ${m.picture.description || ''} (not on this phone; it comes from Google Drive when you are online)`));
    }
    if (m.picture) {
      const P = m.picture;
      return h('article', { class: 'chat-msg assistant' },
        h('div', { class: 'chat-meta' }, `${m.model || 'Picture'}${m.cost != null ? ' · ' + ai.money(m.cost) : ''}`
          + (P.editOf ? ` · change to ${P.editOf.replace(/^images\//, '')}${P.whole ? (P.blended ? ' (only the painted part)' : " (the model's whole picture)") : ''}` : '')
          + (P.kept ? ` · kept as ${P.kept}` : '')),
        h('img', { class: 'chat-picture', src: pictureUrl(m), alt: P.description }),
        h('div', { class: 'chat-actions' },
          ed ? button('Insert in doc', () => insertPicture(m, false), 'small') : null,
          !S.streaming ? button('Change part…', () => changePartOf(m), 'small ghost pic-change') : null,
          P.whole && !P.kept && !S.streaming ? button(P.blended ? "Use the model's whole picture" : 'Only the painted part', () => swapWhole(m), 'small ghost pic-whole') : null,
          last && !S.streaming && !P.editOf ? button('Make again', () => makePicture(P.description), 'small ghost') : null,
          !S.streaming ? button('Reject', () => rejectPicture(m), 'small ghost') : null));
    }
    const remoteConnected = !ed && !!ctx.remoteInsert && !!ctx.isRemoteConnected?.();
    return h('article', { class: `chat-msg ${m.role}` },
      h('div', { class: 'chat-meta' }, m.role === 'user' ? 'Me' : `${m.model || 'AI'}${m.cost != null ? ' · ' + ai.money(m.cost) : ''}${m.stopped ? ' · stopped' : ''}`),
      m.role === 'assistant' && m.waiting
        ? h('div', { class: 'chat-body muted busy-row chat-waiting-row' },
          h('span', { class: 'busy-spin', 'aria-hidden': 'true' }),
          h('span', {}, m.waitingText || m.content || 'Thinking…'))
        : bodyOf(m),
      m.refs && m.refs.length ? h('div', { class: 'chat-refs', 'aria-label': 'Referenced' }, m.refs.map((r) => h('span', { class: 'chat-ref' }, r.label))) : null,
      m.role === 'user' && m.found ? foundView(m.found) : null,
      m.role === 'assistant' && !m.waiting && m.content ? h('div', { class: 'chat-actions' },
        ed ? button('Insert in doc', () => insertReply(m), 'small chat-insert')
          : (remoteConnected
            ? [
              button([icon('insert', 'ic tiny'), ' Insert'], () => insertReply(m), 'small chat-insert'),
              button([icon('copy', 'ic tiny'), ' Copy'], () => copyReply(m), 'small ghost chat-copy'),
            ]
            : button([icon('copy', 'ic tiny'), ' Copy'], () => copyReply(m), 'small chat-copy')),
        !S.streaming ? button(icon('retry'), () => retryReply(m), 'small ghost chat-retry', { 'aria-label': 'Retry', title: 'Retry' }) : null,
        button(icon('speaker'), () => readAloud(m.content, { title: 'Chat reply' }), 'small ghost chat-read', { 'aria-label': 'Read aloud', title: 'Read aloud' })) : null);
  }
  async function copyReply(m) {
    try {
      await navigator.clipboard.writeText(m.content || '');
      toast('Copied reply to clipboard.');
    } catch {
      toast('Could not copy automatically — select the text to copy.', 'error');
    }
  }
  async function insertReply(m) {
    if (!ed && ctx.remoteInsert) {
      if (!ctx.isRemoteConnected?.()) { toast('No editor tab is connected for this project.', 'error'); return; }
      const res = await ctx.remoteInsert(m.content, false);
      if (res?.ok) {
        toast(res.docTitle ? `Inserted into "${res.docTitle}".` : 'Inserted into the editor tab.');
      } else {
        toast(res?.reason || 'Could not insert into the editor tab.', 'error');
      }
      return;
    }
    if (!ed || !ctx.rel) { toast('Open a document first.', 'error'); return; }
    if (ctx.locked?.()) { toast('This document is locked.'); return; }
    if (!putInDocument(ed, m.content, false)) return;
    ctx.changed(); toast('Inserted in the document. The chat stays open.');
  }
  async function retryReply(m) {
    const idx = S.streaming ? -1 : chat.messages.indexOf(m);
    if (idx < 0) return;
    let u = idx - 1;
    while (u >= 0 && chat.messages[u].role !== 'user') u--;
    if (u < 0) return;
    const text = chat.messages[u].content;
    chat.messages.splice(u, idx - u + 1);
    S.touched = true; draw(); input.value = text;
    await send();
  }
  /** Under a message: what the project search found (tap to see the passages that were sent). */
  function foundView(found) {
    const ps = Array.isArray(found.passages) ? found.passages : [];
    const docs = new Set(ps.map((x) => x.path));
    const words = ps.reduce((k, x) => k + String(x.text || '').split(/\s+/).filter(Boolean).length, 0);
    const label = ps.length ? `Project search: ${ps.length} passage${ps.length === 1 ? '' : 's'} from ${docs.size} document${docs.size === 1 ? '' : 's'}, ${words.toLocaleString('en')} words`
      : `Project search: nothing matched${found.terms && found.terms.length ? ` (${found.terms.join(', ')})` : ''}`;
    if (!ps.length) return h('div', { class: 'chat-refs' }, h('span', { class: 'chat-ref found-chip' }, label));
    return h('details', { class: 'chat-found' }, h('summary', { class: 'chat-ref found-chip' }, label),
      h('ol', { class: 'found-list' }, ps.map((x) => h('li', {},
        h('div', { class: 'muted small' }, String(x.path || '').replace(/\.(md|txt)$/i, '') + (x.heading ? ' · ' + x.heading : '')),
        h('div', { class: 'small' }, x.text)))));
  }
  function draw() {
    list.replaceChildren(...(chat.messages.length ? chat.messages.map(bubble)
      : [h('div', { class: 'chat-empty' }, h('b', {}, 'Ask anything.'),
        h('span', {}, `${selection ? '{{selected_text}}, {{before}} and {{after}}' : '{{before}} and {{after}}'} bring in text from the document, @ a document from the project. / lists the commands.`))]));
    list.scrollTop = list.scrollHeight;
  }

  // ---------- commands (the / list) ----------
  function showCmds() {
    const t = input.value;
    if (!t.startsWith('/') || t.includes('\n') || S.streaming) { cmds.classList.add('hidden'); return; }
    const q = t.toLowerCase();
    const items = COMMANDS.filter((c) => c.cmd.startsWith(q) || (q.length > 1 && c.cmd.includes(q.trim())));
    // saved prompts that make sense in a chat (no {{selected_text}} unless the chat has a selection; lion, row 13)
    const pq = q.slice(1).trim();
    const prompts = navigator.onLine && !/\s/.test(q.slice(1).replace(/\s+$/, '')) ? ai.lib.prompts
      .filter((p) => (selection || !ai.usesVar(p, 'selected_text')) && (!pq || p.name.toLowerCase().includes(pq))) : [];
    if (!items.length && !prompts.length) { cmds.classList.add('hidden'); return; }
    const promptBtns = prompts.slice(0, 30).map((p) => h('button', { type: 'button', role: 'option', class: 'chat-prompt', dataset: { prompt: p.id },
      onmousedown: (e) => e.preventDefault(), onclick: () => usePrompt(p) },
    h('b', {}, '✦ ' + p.name), h('small', {}, ai.usesVar(p, 'user_input') ? 'fills in the message; type your part where the cursor is' : 'fills in the message')));
    cmds.replaceChildren(...items.map((c) => h('button', { type: 'button', role: 'option', onmousedown: (e) => e.preventDefault(), onclick: () => {
      input.value = c.cmd;
      if (c.cmd.endsWith(' ')) { showCmds(); input.focus(); return; }
      if (c.number) {   // owner: the number can be changed before it runs; it is selected, so typing replaces it
        cmds.classList.add('hidden');
        input.focus();
        input.setSelectionRange(c.cmd.length - 1, c.cmd.length);
        setStatus('How many turns (a question and its answer)? Change the number, then send.');
        return;
      }
      send();
    } }, h('b', {}, c.cmd.trim()), h('small', {}, c.hint))), ...(promptBtns.length ? [h('h3', { class: 'chat-cmds-head' }, 'Saved prompts'), ...promptBtns] : []));
    cmds.classList.remove('hidden');
  }
  /** A saved prompt in the message box (the desktop's usePrompt): its system text and its text; {{user_input}} is where
   *  the cursor waits. Nothing is sent until Send (what goes out is visible first). A prompt with its own model sends
   *  this one message to that model with the prompt's settings. */
  function usePrompt(p) {
    const st = ai.runSettings(p);
    const own = p.model || ai.collectionOf(p)?.default_model;
    setPromptRun(own ? { name: p.name, st } : null);
    const body = [p.system, p.template].map((x) => (x || '').trim()).filter(Boolean).join('\n\n');
    const mark = /\{\{\s*user_input\s*\}\}/;
    const m = mark.exec(body);
    const text = body.replace(new RegExp(mark.source, 'g'), '');
    input.value = text;
    const pos = m ? m.index : text.length;
    cmds.classList.add('hidden');
    grow();
    input.focus();
    input.setSelectionRange(pos, pos);
    setStatus(`"${p.name}" is in the message box${m ? ': type your part where the cursor is' : ''}. Tap Send to send it.`);
  }
  function setPromptRun(run) {
    S.promptRun = run;
    promptModel.classList.toggle('hidden', !run);
    if (!run) { promptModel.replaceChildren(); return; }
    promptModel.replaceChildren(h('span', {}, 'This message goes to ', h('b', {}, run.st.model.split('/').pop()), ` (the prompt "${run.name}"); the chat's model stays for the next ones. `),
      h('button', { type: 'button', class: 'btn small ghost', onclick: () => { setPromptRun(null); input.focus(); } }, "Use the chat's model"));
  }
  input.addEventListener('input', () => { if (S.promptRun && !input.value.trim()) setPromptRun(null); });
  input.addEventListener('input', () => { grow(); showCmds(); paintPicBarSoon(); });
  let picBarWas = null;
  function paintPicBarSoon() {   // redraw the bar only when it appears or goes (not on every letter)
    const now = /^\/(image|picture)\b/i.test(input.value);
    if (now !== picBarWas) { picBarWas = now; paintPicBar(); }
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); send(); } });
  function grow() { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 160)}px`; }

  // ---------- sending ----------
  async function send() {
    const text = input.value.trim();
    if (!text || S.streaming) return;
    cmds.classList.add('hidden');
    let m;
    if (/^\/close$/i.test(text)) { input.value = ''; close(); return; }
    if (/^\/(gallery|pictures)$/i.test(text)) { input.value = ''; grow(); paintPicBar(); showGallery(); return; }
    if ((m = /^\/(insert|append)\s+(image|picture)$/i.exec(text))) { input.value = ''; grow(); lastPicture(m[1].toLowerCase() === 'append'); return; }
    if ((m = /^\/(insert|append)(?:\s+(\d+))?$/i.exec(text))) { input.value = ''; grow(); putChat(m[1].toLowerCase() === 'append', m[2] ? parseInt(m[2], 10) : null); return; }
    if ((m = /^\/(?:image|picture)\b\s*([\s\S]*)$/i.exec(text))) {
      const desc = m[1].trim();
      if (!desc) { setStatus('Type what you want to see after /image, then send.', true); input.value = '/image '; input.focus(); return; }
      input.value = ''; grow();
      const sf = S.start.length ? ` (starting from ${S.start.map((p) => p.replace(/^images\//, '')).join(', ')})` : '';
      chat.messages.push({ role: 'user', content: `/image ${desc}${sf}`, time: new Date().toISOString() });
      S.touched = true;
      draw();
      await makePicture(desc);
      return;
    }
    if (!ai.hasKeyFor(chat.model)) { toast('Add your AI API key first: Settings → AI & keys.', 'error'); return; }
    const used = varsIn(text);
    if (used.includes('selected_text') && !selection) {
      setStatus('Nothing was selected when this chat opened. Select text in the document, then tap Chat in the bar under it.', true);
      return;
    }
    // @ references: documents, folders and projects on this phone (DECISIONS 15); one that is not found stops the send
    const refs = text.includes('@') ? findRefs(text, loadCandidates(ctx.pid || null)) : [];
    const unknown = text.includes('@') ? unknownRefs(text, refs) : [];
    if (unknown.length) {
      setStatus(`Not sent: ${unknown.join(', ')} is not a document, folder or project on this phone. Type @ to pick one from the list.`, true);
      return;
    }
    // {{before}}, {{after}}, {{selected_text}}, {{selected_documents}}: the document as it is now, kept with the message
    const vars = {};
    if (used.length) {
      const ba = ed ? ed.getBeforeAfter() : { before: '', after: '' };
      if (used.includes('before')) vars.before = ba.before;
      if (used.includes('after')) vars.after = ba.after;
      if (used.includes('selected_text')) vars.selected_text = selection;
      if (used.includes('selected_documents')) {
        vars.selected_documents = ctx.pid ? ai.documentsBlock(selectedDocs(ctx.pid).map((r) => ({ name: r.replace(/\.(md|txt)$/i, ''), text: r === ctx.rel ? ctx.currentText() : (fs.read(`${ctx.pid}/${r}`) || '') }))) : '';
      }
      vars.document = ctx.rel || '';
    }
    let found = null;
    if (searchBox.checked && ctx.pid) {
      try {
        const r = projectSearch(ctx.pid, text.replace(/\{\{\s*\w+\s*\}\}/g, ' '), { currentText: ctx.rel ? ctx.currentText() : null, currentRel: ctx.rel });
        found = { project: ctx.pid, terms: r.terms, passages: r.passages.map((x) => ({ path: x.path, heading: x.heading, text: x.text })) };
      } catch (e) { setStatus(`The project search failed: ${e.message}`, true); return; }
    }
    input.value = ''; grow();
    mentions.hide();
    const run = S.promptRun || null;
    setPromptRun(null);
    const user = { role: 'user', content: text, time: new Date().toISOString(), ...(refs.length ? { refs } : {}), ...(Object.keys(vars).length ? { vars } : {}), ...(found ? { found } : {}) };
    chat.messages.push(user);
    S.touched = true;
    await reply(run);
  }

  /** A message as the model gets it (the desktop's forModel): {{variables}} as tagged blocks after the text, then the
   *  current text of each @ reference, then a desktop chat's project search passages. */
  function forModel(x) {
    if (x.role !== 'user') return { role: x.role, content: x.content };
    let content = x.vars ? rewriteVars(x.content, x.vars) : x.content;
    const docs = x.refs && x.refs.length ? expandRefs(x.refs, (project, path) => (project === ctx.pid && path === ctx.rel ? ctx.currentText() : null)) : [];
    if (docs.length) content += '\n\n' + ai.documentsBlock(docs);
    if (x.found && Array.isArray(x.found.passages) && x.found.passages.length) content += '\n\n' + passagesBlock(x.found);
    return { role: x.role, content };
  }
  /** The messages sent to the model: the last few turns (text only), each user message as forModel makes it. */
  function apiMessages() {
    const msgs = chat.messages.filter((x) => !x.picture && !x.pictureAsk && !(x.role === 'user' && /^\/image\b/.test(x.content)) && !x.waiting);
    const users = msgs.map((x, i) => (x.role === 'user' ? i : -1)).filter((i) => i >= 0);
    const turns = contextTurns();
    const from = users.length > turns + 1 ? users[users.length - turns - 1] : 0;
    return msgs.slice(from).map(forModel);
  }

  async function reply(run = null) {
    const model = run ? run.st.model : S.model;
    const info = run && run.st.info ? run.st.info : await ai.infoFor(model);
    const messages = apiMessages();
    const est = ai.estimate(messages, info, null);
    if (est.tooLong) { setStatus(`The chat is too long for ${model}. Start a new chat or pick a model with a longer context.`, true); chat.messages.pop(); draw(); return; }
    const r = { role: 'assistant', content: '', time: new Date().toISOString(), model, waiting: true };
    chat.messages.push(r);
    busy(true);
    draw();
    setStatus(est.known ? `Writing… (at most ${ai.money(est.max)})` : 'Writing…');
    let error = null;
    let paintT = 0;
    const body = run ? { model, messages, temperature: run.st.temperature, max_tokens: run.st.max_tokens, reasoning_effort: run.st.reasoning_effort, use_thinking: run.st.use_thinking } : { model, messages };
    S.run = ai.startRun(body, info, (ev) => {
      if (ev.type === 'delta') {
        r.content += ev.text;
        if (!paintT) paintT = setTimeout(() => { paintT = 0; r.waiting = false; draw(); }, 120);
      } else if (ev.type === 'thinking') { if (!r.content) setStatus('Thinking…'); }
      else if (ev.type === 'provider') { r.provider = ev.provider; if (ev.billing_stops === false) setStatus(`Writing… (${ev.provider} bills the whole reply even after Stop)`); }
      else if (ev.type === 'error') error = ev.message;
      else if (ev.type === 'done') {
        clearTimeout(paintT); paintT = 0;
        r.waiting = false;
        r.cost = ev.cost ?? null;
        if (ev.stopped) r.stopped = true;
        busy(false);
        const bits = [ev.cost != null ? `Cost: ${ai.money(ev.cost)}` : 'Cost: not known yet'];
        if (ev.stopped) bits.push('stopped');
        if (ev.finish_reason === 'length') bits.push('cut off at the maximum length');
        setStatus(error ? `${error} Nothing was retried.` : bits.join(' · '), !!error);
      }
    });
    await S.run.done;
    S.run = null;
    if (!r.content.trim()) chat.messages.pop();   // nothing came back: keep the question, drop the empty reply
    delete r.waiting;
    busy(false);
    draw();
    await save();
  }

  function busy(on) {
    S.streaming = on;
    sendBtn.classList.toggle('hidden', on);
    stopBtn.classList.toggle('hidden', !on);
    if (on) S.picBar.classList.add('hidden');
    else if (status.querySelector('.busy-spin')) status.textContent = status.textContent.trim();
  }

  // ---------- pictures ----------
  /**
   * Make S.count pictures (one request each). desc: what the writer asked. edit (Change part): {path, instruction,
   * marked, shape, blend, composite, count}. The start pictures (S.start) go with a new picture.
   */
  async function makePicture(description, edit = null) {
    if (S.streaming) return;
    const model = pictureModel();
    if (!ai.hasKeyFor(model)) { toast('Add your AI API key first: Settings → AI & keys.', 'error'); return; }
    const info = await pictureInfo();
    const n = edit ? edit.count : S.count;
    const style = edit ? '' : PG.projectStyle(ctx.pid);
    const from = edit ? [] : S.start.slice();
    let payload;
    try {
      if (edit) {
        payload = PG.editRequest({ model, instruction: edit.instruction, shape: edit.shape, original: await PG.pictureData(ctx.pid, edit.path), marked: edit.marked });
      } else {
        const starts = [];
        for (const p of from) starts.push(await PG.pictureData(ctx.pid, p));
        payload = PG.newRequest({ model, description, style, shape: '1:1', starts });
      }
    } catch (e) { setStatus(e.message, true); return; }
    const batch = ++S.batch;
    const r = { role: 'assistant', content: (edit ? 'Changing the picture: ' : 'A picture: ') + description, waitingText: edit ? 'Changing picture…' : 'Generating picture…', time: new Date().toISOString(), model, waiting: true };
    chat.messages.push(r);
    busy(true);
    draw();
    const what = edit ? 'Changing the picture' : 'Making a picture';
    const control = { stopped: false, run: null };
    S.run = { stop() { control.stopped = true; control.run?.stop(); } };
    const res = await PG.makePictures({ payload, info, n, control,
      onStatus: (i, ev) => {
        const of = n > 1 ? ` (${i + 1} of ${n})` : '';
        if (ev) setStatus(`Drawing${of}… (${ev.provider}${ev.billing_stops === false ? ': billed even if you press Stop' : ''})`);
        else setStatus(`${what}${of} with ${info?.name || model} (${PG.estimateText(info, n)})${style ? ", in this project's picture style" : ''}…`);
      },
      onPicture: async (pic, cost) => {
        const P = { blob: pic.blob, mime: pic.mime, description, prompt: description, model, batch, editOf: edit ? edit.path : '', from };
        if (edit && edit.blend) {
          try { const b = await edit.composite(pic.blob); P.whole = { blob: pic.blob, mime: pic.mime }; P.blob = b; P.mime = b.type; P.blended = true; } catch (e) { /* keep the model's picture */ }
        }
        const i = chat.messages.indexOf(r);
        chat.messages.splice(i < 0 ? chat.messages.length : i, 0, { role: 'assistant', content: 'A picture: ' + description, time: new Date().toISOString(), model, cost, picture: P });
        draw();
      } });
    S.run = null;
    chat.messages.splice(chat.messages.indexOf(r), 1);
    busy(false);
    const costText = `Cost: ${res.cost != null ? ai.money(res.cost) : 'not reported'}. Nothing was retried.`;
    if (!res.made) {
      setStatus((res.problems[0] === 'stopped' ? 'Stopped. ' : res.problems[0] ? `No picture: ${res.problems[0].replace(/\.?$/, '.')} ` : 'No picture came back. ') + costText, true);
    } else {
      if (!edit) S.start = [];
      const skipped = n - res.made;
      setStatus(`Done${res.made > 1 ? `: ${res.made} pictures` : ''}${skipped ? ` (${skipped} not made: ${control.stopped ? 'stopped' : res.problems[res.problems.length - 1] || 'no picture'})` : ''}. `
        + `Cost: ${res.cost != null ? ai.money(res.cost) : 'not reported'}. `
        + (res.made > 1 ? 'Reject the ones you do not want; /insert image or /append image puts in the others.' : '/insert image or /append image puts it in the document.'));
    }
    paintPicBar();
    draw();
    await save();
  }
  function rejectPicture(m) {
    const i = chat.messages.indexOf(m);
    if (i < 0) return;
    chat.messages.splice(i, 1);
    S.touched = true;
    if (S.pictureUrls.has(m)) { URL.revokeObjectURL(S.pictureUrls.get(m)); S.pictureUrls.delete(m); }
    setStatus('Picture rejected. /insert image now uses the pictures that are left (or the set before).');
    draw();
    save();
  }
  /** A changed picture: switch between "only the painted part changed" and the model's whole picture. */
  function swapWhole(m) {
    const P = m.picture;
    const o = { blob: P.blob, mime: P.mime };
    P.blob = P.whole.blob; P.mime = P.whole.mime; P.whole = o; P.blended = !P.blended;
    if (S.pictureUrls.has(m)) { URL.revokeObjectURL(S.pictureUrls.get(m)); S.pictureUrls.delete(m); }
    draw();
  }

  // ---------- the chat into the document ----------
  const BLOCK_START = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|!\[)/;
  const labelled = (who, text) => (BLOCK_START.test(text) ? `**${who}:**\n\n${text}` : `**${who}:** ${text}`);
  async function putChat(atEnd, n) {
    const isRemote = !ed && !!ctx.remoteInsert;
    if (isRemote) {
      if (!ctx.isRemoteConnected?.()) { toast('No editor tab is connected for this project.', 'error'); return; }
    } else {
      if (!ed || !ctx.rel) { toast('Open a document first.', 'error'); return; }
      if (ctx.locked && ctx.locked()) { toast('This document is locked.'); return; }
    }
    const users = chat.messages.map((x, i) => (x.role === 'user' ? i : -1)).filter((i) => i >= 0);
    if (!users.length) { setStatus('Nothing to put in the document yet: the chat is empty.', true); return; }
    const from = n && n < users.length ? users[users.length - n] : 0;
    const parts = [];
    try {
      for (const m of chat.messages.slice(from)) {
        if (m.waiting) continue;
        if (m.picture) {
          parts.push(labelled('AI', m.picture.blob && ctx.rel ? (await pictureMarkdown(m)).md : `[picture: ${m.picture.description || ''}]`));
          continue;
        }
        parts.push(labelled(m.role === 'user' ? 'Me' : 'AI', m.content.trim()));
      }
    } catch (e) { toast(e.message, 'error'); return; }
    const turns = n && n < users.length ? n : users.length;
    if (isRemote) {
      const res = await ctx.remoteInsert(parts.join('\n\n'), !!atEnd);
      if (res?.ok) {
        const target = res.docTitle ? `"${res.docTitle}"` : 'the document';
        toast(`${turns === users.length ? 'The whole chat' : `The last ${turns} turn${turns === 1 ? '' : 's'}`} ${atEnd ? 'added at the end of' : 'inserted into'} ${target}.`);
      } else {
        toast(res?.reason || 'Could not insert into the editor tab.', 'error');
      }
      return;
    }
    putInDocument(ed, parts.join('\n\n'), atEnd);
    ctx.changed();
    toast(`${turns === users.length ? 'The whole chat' : `The last ${turns} turn${turns === 1 ? '' : 's'}`} ${atEnd ? 'added at the end of' : 'inserted at the cursor in'} the document.`);
  }

  // ---------- select text in the chat → Insert in doc ----------
  function chatSelection() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!list.contains(r.commonAncestorContainer)) return null;
    const text = sel.toString().trim();
    return text ? { text, rect: r.getBoundingClientRect() } : null;
  }
  function onSelection() {
    if (standalone || !ed) return;
    const s = chatSelection();
    if (!s) { insertPop.classList.add('hidden'); return; }
    insertPop.classList.remove('hidden');
    const w = insertPop.offsetWidth || 150;
    const top = Math.min(innerHeight - 60, s.rect.bottom + 12);
    insertPop.style.top = `${top}px`;
    insertPop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, (s.rect.left + s.rect.right) / 2 - w / 2))}px`;
  }
  document.addEventListener('selectionchange', onSelection);
  function insertSelection() {
    const s = chatSelection();
    if (!s) return;
    if (!ed || !ctx.rel) { toast('Open a document first.', 'error'); return; }
    if (ctx.locked && ctx.locked()) { toast('This document is locked.'); return; }
    putInDocument(ed, s.text, false);
    ctx.changed();
    getSelection().removeAllRanges();
    insertPop.classList.add('hidden');
    toast('Inserted in the document. The chat stays open.');
  }

  // ---------- the model ----------
  function pickModel() {
    // the collections open and close; the search finds any other OpenRouter model (text models only)
    choose({ title: 'Chat model', current: S.model, onPick: setModel, filter: (m) => m.text_only !== false });
  }
  async function setModel(id) { S.model = id; await kvSet('chat_model', id); paintModel(); toast(`Chat model: ${id}`); }

  // ---------- saving (the desktop's format) ----------
  /** Save when something changed: a reopened chat that was only read is left as it was (its time and Drive copy too). */
  function saveIfChanged() { return chat.messages.length && (!chat.reopened || S.touched) ? save() : Promise.resolve(); }
  async function save() {
    try {
      if (await saveChatToDisk(chat, S.model)) {
        S.saved = true;
        requestSync();
      }
    } catch (e) { toast(`The chat could not be saved: ${e.message}`, 'error'); }
  }

  // ---------- closing ----------
  function close(reason) {
    if (!openNow) return;
    if (S.run) S.run.stop();
    openNow = null;
    closeGallery();
    if (!standalone && reason !== 'back' && layer) popLayer(layer);
    document.removeEventListener('selectionchange', onSelection);
    if (!standalone) {
      document.body.classList.remove('chat-on');
      el.remove(); insertPop.remove();
    } else if (prevTitle != null) {
      document.title = prevTitle;
    }
    for (const u of S.pictureUrls.values()) URL.revokeObjectURL(u);
    saveIfChanged();
    if (ctx.onRemoteChange) ctx.onRemoteChange(null);
    if (opts.onClose) opts.onClose();
    if (standalone && reason !== 'leave') {
      window.close();
      // If browser blocks closing a non-script-opened tab, return to the project cleanly
      if (!window.closed) go(ctx.pid ? `#/write/${encodeURIComponent(ctx.pid)}` : '#/');
    }
  }
}

export function closeChat() { if (openNow) openNow.close(); }

/** Mount AI Chat as a standalone full-tab screen for `#/chat/<pid>` (B3.4 / T4.5). */
export function mountStandaloneChat(root, pid = '') {
  closeChat();
  const cleanPid = String(pid || '').trim();
  const bridge = cleanPid && typeof BroadcastChannel === 'function' ? new BroadcastChannel('kalamo-chat-bridge') : null;
  const remote = { connected: false, rel: '', docTitle: '', locked: false };
  const pending = new Map();
  let onStateChange = null;
  let cleaned = false;

  const badgeDot = h('span', { class: 'desk-chat-bridge-dot', 'aria-hidden': 'true' }, '○');
  const badgeText = h('span', {
    class: 'desk-chat-bridge-text',
    style: { overflow: 'hidden', textOverflow: 'ellipsis' },
  }, 'Standalone (Copy mode)');
  const bridgeBadge = h('span', {
    class: 'desk-chat-bridge-badge',
    role: 'status',
    'aria-live': 'polite',
    dataset: { connected: 'false', locked: 'false' },
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '5px',
      maxWidth: '280px',
      height: '28px',
      padding: '0 10px',
      borderRadius: '14px',
      border: '1px solid var(--line-strong)',
      background: 'var(--bg)',
      color: 'var(--muted)',
      fontSize: '.75rem',
      fontWeight: '500',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      flex: '0 1 auto',
    },
  }, badgeDot, ' ', badgeText);

  function paintBadge() {
    bridgeBadge.dataset.connected = String(!!remote.connected);
    bridgeBadge.dataset.locked = String(!!(remote.connected && remote.locked));
    bridgeBadge.classList.toggle('is-connected', !!remote.connected);
    bridgeBadge.classList.toggle('is-locked', !!(remote.connected && remote.locked));
    if (!remote.connected) {
      badgeDot.textContent = '○';
      badgeDot.style.color = 'var(--muted)';
      badgeText.textContent = 'Standalone (Copy mode)';
      bridgeBadge.style.borderColor = 'var(--line-strong)';
      bridgeBadge.style.color = 'var(--muted)';
      bridgeBadge.title = 'No editor tab is connected for this project. Replies can be copied.';
    } else if (remote.locked) {
      badgeDot.textContent = '●';
      badgeDot.style.color = '#d97706';
      badgeText.textContent = 'Connected (Locked)';
      bridgeBadge.style.borderColor = '#d9770666';
      bridgeBadge.style.color = 'var(--text)';
      bridgeBadge.title = remote.docTitle
        ? `Connected to "${remote.docTitle}" (locked in editor tab)`
        : 'Connected to editor tab (document is locked)';
    } else if (remote.docTitle) {
      badgeDot.textContent = '●';
      badgeDot.style.color = '#16a34a';
      badgeText.textContent = `Connected to "${remote.docTitle}"`;
      bridgeBadge.style.borderColor = '#16a34a66';
      bridgeBadge.style.color = 'var(--text)';
      bridgeBadge.title = `Connected to "${remote.docTitle}" — replies and /insert go straight into the editor tab`;
    } else {
      badgeDot.textContent = '●';
      badgeDot.style.color = '#16a34a';
      badgeText.textContent = 'Connected (No document)';
      bridgeBadge.style.borderColor = '#16a34a66';
      bridgeBadge.style.color = 'var(--text)';
      bridgeBadge.title = 'Connected to editor tab (open a document in the editor tab to insert)';
    }
  }

  function pingEditor() {
    if (!bridge || cleaned || !cleanPid) return;
    try { bridge.postMessage({ type: 'ping', pid: cleanPid }); } catch { /* ignore */ }
  }

  function sendInsertToEditor(text, atEnd = false) {
    if (!bridge || cleaned || !cleanPid) {
      return Promise.resolve({ ok: false, docTitle: '', reason: 'Cross-tab bridge is unavailable.' });
    }
    const reqId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(reqId);
        resolve({ ok: false, docTitle: remote.docTitle || '', reason: 'Editor tab did not respond.' });
      }, 3000);
      pending.set(reqId, { resolve, timer });
      try {
        bridge.postMessage({ type: 'insert', pid: cleanPid, reqId, text: String(text || ''), atEnd: !!atEnd });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(reqId);
        resolve({ ok: false, docTitle: '', reason: err?.message || 'Could not reach the editor tab.' });
      }
    });
  }

  if (bridge) {
    bridge.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || msg.pid !== cleanPid) return;
      if (msg.type === 'pong') {
        const prevConnected = remote.connected;
        const prevLocked = remote.locked;
        remote.connected = true;
        remote.rel = String(msg.rel || '');
        remote.docTitle = String(msg.docTitle || '');
        remote.locked = !!msg.locked;
        paintBadge();
        if (!prevConnected || prevLocked !== remote.locked) onStateChange?.(remote);
      } else if (msg.type === 'editor-closed') {
        const wasConnected = remote.connected;
        remote.connected = false;
        remote.rel = '';
        remote.docTitle = '';
        remote.locked = false;
        paintBadge();
        if (wasConnected) onStateChange?.(remote);
      } else if (msg.type === 'insert-result' && msg.reqId && pending.has(msg.reqId)) {
        const entry = pending.get(msg.reqId);
        pending.delete(msg.reqId);
        clearTimeout(entry.timer);
        entry.resolve({
          ok: !!msg.ok,
          docTitle: String(msg.docTitle || remote.docTitle || ''),
          reason: String(msg.reason || ''),
        });
      }
    };
  }

  function cleanupBridge() {
    if (cleaned) return;
    cleaned = true;
    onStateChange = null;
    window.removeEventListener('focus', pingEditor);
    window.removeEventListener('pagehide', cleanupBridge);
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, docTitle: '', reason: 'Chat tab closed.' });
    }
    pending.clear();
    if (bridge) {
      try { bridge.close(); } catch { /* ignore */ }
    }
  }

  paintBadge();
  window.addEventListener('focus', pingEditor);
  window.addEventListener('pagehide', cleanupBridge);
  setLeave(cleanupBridge);

  const ctx = {
    pid: cleanPid,
    rel: null,
    editor: null,
    currentText: () => '',
    changed: () => {},
    locked: () => false,
    remoteInsert: sendInsertToEditor,
    isRemoteConnected: () => remote.connected,
    onRemoteChange: (fn) => { onStateChange = typeof fn === 'function' ? fn : null; },
  };
  pingEditor();
  return openChat(ctx, { standalone: true, host: root, bridgeBadge, onClose: cleanupBridge });
}
