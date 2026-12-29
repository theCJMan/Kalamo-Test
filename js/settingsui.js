// Settings (otter-20, docs/MOBILE_SETTINGS.md): a top page of groups with a search box; Start & storage, Appearance,
// Writing and language, AI & keys, About & help, each on its own page; prompts and model collections.
// Prompts and collections are the library's own (.kalamo/ai): edited here, they change on the desktop too.
import { h, icon, toast, ask, sheet, button, confirmSheet, go, setLeave, varHints, isDoc, getSettingsBack } from './util.js';
import * as ai from './ai.js';
import * as sync from './sync.js';
import * as vfs from './vfs.js';
import { provider, providerFor, cloudFolder, takeAfterSignIn } from './storage.js';
import { CONFIG } from './config.js';
import { kvSet, kvGet, storageMode, getKey, setKey, clearKey, keyHow, getProviderKey, setProviderKey, clearProviderKey, configuredProviders, textSize, applyLook, applyMode, modeAllows, modeKey, MODE_INFO, googleClientId, importModel, pictureModel, IMPORT_MODEL, PICTURE_MODEL,
  SCHEMES, TEXT_SIZES, UI_SCALES, uiScale, UI_MODES, uiMode, EDITOR_FONTS, editorFont, editorFontSize, autosaveSeconds, safetyMinutes, WEB_PICTURE_MODES, webPictures,
  PROMPT_ORDERS, promptOrder, SELECTION_BAR_MODES, selectionBar, superSearchOn, SUPERSEARCH_EMBED_MODELS, SUPERSEARCH_RERANK_MODELS, superSearchEmbedModel, superSearchRerankModel,
  SPELL_LANGS, DICTATION_MODES, dictationMode, spokenPunctOn, speechLang, VOICE_MODEL, voiceModel, READ_ALOUD_MODES, readAloudMode, readVoice, READ_RATES, readRate, speakModel, aiVoice, aiReadLangs,
  scheme, startView, multiLibraryOn, spellcheckOn, spellLang, chatModel, chatContext, resetSettings, TOOLS, toolOn, OPTIONAL_TOOLBAR_TOOLS, optionalToolOn } from './settings.js';
import { activeLibrary } from './libraries.js';
import { AI_VOICES, SPEAK_PRESETS } from './tts_ai.js';
import { sampleTextForLang, SORTED_LANGUAGES } from './lang_detect.js';
import { loadVoiceCatalog, listInstalledPacks, isPackInstalled, totalInstalledBytes, downloadVoicePack, deleteVoicePack, importLocalVoicePack } from './voice_packs.js';
import { readAloud } from './readaloud.js';
import { startSignIn } from './oauth.js';
import { chooseCloudFolder, useCloudFolder, OTHER_CLOUDS } from './setup.js';
import { checkForUpdate, currentVersionLabel } from './update.js';
import { pickModel } from './modelpick.js';
import { isDesktopViewport } from './desktop_shell.js';
import * as localfs from './localfs.js';
import {
  downloadBackupZip,
  restoreBackupZip,
  isBackupFolderSupported,
  getBackupFolderName,
  hasBackupFolder,
  pickBackupFolder,
  clearBackupFolder,
} from './backup_zip.js';
import * as ent from './entitlement.js';
import { openShortcutsDialog } from './shortcuts.js';
import { isTestChannel } from './auth_gate.js';
import {
  mountPromptLibraryContent,
  mountModelCollectionsContent,
  openPromptLibraryDialog,
  openModelCollectionsDialog,
} from './ai_dialogs.js';

const devWord = () => (isDesktopViewport() ? 'computer' : 'phone');
const devText = (s) => (isDesktopViewport() ? String(s).replace(/\bphone\b/gi, (m) => (m[0] === 'P' ? 'Computer' : 'computer')) : s);
let ctrlSeq = 0;
let activeDesktopSave = null;

function page(root, titleText, back, ...content) {
  root.replaceChildren(h('div', { class: 'screen' },
    h('header', { class: 'bar' }, h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Back', onclick: () => go(back) }, icon('back')), h('h1', {}, titleText)),
    h('main', { class: 'content' }, ...content)));
}
// Prompts and collections save by themselves (owner: no Save buttons): a moment after typing stops, when a field is
// left or a choice changes, and when the page is left (the Back arrow or the phone's Back). A line under the title
// says Saved, or what is missing (then nothing is saved until it is fixed). Lists wait for the last save.
let saving = Promise.resolve();
function autosave(run, line, { useGlobalLeave = true } = {}) {
  let timer = 0, pending = false;
  const now = () => {
    clearTimeout(timer);
    if (!pending) return saving;
    pending = false;
    saving = saving.then(async () => {
      try { await run(); line.textContent = 'Saved.'; line.classList.remove('bad'); }
      catch (e) { line.textContent = `Not saved: ${e.message}`; line.classList.add('bad'); }
    });
    return saving;
  };
  const soon = () => { pending = true; clearTimeout(timer); timer = setTimeout(now, 700); };
  const watch = (...els) => els.forEach((el) => {
    el.addEventListener('input', soon);
    el.addEventListener('change', () => { soon(); now(); });
    el.addEventListener('blur', now);
  });
  if (useGlobalLeave) setLeave(now);
  return { soon, now, watch };
}
const saveLine = (text) => h('p', { class: 'save-line', role: 'status', 'aria-live': 'polite' }, text);

const item = (label, sub, onclick, right) => h('button', { type: 'button', class: 'item', onclick },
  h('div', { class: 't' }, h('b', {}, label), sub ? h('span', {}, sub) : null), right === undefined ? icon('chevron') : right);
const seg = (options, value, onPick) => {
  const el = h('div', { class: 'seg', role: 'radiogroup' });
  const paint = (v) => el.replaceChildren(...options.map(([k, label]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(k === v), class: k === v ? 'on' : '', onclick: async () => { await onPick(k); paint(k); if (isDesktopViewport() && activeDesktopSave) activeDesktopSave(); } }, label)));
  paint(value);
  return el;
};

// The prompt library could not be loaded: say why on the page (it used to stay on Settings without a word).
async function libraryOrSay(root) {
  try { await ai.loadLibrary(); return true; } catch (e) {
    page(root, 'Prompts', '#/settings/ai', h('div', { class: 'empty' }, h('b', {}, 'The prompts could not be loaded'), h('p', { class: 'muted small' }, e.message)));
    return false;
  }
}

// ---------- the settings pages (otter-20, docs/MOBILE_SETTINGS.md) ----------
// A short top page of groups (each row: icon, name, what is set now) with a search box; each group opens its own page
// (the phone's Back returns). The groups follow the desktop's Settings where the setting is the same. A choice applies
// at once (no Save button), as on the desktop.
const GROUPS = [
  { id: 'folders', section: 'library', icon: 'cloud', name: 'Folders & Reset', words: 'folders storage sync google drive onedrive dropbox account sign out reset folder client id backup restore zip' },
  { id: 'look', section: 'library', icon: 'grid', name: 'Appearance', words: 'appearance colour color scheme theme dark light walnut sand contrast forest lavender sky text size' },
  { id: 'writing', section: 'library', icon: 'edit', name: 'Writing and language', words: 'writing language spell check spelling dictionary save saving autosave font size dictation microphone read aloud' },
  { id: 'ai', section: 'library', icon: 'key', name: 'AI & keys', words: 'ai key openrouter direct provider openai anthropic claude google gemini xai grok chat model memory prompts collections photos scans pictures picture model' },
  { id: 'start', section: 'global', icon: 'phone', name: 'Start', words: 'start open last project projects page' },
  { id: 'libraries', section: 'global', icon: 'folder', name: 'Libraries', words: 'libraries multiple library work personal binder switcher' },
  { id: 'license', section: 'global', icon: 'key', name: 'Licence & Plan', words: 'licence license plan commercial tier com pro enterprise key activate school company organization' },
  { id: 'about', section: 'global', icon: 'book', name: 'About & help', words: 'about help version update home screen install guide manual privacy counted goatcounter' },
];
// every setting by name, for the search box: [words shown, group]
const SEARCH = [
  ['Storage', 'folders'], ['Sync now', 'folders'], ['Account (sign in or out)', 'folders'], ['Google client ID', 'folders'], ['Backup & Restore (ZIP)', 'folders'], ['Reset library to defaults', 'folders'],
  ['Colour scheme', 'look'], ['Text size', 'look'],
  ['Spell check', 'writing'], ['Spelling language', 'writing'], ['Saving', 'writing'], ['Fonts', 'writing'], ['Dictation and reading aloud', 'writing'],
  ['OpenRouter key', 'ai'], ['Direct AI provider keys', 'ai'], ['Chat model', 'ai'], ['Chat memory', 'ai'], ['Prompts', 'ai'], ['Model collections', 'ai'], ['Reading photos and scans', 'ai'], ['Picture model', 'ai'],
  ['Start with', 'start'],
  ['Multiple Libraries', 'libraries'],
  ['Licence & Plan (Com 0–4)', 'license'], ['Register / sync licence', 'license'], ['Activate licence key', 'license'],
  ['Check for updates', 'about'], ['Add to the home screen', 'about'], ['User guide', 'about'], ['What Kalamo counts', 'about'], ['Privacy: where the key stays', 'about'],
];
const LANG_NAME = Object.fromEntries(SPELL_LANGS);
const groupOf = (id) => GROUPS.find((g) => g.id === id);

// Desktop Settings groups & search (>= 960px): 1:1 parity with live Kalamo Desktop (kalamo/static/js/settingsdlg.js).
// Phone (< 960px) continues to use GROUPS & SEARCH above for 100% backwards-compatibility.
const DESKTOP_GROUPS = [
  { id: 'mode', section: 'library', icon: 'spark', name: 'Mode & Tools', words: 'mode novice writer scientist book master extra tools math mathematics science physical sciences graphs diagrams drawing excalidraw' },
  { id: 'folders', section: 'library', icon: 'cloud', name: 'Folders & Reset', words: 'folders local folder disk backup folder storage sync cloud google drive onedrive dropbox account sign out reset client id' },
  { id: 'look', section: 'library', icon: 'grid', name: 'Appearance', words: 'appearance colour color scheme theme dark light walnut sand contrast forest lavender sky interface size zoom scale text size' },
  { id: 'write', section: 'library', icon: 'edit', name: 'Writing and saving', words: 'writing saving default font size autosave safety copy download internet pictures git github sync' },
  { id: 'ai', section: 'library', icon: 'key', name: 'AI & Keys', words: 'ai keys openrouter direct provider openai anthropic claude google gemini xai grok prompt order slash selection bar chat model memory earlier messages pdf import picture model super search prompts collections' },
  { id: 'language', section: 'library', icon: 'speaker', name: 'Language', words: 'language dictation microphone speech voice model read aloud computer voice reading speed ai voice spell check spelling dictionary' },
  { id: 'start', section: 'global', icon: 'flash', name: 'Start', words: 'start open last project projects page new project install desktop app pwa' },
  { id: 'libraries', section: 'global', icon: 'folder', name: 'Libraries', words: 'libraries multiple library work personal binder switcher' },
  { id: 'license', section: 'global', icon: 'key', name: 'Licence & Plan', words: 'licence license plan commercial tier com pro enterprise key activate school company organization' },
  { id: 'about', section: 'global', icon: 'book', name: 'About & Help', words: 'about help version update guide manual privacy counted goatcounter keyboard shortcuts hotkeys keybindings' },
];
const DESKTOP_ALIASES = {
  writing: 'write',
  spell: 'language',
  spelling: 'language',
  voice: 'language',
  dictation: 'language',
  read: 'language',
  lang: 'language',
  tools: 'mode',
  keys: 'ai',
  supersearch: 'ai',
  reset: 'folders',
  cloud: 'folders',
  manuals: 'about',
};
const DESKTOP_ALIAS_SUBTABS = {
  tools: 'tools',
  folders: 'folders',
  cloud: 'cloud',
  reset: 'reset',
  keys: 'keys',
  supersearch: 'supersearch',
  voice: 'dictation',
  dictation: 'dictation',
  read: 'read',
  spell: 'spelling',
  spelling: 'spelling',
  manuals: 'manuals',
};
const VALID_DESKTOP_SUBTABS = {
  mode: ['mode', 'tools'],
  folders: ['folders', 'cloud', 'reset'],
  ai: ['prompts', 'keys', 'supersearch'],
  language: ['dictation', 'read', 'spelling'],
  about: ['about', 'manuals'],
};
const desktopGroupOf = (id) => {
  const mapped = DESKTOP_ALIASES[id] || id;
  return DESKTOP_GROUPS.find((g) => g.id === mapped);
};
const DESKTOP_SEARCH = [
  ['Mode (Novice / Writer / Scientist / Book Master)', 'mode', 'mode'], ['Extra Tools', 'mode', 'tools'], ['Mathematics (/math, /drawgraph)', 'mode', 'tools'], ['Physical Sciences (/science, /sciguide)', 'mode', 'tools'], ['Graphs & Diagrams', 'mode', 'tools'], ['Drawing (Excalidraw)', 'mode', 'tools'], ['Chapter pipeline button', 'mode', 'tools'], ['Worksheet button', 'mode', 'tools'],
  ['PC Local Folder', 'folders', 'folders'], ['Backup Folder', 'folders', 'folders'], ['Storage & Cloud Sync', 'folders', 'cloud'], ['Sync now', 'folders', 'cloud'], ['Account (sign in or out)', 'folders', 'cloud'], ['Google client ID', 'folders', 'cloud'], ['Reset library to defaults', 'folders', 'reset'],
  ['Colour scheme', 'look'], ['Interface size (App Zoom)', 'look'], ['Text size', 'look'],
  ['Default font for new documents', 'write'], ['Default font size for new documents', 'write'], ['Autosave after typing stops', 'write'], ['Safety copy', 'write'], ['Download Internet Pictures', 'write'], ['Git & GitHub sync', 'write'],
  ['Order of the "/" list', 'ai', 'prompts'], ['Prompts under a selection', 'ai', 'prompts'], ['Chat: default model', 'ai', 'prompts'], ['Chat: earlier messages', 'ai', 'prompts'], ['Importing PDFs: model for pages without text', 'ai', 'prompts'], ['Picture model', 'ai', 'prompts'], ['Prompts', 'ai', 'prompts'], ['Model collections', 'ai', 'prompts'], ['OpenRouter key', 'ai', 'keys'], ['Direct AI provider keys', 'ai', 'keys'], ['Super Search', 'ai', 'supersearch'], ['Embedding model', 'ai', 'supersearch'], ['Reranking model (optional)', 'ai', 'supersearch'],
  ['Dictation (microphone buttons)', 'language', 'dictation'], ['Dictation language', 'language', 'dictation'], ['AI dictation: model', 'language', 'dictation'], ['Read aloud', 'language', 'read'], ['Computer voice', 'language', 'read'], ['Reading speed', 'language', 'read'], ['AI voice: model', 'language', 'read'], ['AI voice', 'language', 'read'], ['Spell check while typing', 'language', 'spelling'], ['Spelling language', 'language', 'spelling'],
  ['Start Kalamo with', 'start'], ['Install desktop app', 'start'],
  ['Multiple Libraries', 'libraries'],
  ['Licence & Plan (Com 0–4)', 'license'], ['Register / sync licence', 'license'], ['Activate licence key', 'license'],
  ['Check for updates', 'about', 'about'], ['Keyboard shortcuts', 'about', 'about'], ['What Kalamo counts', 'about', 'about'], ['Privacy: where the key stays', 'about', 'about'],
  ['User Guide (with screenshots)', 'about', 'manuals'], ['Quick Start & Download Steps', 'about', 'manuals'], ["What's New (Changelog)", 'about', 'manuals'], ['Spell Check & Mobile/PWA Guide', 'about', 'manuals'],
];

// the drawing tool (Excalidraw) on this phone/computer (lion test round F4): shown in Writing, fetched in the background
async function paintDrawState(row, text) {
  const { drawingToolHere, drawingToolProgress } = await import('./draw.js');
  const span = row.querySelector('.t span');
  if (text) { span.textContent = text; return; }
  const p = drawingToolProgress();
  span.textContent = p ? `Downloading… ${p.total ? Math.round(p.done / p.total * 100) : 0}%`
    : (await drawingToolHere()) ? `On this ${devWord()}: drawing works offline too.` : `Not downloaded yet (about 8 MB, the first time Drawing is used). ${isDesktopViewport() ? 'Click' : 'Tap'} to download it now.`;
}
async function getDrawingTool(row) {
  const { drawingToolHere, fetchDrawingTool } = await import('./draw.js');
  if (await drawingToolHere()) { paintDrawState(row); return; }
  if (!navigator.onLine) { paintDrawState(row, 'Not downloaded yet: it needs the internet.'); return; }
  fetchDrawingTool((done, total) => { if (row.isConnected && total) paintDrawState(row, `Downloading… ${Math.round(done / total * 100)}%`); })
    .then(() => { toast(`The drawing tool is ready on this ${devWord()}.`); if (row.isConnected) paintDrawState(row); },
      (e) => { toast(`The drawing tool could not be downloaded (${e.message}).`, 'error'); if (row.isConnected) paintDrawState(row); });
}

// controls (big touch targets on phone; native desktop form controls on >= 960px)
function switchRow(label, sub, on, onToggle) {
  if (isDesktopViewport()) {
    const sw = h('span', { class: 'switch desk-switch', 'aria-hidden': 'true' }, h('i', {}));
    const row = h('button', { type: 'button', class: 'item set-switch desk-set-row desk-set-switch', role: 'switch', 'aria-checked': String(!!on) },
      h('div', { class: 't' }, h('b', {}, label), sub ? h('span', {}, sub) : null), sw);
    row.addEventListener('click', async () => {
      const v = row.getAttribute('aria-checked') !== 'true';
      row.setAttribute('aria-checked', String(v));
      await onToggle(v);
      if (activeDesktopSave) activeDesktopSave();
    });
    return row;
  }
  const sw = h('span', { class: 'switch', 'aria-hidden': 'true' }, h('i', {}));
  const row = h('button', { type: 'button', class: 'item set-switch', role: 'switch', 'aria-checked': String(!!on) },
    h('div', { class: 't' }, h('b', {}, label), sub ? h('span', {}, sub) : null), sw);
  row.addEventListener('click', async () => { const v = row.getAttribute('aria-checked') !== 'true'; row.setAttribute('aria-checked', String(v)); await onToggle(v); });
  return row;
}
function choiceRow(label, options, value, onPick, help) {
  if (isDesktopViewport()) {
    const id = `desk-choice-${++ctrlSeq}`;
    const sel = h('select', { id, class: 'desk-set-select', 'aria-label': label },
      ...options.map(([k, text]) => h('option', { value: k, selected: k === value }, devText(text))));
    sel.value = value;
    sel.addEventListener('change', async () => {
      value = sel.value;
      await onPick(value);
      if (activeDesktopSave) activeDesktopSave();
    });
    return h('div', { class: 'item desk-set-row desk-set-choice' },
      h('div', { class: 't' },
        h('label', { for: id, class: 'desk-set-label' }, label),
        help ? h('span', { class: 'desk-set-help' }, help) : null),
      sel);
  }
  const name = (v) => (options.find(([k]) => k === v) || [v, v])[1];
  const sub = h('span', {}, name(value));
  const row = h('button', { type: 'button', class: 'item set-choice' }, h('div', { class: 't' }, h('b', {}, label), sub), icon('chevron'));
  row.addEventListener('click', () => {
    let cur = value;
    const s = sheet({
      title: label,
      body: h('div', { class: 'set-radios', role: 'radiogroup', 'aria-label': label },
        help ? h('p', { class: 'note' }, help) : null,
        ...options.map(([k, text]) => h('button', { type: 'button', role: 'radio', class: `choice set-radio${k === cur ? ' picked' : ''}`, 'aria-checked': String(k === cur),
          onclick: async () => { cur = k; value = k; sub.textContent = name(k); await onPick(k); s.close('done'); } },
        h('i', { class: 'dot', 'aria-hidden': 'true' }), h('div', {}, h('b', {}, text))))),
    });
  });
  return row;
}
function stepperRow(label, sub, value, min, max, onSet) {
  const out = h('output', { class: 'set-num', 'aria-live': 'polite' }, String(value));
  const set = async (v) => { v = Math.max(min, Math.min(max, v)); out.textContent = String(v); value = v; minus.disabled = v <= min; plus.disabled = v >= max; await onSet(v); if (isDesktopViewport() && activeDesktopSave) activeDesktopSave(); };
  const minus = h('button', { type: 'button', class: 'icon-btn set-step', 'aria-label': `${label}: fewer`, onclick: () => set(value - 1), disabled: value <= min }, '−');
  const plus = h('button', { type: 'button', class: 'icon-btn set-step', 'aria-label': `${label}: more`, onclick: () => set(value + 1), disabled: value >= max }, '+');
  return h('div', { class: 'item set-stepper' }, h('div', { class: 't' }, h('b', {}, label), sub ? h('span', {}, sub) : null), h('div', { class: 'set-steps' }, minus, out, plus));
}
function textComboRow(label, help, value, optionsList, placeholder, onSave) {
  const id = `desk-combo-${++ctrlSeq}`;
  const listId = `${id}-list`;
  const inp = h('input', {
    id,
    type: 'text',
    class: 'desk-set-input',
    list: listId,
    value: value || '',
    placeholder: placeholder || '',
    autocomplete: 'off',
    'aria-label': label,
  });
  const dl = h('datalist', { id: listId }, ...optionsList.map((opt) => h('option', { value: opt })));
  let lastSaved = value || '';
  const commit = async () => {
    const v = inp.value.trim();
    if (v === lastSaved) return;
    lastSaved = v;
    await onSave(v);
    if (activeDesktopSave) activeDesktopSave();
  };
  inp.addEventListener('change', commit);
  inp.addEventListener('blur', commit);
  return h('div', { class: 'item desk-set-row desk-set-choice' },
    h('div', { class: 't' },
      h('label', { for: id, class: 'desk-set-label' }, label),
      help ? h('span', { class: 'desk-set-help' }, help) : null),
    inp, dl);
}
function numberInputRow(label, help, value, { min = 1, max = 120, allowEmpty = false, placeholder = '', datalist = null } = {}, onSave) {
  const id = `desk-num-${++ctrlSeq}`;
  const listId = datalist ? `${id}-list` : null;
  const inp = h('input', {
    id,
    type: 'number',
    class: 'desk-set-input desk-set-num',
    min: String(min),
    max: String(max),
    step: '1',
    value: value === '' || value == null ? '' : String(value),
    placeholder,
    ...(listId ? { list: listId } : {}),
    'aria-label': label,
  });
  const dl = datalist ? h('datalist', { id: listId }, ...datalist.map((opt) => h('option', { value: String(opt) }))) : null;
  let lastSaved = inp.value;
  const commit = async () => {
    const raw = inp.value.trim();
    if (raw === '' && allowEmpty) {
      if (lastSaved === '') return;
      lastSaved = '';
      await onSave('');
      if (activeDesktopSave) activeDesktopSave();
      return;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) {
      inp.value = lastSaved;
      toast(`Please enter a whole number from ${min} to ${max}.`, 'error');
      return;
    }
    const clean = String(Math.round(n));
    inp.value = clean;
    if (clean === lastSaved) return;
    lastSaved = clean;
    await onSave(allowEmpty ? clean : Number(clean));
    if (activeDesktopSave) activeDesktopSave();
  };
  inp.addEventListener('change', commit);
  inp.addEventListener('blur', commit);
  return h('div', { class: 'item desk-set-row desk-set-choice' },
    h('div', { class: 't' },
      h('label', { for: id, class: 'desk-set-label' }, label),
      help ? h('span', { class: 'desk-set-help' }, help) : null),
    inp, dl);
}
function buildSpellTryBox(desk) {
  const ta = h('textarea', {
    id: 'spell-try',
    class: 'spell-try',
    rows: desk ? '3' : '2',
    spellcheck: 'true',
    autocorrect: 'on',
    autocapitalize: 'sentences',
    placeholder: 'Type teh wrld and a space here',
  });
  ta.spellcheck = true;
  ta.setAttribute('spellcheck', 'true');
  ta.setAttribute('autocorrect', 'on');
  if (desk) ta.value = 'Try spell check here: teh wrld ';
  const setLang = (lang) => {
    if (lang) ta.setAttribute('lang', lang);
    else ta.removeAttribute('lang');
  };
  setLang(spellLang());
  const insertSampleBtn = desk ? button('Insert sample typo (teh wrld)', () => {
    const sample = 'This is teh wrld with a speling mistake. ';
    ta.focus();
    ta.value = sample;
    ta.setSelectionRange(sample.length, sample.length);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }, 'small spell-try-sample-btn') : null;
  const box = h('div', { class: 'set-pad spell-try-box' },
    desk
      ? h('div', { class: 'spell-try-head' },
        h('label', { class: 'note', for: 'spell-try' }, 'Try it: click inside and type teh wrld followed by a space.'),
        insertSampleBtn)
      : h('label', { class: 'note', for: 'spell-try' }, 'Try it: type teh and a space in this box.'),
    ta,
    h('p', { class: 'note' }, desk
      ? 'A red line under teh or wrld means Chrome\'s spell checker works. If you choose a specific Spelling language (such as en-ZA or Afrikaans) whose dictionary is not yet installed in Chrome, red lines will not appear until you add that language in Chrome → Settings → Languages → Spell check — or leave Spelling language on "As set in your browser".'
      : 'A red line under teh here means the phone\'s spell checker works. If it shows here but not in your documents, please tell us. No red line here: switch the spell checker on as above.'));
  return { box, textarea: ta, setLang };
}
function notifySpellChanged() {
  window.dispatchEvent(new CustomEvent('kalamo:spell-changed', {
    detail: { on: spellcheckOn(), lang: spellLang() },
  }));
}
function makeDeskSubtabs(tabsList, curSub, onPick, root, ariaLabel) {
  const bar = h('div', { class: 'desk-subtabs', role: 'tablist', 'aria-label': ariaLabel },
    ...tabsList.map(([tid, label]) => h('button', {
      type: 'button',
      role: 'tab',
      class: `desk-subtab${curSub === tid ? ' on' : ''}`,
      dataset: { subtab: tid },
      'aria-selected': String(curSub === tid),
      tabindex: curSub === tid ? '0' : '-1',
      onclick: () => { if (tid !== curSub && onPick) onPick(tid); },
    }, label)));
  bar.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const idx = tabsList.findIndex(([tid]) => tid === curSub);
    const nextIdx = e.key === 'Home' ? 0 : e.key === 'End' ? tabsList.length - 1 : (idx + d + tabsList.length) % tabsList.length;
    const nextId = tabsList[nextIdx][0];
    if (onPick) onPick(nextId);
    root?.querySelector?.(`.desk-subtab[data-subtab="${nextId}"]`)?.focus();
  });
  return bar;
}
function modePreviewSvg(num) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 60 38');
  svg.setAttribute('aria-hidden', 'true');
  const el = (tag, attrs) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  };
  // Outer window frame
  svg.append(el('rect', { x: 1, y: 1, width: 58, height: 36, rx: 4, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, opacity: 0.55 }));
  if (num === 1) {
    // Novice: clean centered single page
    svg.append(el('rect', { x: 16, y: 6, width: 28, height: 26, rx: 2, fill: 'currentColor', opacity: 0.12 }));
    svg.append(el('line', { x1: 20, y1: 12, x2: 40, y2: 12, stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
    svg.append(el('line', { x1: 20, y1: 17, x2: 38, y2: 17, stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', opacity: 0.7 }));
    svg.append(el('line', { x1: 20, y1: 22, x2: 34, y2: 22, stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', opacity: 0.7 }));
  } else if (num === 2) {
    // Writer: binder + toolbar + split writing page
    svg.append(el('rect', { x: 4, y: 4, width: 12, height: 30, rx: 1.5, fill: 'currentColor', opacity: 0.18 }));
    svg.append(el('rect', { x: 18, y: 4, width: 38, height: 5, rx: 1, fill: 'currentColor', opacity: 0.25 }));
    svg.append(el('rect', { x: 18, y: 11, width: 18, height: 23, rx: 1.5, fill: 'currentColor', opacity: 0.1 }));
    svg.append(el('rect', { x: 38, y: 11, width: 18, height: 23, rx: 1.5, fill: 'currentColor', opacity: 0.14 }));
    svg.append(el('line', { x1: 21, y1: 16, x2: 33, y2: 16, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round' }));
    svg.append(el('line', { x1: 41, y1: 16, x2: 53, y2: 16, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round' }));
  } else if (num === 3) {
    // Scientist: binder + STEM ribbon + formula/graph visual
    svg.append(el('rect', { x: 4, y: 4, width: 11, height: 30, rx: 1.5, fill: 'currentColor', opacity: 0.18 }));
    svg.append(el('rect', { x: 17, y: 4, width: 39, height: 6, rx: 1, fill: 'currentColor', opacity: 0.3 }));
    // Mini function curve graph inside right pane
    svg.append(el('path', { d: 'M21 29 Q29 12 37 22 T52 14', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
    svg.append(el('line', { x1: 20, y1: 31, x2: 53, y2: 31, stroke: 'currentColor', 'stroke-width': 1.1, opacity: 0.55 }));
    svg.append(el('line', { x1: 20, y1: 13, x2: 20, y2: 31, stroke: 'currentColor', 'stroke-width': 1.1, opacity: 0.55 }));
  } else {
    // Book Master: full 3-column studio (binder + split + AI chat + </> MD badge)
    svg.append(el('rect', { x: 4, y: 4, width: 10, height: 30, rx: 1.5, fill: 'currentColor', opacity: 0.2 }));
    svg.append(el('rect', { x: 16, y: 4, width: 27, height: 6, rx: 1, fill: 'currentColor', opacity: 0.3 }));
    svg.append(el('rect', { x: 16, y: 12, width: 13, height: 22, rx: 1.5, fill: 'currentColor', opacity: 0.12 }));
    svg.append(el('rect', { x: 30, y: 12, width: 13, height: 22, rx: 1.5, fill: 'currentColor', opacity: 0.12 }));
    svg.append(el('rect', { x: 45, y: 4, width: 11, height: 30, rx: 1.5, fill: 'currentColor', opacity: 0.25 }));
    svg.append(el('path', { d: 'M19 20 l-2 2 2 2 M24 20 l2 2 -2 2', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  }
  return svg;
}
const MODE_CARD_BADGES = {
  '1': ['Clean page', 'Core formatting', 'Basic AI'],
  '2': ['Split View', 'Tables', 'Chat & Export'],
  '3': ['Writer +', 'Maths & Science', 'Graphs & Drawing'],
  '4': ['All features', 'Markdown (</>)', 'All STEM Tools'],
};
function librarySuperSearchStats() {
  const entries = vfs.all();
  let docs = 0;
  let passages = 0;
  const projs = new Set();
  for (const e of entries) {
    if (!e || e.kind !== 'file' || typeof e.path !== 'string') continue;
    const parts = e.path.split('/');
    if (parts.length < 2 || parts.some((p) => p.startsWith('.'))) continue;
    if (!isDoc(e.path)) continue;
    docs += 1;
    projs.add(parts[0]);
    const txt = (e.text || '').trim();
    if (txt) {
      const blocks = txt.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
      passages += Math.max(1, blocks.length);
    }
  }
  return { docs, passages, projects: projs.size };
}
function computerVoiceRow() {
  const id = `desk-voice-${++ctrlSeq}`;
  const sel = h('select', { id, class: 'desk-set-select', 'aria-label': 'Computer voice' });
  const populate = () => {
    const cur = readVoice();
    const voices = (typeof window.speechSynthesis !== 'undefined' && window.speechSynthesis.getVoices)
      ? window.speechSynthesis.getVoices() : [];
    const opts = [['', 'Browser default']];
    for (const v of voices) {
      if (!v || !v.name) continue;
      opts.push([v.name, `${v.name}${v.lang ? ` (${v.lang})` : ''}`]);
    }
    if (cur && !opts.some(([k]) => k === cur)) opts.push([cur, cur]);
    sel.replaceChildren(...opts.map(([k, label]) => h('option', { value: k, selected: k === cur }, label)));
    sel.value = cur;
  };
  populate();
  if (typeof window.speechSynthesis !== 'undefined' && 'onvoiceschanged' in window.speechSynthesis) {
    const onChangeVoices = () => {
      if (!sel.isConnected) {
        window.speechSynthesis.removeEventListener('voiceschanged', onChangeVoices);
        return;
      }
      populate();
    };
    window.speechSynthesis.addEventListener('voiceschanged', onChangeVoices);
  }
  sel.addEventListener('change', async () => {
    await kvSet('read_voice', sel.value);
    if (activeDesktopSave) activeDesktopSave();
  });
  return h('div', { class: 'item desk-set-row desk-set-choice' },
    h('div', { class: 't' },
      h('label', { for: id, class: 'desk-set-label' }, 'Computer voice'),
      h('span', { class: 'desk-set-help' }, 'The voices installed on this computer.')),
    sel);
}
function buildDesktopInstallBlock(again) {
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return [
    heading('Desktop App Install'),
    list(installed
      ? infoRow('Installed as a desktop app', 'Kalamo opens from its own icon, like an app.')
      : item('Install Kalamo as Desktop App',
        window.__kalamoInstall
          ? 'Kalamo gets its own icon and opens like an app.'
          : 'In Chrome or Edge, click the Install icon in the address bar (or menu → Save and share → Install page as app).',
        async () => {
          const ev = window.__kalamoInstall;
          if (!ev) { toast('Use your browser\'s address bar or menu to install Kalamo as an app.'); return; }
          ev.prompt(); try { await ev.userChoice; } catch (e) { /* closed */ } window.__kalamoInstall = null; again();
        }, icon('plus'))),
  ];
}
const infoRow = (label, text) => h('div', { class: 'item set-info' }, h('div', { class: 't' }, h('b', {}, label), h('span', {}, text)));
const linkRow = (label, sub, url) => h('a', { class: 'item', href: url, target: '_blank', rel: 'noopener' }, h('div', { class: 't' }, h('b', {}, label), h('span', {}, sub)), icon('chevron'));
const list = (...rows) => h('div', { class: 'list' }, ...rows.filter(Boolean));
const heading = (text) => h('p', { class: 'group' }, text);

function summary(id) {
  const P = provider(), st = sync.getStatus(), k = getKey();
  switch (id) {
    case 'folders': return `${P ? P.label : `On this ${devWord()}`}${P && st.last ? ` · synced ${new Date(st.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`;
    case 'look': return `${devText((SCHEMES.find(([v]) => v === scheme()) || ['', 'Follow the phone'])[1]).replace(/ \(.*\)$/, '')} · ${TEXT_SIZES.find(([v]) => v === textSize())?.[1] || 'Medium'} text`;
    case 'writing': return `Spell check ${spellcheckOn() ? 'on' : 'off'}${spellLang() ? ' · ' + LANG_NAME[spellLang()] : ''}`;
    case 'ai': {
      const directN = configuredProviders(Object.keys(ai.getProviders())).length;
      const keySummary = k ? (directN ? `Key set · ${directN} direct` : 'Key set') : (directN ? `${directN} direct key${directN === 1 ? '' : 's'}` : 'No key yet');
      return `${keySummary} · chat: ${chatModel() || 'openrouter/free'}`;
    }
    case 'start': return `Starts with ${startView() === 'last' ? 'the last project' : 'Projects'}`;
    case 'libraries': return multiLibraryOn() ? 'Multiple Libraries on' : 'Single library (off)';
    case 'license': {
      const ls = ent.getLicenseState();
      if (ls.freeBetaMode && !ls.hasToken) return 'Free Early Access (all features unlocked)';
      return `${ls.tierInfo.code} — ${ls.tierInfo.name}${ls.payload?.org ? ` · ${ls.payload.org}` : ''}`;
    }
    case 'about': return `Version ${CONFIG.VERSION}`;
    default: return '';
  }
}

const secOpen = { library: true, global: true };

export function mountSettings(root, group) {
  if (isDesktopViewport()) {
    return mountDesktopSettingsPage(root, group);
  }
  if (group && groupOf(group)) return mountGroup(root, group);
  const q = h('input', { class: 'field-input set-search', type: 'search', placeholder: 'Search settings', 'aria-label': 'Search settings', autocomplete: 'off', enterkeyhint: 'search' });
  const makeGroupBtn = (g) => h('button', { type: 'button', class: 'item set-group', dataset: { group: g.id }, onclick: () => go(`#/settings/${g.id}`) },
    icon(g.icon), h('div', { class: 't' }, h('b', {}, g.name), h('span', {}, summary(g.id))), icon('chevron'));
  const makeConcertina = (secKey, label) => {
    const body = h('div', { class: `list set-sec-body${secOpen[secKey] ? '' : ' hidden'}` },
      ...GROUPS.filter((g) => g.section === secKey).map(makeGroupBtn));
    const btn = h('button', {
      type: 'button',
      class: `set-sec-toggle${secOpen[secKey] ? ' open' : ''}`,
      'aria-expanded': String(secOpen[secKey]),
      onclick: () => {
        secOpen[secKey] = !secOpen[secKey];
        btn.classList.toggle('open', secOpen[secKey]);
        btn.setAttribute('aria-expanded', String(secOpen[secKey]));
        body.classList.toggle('hidden', !secOpen[secKey]);
      },
    }, label);
    return h('div', { class: 'set-sec', dataset: { section: secKey } }, btn, body);
  };
  const rows = h('div', { class: 'set-groups' },
    makeConcertina('library', 'Library'),
    makeConcertina('global', 'Global'));
  const found = h('div', { class: 'list set-found', hidden: true });
  q.addEventListener('input', () => {
    const t = q.value.trim().toLowerCase();
    rows.hidden = !!t; found.hidden = !t;
    if (!t) return;
    const hits = SEARCH.filter(([w, g]) => w.toLowerCase().includes(t) || groupOf(g).words.includes(t));
    found.replaceChildren(...(hits.length ? hits.map(([w, g]) => h('button', { type: 'button', class: 'item', onclick: () => go(`#/settings/${g}`) },
      h('div', { class: 't' }, h('b', {}, w), h('span', {}, groupOf(g).name)), icon('chevron')))
      : [h('div', { class: 'empty' }, h('b', {}, 'No setting found'), 'Try another word, for example key, colour or sync.')]));
  });
  const testResetBtn = isTestChannel()
    ? h('div', { style: { marginTop: '18px' } },
        button('Reset Test App (Fresh Install)', async () => {
          const ok = await confirmSheet('Reset Kalamo Test?', 'This clears all local test settings, keys, and local projects on this phone so you can test a brand-new install from Screen 0. Cloud Drive files are NOT deleted.', { ok: 'Reset Test App', danger: true });
          if (!ok) return;
          try { sessionStorage.clear(); } catch (e) { /* ignore */ }
          try { localStorage.clear(); } catch (e) { /* ignore */ }
          try {
            if (indexedDB.databases) {
              const dbs = await indexedDB.databases();
              await Promise.all(dbs.map((d) => d.name && new Promise((res) => { const r = indexedDB.deleteDatabase(d.name); r.onsuccess = r.onerror = r.onblocked = res; })));
            } else {
              await new Promise((res) => { const r = indexedDB.deleteDatabase('kalamo'); r.onsuccess = r.onerror = r.onblocked = res; });
            }
          } catch (e) { /* ignore */ }
          location.replace(location.origin + location.pathname + '#/auth');
          location.reload();
        }, 'danger wide'))
    : null;
  page(root, 'Settings', getSettingsBack(), q, rows, found, testResetBtn,
    h('p', { class: 'note', style: { marginTop: '18px' } }, 'Kalamo Bhala mobile. Your writing is plain Markdown files, the same as on the desktop. The OpenRouter key and the Google, Microsoft or Dropbox sign-in stay on this phone.'));
  // back from Microsoft's or Dropbox's sign-in that was started from Storage: carry on with the folder chooser or saved folder switch
  const after = takeAfterSignIn();
  if (after.startsWith('choose:') && providerFor(after.slice(7))?.signedIn()) startStorage(root).pickFolder(providerFor(after.slice(7)));
  else if (after.startsWith('switch:') && providerFor(after.slice(7))?.signedIn()) {
    const Q = providerFor(after.slice(7));
    const sf = kvGet(Q.folderKey, null);
    if (sf?.id) startStorage(root).switchSavedFolder(Q, sf);
    else startStorage(root).pickFolder(Q);
  }
}

function buildGroupBody(root, id, { again, openSub = null, activeSubtab = null, setSubtab = null } = {}) {
  const desk = isDesktopViewport();
  const dev = devWord();
  let body = [];
  if (id === 'mode') {
    const drawState = h('button', { type: 'button', class: 'item set-info draw-state', onclick: () => getDrawingTool(drawState) },
      h('div', { class: 't' }, h('b', {}, `Drawing tool on this ${dev}`), h('span', {}, 'Checking…')));
    paintDrawState(drawState);
    const deskTools = [
      ['math', 'Mathematics (/math, /drawgraph)', 'Formulas, CAPS curricula templates, and function graph plotting.'],
      ['sci', 'Physical Sciences (/science, /sciguide)', 'Chemistry equations, units, Physical Sciences reference guide, and molecular structures.'],
      ['graph', 'Graphs & Diagrams', 'Function graphs, motion graphs, flowcharts and timelines.'],
      ['draw', 'Drawing (Excalidraw)', 'Sketches and callouts on photos.'],
    ];
    const curMode = String(uiMode() || '2');
    const activeInfo = MODE_INFO[curMode] || MODE_INFO['2'];
    const pickMode = async (v) => {
      await kvSet('ui_mode', v);
      const defaults = MODE_INFO[v]?.defaultTools;
      if (defaults) {
        for (const [k, on] of Object.entries(defaults)) {
          await kvSet('tools_' + k, on ? 'on' : 'off');
        }
      }
      applyMode();
      if (activeDesktopSave) activeDesktopSave();
      again();
    };
    const modeCards = UI_MODES.map(([v]) => {
      const info = MODE_INFO[v];
      const on = v === curMode;
      const badges = MODE_CARD_BADGES[v] || [];
      return h('button', {
        type: 'button',
        role: 'radio',
        class: `desk-mode-card${on ? ' on' : ''}`,
        dataset: { mode: v, modeKey: info.key },
        'aria-checked': String(on),
        tabindex: on ? '0' : '-1',
        onclick: () => { if (v !== curMode) pickMode(v); },
      },
      h('div', { class: 'desk-mode-card-top' },
        h('div', { class: 'desk-mode-visual', 'aria-hidden': 'true' }, modePreviewSvg(info.num)),
        h('div', { class: 'desk-mode-card-head' },
          h('div', { class: 'desk-mode-title-row' },
            h('span', { class: 'desk-mode-num' }, String(info.num)),
            h('b', { class: 'desk-mode-name' }, `Mode ${info.num} — ${info.name}`)),
          h('span', { class: 'desk-mode-tag' }, info.tag))),
      h('div', { class: 'desk-mode-badges' },
        ...badges.map((b) => h('span', { class: 'desk-mode-badge' }, b))));
    });
    const modeGrid = h('div', { class: 'desk-mode-cards', role: 'radiogroup', 'aria-label': 'Working mode' }, ...modeCards);
    modeGrid.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const idx = UI_MODES.findIndex(([v]) => v === curMode);
      const next = UI_MODES[(idx + d + UI_MODES.length) % UI_MODES.length][0];
      pickMode(next);
    });
    const featurePills = [
      ['Split View', modeAllows('split')],
      ['Tables', modeAllows('table')],
      ['Extra STEM Tools', toolOn('math') || toolOn('sci') || toolOn('graph') || toolOn('draw')],
      ['Markdown Source (</> MD)', modeAllows('markdown')],
    ];
    const modeDetail = h('div', { class: 'desk-mode-detail', 'aria-live': 'polite' },
      h('div', { class: 'desk-mode-detail-head' },
        h('b', {}, `Mode ${activeInfo.num} — ${activeInfo.name}`),
        h('span', { class: 'desk-mode-detail-tag' }, activeInfo.tag)),
      h('p', { class: 'desk-mode-detail-desc' }, activeInfo.desc),
      h('div', { class: 'desk-mode-pills' },
        ...featurePills.map(([label, on]) => h('span', { class: `desk-mode-pill ${on ? 'on' : 'off'}` },
          `${on ? '✓' : '—'} ${label}`))));
    const modeAllowsOptionalButtons = curMode === '3' || curMode === '4';
    const optionalRows = OPTIONAL_TOOLBAR_TOOLS.map(([k, label, sub]) => {
      const row = switchRow(label, sub, modeAllowsOptionalButtons && optionalToolOn(k), async (v) => {
        if (!modeAllowsOptionalButtons) {
          toast('Switch to Mode 3 (Scientist) or Mode 4 (Book Master) to enable this toolbar button.');
          again();
          return;
        }
        await kvSet('tools_' + k, v ? 'on' : 'off');
        applyMode();
      });
      if (!modeAllowsOptionalButtons) {
        row.setAttribute('aria-disabled', 'true');
        row.style.opacity = '0.55';
      }
      return row;
    });
    const extraToolsContent = [
      list(...deskTools.map(([k, label, sub]) => switchRow(label, sub, toolOn(k), async (v) => {
        await kvSet('tools_' + k, v ? 'on' : 'off');
        applyMode();
        if (k === 'draw' && v) await getDrawingTool(drawState);
      })), drawState),
      h('p', { class: 'note set-pad' }, 'Switched off, a kind of tool is left out of the toolbar and / list (Insert). Nothing in your documents changes.'),
      ...(desk ? [
        heading('Optional document bar buttons (Mode 3 & 4)'),
        list(...optionalRows),
        h('p', { class: 'note set-pad' }, modeAllowsOptionalButtons
          ? 'Tick to show Chapter pipeline or Worksheet buttons in the document bar. Both are always available via /chapter and /worksheet.'
          : 'Available in Mode 3 (Scientist) and Mode 4 (Book Master). You can still open both anytime with /chapter and /worksheet.'),
      ] : []),
    ];
    if (desk) {
      const curSub = ['mode', 'tools'].includes(activeSubtab) ? activeSubtab : 'mode';
      const subtabBar = makeDeskSubtabs([['mode', 'Mode'], ['tools', 'Extra Tools']], curSub, setSubtab, root, 'Mode and Extra Tools tabs');
      body = curSub === 'tools'
        ? [subtabBar, ...extraToolsContent]
        : [
          subtabBar,
          modeGrid,
          modeDetail,
          h('p', { class: 'note set-pad' }, 'Switching modes updates the workspace immediately and applies that mode\'s recommended Extra Tools. Nothing in your documents is ever deleted.'),
        ];
    } else {
      body = [
        heading('Mode'),
        modeGrid,
        modeDetail,
        heading('Extra Tools'),
        ...extraToolsContent,
      ];
    }
  } else if (id === 'folders') {
    const P = provider();
    const S = startStorage(root, again);
    const libName = activeLibrary()?.name || 'this library';
    const resetList = list(h('button', { type: 'button', class: 'item set-danger', onclick: async () => {
      if (!(await confirmSheet('Reset library settings to defaults?', 'The look, spelling, tools and AI choices for this library go back to how Kalamo starts. Global settings, your writing, storage, sign-ins and API keys stay.', { ok: 'Reset', danger: true }))) return;
      await resetSettings(); applyLook(); toast('Library settings reset.'); again();
    } }, h('div', { class: 't' }, h('b', {}, 'Reset library to defaults'), h('span', {}, 'Global settings, writing, storage and keys stay.'))));

    if (desk) {
      const curSub = ['folders', 'cloud', 'reset'].includes(activeSubtab) ? activeSubtab : 'folders';
      const subtabBar = makeDeskSubtabs([
        ['folders', 'Folders'],
        ['cloud', 'Cloud Sync'],
        ['reset', 'Reset'],
      ], curSub, setSubtab, root, 'Folders and Reset tabs');

      const tabBody = [];
      if (curSub === 'folders') {
        if (P) {
          const cf = cloudFolder();
          const cfName = cf?.name || cf?.path || '';
          tabBody.push(
            list(infoRow(
              'Cloud library',
              `Synced with ${P.label}${cfName ? ` (${cfName})` : ''}. Switch storage to Local under the Cloud Sync tab if you want a PC-only folder.`,
            )),
          );
        } else {
          const chooseLocalFolder = async () => {
            try {
              const res = await localfs.pickFolder();
              if (!res) return;
              toast(`Linked PC folder "${res.name}" (${res.pulled} files loaded).`);
              again();
            } catch (e) {
              if (e && e.name === 'AbortError') return;
              toast(e.message || 'Could not open folder.', 'error');
            }
          };
          const linked = localfs.isLocalFolderMode() && localfs.hasFolder();
          const folderSub = linked
            ? `Linked to "${localfs.folderName()}" (plain .md files on your PC).`
            : (localfs.isSupported()
              ? 'Link a folder on your PC (Chrome, Edge, Brave) to read and write plain Markdown files directly on disk.'
              : 'Direct PC folder access requires Chrome, Edge, or Brave. On Safari/Firefox, use Cloud Sync.');
          tabBody.push(
            heading('PC Local Folder (Direct Disk Storage)'),
            list(
              h('div', { class: 'item set-info' },
                h('div', { class: 't' }, h('b', {}, linked ? `Folder: ${localfs.folderName()}` : 'No PC folder linked'), h('span', {}, folderSub)),
                h('div', { style: { display: 'flex', gap: '6px', flex: 'none' } },
                  button(linked ? 'Change…' : 'Choose folder…', chooseLocalFolder, 'primary small', { disabled: !localfs.isSupported() }),
                  linked ? button('Refresh', async () => {
                    const res = await localfs.pullFromDisk();
                    if (res.ok) toast(`Refreshed ${res.count} file${res.count === 1 ? '' : 's'} from disk.`);
                    else if (res.reason === 'permission') {
                      const ok = await localfs.reconnectPermission();
                      if (ok) toast(`Reconnected "${localfs.folderName()}".`);
                    }
                  }, 'small') : null,
                  linked ? button('Disconnect', async () => {
                    await localfs.disconnectFolder();
                    toast('Local folder disconnected. Your files stay safe on disk.');
                    again();
                  }, 'ghost small') : null)),
            ),
          );
        }

        const bfSupported = isBackupFolderSupported();
        const bfName = getBackupFolderName();
        const bfSet = hasBackupFolder() && !!bfName;
        const chooseBackupFolder = async () => {
          try {
            const res = await pickBackupFolder();
            if (!res) return;
            toast(`Backup folder set to "${res.name}".`);
            if (activeDesktopSave) activeDesktopSave();
            again();
          } catch (e) {
            if (e && e.name === 'AbortError') return;
            toast(e.message || 'Could not choose backup folder.', 'error');
          }
        };
        const clearBackup = async () => {
          await clearBackupFolder();
          toast('Backup folder cleared.');
          if (activeDesktopSave) activeDesktopSave();
          again();
        };
        const bfSub = bfSet
          ? 'Project and library backups (.zip) are saved here.'
          : (bfSupported
            ? 'Project and library backups (.zip) are saved here. If left unset, Kalamo asks you to choose a folder the first time you click Back up.'
            : 'Direct backup folder access requires Chrome, Edge, or Brave. On Safari/Firefox, backups download as .zip files.');
        tabBody.push(
          heading('Backup Folder'),
          list(
            h('div', { class: 'item set-info desk-backup-folder-row' },
              h('div', { class: 't' },
                h('b', {}, bfSet ? `Backup folder: ${bfName}` : 'No backup folder set yet'),
                h('span', {}, bfSub)),
              h('div', { style: { display: 'flex', gap: '6px', flex: 'none' } },
                button(bfSet ? 'Change…' : 'Choose backup folder…', chooseBackupFolder, 'primary small', { disabled: !bfSupported }),
                bfSet ? button('Clear', clearBackup, 'ghost small') : null)),
          ),
        );
      } else if (curSub === 'cloud') {
        tabBody.push(
          S.desktopCloud,
        );
      } else {
        tabBody.push(
          heading('Reset'),
          resetList,
        );
      }

      body = [subtabBar, ...tabBody];
    } else {
      const restoreInput = h('input', {
        type: 'file',
        accept: '.zip,application/zip',
        style: { display: 'none' },
        onchange: async () => {
          const file = restoreInput.files && restoreInput.files[0];
          restoreInput.value = '';
          if (!file) return;
          const ok = await confirmSheet(
            'Restore library from backup?',
            `Restore files from "${file.name}" into "${libName}"? Files with identical content are skipped; differing files are updated. Nothing is deleted.`,
            { ok: 'Restore' },
          );
          if (!ok) return;
          try {
            const buf = await file.arrayBuffer();
            const res = await restoreBackupZip(buf);
            toast(`Restored ${res.restored} file${res.restored === 1 ? '' : 's'}${res.skipped ? ` (${res.skipped} skipped)` : ''}.`);
            again();
          } catch (e) {
            toast(e.message || 'Could not restore backup.', 'error');
          }
        },
      });
      body = [
        heading('Storage & Cloud Sync'),
        S.rows,
        heading('Library Backup & Restore (ZIP)'),
        list(
          item('Download library backup (.zip)', `Backs up all projects, notes, images and settings in "${libName}" into a single .zip file.`, async () => {
            try {
              const res = await downloadBackupZip();
              toast(`Downloaded ${res.filename} (${res.fileCount} file${res.fileCount === 1 ? '' : 's'}).`);
            } catch (e) {
              toast(e.message || 'Could not create backup.', 'error');
            }
          }, icon('insert')),
          item('Restore library from backup (.zip)…', `Restores projects, notes and images into "${libName}" from a .zip backup. Unchanged files are skipped.`, () => {
            restoreInput.click();
          }, icon('folder')),
        ),
        restoreInput,
        heading('Reset'),
        resetList,
      ];
    }
  } else if (id === 'start') {
    if (desk) {
      body = [
        heading('Start'),
        list(
          choiceRow('Start Kalamo with', [
            ['last', 'The project that was open last time'],
            ['projects', 'The Projects page'],
            ['new', 'A new project'],
          ], startView(), (v) => kvSet('start_view', v), 'What you see when you open Kalamo.')),
        ...buildDesktopInstallBlock(again),
      ];
    } else {
      body = [
        heading('Start'),
        list(
          choiceRow('Start with', [['projects', 'The Projects page'], ['last', 'The project that was open last time']], startView(), (v) => kvSet('start_view', v),
            'What you see when you open Kalamo.')),
      ];
    }
  } else if (id === 'libraries') {
    body = [
      heading('Libraries'),
      list(
        switchRow('Multiple Libraries', 'Enable managing separate libraries (e.g. Work & Personal) from the Projects page. Each library keeps its own settings, tools, AI keys, and Cloud Sync folder.', multiLibraryOn(), async (v) => {
          await kvSet('multi_library', v ? 'on' : 'off');
          window.dispatchEvent(new CustomEvent('kalamo:libraries-changed'));
        })),
    ];
  } else if (id === 'license') {
    const ls = ent.getLicenseState();
    const p = ls.payload;
    const prof = ent.getRegisteredProfile();
    const statusTitle = ls.hasToken
      ? `${ls.tierInfo.code} — ${ls.tierInfo.name}`
      : (ls.freeBetaMode ? 'Free Early Access' : 'Com 0 — Community (Free)');
    const details = [];
    if (ls.freeBetaMode && !ls.hasToken) {
      details.push('All features are unlocked for free during Early Access. You can register or activate a licence key now or later.');
    } else if (p) {
      const fullName = [p.name, p.surname].filter(Boolean).join(' ');
      if (fullName || p.email) details.push(`Licensed to: ${fullName ? `${fullName} (${p.email})` : p.email}`);
      if (p.org) details.push(`Organization: ${p.org}${p.contract ? ` · Contract ${p.contract}` : ''}`);
      if (ls.status === 'grace') details.push(`Expired ${p.exp} — ${ls.graceDaysLeft} grace day${ls.graceDaysLeft === 1 ? '' : 's'} remaining.`);
      else if (ls.status === 'expired') details.push(ls.reason || `Expired on ${p.exp}.`);
      else details.push(p.exp ? `Valid until ${p.exp} (offline verified).` : 'Perpetual licence (offline verified).');
      const gd = typeof ls.graceDays === 'number' ? ls.graceDays : (typeof p.grace === 'number' ? p.grace : 30);
      details.push(gd > 0 ? `Grace period: ${gd} day${gd === 1 ? '' : 's'}` : 'No grace period');
    } else {
      details.push(ls.tierInfo.summary);
    }

    // Register / Sync with Kalamo Portal card
    const regName = h('input', {
      type: 'text',
      class: 'field-input desk-lic-name',
      placeholder: 'First name',
      value: prof?.name || p?.name || '',
      autocomplete: 'given-name',
      'aria-label': 'First name',
    });
    const regSurname = h('input', {
      type: 'text',
      class: 'field-input desk-lic-surname',
      placeholder: 'Surname',
      value: prof?.surname || p?.surname || '',
      autocomplete: 'family-name',
      'aria-label': 'Surname',
    });
    const regEmail = h('input', {
      type: 'email',
      class: 'field-input desk-lic-email',
      placeholder: 'Email address (individual, company, or school)',
      value: prof?.email || p?.email || '',
      autocomplete: 'email',
      'aria-label': 'Email address',
    });
    const portalUrlInput = h('input', {
      type: 'url',
      class: 'field-input desk-lic-portal-url',
      placeholder: CONFIG.LICENSE_API_URL || 'https://kalamobhala.com/wp-json/kalamo/v1',
      value: ent.getPortalUrl(),
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'Portal server URL',
      onchange: async () => { await ent.setPortalUrl(portalUrlInput.value); },
    });
    const portalUrlDetails = h('details', { class: 'desk-lic-portal-adv', style: { marginTop: '6px' } },
      h('summary', { class: 'muted small', style: { cursor: 'pointer', userSelect: 'none' } }, 'Portal server URL (advanced / local testing)'),
      h('div', { style: { marginTop: '6px' } }, portalUrlInput),
    );
    const registerBtn = button('Register / Sync Licence', async () => {
      const emailVal = regEmail.value.trim();
      if (!emailVal || !emailVal.includes('@')) {
        toast('Enter a valid email address first.', 'error');
        return;
      }
      registerBtn.disabled = true;
      const savedUrl = await ent.setPortalUrl(portalUrlInput.value);
      const res = await ent.registerWithPortal({
        name: regName.value.trim(),
        surname: regSurname.value.trim(),
        email: emailVal,
        apiUrl: savedUrl,
      });
      registerBtn.disabled = false;
      if (!res.ok) {
        toast(res.reason || 'Could not sync licence.', 'error');
        again();
        return;
      }
      toast(`Synced ${res.state.tierInfo.code} (${res.state.tierInfo.name}).`);
      again();
    }, 'primary small');

    const registeredEmail = prof?.email || p?.email || '';
    const refreshBtn = registeredEmail ? button('Refresh Licence', async () => {
      refreshBtn.disabled = true;
      const savedUrl = await ent.setPortalUrl(portalUrlInput.value);
      const res = await ent.refreshFromPortal({ apiUrl: savedUrl, email: registeredEmail });
      refreshBtn.disabled = false;
      if (!res.ok) {
        toast(res.reason || 'Could not refresh licence.', 'error');
        again();
        return;
      }
      toast(`Refreshed ${res.state.tierInfo.code} (${res.state.tierInfo.name}).`);
      again();
    }, 'small') : null;

    const portalCard = h('div', { class: 'item set-info desk-lic-portal-card', style: { display: 'block' } },
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' } },
        regName,
        regSurname),
      h('div', { style: { marginTop: '8px' } }, regEmail),
      portalUrlDetails,
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginTop: '10px' } },
        registerBtn,
        refreshBtn),
    );

    const keyInput = h('input', {
      type: 'text',
      class: 'field-input desk-lic-input',
      placeholder: 'Paste your KB1.… licence key here',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'Licence key',
    });
    const activateBtn = button('Activate', async () => {
      const tok = keyInput.value.trim();
      if (!tok) { toast('Paste a KB1.… licence key first.', 'error'); return; }
      const res = await ent.activateLicense(tok);
      if (!res.ok) { toast(res.reason || 'Invalid licence key.', 'error'); return; }
      toast(`Activated ${res.state.tierInfo.code} (${res.state.tierInfo.name}).`);
      again();
    }, 'primary small');

    body = [
      heading('Current Plan'),
      list(
        h('div', { class: 'item set-info desk-lic-status' },
          h('div', { class: 't' },
            h('b', {}, statusTitle),
            ...details.map((line) => h('span', {}, line))),
          ls.hasToken ? button('Remove key', async () => {
            await ent.deactivateLicense();
            toast('Licence key removed from this device.');
            again();
          }, 'ghost small') : null),
      ),
      heading('Register / Sync with Kalamo Portal'),
      list(portalCard),
      h('p', { class: 'note set-pad' }, 'Register with your email to sync your individual, corporate, or school licence automatically. Once synced, your key works offline.'),
      heading('Activate a Licence Key (Manual / Offline)'),
      h('div', { class: 'set-pad', style: { display: 'flex', gap: '8px', alignItems: 'center' } }, keyInput, activateBtn),
      h('p', { class: 'note set-pad' }, 'Licence keys are verified offline using Ed25519 cryptography. Your plain Markdown files are never locked.'),
      ...(!CONFIG.COMMERCIAL_GATES_ACTIVE ? [
        heading('Commercial Gate Preview (Testing)'),
        list(switchRow(
          'Preview Com 0–4 gates on this device',
          'Early Access is currently free for everyone. Turn this on locally to preview how commercial tier gates behave.',
          ent.isGatePreviewOn(),
          async (v) => { await ent.setGatePreview(v); again(); },
        )),
      ] : []),
      heading('Commercial Levels (Com 0–4)'),
      list(...ent.TIERS.map((t) => infoRow(`${t.code} — ${t.name}`, t.summary))),
    ];
  } else if (id === 'look') {
    const schemeOpts = desk
      ? SCHEMES.map(([k, label]) => [k, k === 'system' ? 'Follow the system (Sand or Walnut)' : label])
      : SCHEMES;
    body = [
      heading('Colours'),
      list(choiceRow('Colour scheme', schemeOpts, scheme(), async (v) => { await kvSet('scheme', v); applyLook(); }, 'Changes as soon as you choose. The same schemes as the desktop.')),
      ...(desk ? [
        heading('Interface size'),
        list(choiceRow('Interface size (App Zoom)', UI_SCALES, uiScale(), async (v) => { await kvSet('ui_scale', v); applyLook(); }, 'Scales the interface size across Kalamo.')),
      ] : []),
      heading('Text size'),
      h('div', { class: 'set-pad' }, seg(TEXT_SIZES, textSize(), async (v) => { await kvSet('text_size', v); applyLook(); })),
      h('p', { class: 'note set-pad' }, 'The size of the writing and the menus.'),
    ];
  } else if (id === 'write') {
    body = [
      heading('Writing and saving'),
      list(
        textComboRow(
          'Default font for new documents',
          'Pick or type a font. Only documents made from now on start with it; existing documents keep theirs. Empty: Kalamo default.',
          editorFont(),
          EDITOR_FONTS,
          "Kalamo's own (default)",
          (v) => kvSet('editor_font', v),
        ),
        numberInputRow(
          'Default font size for new documents (pt)',
          '6 to 96. Only for documents made from now on. Empty: Kalamo default.',
          editorFontSize(),
          { min: 6, max: 96, allowEmpty: true, placeholder: 'Default', datalist: [9, 10, 11, 12, 13, 14, 16, 18, 20, 24] },
          (v) => kvSet('editor_font_size', v),
        ),
        numberInputRow(
          'Autosave after typing stops (seconds)',
          '1 to 120 seconds (default 1).',
          autosaveSeconds(),
          { min: 1, max: 120 },
          (v) => kvSet('autosave_seconds', v),
        ),
        numberInputRow(
          'Safety copy of the open file every (minutes)',
          '1 to 120 minutes (default 15).',
          safetyMinutes(),
          { min: 1, max: 120 },
          (v) => kvSet('safety_minutes', v),
        ),
        choiceRow(
          'Download Internet Pictures',
          WEB_PICTURE_MODES,
          webPictures(),
          (v) => kvSet('web_pictures', v),
          'When you paste text from a website that includes online pictures.',
        ),
        infoRow(
          'Git & GitHub sync',
          'Git & GitHub sync requires the Optional Local Helper (Option 2, on the roadmap). For named project snapshots & rollback in the PWA today, use Restore… → Project Milestones in the Binder footer.',
        ),
      ),
    ];
  } else if (id === 'language') {
    const curSub = ['dictation', 'read', 'spelling'].includes(activeSubtab) ? activeSubtab : 'dictation';
    const subtabBar = makeDeskSubtabs([
      ['dictation', 'Dictation'],
      ['read', 'Read aloud'],
      ['spelling', 'Spelling'],
    ], curSub, setSubtab, root, 'Language tabs');
    if (curSub === 'dictation') {
      body = [
        subtabBar,
        list(
          choiceRow('Dictation (microphone buttons)', DICTATION_MODES, dictationMode(), (v) => kvSet('dictation_mode', v)),
          switchRow('Spoken punctuation & symbols', 'Turn spoken words like "comma", "full stop", "new line", "colon", "degrees Celsius" into marks (10 languages; say "literal comma" for the word).', spokenPunctOn(), (v) => kvSet('spoken_punct', v ? 'on' : 'off')),
          choiceRow('Dictation language', [['', 'The same as the spelling language'], ...SPELL_LANGS.slice(1)], speechLang(), (v) => kvSet('speech_lang', v)),
          item('AI dictation: model', voiceModel(), () => modelSetting(root, 'voice_model', 'AI dictation: model', VOICE_MODEL,
            'An OpenRouter model that takes sound. Recommended: google/gemini-3.1-flash-lite.', null, again)),
        ),
      ];
    } else if (curSub === 'read') {
      const mode = readAloudMode();
      const installed = listInstalledPacks();
      let tryLang = speechLang() || spellLang() || navigator.language || 'en-ZA';
      let tryLabel = LANG_NAME[speechLang() || spellLang()] || 'English';
      if (mode === 'offline' && installed.length) {
        const curShort = String(tryLang).split(/[-_]/)[0].toLowerCase();
        const match = installed.find((p) => p.lang_short === curShort) || installed[0];
        tryLang = match.lang;
        tryLabel = match.name;
      }
      body = [
        subtabBar,
        list(
          choiceRow('Read aloud with', READ_ALOUD_MODES, mode, async (v) => {
            await kvSet('read_aloud', v);
            again();
          }, 'Kalamo automatically detects the language of the text being read and falls back to your language setting.'),
          mode === 'browser' ? computerVoiceRow() : null,
          mode !== 'ai' ? choiceRow('Reading speed', READ_RATES, readRate(), (v) => kvSet('read_rate', v)) : null,
          mode === 'ai' ? choiceRow('AI voice model', [
            ['', 'Auto-pick from my saved keys (recommended)'],
            ...SPEAK_PRESETS,
          ], speakModel(), (v) => kvSet('speak_model', v),
            'Supports OpenRouter, OpenAI direct, and Google Gemini direct. Anthropic and xAI do not offer Text-to-Speech.') : null,
          mode === 'ai' ? choiceRow('AI voice', AI_VOICES.map((v) => [v, v[0].toUpperCase() + v.slice(1)]), aiVoice(), (v) => kvSet('ai_voice', v)) : null,
          item('Try reading aloud', `Plays a sample (${tryLabel})`, () => readAloud(sampleTextForLang(tryLang), { title: 'Sample', skipLangPicker: true })),
        ),
        mode === 'ai' ? buildDesktopAiLangsPanel() : null,
        mode === 'offline' ? buildDesktopVoicePacksPanel(again) : null,
      ].filter(Boolean);
    } else {
      const trySpell = buildSpellTryBox(true);
      const deskSpellLangs = [['', 'As set in your browser'], ...SPELL_LANGS.slice(1)];
      body = [
        subtabBar,
        list(
          switchRow('Spell check while typing', 'Your browser\'s own dictionary underlines words it does not know.', spellcheckOn(), async (v) => {
            await kvSet('spellcheck', v ? 'on' : 'off');
            notifySpellChanged();
          }),
          choiceRow('Spelling language', deskSpellLangs, spellLang(), async (v) => {
            await kvSet('spell_lang', v);
            trySpell.setLang(v);
            notifySpellChanged();
          }, 'Tells the browser which language the writing is in. Leave on "As set in your browser" unless that language\'s dictionary is installed in Chrome.'),
          infoRow('No red lines under wrong words?', 'Your browser draws them with its own spell checker, which may be off. Check Chrome → Settings → Languages → Spell check. If you pick a specific language (e.g. English (South Africa) or Afrikaans) whose dictionary is not yet added in Chrome, add it there or leave Spelling language on "As set in your browser".'),
        ),
        trySpell.box,
      ];
    }
  } else if (id === 'writing') {
    // Phone Writing and language (kept 100% backwards-compatible for < 960px)
    const drawState = h('button', { type: 'button', class: 'item set-info draw-state', onclick: () => getDrawingTool(drawState) },
      h('div', { class: 't' }, h('b', {}, `Drawing tool on this ${dev}`), h('span', {}, 'Checking…')));
    paintDrawState(drawState);
    const trySpell = buildSpellTryBox(desk);
    body = [
      heading('Spelling'),
      list(switchRow('Spell check while typing', desk ? 'Your browser\'s own dictionary underlines words it does not know.' : 'Your keyboard\'s own dictionary underlines words it does not know.', spellcheckOn(), async (v) => {
        await kvSet('spellcheck', v ? 'on' : 'off');
        notifySpellChanged();
      }),
      choiceRow('Spelling language', SPELL_LANGS, spellLang(), async (v) => {
        await kvSet('spell_lang', v);
        trySpell.setLang(v);
        notifySpellChanged();
      }, desk ? 'Tells the browser which language the writing is in.' : 'Tells the phone which language the writing is in. The keyboard\'s own language setting also counts.'),
      // otter-32 (owner's test, 24 Nov 2026: "Spell checker seems not to work on the phone"): the red lines
      // come from the phone's/browser's own spell checker, which Kalamo can only ask for
      infoRow('No red lines under wrong words?', desk
        ? 'Your browser draws them with its own spell checker, which may be off. Check your browser\'s Settings → Languages → Spell check.'
        : 'Your phone draws them with its own spell checker, which may be off. On Android: Settings → System → Languages & input (or Keyboard) → Spell checker (and in Gboard → Settings → Text correction → Spell check). On iPhone/iPad: Settings → General → Keyboard → Check Spelling.')),
      // otter-26 (owner's test, 25 Nov 2026: "Still NOT working"): a plain box to try the spell checker in
      trySpell.box,
      heading('Saving'),
      list(infoRow('Saves as you type', 'About a second after you stop typing, and when you leave the document. Nothing to press.')),
      heading('Fonts'),
      list(infoRow('Fonts and sizes', desk
        ? 'Text keeps the fonts and sizes chosen in your documents. Select text and use the Aa button on the toolbar to change font and size.'
        : 'Text keeps the fonts and sizes chosen on the desktop. Select text, then ⋯ → Font and size… to choose them on the phone.')),
      heading('Dictation and reading aloud'),
      (() => {
        const mode = readAloudMode();
        const dMode = dictationMode();
        return list(
          choiceRow('Dictate with (🎙 button)', [
            ['browser', 'Phone\'s built-in speech recognition (free, live)'],
            ['ai', 'AI dictation (record, then AI writes it out — great for Afrikaans & isiZulu)'],
          ], dMode, async (v) => { await kvSet('dictation_mode', v); again(); },
            'Tap the 🎙 icon in the document header to dictate directly into your document. You can also use your keyboard\'s microphone anytime.'),
          switchRow('Spoken punctuation & symbols', 'Convert spoken words like "comma", "full stop", "new line", "colon", "degrees Celsius" into marks (10 languages; say "literal comma" for the word).', spokenPunctOn(), (v) => kvSet('spoken_punct', v ? 'on' : 'off')),
          choiceRow('Dictation language', [['', 'Same as spelling language'], ...SPELL_LANGS.slice(1)], speechLang(), (v) => kvSet('speech_lang', v),
            'Used by Kalamo\'s 🎙 dictation button and spoken punctuation rules.'),
          choiceRow('Read aloud with', [
            ['browser', 'Phone\'s own voice (free, auto-detects language)'],
            ['offline', 'Offline neural voice pack (free, downloaded in Kalamo)'],
            ['ai', 'AI voice (OpenRouter, OpenAI, or Google Gemini — natural Afrikaans & isiZulu)'],
          ], mode, async (v) => { await kvSet('read_aloud', v); again(); },
            'Kalamo automatically detects the language of the text being read and falls back to your language setting.'),
          mode === 'ai' ? choiceRow('AI voice model', [
            ['', 'Auto-pick from my saved keys (recommended)'],
            ...SPEAK_PRESETS,
          ], speakModel(), (v) => kvSet('speak_model', v),
            'Supports OpenRouter, OpenAI direct, and Google Gemini direct. Anthropic and xAI do not offer Text-to-Speech.') : null,
          mode === 'ai' ? choiceRow('AI voice', AI_VOICES.map((v) => [v, v[0].toUpperCase() + v.slice(1)]), aiVoice(), (v) => kvSet('ai_voice', v)) : null,
          mode === 'ai' ? item('AI read-aloud languages (up to 5)', (() => {
            const picked = aiReadLangs();
            if (!picked.length) return 'English (always included) · tap to pick up to 5';
            const names = picked.map((c) => SORTED_LANGUAGES.find((l) => l.code === c)?.name || c);
            return `${names.join(', ')}${picked.includes('en') ? '' : ' + English'}`;
          })(), () => openAiLangsSheet(again)) : null,
          mode === 'offline' ? item('Offline voice packs', `${listInstalledPacks().length} installed · download or manage`, () => openMobileVoicePacksSheet(again)) : null,
          mode !== 'ai' ? choiceRow('Reading speed', [['0.7', 'Slow'], ['0.8', 'A little slower'], ['0.9', 'Slightly slower'], ['1', 'Normal'], ['1.1', 'Slightly faster'], ['1.25', 'Faster'], ['1.5', 'Fast']], readRate(), (v) => kvSet('read_rate', v)) : null,
          (() => {
            const installed = listInstalledPacks();
            let tryLang = spellLang() || navigator.language || 'en-ZA';
            let tryLabel = LANG_NAME[spellLang()] || 'English';
            if (mode === 'offline' && installed.length) {
              const curShort = String(tryLang).split(/[-_]/)[0].toLowerCase();
              const match = installed.find((p) => p.lang_short === curShort) || installed[0];
              tryLang = match.lang;
              tryLabel = match.name;
            }
            return item('Try reading aloud', `Plays a sample (${tryLabel})`, () => readAloud(sampleTextForLang(tryLang), { title: 'Sample', skipLangPicker: true }));
          })());
      })(),
      heading('Tools in the / list'),
      list(...TOOLS.map(([k, label, sub]) => switchRow(label, sub, toolOn(k), async (v) => {
        await kvSet('tools_' + k, v ? 'on' : 'off');
        applyMode();
        if (k === 'draw' && v) await getDrawingTool(drawState);   // switched on: the drawing tool comes in the background
      })), drawState),
      h('p', { class: 'note set-pad' }, 'Switched off, a kind of tool is left out of the / list (Insert). Nothing in your documents changes.'),
    ];
  } else if (id === 'ai') {
    const k = getKey();
    if (desk) {
      const curSub = ['prompts', 'keys', 'supersearch'].includes(activeSubtab) ? activeSubtab : 'prompts';
      const subtabBar = makeDeskSubtabs([
        ['prompts', 'Prompts and Chats'],
        ['keys', 'Keys'],
        ['supersearch', 'Super Search'],
      ], curSub, setSubtab, root, 'AI and Keys tabs');
      if (curSub === 'prompts') {
        body = [
          subtabBar,
          list(
            choiceRow('Order of the "/" list', PROMPT_ORDERS, promptOrder(), (v) => kvSet('prompt_order', v)),
            choiceRow('Prompts under a selection', SELECTION_BAR_MODES, selectionBar(), (v) => kvSet('selection_bar', v)),
            item('Chat: default model', chatModel() || 'openrouter/free (OpenRouter picks a free model)', () => modelSetting(root, 'chat_model', 'Chat: default model', 'openrouter/free',
              'The model a new chat starts with. You can still change it in each chat.', null, again)),
            stepperRow('Chat: earlier messages', 'Earlier messages sent with each new one (default 6). More remembers more but costs more.', chatContext(), 0, 50, (v) => kvSet('chat_context', v)),
            item('Importing PDFs: model for pages without text', importModel(), () => modelSetting(root, 'import_model', 'Importing PDFs: model for pages without text', IMPORT_MODEL,
              'The model that writes out photos of notes and PDF pages without text. Only models that read pictures are offered.', (m) => m.reads_pictures, again)),
            item('Picture model', pictureModel(), () => modelSetting(root, 'picture_model', 'Picture model', PICTURE_MODEL,
              'The model that makes pictures with /image (Nano Banana 2 by default, as on the desktop). Only models that make pictures are offered.', (m) => m.makes_pictures, again)),
            item('Prompts', 'The prompts in your / list and ✦ AI', () => (openSub ? openSub('prompts') : go('#/settings/prompts'))),
            item('Model collections', 'Which models your prompts use', () => (openSub ? openSub('collections') : go('#/settings/collections'))),
          ),
        ];
      } else if (curSub === 'keys') {
        const DIRECT_FALLBACK = {
          anthropic: { name: 'Anthropic (Claude)', hint: 'sk-ant-…', keys_url: 'https://console.anthropic.com/settings/keys' },
          google: { name: 'Google (Gemini)', hint: 'AIza…', keys_url: 'https://aistudio.google.com/apikey' },
          openai: { name: 'OpenAI', hint: 'sk-…', keys_url: 'https://platform.openai.com/api-keys' },
          xai: { name: 'xAI (Grok)', hint: 'xai-…', keys_url: 'https://console.x.ai/' },
        };
        const keysHost = h('div', { class: 'desk-keys-host' });
        const renderDeskKeys = () => {
          const curOr = getKey();
          const orSigned = curOr && keyHow() === 'signed-in';
          const orRow = h('div', { class: 'desk-key-row', dataset: { provider: 'openrouter' } },
            h('div', { class: 'desk-key-meta' },
              h('span', { class: 'desk-key-name' }, 'OpenRouter (Recommended)'),
              h('span', { class: `desk-key-status${curOr ? ' ok' : ''}` },
                orSigned ? `Signed in with OpenRouter (…${curOr.slice(-4)})`
                  : curOr ? `Set (…${curOr.slice(-4)})` : 'Not set')),
            h('div', { class: 'desk-key-acts' },
              button(curOr ? 'Generate New Key' : 'Sign in with OpenRouter…', () => startSignIn('#/settings/keys'), curOr ? 'small' : 'primary small'),
              button(curOr ? 'Change…' : 'Paste a key…', async () => {
                const v = await ask('OpenRouter key', { label: 'API key', placeholder: 'sk-or-…', ok: 'Save' });
                if (!v) return;
                const t = await ai.testKey(v.trim());
                if (!t.ok) { toast(t.message, 'error'); return; }
                await setKey(v.trim(), 'pasted');
                toast('OpenRouter key saved.');
                if (activeDesktopSave) activeDesktopSave();
                renderDeskKeys();
              }, 'small'),
              curOr ? button('Test', async () => {
                const t = await ai.testKey(curOr);
                toast(t.message || (t.ok ? 'OpenRouter key works.' : 'Key check failed.'), t.ok ? '' : 'error');
              }, 'small') : null,
              curOr ? button('Remove', async () => {
                if (!(await confirmSheet('Remove the OpenRouter key?', 'Prompts that use OpenRouter models cannot run until you sign in or add a key again.', { ok: 'Remove', danger: true }))) return;
                await clearKey();
                toast('OpenRouter key removed.');
                if (activeDesktopSave) activeDesktopSave();
                renderDeskKeys();
              }, 'danger small') : null,
              h('a', { href: 'https://openrouter.ai/settings/keys', target: '_blank', rel: 'noopener', class: 'desk-key-link' }, 'Get a key')));

          const liveProvs = ai.getProviders() || {};
          const order = ['anthropic', 'google', 'openai', 'xai'];
          const allPids = [...order, ...Object.keys(liveProvs).filter((p) => !order.includes(p))];
          const directRows = allPids.map((pid) => {
            const info = { ...(DIRECT_FALLBACK[pid] || {}), ...(liveProvs[pid] || {}) };
            const name = info.name || pid;
            const pk = getProviderKey(pid);
            return h('div', { class: 'desk-key-row', dataset: { provider: pid } },
              h('div', { class: 'desk-key-meta' },
                h('span', { class: 'desk-key-name' }, name),
                h('span', { class: `desk-key-status${pk ? ' ok' : ''}` },
                  pk ? (pk.length > 6 ? `Set (…${pk.slice(-4)})` : 'Set') : 'Not set')),
              h('div', { class: 'desk-key-acts' },
                button(pk ? 'Change…' : 'Paste a key…', () => providerKeySheet(root, pid, info, () => { if (activeDesktopSave) activeDesktopSave(); renderDeskKeys(); }), 'small'),
                pk ? button('Test', async () => {
                  const res = await ai.testProviderKey(pid, pk);
                  toast(res.message, res.ok ? '' : 'error');
                }, 'small') : null,
                pk ? button('Remove', async () => {
                  if (!(await confirmSheet(`Remove the ${name} key?`, `Prompts that use ${name} models directly cannot run until you add a key again.`, { ok: 'Remove', danger: true }))) return;
                  await clearProviderKey(pid);
                  toast(`${name} key removed.`);
                  if (activeDesktopSave) activeDesktopSave();
                  renderDeskKeys();
                }, 'danger small') : null,
                info.keys_url ? h('a', { href: info.keys_url, target: '_blank', rel: 'noopener', class: 'desk-key-link' }, 'Get a key') : null));
          });

          keysHost.replaceChildren(
            h('p', { class: 'note' }, 'OpenRouter reaches 300+ models with one key. You can also use Anthropic (Claude), Google (Gemini), OpenAI or xAI (Grok) directly with their own keys. Keys stay only on this computer, never in your library, cloud sync or exports.'),
            h('div', { class: 'desk-keys-list' }, orRow, ...directRows),
            h('p', { class: 'note set-pad' }, 'Some direct providers restrict browser CORS requests; if a direct key is blocked by your browser, use OpenRouter instead.'),
          );
        };
        renderDeskKeys();
        ai.loadData().then(() => { if (keysHost.isConnected) renderDeskKeys(); }).catch(() => {});
        body = [subtabBar, keysHost];
      } else {
        // Super Search sub-tab (LDA parity)
        const statusP = h('p', { class: 'desk-ss-status', id: 'ss-status', role: 'status', 'aria-live': 'polite' });
        const paintSuperSearchStatus = () => {
          const on = superSearchOn();
          const stats = librarySuperSearchStats();
          const embedId = superSearchEmbedModel();
          const embedName = (SUPERSEARCH_EMBED_MODELS.find(([v]) => v === embedId)?.[1] || embedId).split(' · ')[0];
          const pWord = stats.passages === 1 ? 'passage' : 'passages';
          const dWord = stats.docs === 1 ? 'document' : 'documents';
          const projWord = stats.projects === 1 ? 'project' : 'projects';
          statusP.className = `desk-ss-status${on ? ' on' : ''}`;
          if (!on) {
            statusP.textContent = stats.docs
              ? `Super Search is off. ${stats.passages.toLocaleString()} ${pWord} across ${stats.docs.toLocaleString()} ${dWord} (${stats.projects} ${projWord}) in this library ready to index when switched on.`
              : 'Super Search is off. Open or create a project to index passages by meaning.';
          } else if (stats.docs) {
            statusP.textContent = `${stats.passages.toLocaleString()} ${pWord} across ${stats.docs.toLocaleString()} ${dWord} (${stats.projects} ${projWord}) indexed in this library (${embedName}).`;
          } else {
            statusP.textContent = `Super Search is on (${embedName}). No documents in this library yet.`;
          }
        };
        paintSuperSearchStatus();
        body = [
          subtabBar,
          list(
            switchRow(
              'Search projects by meaning as well as by words (Super Search)',
              'Used by the chat\'s "Search the open project" and Project-Wide Super Search. Each passage is embedded once through OpenRouter (a fraction of a cent for a novel with the cheaper models); only changed passages are embedded again.',
              superSearchOn(),
              async (v) => {
                await kvSet('super_search', v ? 'on' : 'off');
                paintSuperSearchStatus();
              },
            ),
            choiceRow(
              'Embedding model',
              SUPERSEARCH_EMBED_MODELS,
              superSearchEmbedModel(),
              async (v) => {
                await kvSet('supersearch_embed_model', v);
                paintSuperSearchStatus();
              },
              'Models that turn passages into numbers for search by meaning. Changing it means projects are embedded again.',
            ),
            choiceRow(
              'Reranking model (optional)',
              SUPERSEARCH_RERANK_MODELS,
              superSearchRerankModel(),
              (v) => kvSet('supersearch_rerank_model', v),
              'Puts the best passages first after the search; charged per question. Can be changed at any time.',
            ),
          ),
          statusP,
        ];
      }
    } else {
      const directHost = h('div', { class: 'direct-providers' });
      const renderDirect = () => {
        const provs = ai.getProviders();
        const rows = Object.entries(provs).map(([pid, info]) => {
          const pk = getProviderKey(pid);
          const sub = pk ? (pk.length > 6 ? `Saved · …${pk.slice(-4)}` : 'Saved') : (info.hint ? `Not set · ${info.hint}` : 'Not set');
          return item(info.name || pid, sub, () => providerKeySheet(root, pid, info, renderDirect));
        });
        directHost.replaceChildren(
          heading('Direct AI provider keys'),
          list(...rows),
          h('p', { class: 'note set-pad' }, `Keys stay only on this ${dev} (never synced to Google Drive, OneDrive, Dropbox or exported). Some providers may restrict direct browser CORS requests; if one does, use OpenRouter instead.`),
        );
      };
      renderDirect();
      ai.loadData().then(() => { if (directHost.isConnected) renderDirect(); }).catch(() => {});
      body = [
        heading('Key'),
        list(item('OpenRouter key', k ? `${keyHow() === 'signed-in' ? 'Signed in' : 'Pasted'} · …${k.slice(-4)}` : 'No key yet', () => keySheet(root, again))),
        directHost,
        heading('Chat'),
        list(item('Chat model', chatModel() || 'openrouter/free (OpenRouter picks a free model)', () => modelSetting(root, 'chat_model', 'Chat model', 'openrouter/free',
          'The model a new chat starts with. You can still change it in each chat.', null, again)),
        stepperRow('Chat memory', 'Earlier messages sent with each new one (default 6). More remembers more but costs more.', chatContext(), 0, 50, (v) => kvSet('chat_context', v))),
        heading('Prompts'),
        list(item('Prompts', 'The prompts in your / list and ✦ AI', () => (openSub ? openSub('prompts') : go('#/settings/prompts'))),
          item('Model collections', 'Which models your prompts use', () => (openSub ? openSub('collections') : go('#/settings/collections')))),
        heading('Models for pictures'),
        list(item('Reading photos and scans', importModel(), () => modelSetting(root, 'import_model', 'Reading photos and scans', IMPORT_MODEL,
          'The model that writes out photos of notes and PDF pages without text. Only models that read pictures are offered.', (m) => m.reads_pictures, again)),
        item('Picture model', pictureModel(), () => modelSetting(root, 'picture_model', 'Picture model', PICTURE_MODEL,
          'The model that makes pictures with /image (Nano Banana 2 by default, as on the desktop). Only models that make pictures are offered.', (m) => m.makes_pictures, again))),
      ];
    }
  } else if (id === 'about') {
    const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    if (desk) {
      const curSub = ['about', 'manuals'].includes(activeSubtab) ? activeSubtab : 'about';
      const subtabBar = makeDeskSubtabs([
        ['about', 'About'],
        ['manuals', 'Manuals'],
      ], curSub, setSubtab, root, 'About and Manuals tabs');
      if (curSub === 'about') {
        body = [
          subtabBar,
          h('div', { class: 'desk-about-card' },
            h('div', { class: 'desk-about-text' },
              h('h4', {}, `Kalamo Bhala v${currentVersionLabel()}`),
              h('p', {}, 'Free writing studio for long-form books, notes, mathematics and sciences. Plain Markdown files, provided as is, without warranty — keep backups of your work.')),
            h('img', { src: 'icons/kalamo-256.png', alt: 'Kalamo Bhala logo', class: 'desk-about-logo' })),
          list(
            item('Check for updates', `Version ${currentVersionLabel()}`, () => checkForUpdate(true), icon('sync')),
            item('Keyboard shortcuts', 'View and customize desktop shortcuts (Ctrl+/)', () => openShortcutsDialog()),
          ),
          heading('Privacy'),
          list(
            infoRow('What Kalamo counts', `Each time the app is opened on app.kalamobhala.com it tells GoatCounter (no cookies, no personal data) its version; the first time also that a new ${dev} opened it. Nothing about you, your projects or your writing.`),
            infoRow('Where your key stays', `The OpenRouter key and the Google, Microsoft or Dropbox sign-in stay on this ${dev}. They never go into your library, the cloud or an export.`),
          ),
        ];
      } else {
        body = [
          subtabBar,
          h('p', { class: 'note' }, 'Each manual opens in a new browser tab.'),
          list(
            linkRow('User Guide (with screenshots)', 'Full guide on GitHub: starting, writing, AI, backups, troubleshooting.', 'https://github.com/theCJMan/Kalamo-Bhala/blob/main/GUIDE.md'),
            linkRow('Quick Start & Download Steps', 'Step-by-step setup and Windows/Mac/Linux download links.', 'https://github.com/theCJMan/Kalamo-Bhala/blob/main/README.md'),
            linkRow("What's New (Changelog)", 'Release history and new features in each version.', 'https://github.com/theCJMan/Kalamo-Bhala/blob/main/CHANGELOG.md'),
            linkRow('Spell Check & Mobile/PWA Guide', 'Phone & Desktop PWA setup, spell check troubleshooting, and cloud sync.', 'https://github.com/theCJMan/Kalamo-Bhala/blob/main/GUIDE.md#13-kalamo-bhala-on-your-phone-preview'),
          ),
        ];
      }
    } else {
      body = [
        heading('Version'),
        list(item('Check for updates', `Version ${currentVersionLabel()}`, () => checkForUpdate(true), icon('sync'))),
        heading('Home screen'),
        list(installed
          ? infoRow('On your home screen', 'Kalamo opens from its own icon, like an app.')
          : item('Add to the home screen',
            window.__kalamoInstall
              ? 'Kalamo gets its own icon and opens like an app.'
              : 'In Chrome (Android): ⋮ → Add to Home screen. In Safari (iPhone/iPad): Share → Add to Home Screen.',
            async () => {
              const ev = window.__kalamoInstall;
              if (!ev) { toast('In Chrome tap ⋮ → Add to Home screen; in Safari tap Share → Add to Home Screen.'); return; }
              ev.prompt(); try { await ev.userChoice; } catch (e) { /* closed */ } window.__kalamoInstall = null; again();
            }, icon('plus'))),
        heading('Help'),
        list(
          linkRow('User guide', 'The phone app section of the guide (opens in the browser)', 'https://github.com/theCJMan/Kalamo-Bhala/blob/main/GUIDE.md#13-kalamo-bhala-on-your-phone-preview'),
        ),
        heading('Privacy'),
        list(infoRow('What Kalamo counts', `Each time the app is opened on app.kalamobhala.com it tells GoatCounter (no cookies, no personal data) its version; the first time also that a new ${dev} opened it. Nothing about you, your projects or your writing.`),
          infoRow('Where your key stays', `The OpenRouter key and the Google, Microsoft or Dropbox sign-in stay on this ${dev}. They never go into your library, the cloud or an export.`)),
      ];
    }
  }
  return body;
}

function mountGroup(root, id) {
  const g = groupOf(id);
  const again = () => mountGroup(root, id);
  const body = buildGroupBody(root, id, { again });
  page(root, g.name, '#/settings', ...body);
  // back from Microsoft's or Dropbox's sign-in that was started from Storage: carry on with the folder chooser or saved folder switch
  if (id === 'folders') {
    const after = takeAfterSignIn();
    if (after.startsWith('choose:') && providerFor(after.slice(7))?.signedIn()) startStorage(root, again).pickFolder(providerFor(after.slice(7)));
    else if (after.startsWith('switch:') && providerFor(after.slice(7))?.signedIn()) {
      const Q = providerFor(after.slice(7));
      const sf = kvGet(Q.folderKey, null);
      if (sf?.id) startStorage(root, again).switchSavedFolder(Q, sf);
      else startStorage(root, again).pickFolder(Q);
    }
  }
}

// Storage, Sync now and the account (the Folders & Reset page), and the sign-in that returns here
function startStorage(root, again = () => mountGroup(root, 'folders')) {
  const mode = storageMode();
  const P = provider();
  const f = cloudFolder();
  const st = sync.getStatus();
  const desk = isDesktopViewport();
  const returnTo = desk ? '#/settings/cloud' : '#/settings/folders';
  const back = { returnTo };
  async function pickFolder(Q, s) {
    try {
      if (!Q.signedIn()) await Q.signIn({ returnTo, then: `choose:${Q.key}` });
      const defaultName = (activeLibrary()?.name || '').replace(/_CloudSync$/i, '');
      const nf = await chooseCloudFolder(Q, { defaultName });
      if (!nf) { if (desk) again(); return; }
      if (s) s.close('done');
      await useCloudFolder(Q, nf);
      if (desk && activeDesktopSave) activeDesktopSave();
      again();
    } catch (e) { toast(e.message, 'error'); if (desk) again(); }
  }
  async function switchSavedFolder(Q, savedF, s) {
    try {
      if (!Q.signedIn()) await Q.signIn({ returnTo, then: `switch:${Q.key}` });
      if (s) s.close('done');
      await useCloudFolder(Q, savedF);
      if (desk && activeDesktopSave) activeDesktopSave();
      again();
    } catch (e) { toast(e.message, 'error'); if (desk) again(); }
  }
  async function syncOneOff(Q, savedF) {
    if (sync.isRunning()) { toast('A sync is already running.', 'error'); return; }
    try {
      if (!Q.signedIn()) await Q.signIn(back);
      const prevMode = storageMode();
      const prevSyncedWith = kvGet('synced_with', null);
      const where = `${Q.key}:${savedF.id}`;
      if (prevSyncedWith !== where) await sync.forgetDrive();
      await kvSet('storage', Q.key);
      await kvSet('synced_with', where);
      sync.dismissMismatch();
      toast(`Syncing once with ${Q.label} (${savedF.name})…`);
      try {
        await sync.syncNow();
      } finally {
        await kvSet('storage', prevMode || 'phone');
        if (prevMode && prevMode !== 'phone') {
          const prevP = providerFor(prevMode);
          const prevF = prevP ? kvGet(prevP.folderKey, null) : null;
          if (prevP && prevF?.id) {
            await sync.forgetDrive();
            await kvSet('synced_with', `${prevP.key}:${prevF.id}`);
          }
        }
      }
      const s2 = sync.getStatus();
      toast(s2.state === 'done' ? `Synced once with ${Q.label}.` : (s2.message || s2.state), s2.state === 'done' ? '' : 'error');
      again();
    } catch (e) {
      toast(e.message || `Could not sync with ${Q.label}.`, 'error');
      again();
    }
  }
  async function switchToLocal() {
    if (!P) return;
    const ok = await confirmSheet(
      `Keep the library on this ${devWord()} only?`,
      `This ${devWord()} keeps its copy of every project it has. Nothing is deleted from ${P.label}; your saved cloud folder stays remembered if you switch back later.`,
      { ok: desk ? 'Computer only' : 'Phone only' },
    );
    if (!ok) { again(); return; }
    await kvSet('storage', 'phone');
    if (desk && activeDesktopSave) activeDesktopSave();
    again();
  }
  function buildDesktopCloud() {
    const busy = sync.isRunning() && P;
    const busyOther = (Q) => busy && Q.key !== P.key;
    const isLocal = !P;
    const localRadio = h('input', {
      type: 'radio',
      name: 'desk-cloud-provider',
      value: 'phone',
      class: 'desk-cloud-radio',
      disabled: !!busy,
      onchange: () => { if (!isLocal && !busy) switchToLocal(); },
    });
    localRadio.checked = isLocal;
    const localCard = h('div', { class: `desk-cloud-card${isLocal ? ' active' : ''}${busy ? ' locked' : ''}`, dataset: { cloudProvider: 'phone' } },
      h('div', { class: 'desk-cloud-card-main' },
        localRadio,
        h('div', { class: 'desk-cloud-info' },
          h('label', {
            class: 'desk-cloud-title',
            onclick: () => { if (!isLocal && !busy) switchToLocal(); },
          }, 'On this computer', isLocal ? h('span', { class: 'desk-cloud-active-badge' }, 'Active') : null),
          h('div', { class: 'desk-cloud-meta' }, 'Private to this computer (browser storage or linked PC folder). Saved folders for your clouds stay remembered when you switch.'))));

    const cloudProviders = [providerFor('drive'), ...OTHER_CLOUDS.map(providerFor)].filter(Boolean);
    const cloudCards = cloudProviders.map((Q) => {
      const locked = busyOther(Q);
      const savedF = kvGet(Q.folderKey, null);
      const hasSaved = !!(savedF && savedF.id);
      const isCur = mode === Q.key;
      const canSelect = Q.configured() && !locked;
      const onRadioActivate = () => {
        if (!canSelect || isCur) return;
        if (hasSaved) switchSavedFolder(Q, savedF);
        else pickFolder(Q);
      };
      const radio = h('input', {
        type: 'radio',
        name: 'desk-cloud-provider',
        value: Q.key,
        class: 'desk-cloud-radio',
        disabled: !canSelect,
        onchange: onRadioActivate,
      });
      radio.checked = isCur;
      const acctLine = !Q.configured()
        ? 'Coming soon'
        : Q.signedIn()
          ? `Signed in${Q.account() ? ` as ${Q.account()}` : ''}`
          : 'Not signed in';
      const folderLine = hasSaved
        ? `Cloud folder: ${savedF.path || savedF.name}`
        : (Q.signedIn() ? 'No cloud folder selected yet' : '');
      const syncLine = locked
        ? `${Q.label} syncing is unavailable until ${P.label} syncing is done.`
        : (isCur && Q.signedIn()
          ? (st.state === 'syncing' ? 'Syncing now…'
            : st.last ? `Last synced at ${new Date(st.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}${st.message ? ` · ${st.message}` : ''}`
              : 'Not synced yet')
          : '');
      const acts = [];
      if (Q.configured()) {
        acts.push(button(hasSaved ? 'Change folder…' : 'Choose folder…', () => pickFolder(Q), 'small', { disabled: locked }));
        if (hasSaved) {
          acts.push(button(isCur && st.state === 'syncing' ? 'Syncing…' : 'Sync now', async () => {
            if (isCur) {
              try { if (!Q.signedIn()) await Q.signIn(back); } catch (e) { toast(e.message, 'error'); return; }
              await sync.syncNow();
              const s2 = sync.getStatus();
              toast(s2.state === 'done' ? 'Synced.' : s2.message || s2.state, s2.state === 'done' ? '' : 'error');
              again();
            } else {
              await syncOneOff(Q, savedF);
            }
          }, isCur ? 'primary small' : 'small', {
            disabled: !!busy,
            title: isCur ? 'Sync now' : `Run a one-off sync with ${Q.label} without changing your active cloud`,
          }));
        }
        acts.push(button(Q.signedIn() ? 'Sign out' : 'Sign in…', async () => {
          if (Q.signedIn()) {
            if (await confirmSheet(`Sign out of ${Q.company}?`, `Your writing stays on this ${devWord()} and your remembered folder stays saved. Changes go up again after you sign in.`, { ok: 'Sign out', danger: true })) {
              await Q.signOut();
              again();
            }
          } else {
            try { await Q.signIn(back); again(); } catch (e) { toast(e.message, 'error'); }
          }
        }, 'ghost small', { disabled: locked }));
      }
      return h('div', {
        class: `desk-cloud-card${isCur ? ' active' : ''}${locked ? ' locked' : ''}`,
        dataset: { cloudProvider: Q.key },
      },
      h('div', { class: 'desk-cloud-card-main' },
        radio,
        h('div', { class: 'desk-cloud-info' },
          h('label', {
            class: 'desk-cloud-title',
            onclick: onRadioActivate,
          }, Q.label, isCur ? h('span', { class: 'desk-cloud-active-badge' }, 'Active') : null),
          h('div', { class: `desk-cloud-meta${Q.signedIn() ? ' ok' : ''}` }, acctLine),
          folderLine ? h('div', { class: 'desk-cloud-folder' }, folderLine) : null,
          syncLine ? h('div', { class: 'desk-cloud-meta', role: 'status' }, syncLine) : null)),
      acts.length ? h('div', { class: 'desk-cloud-acts' }, ...acts) : null);
    });

    const advDetails = h('details', { class: 'desk-cloud-adv' },
      h('summary', {}, 'Advanced: Google Client ID (optional override)'),
      h('div', { class: 'desk-cloud-adv-body' },
        h('label', { class: 'field-label', style: { marginTop: '0' } }, 'Google client ID'),
        h('input', {
          class: 'field-input',
          type: 'text',
          value: kvGet('google_client_id', ''),
          placeholder: CONFIG.GOOGLE_CLIENT_ID || '…apps.googleusercontent.com',
          'aria-label': 'Google client ID',
          autocomplete: 'off',
          onchange: async (e) => { await kvSet('google_client_id', e.target.value.trim()); if (activeDesktopSave) activeDesktopSave(); },
        }),
        h('p', { class: 'note', style: { margin: '0' } }, googleClientId() ? 'Built-in or custom Google Client ID is set.' : 'Needed once for Google Drive.')));

    return h('div', { class: 'desk-cloud-panel' },
      h('p', { class: 'note' }, 'Choose which cloud syncs automatically in the background (only one is active at a time). Clicking a cloud with a saved folder switches back to it immediately without re-picking the folder.'),
      h('div', { class: 'desk-cloud-cards', role: 'radiogroup', 'aria-label': 'Cloud Sync storage provider' }, localCard, ...cloudCards),
      advDetails);
  }
  function storageSheet() {
    const busy = sync.isRunning() && P;
    const busyOther = (Q) => busy && Q.key !== P.key;
    const cloudChoice = (Q) => {
      const locked = busyOther(Q);
      const savedF = kvGet(Q.folderKey, null);
      const hasSaved = !!(savedF && savedF.id);
      const isCur = mode === Q.key;
      const canUse = Q.configured() && !locked;
      const mainBtn = h('button', {
        type: 'button',
        class: `choice${isCur ? ' picked' : ''}`,
        disabled: !canUse,
        onclick: () => {
          if (!canUse) return;
          if (!isCur && hasSaved) switchSavedFolder(Q, savedF, s);
          else pickFolder(Q, s);
        },
      },
      icon('cloud'),
      h('div', {},
        h('b', {}, isCur ? `${Q.label}: active (${savedF?.name || 'choose folder'})`
          : hasSaved ? `${Q.label} · ${savedF.name}`
            : Q.label),
        h('span', {}, locked ? `${Q.label} syncing is unavailable until ${P.label} syncing is done.`
          : !Q.configured() ? 'Coming soon.'
            : isCur ? `${isDesktopViewport() ? 'Click' : 'Tap'} to choose another folder.`
              : hasSaved ? `One ${isDesktopViewport() ? 'click' : 'tap'} to switch back to this saved folder.`
                : `Shared with your desktop through ${Q.label}. What is on this ${devWord()} is added to the folder; nothing is deleted.`)));
      if (canUse && hasSaved && !isCur) {
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
          mainBtn,
          h('button', { type: 'button', class: 'btn ghost', style: { alignSelf: 'flex-end', fontSize: '.8rem', padding: '4px 10px' }, onclick: () => pickFolder(Q, s) }, `Change ${Q.short} folder…`));
      }
      return mainBtn;
    };
    const s = sheet({
      title: 'Storage',
      body: h('div', {},
        h('button', { type: 'button', class: `choice${mode === 'phone' ? ' picked' : ''}`, onclick: async () => {
          if (mode === 'phone') { s.close('done'); return; }
          const ok = await confirmSheet(`Keep the library on this ${devWord()} only?`, `This ${devWord()} keeps its copy of every project it has. Nothing is deleted from ${P?.label || 'the cloud'}; changes stop going there.`, { ok: isDesktopViewport() ? 'Computer only' : 'Phone only' });
          if (!ok) return;
          await kvSet('storage', 'phone'); s.close('done'); again();
        } }, icon('phone'), h('div', {}, h('b', {}, `On this ${devWord()}`), h('span', {}, `Private to this ${devWord()}.`))),
        cloudChoice(providerFor('drive')),
        ...OTHER_CLOUDS.map(providerFor).map(cloudChoice),
        h('label', { class: 'field-label' }, 'Google client ID'),
        h('input', { class: 'field-input', type: 'text', value: kvGet('google_client_id', ''), placeholder: CONFIG.GOOGLE_CLIENT_ID || '…apps.googleusercontent.com', 'aria-label': 'Google client ID', autocomplete: 'off',
          onchange: (e) => kvSet('google_client_id', e.target.value.trim()) }),
        h('p', { class: 'note' }, googleClientId() ? 'Set.' : 'Needed once for Google Drive (see the set-up steps).')),
    });
  }
  const rows = list(
    item('Storage', P ? `${P.label} · ${f?.path || f?.name || ''}` : `On this ${devWord()}`, () => storageSheet()),
    ...(P ? [
      item('Sync now', P.signedIn() ? (st.last ? `Last sync ${new Date(st.last).toLocaleTimeString()}${st.message ? ' · ' + st.message : ''}` : 'Not synced yet') : `Signed out of ${P.company}: ${isDesktopViewport() ? 'click' : 'tap'} to sign in`, async () => {
        try { if (!P.signedIn()) await P.signIn(back); } catch (e) { toast(e.message, 'error'); return; }
        await sync.syncNow();
        const s = sync.getStatus();
        toast(s.state === 'done' ? 'Synced.' : s.message || s.state, s.state === 'done' ? '' : 'error');
        again();
      }, icon('sync')),
      item(P.accountLabel, P.account() || (P.signedIn() ? 'Signed in' : 'Not signed in'), async () => {
        if (P.signedIn()) {
          if (await confirmSheet(`Sign out of ${P.company}?`, `Your writing stays on this ${devWord()}. Changes go up again after you sign in.`, { ok: 'Sign out', danger: true })) { await P.signOut(); again(); }
        } else { try { await P.signIn(back); again(); } catch (e) { toast(e.message, 'error'); } }
      }, null),
    ] : []));
  return { rows, desktopCloud: desk ? buildDesktopCloud() : null, pickFolder, switchSavedFolder };
}

function keySheet(root, again = () => mountGroup(root, 'ai')) {
  const k = getKey();
  const s = sheet({
    title: 'OpenRouter key',
    body: h('div', {}, h('p', { class: 'muted' }, k ? `A key is saved on this ${devWord()}.` : `Prompts need an OpenRouter key. It stays on this ${devWord()}.`)),
    actions: [
      ...(k ? [button('Remove', async () => { if (await confirmSheet('Remove the key?', 'Prompts stop working until you add one again.', { ok: 'Remove', danger: true })) { await clearKey(); s.close('done'); again(); } }, 'ghost')] : []),
      button('Paste a key', async () => {
        const v = await ask('OpenRouter key', { label: 'API key', placeholder: 'sk-or-…', ok: 'Save' });
        if (!v) return;
        const t = await ai.testKey(v.trim());
        if (!t.ok) { toast(t.message, 'error'); return; }
        await setKey(v.trim(), 'pasted'); toast('Key saved.'); s.close('done'); again();
      }),
      button('Sign in', () => startSignIn('#/settings/ai'), 'primary'),
    ],
  });
}

function providerKeySheet(root, pid, info, onDone) {
  const name = info?.name || pid;
  const pk = getProviderKey(pid);
  const input = h('input', {
    id: `provider-key-${pid}`,
    class: 'field-input',
    type: 'password',
    value: pk,
    placeholder: info?.hint || '',
    'aria-label': `${name} API key`,
    autocomplete: 'off',
  });
  const status = h('p', { class: 'note', role: 'status', 'aria-live': 'polite' }, pk ? `A key is saved on this ${devWord()}.` : 'No key saved yet.');
  const setStatus = (msg, ok = null) => {
    status.textContent = msg;
    status.style.color = ok === true ? 'var(--ok)' : ok === false ? 'var(--danger)' : '';
  };
  let testBtn;
  const s = sheet({
    title: name,
    body: h('div', {},
      h('label', { class: 'field-label', for: `provider-key-${pid}` }, 'API key'),
      input,
      info?.keys_url ? h('p', { class: 'note' }, 'Get a key: ', h('a', { href: info.keys_url, target: '_blank', rel: 'noopener' }, info.keys_url)) : null,
      status,
      h('p', { class: 'note' }, `Keys stay only on this ${devWord()} (never synced or exported). Some providers may restrict direct browser CORS requests; if one does, use OpenRouter instead.`)),
    actions: [
      button('Clear', async () => {
        await clearProviderKey(pid);
        input.value = '';
        setStatus('Key cleared.');
        toast(`${name} key removed.`);
        if (onDone) onDone();
      }, 'ghost'),
      (testBtn = button('Test', async () => {
        testBtn.disabled = true;
        setStatus('Testing…');
        const res = await ai.testProviderKey(pid, input.value.trim());
        testBtn.disabled = false;
        setStatus(res.message, res.ok);
        toast(res.message, res.ok ? '' : 'error');
      })),
      button('Save', async () => {
        const v = input.value.trim();
        if (!v) { setStatus('Paste an API key first, or tap Clear to remove.', false); return; }
        await setProviderKey(pid, v);
        toast(`${name} key saved.`);
        s.close('done');
        if (onDone) onDone();
      }, 'primary'),
    ],
  });
  setTimeout(() => input.focus(), 60);
}

// ---------- prompts ----------
export async function mountPrompts(root) {
  await saving;
  if (!(await libraryOrSay(root))) return;
  const rows = ai.lib.prompts.map((p) => item(p.name, `${ai.runSettings(p).model}${p.fixed ? ' · standard' : p.locked ? ' · locked' : ''}`, () => go(`#/settings/prompt/${p.id}`)));
  page(root, 'Prompts', '#/settings/ai',
    h('p', { class: 'note' }, 'The same prompt library as the desktop. Type / at the start of a line, or select text and tap ✦ AI, to run one.'),
    h('div', { class: 'list' }, rows),
    h('div', { style: { height: '14px' } }),
    button([icon('plus'), 'New prompt'], () => go('#/settings/prompt/new'), 'primary wide'));
}

export async function mountPrompt(root, id) {
  if (!(await libraryOrSay(root))) return;
  const p = id === 'new' ? { name: '', template: '{{selected_text}}\n\n', system: '', collection_id: (ai.lib.collections.find((c) => c.standard === 'default') || ai.lib.collections[0])?.id || null, model: '' }
    : ai.lib.prompts.find((x) => x.id === id);
  if (!p) { go('#/settings/prompts'); return; }
  const settingsOnly = !!p.fixed;
  const locked = !!p.locked && !p.fixed;
  const name = h('input', { class: 'field-input', value: p.name || '', 'aria-label': 'Name', disabled: settingsOnly || locked });
  const coll = h('select', { class: 'field-input', 'aria-label': 'Model collection', disabled: locked },
    h('option', { value: '' }, '(none: OpenRouter free router)'),
    ai.lib.collections.map((c) => h('option', { value: c.id, selected: c.id === p.collection_id }, c.name)));
  const model = h('select', { class: 'field-input', 'aria-label': 'Model', disabled: locked });
  const fillModels = () => {
    const c = ai.lib.collections.find((x) => x.id === coll.value);
    const ids = (c?.models || []).map((m) => m.id);
    if (p.model && !ids.includes(p.model)) ids.push(p.model);
    model.replaceChildren(h('option', { value: '' }, `Collection's default${c?.default_model ? ` (${c.default_model})` : ''}`), ...ids.map((m) => h('option', { value: m, selected: m === p.model }, m)));
  };
  coll.onchange = fillModels; fillModels();
  const template = h('textarea', { class: 'field-area', 'aria-label': 'Prompt text', disabled: settingsOnly || locked }, p.template || '');
  const system = h('textarea', { class: 'field-area', style: { minHeight: '90px' }, 'aria-label': 'System message', disabled: settingsOnly || locked }, p.system || '');
  const temp = h('input', { class: 'field-input', type: 'number', step: '0.1', min: '0', max: '2', inputmode: 'decimal', value: p.temperature ?? '', placeholder: 'collection', 'aria-label': 'Temperature', disabled: locked });
  const maxT = h('input', { class: 'field-input', type: 'number', min: '1', inputmode: 'numeric', value: p.max_tokens ?? '', placeholder: 'collection', 'aria-label': 'Max output tokens', disabled: locked });
  const line = saveLine(locked ? '' : 'Changes save by themselves.');
  const auto = autosave(async () => {
    const saved = await ai.savePrompt({ id: p.id, name: name.value, template: template.value, system: system.value, collection_id: coll.value || null, model: model.value,
      temperature: temp.value, max_tokens: maxT.value, reasoning_effort: p.reasoning_effort || '' });
    p.id = saved.id;   // a new prompt: later changes go to the same one
  }, line);
  if (!locked) auto.watch(name, coll, model, template, system, temp, maxT);
  if (!settingsOnly && !locked) { varHints(template, ai.VARIABLES); varHints(system, ai.VARIABLES); }
  page(root, id === 'new' ? 'New prompt' : p.name, '#/settings/prompts',
    settingsOnly ? h('p', { class: 'note' }, 'A standard prompt: its text is fixed, its model settings can change.') : null,
    locked ? h('p', { class: 'note' }, 'Locked on the desktop. Unlock it there to change it.') : null,
    line,
    h('label', { class: 'field-label' }, 'Name'), name,
    h('label', { class: 'field-label' }, 'Model collection'), coll,
    h('label', { class: 'field-label' }, 'Model'), model,
    h('div', { class: 'row2' }, h('div', {}, h('label', { class: 'field-label' }, 'Temperature'), temp), h('div', {}, h('label', { class: 'field-label' }, 'Max output tokens'), maxT)),
    h('label', { class: 'field-label' }, 'Prompt text'), template,
    h('p', { class: 'note' }, 'Type {{ to put in a variable: {{before}} {{after}} {{selected_text}} {{selected_documents}} {{user_input}}'),
    h('label', { class: 'field-label' }, 'System message (optional)'), system,
    h('div', { style: { height: '16px' } }),
    !p.fixed && !locked && id !== 'new' ? h('div', { style: { marginTop: '10px' } }, button('Delete prompt', async () => {
      if (!(await confirmSheet(`Delete "${p.name}"?`, 'It is removed from the library on the desktop too.', { ok: 'Delete', danger: true }))) return;
      setLeave(null);
      try { await ai.deletePrompt(p.id); go('#/settings/prompts'); } catch (e) { toast(e.message, 'error'); }
    }, 'ghost wide')) : null);
}

// ---------- model collections ----------
export async function mountCollections(root) {
  await saving;
  if (!(await libraryOrSay(root))) return;
  const rows = ai.lib.collections.map((c) => item(c.name, `${c.models.length} model${c.models.length === 1 ? '' : 's'} · default ${c.default_model || '—'}`, () => go(`#/settings/collection/${c.id}`),
    c.standard ? h('span', { class: 'tag' }, 'standard') : icon('chevron')));
  page(root, 'Model collections', '#/settings/ai',
    h('p', { class: 'note' }, 'Groups of models your prompts choose from. Shared with the desktop.'),
    rows.length ? h('div', { class: 'list' }, rows) : h('div', { class: 'empty' }, h('b', {}, 'No collections yet'),
      button('Make the standard collections', async () => { const made = await ai.ensureStandardCollections(); toast(made.length ? 'Made Default, Free and Top Weekly.' : 'Could not reach OpenRouter.'); mountCollections(root); }, 'primary')),
    h('div', { style: { height: '14px' } }),
    button([icon('plus'), 'New collection'], () => go('#/settings/collection/new'), 'wide'));
}

export async function mountCollection(root, id) {
  if (!(await libraryOrSay(root))) return;
  const c = id === 'new' ? { name: '', description: '', models: [{ id: ai.FREE_MODEL }], default_model: ai.FREE_MODEL, temperature: 0.7, max_tokens: null }
    : JSON.parse(JSON.stringify(ai.lib.collections.find((x) => x.id === id) || null));
  if (!c) { go('#/settings/collections'); return; }
  const name = h('input', { class: 'field-input', value: c.name, 'aria-label': 'Name' });
  const desc = h('textarea', { class: 'field-input', rows: '2', style: { minHeight: '70px' }, 'aria-label': 'Description' }, c.description || '');
  const temp = h('input', { class: 'field-input', type: 'number', step: '0.1', min: '0', max: '2', inputmode: 'decimal', value: c.temperature ?? '', 'aria-label': 'Temperature' });
  const maxT = h('input', { class: 'field-input', type: 'number', min: '1', inputmode: 'numeric', value: c.max_tokens ?? '', placeholder: "model's maximum", 'aria-label': 'Max output tokens' });
  const modelsEl = h('div', {});
  let paintModels = () => modelsEl.replaceChildren(...(c.models.length ? c.models.map((m) => h('div', { class: 'model-row' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Make ${m.id} the default`, onclick: () => { c.default_model = m.id; paintModels(); } }, icon(c.default_model === m.id ? 'check' : 'spark')),
    h('div', { class: 't' }, h('b', {}, m.name || m.id), h('span', {}, `${m.id} · in ${ai.perMillion(m.prompt_price)} / out ${ai.perMillion(m.completion_price)} per M`), c.default_model === m.id ? h('div', { class: 'def' }, 'DEFAULT') : null),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove ${m.id}`, onclick: () => { c.models = c.models.filter((x) => x.id !== m.id); if (c.default_model === m.id) c.default_model = c.models[0]?.id || ''; paintModels(); } }, icon('close'))))
    : [h('p', { class: 'note' }, 'No models yet.')]));
  const line = saveLine('Changes save by themselves.');
  const auto = autosave(async () => {
    const saved = await ai.saveCollection({ ...c, name: name.value, description: desc.value, temperature: temp.value, max_tokens: maxT.value });
    c.id = saved.id;   // a new collection: later changes go to the same one
  }, line);
  auto.watch(name, desc, temp, maxT);
  const repaint = paintModels;
  paintModels = () => { repaint(); auto.soon(); };   // adding, removing or choosing the default model saves too
  repaint();
  const add = () => addModelSheet((m) => { if (!c.models.some((x) => x.id === m.id)) c.models.push(m); if (!c.default_model) c.default_model = m.id; paintModels(); });
  page(root, id === 'new' ? 'New collection' : c.name, '#/settings/collections',
    c.standard === 'top-weekly' ? h('p', { class: 'note' }, 'The desktop refreshes Top Weekly once a week and replaces changes to its models.') : null,
    line,
    h('label', { class: 'field-label' }, 'Name'), name,
    h('label', { class: 'field-label' }, 'Description'), desc,
    h('p', { class: 'group' }, 'Models'), h('div', { class: 'list', style: { padding: '0 8px' } }, modelsEl),
    h('div', { style: { height: '10px' } }), button([icon('plus'), 'Add a model'], add, 'wide'),
    h('div', { class: 'row2' }, h('div', {}, h('label', { class: 'field-label' }, 'Temperature'), temp), h('div', {}, h('label', { class: 'field-label' }, 'Max output tokens'), maxT)),
    h('div', { style: { height: '16px' } }),
    id !== 'new' ? h('div', { style: { marginTop: '10px' } }, button('Delete collection', async () => {
      if (!(await confirmSheet(`Delete "${c.name}"?`, 'It is removed on the desktop too.', { ok: 'Delete', danger: true }))) return;
      setLeave(null);
      try { await ai.deleteCollection(c.id); go('#/settings/collections'); } catch (e) { toast(e.message, 'error'); }
    }, 'ghost wide')) : null);
}

function addModelSheet(onPick) {
  const q = h('input', { class: 'field-input', type: 'search', placeholder: 'Search models, e.g. claude, free, gemini', 'aria-label': 'Search models', autocomplete: 'off' });
  const results = h('div', {});
  let t = 0;
  const run = async () => {
    try {
      const hits = await ai.searchModels(q.value, 40);
      results.replaceChildren(...(hits.length ? hits.map((m) => h('button', { type: 'button', class: 'model-row', style: { width: '100%', border: '0', background: 'none', textAlign: 'left' },
        onclick: () => { onPick({ ...m }); s.close('done'); toast(`Added ${m.name}.`); } },
      h('div', { class: 't' }, h('b', {}, m.name), h('span', {}, `${m.id} · in ${ai.perMillion(m.prompt_price)} / out ${ai.perMillion(m.completion_price)} per M`)), icon('plus')))
        : [h('p', { class: 'note' }, 'No models match.')]));
    } catch (e) { results.replaceChildren(h('p', { class: 'note' }, e.message)); }
  };
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 200); });
  const s = sheet({ title: 'Add a model', tall: true, body: h('div', {}, q, h('div', { style: { height: '8px' } }), results) });
  run();
  setTimeout(() => q.focus(), 80);
}

/** One model setting (an OpenRouter model id), with its default: search the models that can do the job. */
function modelSetting(root, key, title, dflt, note, filter, again = () => mountSettings(root, 'ai')) {
  pickModel({ title, current: kvGet(key, '') || dflt, collections: false, filter, note, dflt: { id: dflt, label: 'the default' },
    onPick: async (id) => { await kvSet(key, id === dflt ? '' : id); toast(`${title}: ${id}`); again(); } });
}

// ---------- Desktop 2-column Settings (branch hawk, >= 960px) ----------
// Matches Kalamo Desktop's Settings (kalamo/static/js/settingsdlg.js):
// 220px left sidebar (search + Library Settings & Global Settings tabs, arrow-key nav)
// + inline right content pane with native desktop controls and inline Prompts/Collections subviews.

const DESK_SETTINGS_RECT_KEY = 'kalamo.deskSettingsRect';
let activeDesktopModal = null;

function buildDesktopSettingsView({ initialGroup = 'folders', initialSubtab = null, statusEl = null, onClose = null } = {}) {
  let activeGroup = desktopGroupOf(initialGroup)?.id || 'folders';
  const groupSubtabs = {
    mode: 'mode',
    folders: 'folders',
    ai: 'prompts',
    language: 'dictation',
    about: 'about',
  };
  if (initialSubtab && VALID_DESKTOP_SUBTABS[activeGroup]?.includes(initialSubtab)) {
    groupSubtabs[activeGroup] = initialSubtab;
  }
  let subviewFlush = null;
  let saveTimer = 0;

  const flashSaved = () => {
    if (!statusEl) return;
    statusEl.textContent = 'Saved.';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { if (statusEl) statusEl.textContent = ''; }, 1500);
  };
  const prevDesktopSave = activeDesktopSave;
  activeDesktopSave = flashSaved;

  const flush = async () => {
    const fn = subviewFlush;
    subviewFlush = null;
    if (fn) { try { await fn(); } catch (e) { /* handled in autosave */ } }
  };

  const panel = h('div', { class: 'desk-set-panel', role: 'tabpanel' });
  const tabs = {};
  const secState = { library: true, global: true };

  // Search box at top of sidebar
  const searchInput = h('input', {
    class: 'field-input desk-set-search',
    type: 'search',
    placeholder: 'Search settings',
    'aria-label': 'Search settings',
    autocomplete: 'off',
  });
  const searchResults = h('div', { class: 'desk-set-search-results', hidden: true });

  // Section concertinas: Library Settings & Global Settings
  const makeTab = (g) => {
    const btn = h('button', {
      type: 'button',
      class: 'desk-set-tab',
      role: 'tab',
      id: `desk-sett-${g.id}`,
      'aria-selected': 'false',
      tabindex: '-1',
      dataset: { group: g.id },
      onclick: () => selectGroup(g.id),
    }, icon(g.icon), h('span', {}, g.name));
    tabs[g.id] = btn;
    return btn;
  };

  const secEls = {};
  const makeSection = (secKey, label) => {
    const body = h('div', { class: 'desk-set-sec-body' },
      ...DESKTOP_GROUPS.filter((g) => g.section === secKey).map(makeTab));
    const toggle = h('button', {
      type: 'button',
      class: 'desk-set-sec-toggle open',
      'aria-expanded': 'true',
      onclick: () => {
        secState[secKey] = !secState[secKey];
        toggle.classList.toggle('open', secState[secKey]);
        toggle.setAttribute('aria-expanded', String(secState[secKey]));
        body.classList.toggle('hidden', !secState[secKey]);
      },
    }, label);
    secEls[secKey] = { toggle, body };
    return h('div', { class: 'desk-set-sec', dataset: { section: secKey } }, toggle, body);
  };

  const navList = h('div', { class: 'desk-set-nav-list', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Settings groups' },
    makeSection('library', 'Library Settings'),
    makeSection('global', 'Global Settings'));

  const visibleGroupIds = () => {
    const out = [];
    for (const g of DESKTOP_GROUPS) {
      if (secState[g.section]) out.push(g.id);
    }
    return out;
  };

  navList.addEventListener('keydown', (e) => {
    if (e.target.classList.contains('desk-set-sec-toggle')) return;
    const ids = visibleGroupIds();
    if (!ids.length) return;
    const i = ids.indexOf(activeGroup);
    const n = e.key === 'ArrowDown' ? i + 1
      : e.key === 'ArrowUp' ? i - 1
      : e.key === 'Home' ? 0
      : e.key === 'End' ? ids.length - 1 : null;
    if (n == null) return;
    e.preventDefault();
    const nextId = ids[(n + ids.length) % ids.length];
    selectGroup(nextId);
    tabs[nextId]?.focus();
  });

  const clearSearch = () => {
    searchInput.value = '';
    searchResults.hidden = true;
    navList.hidden = false;
  };

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && searchInput.value) {
      e.preventDefault();
      e.stopPropagation();
      clearSearch();
    }
  });

  searchInput.addEventListener('input', () => {
    const t = searchInput.value.trim().toLowerCase();
    navList.hidden = !!t;
    searchResults.hidden = !t;
    if (!t) return;
    const hits = DESKTOP_SEARCH.filter(([w, g]) => {
      const grp = desktopGroupOf(g);
      return grp && (w.toLowerCase().includes(t) || grp.words.includes(t) || grp.name.toLowerCase().includes(t));
    });
    searchResults.replaceChildren(...(hits.length
      ? hits.map(([w, g, sub]) => h('button', {
        type: 'button',
        class: 'desk-set-hit',
        onclick: () => { clearSearch(); selectGroup(g, sub || null); tabs[desktopGroupOf(g)?.id || g]?.focus(); },
      }, h('b', {}, w), h('span', {}, desktopGroupOf(g).name)))
      : [h('p', { class: 'desk-set-nohit' }, 'No setting found. Try key, colour or sync.')]));
  });

  const nav = h('nav', { class: 'desk-set-nav', 'aria-label': 'Settings navigation' }, searchInput, navList, searchResults);

  const crumbBar = (parts) => h('div', { class: 'desk-set-crumb' }, ...parts.flatMap((p, idx) => {
    const node = p.onclick
      ? h('button', { type: 'button', class: 'desk-set-crumb-btn', onclick: p.onclick }, p.label)
      : h('b', {}, p.label);
    return idx === 0 ? [node] : [h('span', { class: 'desk-set-crumb-sep', 'aria-hidden': 'true' }, '›'), node];
  }));

  async function openSub(kind) {
    await flush();
    panel.scrollTop = 0;
    if (kind === 'prompts' || kind === 'prompt') return renderSubPrompts();
    if (kind === 'collections' || kind === 'collection') return renderSubCollections();
  }

  async function loadLibInline(title) {
    try { await ai.loadLibrary(); return true; } catch (e) {
      panel.replaceChildren(
        crumbBar([{ label: 'AI & keys', onclick: () => selectGroup('ai') }, { label: title }]),
        h('div', { class: 'empty' }, h('b', {}, `Could not load ${title.toLowerCase()}`), h('p', { class: 'muted small' }, e.message)));
      return false;
    }
  }

  async function renderSubPrompts() {
    await saving;
    if (!(await loadLibInline('Prompts'))) return;
    const host = h('div', { class: 'desk-lib-body', style: { padding: '4px 0' } });
    panel.replaceChildren(
      crumbBar([{ label: 'AI & keys', onclick: () => selectGroup('ai') }, { label: 'Prompts' }]),
      host);
    await mountPromptLibraryContent(host, {
      onPopout: () => {
        if (typeof onClose === 'function') onClose();
        openPromptLibraryDialog();
      },
    });
  }

  async function renderSubCollections() {
    await saving;
    if (!(await loadLibInline('Model collections'))) return;
    const host = h('div', { class: 'desk-lib-body', style: { padding: '4px 0' } });
    panel.replaceChildren(
      crumbBar([{ label: 'AI & keys', onclick: () => selectGroup('ai') }, { label: 'Model collections' }]),
      host);
    await mountModelCollectionsContent(host, {
      onPopout: () => {
        if (typeof onClose === 'function') onClose();
        openModelCollectionsDialog();
      },
    });
  }

  async function selectGroup(id, subtab = null) {
    const g = desktopGroupOf(id) || DESKTOP_GROUPS[0];
    await flush();
    activeGroup = g.id;
    if (subtab && VALID_DESKTOP_SUBTABS[g.id]?.includes(subtab)) {
      groupSubtabs[g.id] = subtab;
    }
    // Ensure the section containing this group is expanded
    if (!secState[g.section]) {
      secState[g.section] = true;
      secEls[g.section].toggle.classList.add('open');
      secEls[g.section].toggle.setAttribute('aria-expanded', 'true');
      secEls[g.section].body.classList.remove('hidden');
    }
    for (const grp of DESKTOP_GROUPS) {
      const on = grp.id === activeGroup;
      tabs[grp.id].setAttribute('aria-selected', String(on));
      tabs[grp.id].tabIndex = on ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', `desk-sett-${activeGroup}`);
    const body = buildGroupBody(panel, activeGroup, {
      again: () => selectGroup(activeGroup, groupSubtabs[activeGroup] || null),
      openSub,
      activeSubtab: groupSubtabs[activeGroup] || null,
      setSubtab: (nextSub) => selectGroup(activeGroup, nextSub),
    });
    panel.replaceChildren(h('h3', { class: 'desk-set-panel-title' }, g.name), ...body.filter(Boolean));
    panel.scrollTop = 0;
  }

  const el = h('div', { class: 'desk-set-wrap' }, nav, panel);
  selectGroup(activeGroup, groupSubtabs[activeGroup] || null);

  // Back from Microsoft's or Dropbox's sign-in that was started from Storage
  if (activeGroup === 'folders') {
    const after = takeAfterSignIn();
    if (after.startsWith('choose:') && providerFor(after.slice(7))?.signedIn()) {
      startStorage(panel, () => selectGroup('folders', 'cloud')).pickFolder(providerFor(after.slice(7)));
    } else if (after.startsWith('switch:') && providerFor(after.slice(7))?.signedIn()) {
      const Q = providerFor(after.slice(7));
      const sf = kvGet(Q.folderKey, null);
      const stg = startStorage(panel, () => selectGroup('folders', 'cloud'));
      if (sf?.id) stg.switchSavedFolder(Q, sf);
      else stg.pickFolder(Q);
    }
  }

  return {
    el,
    selectGroup,
    focusActive: () => tabs[activeGroup]?.focus(),
    flush,
    destroy() {
      clearTimeout(saveTimer);
      if (activeDesktopSave === flashSaved) activeDesktopSave = prevDesktopSave;
    },
  };
}

function mountDesktopSettingsPage(root, group) {
  const statusEl = h('span', { class: 'desk-set-status', role: 'status', 'aria-live': 'polite' });
  const initial = group && desktopGroupOf(group) ? desktopGroupOf(group).id : 'folders';
  const initialSubtab = DESKTOP_ALIAS_SUBTABS[group] || null;
  const view = buildDesktopSettingsView({ initialGroup: initial, initialSubtab, statusEl, onClose: () => closePage() });
  const closePage = async () => { await view.flush(); view.destroy(); go(getSettingsBack()); };
  setLeave(() => { view.flush(); view.destroy(); });
  root.replaceChildren(h('div', { class: 'screen desk-settings-page' },
    h('header', { class: 'bar desk-settings-page-bar' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Back', onclick: closePage }, icon('back')),
      h('h1', {}, 'Settings'),
      statusEl,
      h('button', { type: 'button', class: 'btn primary', onclick: closePage }, 'Close')),
    h('div', { class: 'desk-settings-page-shell' }, view.el)));
}

/**
 * Open the truly floating, draggable & resizable 2-column Desktop Settings window (>= 960px).
 * Falls back to navigating to #/settings on phones (< 960px).
 */
export function openDesktopSettings(initialGroup = 'folders') {
  if (!isDesktopViewport()) {
    go(initialGroup && groupOf(initialGroup) ? `#/settings/${initialGroup}` : '#/settings');
    return null;
  }
  const resolvedGroup = desktopGroupOf(initialGroup)?.id || 'folders';
  const initialSubtab = DESKTOP_ALIAS_SUBTABS[initialGroup] || null;
  if (activeDesktopModal && activeDesktopModal.backdrop.isConnected) {
    if (initialGroup && desktopGroupOf(initialGroup)) activeDesktopModal.view.selectGroup(resolvedGroup, initialSubtab);
    activeDesktopModal.view.focusActive();
    return activeDesktopModal;
  }

  const prevFocus = document.activeElement;
  const statusEl = h('span', { class: 'desk-set-status', role: 'status', 'aria-live': 'polite' });
  const view = buildDesktopSettingsView({ initialGroup: resolvedGroup, initialSubtab, statusEl, onClose: () => close() });

  const clampRect = (left, top, width, height) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;
    const maxW = Math.max(320, vw - pad * 2);
    const maxH = Math.max(320, vh - pad * 2);
    const minW = Math.min(680, maxW);
    const minH = Math.min(440, maxH);
    const w = Math.max(minW, Math.min(width, maxW));
    const hgt = Math.max(minH, Math.min(height, maxH));
    const l = Math.max(pad, Math.min(Math.max(pad, vw - w - pad), left));
    const t = Math.max(pad, Math.min(Math.max(pad, vh - hgt - pad), top));
    return { left: Math.round(l), top: Math.round(t), width: Math.round(w), height: Math.round(hgt) };
  };

  const defaultRect = () => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(1020, Math.max(Math.min(740, vw - 16), Math.round(vw * 0.72)));
    const hgt = Math.min(820, Math.max(Math.min(500, vh - 16), Math.round(vh * 0.82)));
    return clampRect((vw - w) / 2, (vh - hgt) / 2, w, hgt);
  };

  const loadRect = () => {
    try {
      const raw = sessionStorage.getItem(DESK_SETTINGS_RECT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Number.isFinite(parsed.left) && Number.isFinite(parsed.top)
            && Number.isFinite(parsed.width) && Number.isFinite(parsed.height)) {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          // If saved coordinates no longer fit comfortably on a smaller screen, re-center cleanly
          if (parsed.top < 8 || parsed.left < 8 || parsed.top + Math.min(parsed.height, vh - 16) > vh - 8 || parsed.left + Math.min(parsed.width, vw - 16) > vw - 8) {
            return defaultRect();
          }
          return clampRect(parsed.left, parsed.top, parsed.width, parsed.height);
        }
      }
    } catch (e) { /* ignore storage errors */ }
    return defaultRect();
  };

  let curRect = loadRect();

  const applyRect = (r, { save = false } = {}) => {
    curRect = clampRect(r.left, r.top, r.width, r.height);
    dlg.style.left = `${curRect.left}px`;
    dlg.style.top = `${curRect.top}px`;
    dlg.style.width = `${curRect.width}px`;
    dlg.style.height = `${curRect.height}px`;
    if (save) {
      try { sessionStorage.setItem(DESK_SETTINGS_RECT_KEY, JSON.stringify(curRect)); } catch (e) { /* ignore */ }
    }
  };

  const centerWindow = () => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = dlg.getBoundingClientRect();
    const w = r.width || curRect.width;
    const hgt = r.height || curRect.height;
    applyRect({ left: (vw - w) / 2, top: (vh - hgt) / 2, width: w, height: hgt }, { save: true });
  };

  let resizeObs = null;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    const r = dlg.getBoundingClientRect();
    if (r.width >= 680 && r.height >= 440) {
      try {
        sessionStorage.setItem(DESK_SETTINGS_RECT_KEY, JSON.stringify(clampRect(r.left, r.top, r.width, r.height)));
      } catch (e) { /* ignore */ }
    }
    if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
    await view.flush();
    view.destroy();
    window.removeEventListener('keydown', onKeydown);
    window.removeEventListener('resize', onWinResize);
    window.removeEventListener('kalamo:desktop-mode', onModeChange);
    backdrop.remove();
    if (activeDesktopModal && activeDesktopModal.backdrop === backdrop) activeDesktopModal = null;
    if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
      try { prevFocus.focus(); } catch (e) { /* ignore */ }
    }
  }

  const onKeydown = (e) => {
    if (e.key !== 'Escape') return;
    // Do not close Settings modal if a nested sheet/dialog is currently open above it
    if (document.querySelector('.sheet.in, .shade.in')) return;
    e.preventDefault();
    close();
  };
  const onWinResize = () => {
    if (!dlg.isConnected) return;
    const r = dlg.getBoundingClientRect();
    applyRect({ left: r.left, top: r.top, width: r.width || curRect.width, height: r.height || curRect.height });
  };
  const onModeChange = (e) => {
    if (e.detail && !e.detail.desktop) close();
  };

  const head = h('div', { class: 'desk-settings-head', title: 'Drag to move · Double-click to center' },
    h('h2', {}, 'Settings'),
    h('button', { type: 'button', class: 'desk-settings-x', 'aria-label': 'Close Settings', title: 'Close (Esc)', onclick: close }, '✕'));

  let drag = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const r = dlg.getBoundingClientRect();
    drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origLeft: r.left, origTop: r.top, width: r.width, height: r.height };
    dlg.classList.add('dragging');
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
    dlg.classList.remove('dragging');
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

  const dlg = h('div', { class: 'desk-settings-dlg', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Settings' },
    head,
    view.el,
    h('div', { class: 'desk-settings-foot' },
      statusEl,
      h('button', { type: 'button', class: 'btn primary', onclick: close }, 'Close')));

  const backdrop = h('div', {
    class: 'desk-settings-backdrop',
  }, dlg);

  applyRect(curRect);
  document.body.append(backdrop);
  if (typeof ResizeObserver !== 'undefined') {
    let firstResize = true;
    resizeObs = new ResizeObserver(() => {
      if (firstResize) { firstResize = false; return; }
      if (!dlg.isConnected || drag) return;
      const r = dlg.getBoundingClientRect();
      if (r.width >= 680 && r.height >= 440) {
        curRect = clampRect(r.left, r.top, r.width, r.height);
        try { sessionStorage.setItem(DESK_SETTINGS_RECT_KEY, JSON.stringify(curRect)); } catch (e) { /* ignore */ }
      }
    });
    resizeObs.observe(dlg);
  }
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('resize', onWinResize);
  window.addEventListener('kalamo:desktop-mode', onModeChange);

  activeDesktopModal = { backdrop, dlg, view, close };
  setTimeout(() => view.focusActive(), 20);
  return activeDesktopModal;
}

function fmtVoiceMb(bytes) {
  const mb = (Number(bytes) || 0) / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round((Number(bytes) || 0) / 1024)} KB`;
}

/** Inline Desktop PWA panel for up to 5 AI Read Aloud languages (1:1 LDA settingsdlg.js parity). */
function buildDesktopAiLangsPanel() {
  const picked = new Set(aiReadLangs());
  const countEl = h('p', { class: 'note', style: { margin: '4px 0 8px' } });
  const search = h('input', {
    type: 'search',
    class: 'field-input',
    placeholder: 'Search languages (e.g. Afrikaans, Zulu, French)…',
    style: { marginBottom: '8px' },
  });
  const grid = h('div', {
    style: {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fill, minmax(165px, 1fr))',
      gap: '6px',
      maxHeight: '190px',
      overflowY: 'auto',
      padding: '8px',
      border: '1px solid var(--line)',
      borderRadius: '8px',
      background: 'var(--bg)',
    },
  });

  const paint = () => {
    const q = search.value.trim().toLowerCase();
    const pickedNames = Array.from(picked).map((c) => SORTED_LANGUAGES.find((l) => l.code === c)?.name || c).sort();
    countEl.textContent = `${picked.size} of 5 selected${pickedNames.length ? ` (${pickedNames.join(', ')})` : ''}. English is always included in the Read Aloud popup.`;
    const shown = q
      ? SORTED_LANGUAGES.filter((l) => l.name.toLowerCase().includes(q) || l.code.toLowerCase().includes(q) || l.bcp47.toLowerCase().includes(q))
      : SORTED_LANGUAGES;
    grid.replaceChildren(...(shown.length ? shown.map((l) => {
      const cb = h('input', { type: 'checkbox', checked: picked.has(l.code) });
      cb.addEventListener('change', async () => {
        if (cb.checked) {
          if (picked.size >= 5) {
            cb.checked = false;
            toast('You can pick up to 5 languages (English is always included automatically).');
            return;
          }
          picked.add(l.code);
        } else {
          picked.delete(l.code);
        }
        await kvSet('ai_read_langs', Array.from(picked).join(','));
        if (activeDesktopSave) activeDesktopSave();
        paint();
      });
      return h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.88em', cursor: 'pointer' } }, cb, l.name);
    }) : [h('small', { class: 'muted' }, 'No matching languages.')]));
  };
  search.addEventListener('input', paint);
  paint();

  return h('div', { class: 'ai-langs-panel', style: { marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--line)' } },
    h('strong', { style: { display: 'block', fontSize: '0.92em' } }, 'AI read-aloud languages (up to 5)'),
    countEl,
    search,
    grid);
}

/** Inline Desktop PWA panel for Phase 3 Curated Offline Voice Packs + local .onnx import (1:1 LDA voice_packs_ui.js parity). */
function buildDesktopVoicePacksPanel(onChanged) {
  const root = h('div', { class: 'vp-panel', style: { marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--line)' } });
  const summary = h('p', { class: 'note', style: { margin: '4px 0 8px' } }, 'Loading offline voice catalog…');
  const listBox = h('div', { class: 'vp-list', style: { display: 'flex', flexDirection: 'column', gap: '8px' } });

  async function render(refresh = false) {
    let catalog;
    try { catalog = await loadVoiceCatalog({ refresh }); }
    catch (e) { summary.textContent = 'Could not load voice catalog: ' + e.message; return; }
    const installed = listInstalledPacks();
    const localOnly = installed.filter((p) => p.localImport);
    summary.textContent = installed.length
      ? `${installed.length} offline voice pack${installed.length === 1 ? '' : 's'} installed (${fmtVoiceMb(totalInstalledBytes())} cached locally). All catalog packs are vetted commercial-safe.`
      : 'No offline voice packs downloaded yet. Download a pack once to read aloud 100% free & offline, or import your own .onnx voice.';

    listBox.replaceChildren();
    const sortedVoices = [...catalog.voices].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
    for (const v of sortedVoices) {
      const has = isPackInstalled(v.id);
      const prog = h('small', { class: 'muted vp-prog', style: { display: 'none', marginTop: '4px' } });
      const actions = h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexShrink: '0' } });
      if (v.status === 'ready') {
        if (has) {
          actions.append(
            h('span', { class: 'badge', style: { fontSize: '0.78em', padding: '2px 6px', borderRadius: '4px', background: 'var(--accent-soft, rgba(128,128,128,.15))' } }, 'Installed ✓'),
            h('button', { type: 'button', class: 'btn small', onclick: () => {
              readAloud(sampleTextForLang(v.lang), { title: v.name, mode: 'offline', skipLangPicker: true });
            } }, 'Test'),
            h('button', { type: 'button', class: 'btn small', onclick: async () => {
              await deleteVoicePack(v.id);
              toast(`Removed offline voice pack: ${v.name}`);
              render(false);
              onChanged?.();
            } }, 'Delete'),
          );
        } else {
          const dlBtn = h('button', { type: 'button', class: 'btn small', onclick: async () => {
            dlBtn.disabled = true;
            prog.style.display = 'block';
            prog.textContent = 'Starting download…';
            try {
              await downloadVoicePack(v, (p) => {
                if (p.phase === 'config') prog.textContent = 'Downloading config…';
                else if (p.phase === 'model') {
                  const pct = p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
                  prog.textContent = `Downloading model… ${pct}% (${fmtVoiceMb(p.done)})`;
                } else if (p.phase === 'verify') prog.textContent = 'Verifying SHA-256…';
              });
              toast(`Installed offline voice: ${v.name}`);
              render(false);
              onChanged?.();
            } catch (e) {
              dlBtn.disabled = false;
              prog.textContent = 'Failed: ' + e.message;
              toast('Voice pack download failed: ' + e.message, 'error', 8000);
            }
          } }, `Download (~${v.size_mb} MB)`);
          actions.append(dlBtn);
        }
      } else {
        actions.append(h('span', { class: 'muted small' }, 'Coming soon'));
      }

      listBox.append(h('div', {
        class: 'vp-row',
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' },
      },
      h('div', { style: { minWidth: '0' } },
        h('div', { style: { fontWeight: '600' } }, `${v.name} `, h('small', { class: 'muted' }, `(${v.lang})`)),
        h('small', { class: 'muted', style: { display: 'block' } }, `${v.source} · ${v.license}`),
        v.note ? h('small', { class: 'muted', style: { display: 'block', marginTop: '2px' } }, v.note) : null,
        prog),
      actions));
    }

    for (const lp of localOnly) {
      listBox.append(h('div', {
        class: 'vp-row',
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: '8px' },
      },
      h('div', {},
        h('div', { style: { fontWeight: '600' } }, `${lp.name} `, h('small', { class: 'muted' }, `(${lp.lang})`)),
        h('small', { class: 'muted' }, `Local .onnx import · ${fmtVoiceMb(lp.bytes)}`)),
      h('button', { type: 'button', class: 'btn small', onclick: async () => {
        await deleteVoicePack(lp.id);
        toast(`Removed local voice: ${lp.name}`);
        render(false);
        onChanged?.();
      } }, 'Delete')));
    }
  }

  const modInput = h('input', { type: 'file', accept: '.onnx', style: { display: 'none' } });
  const cfgInput = h('input', { type: 'file', accept: '.json', style: { display: 'none' } });
  const langInput = h('select', { class: 'desk-set-select vp-import-lang', style: { maxWidth: '190px' } },
    ...[['af-ZA', 'Afrikaans (af-ZA)'], ['zu-ZA', 'isiZulu (zu-ZA)'], ['xh-ZA', 'isiXhosa (xh-ZA)'],
      ['st-ZA', 'Sesotho (st-ZA)'], ['tn-ZA', 'Setswana (tn-ZA)'], ['nso-ZA', 'Sepedi (nso-ZA)'],
      ['en-ZA', 'English (en-ZA)'], ['en-GB', 'English (en-GB)'], ['nl-NL', 'Dutch (nl-NL)']]
      .map(([v, t]) => h('option', { value: v }, t)));
  let pickedModel = null;
  const importStatus = h('small', { class: 'muted', style: { display: 'block', marginTop: '4px' } });

  modInput.addEventListener('change', () => {
    pickedModel = modInput.files?.[0] || null;
    if (!pickedModel) return;
    importStatus.textContent = `Selected ${pickedModel.name}. Now choose the matching .onnx.json config file…`;
    cfgInput.click();
  });
  cfgInput.addEventListener('change', async () => {
    const cfgFile = cfgInput.files?.[0] || null;
    if (!pickedModel || !cfgFile) return;
    importStatus.textContent = 'Importing local voice pack…';
    try {
      const meta = await importLocalVoicePack({ modelFile: pickedModel, configFile: cfgFile, lang: langInput.value });
      toast(`Imported local offline voice: ${meta.name}`);
      importStatus.textContent = `Imported ${meta.name} (${meta.lang}).`;
      pickedModel = null; modInput.value = ''; cfgInput.value = '';
      render(false);
      onChanged?.();
    } catch (e) {
      importStatus.textContent = 'Import failed: ' + e.message;
      toast('Local voice import failed: ' + e.message, 'error', 8000);
    }
  });

  const headRow = h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px', flexWrap: 'wrap' } },
    h('strong', {}, 'Offline Voice Packs (Curated Catalog)'),
    h('button', { type: 'button', class: 'btn small', onclick: async () => {
      summary.textContent = 'Checking Kalamo catalog for new voices…';
      await render(true);
      toast('Offline voice catalog checked.');
    } }, 'Check for new voices'));

  const importBox = h('details', { style: { marginTop: '10px', padding: '8px 10px', border: '1px dashed var(--line)', borderRadius: '8px' } },
    h('summary', { style: { cursor: 'pointer', fontSize: '0.88em', fontWeight: '600' } }, 'Advanced: Import a custom local .onnx voice file'),
    h('small', { class: 'muted', style: { display: 'block', margin: '6px 0' } }, 'Only needed if you have your own .onnx voice file on this computer. Choose which language the file speaks, then select the .onnx and .onnx.json files.'),
    h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
      h('small', {}, 'Voice language:'),
      langInput,
      h('button', { type: 'button', class: 'btn small', onclick: () => modInput.click() }, 'Choose .onnx & .json…')),
    modInput, cfgInput, importStatus);

  root.append(headRow, summary, listBox, importBox);
  render(false);
  return root;
}

/** Phase 3: Mobile sheet for curated commercial-safe Offline Voice Packs + local .onnx import. */
function openMobileVoicePacksSheet(onChanged) {
  const summary = h('p', { class: 'note' }, 'Loading offline voice catalog…');
  const box = h('div', { class: 'list' });
  const modInput = h('input', { type: 'file', accept: '.onnx', style: { display: 'none' } });
  const cfgInput = h('input', { type: 'file', accept: '.json', style: { display: 'none' } });
  const langSel = h('select', { class: 'field-input', style: { marginBottom: '8px' } },
    ...[['af-ZA', 'Afrikaans (af-ZA)'], ['zu-ZA', 'isiZulu (zu-ZA)'], ['xh-ZA', 'isiXhosa (xh-ZA)'],
      ['st-ZA', 'Sesotho (st-ZA)'], ['tn-ZA', 'Setswana (tn-ZA)'], ['nso-ZA', 'Sepedi (nso-ZA)'],
      ['en-ZA', 'English (en-ZA)'], ['en-GB', 'English (en-GB)'], ['nl-NL', 'Dutch (nl-NL)']]
      .map(([v, t]) => h('option', { value: v }, t)));
  let pickedModel = null;
  const importNote = h('p', { class: 'note' });

  async function render(refresh = false) {
    let catalog;
    try { catalog = await loadVoiceCatalog({ refresh }); }
    catch (e) { summary.textContent = 'Could not load catalog: ' + e.message; return; }
    const installed = listInstalledPacks();
    const localOnly = installed.filter((p) => p.localImport);
    summary.textContent = installed.length
      ? `${installed.length} installed (${fmtVoiceMb(totalInstalledBytes())} cached). All catalog voices are commercial-safe.`
      : 'Download a vetted commercial-safe voice pack once to read aloud 100% free & offline, or import your own .onnx voice.';

    box.replaceChildren();
    const sortedVoices = [...catalog.voices].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' }));
    for (const v of sortedVoices) {
      const has = isPackInstalled(v.id);
      const sub = h('span', {}, `${v.lang} · ${v.source} (${v.license})${v.note ? ' — ' + v.note : ''}`);
      let right;
      if (v.status === 'ready') {
        if (has) {
          right = h('div', { style: { display: 'flex', gap: '6px', flexShrink: '0' } },
            h('button', { type: 'button', class: 'btn small', onclick: (e) => {
              e.stopPropagation();
              readAloud(sampleTextForLang(v.lang), { title: v.name, mode: 'offline', skipLangPicker: true });
            } }, 'Test'),
            h('button', { type: 'button', class: 'btn small', onclick: async (e) => {
              e.stopPropagation();
              await deleteVoicePack(v.id);
              toast(`Removed ${v.name}.`);
              render(false);
              onChanged?.();
            } }, 'Delete'));
        } else {
          const btn = h('button', { type: 'button', class: 'btn small', onclick: async (e) => {
            e.stopPropagation();
            btn.disabled = true;
            btn.textContent = '…';
            try {
              await downloadVoicePack(v, (p) => {
                if (p.phase === 'model' && p.total) btn.textContent = `${Math.min(100, Math.round((p.done / p.total) * 100))}%`;
                else if (p.phase === 'verify') btn.textContent = 'SHA…';
              });
              toast(`Installed ${v.name}.`);
              render(false);
              onChanged?.();
            } catch (err) {
              btn.disabled = false;
              btn.textContent = `~${v.size_mb} MB`;
              toast('Download failed: ' + err.message, 'error', 7000);
            }
          } }, `~${v.size_mb} MB`);
          right = btn;
        }
      } else {
        right = h('span', { class: 'muted small' }, 'Soon');
      }
      box.append(h('div', { class: 'item' }, h('div', { class: 't' }, h('b', {}, v.name), sub), right));
    }

    for (const lp of localOnly) {
      box.append(h('div', { class: 'item' },
        h('div', { class: 't' }, h('b', {}, lp.name), h('span', {}, `${lp.lang} · Local .onnx · ${fmtVoiceMb(lp.bytes)}`)),
        h('button', { type: 'button', class: 'btn small', onclick: async () => {
          await deleteVoicePack(lp.id);
          toast(`Removed ${lp.name}.`);
          render(false);
          onChanged?.();
        } }, 'Delete')));
    }
  }

  modInput.addEventListener('change', () => {
    pickedModel = modInput.files?.[0] || null;
    if (!pickedModel) return;
    importNote.textContent = `Selected ${pickedModel.name}. Now choose the matching .onnx.json config file…`;
    cfgInput.click();
  });
  cfgInput.addEventListener('change', async () => {
    const cfgFile = cfgInput.files?.[0] || null;
    if (!pickedModel || !cfgFile) return;
    try {
      const meta = await importLocalVoicePack({ modelFile: pickedModel, configFile: cfgFile, lang: langSel.value });
      toast(`Imported ${meta.name}.`);
      importNote.textContent = `Imported ${meta.name} (${meta.lang}).`;
      pickedModel = null; modInput.value = ''; cfgInput.value = '';
      render(false);
      onChanged?.();
    } catch (e) {
      importNote.textContent = 'Import failed: ' + e.message;
      toast('Import failed: ' + e.message, 'error', 7000);
    }
  });

  const importDetails = h('details', { style: { marginTop: '14px', padding: '10px', border: '1px dashed var(--line)', borderRadius: '10px' } },
    h('summary', { style: { cursor: 'pointer', fontWeight: '600', fontSize: '0.9em' } }, 'Advanced: Import a custom .onnx voice file'),
    h('p', { class: 'note', style: { margin: '8px 0' } }, 'Only needed if you already have a custom .onnx voice file on your phone. Pick which language the file speaks, then choose the .onnx and .onnx.json files.'),
    h('label', { class: 'note', style: { display: 'block', marginBottom: '4px' } }, 'Language of the file to import:'),
    langSel,
    button('Choose .onnx & .onnx.json files…', () => modInput.click(), 'primary wide'),
    modInput, cfgInput, importNote);

  const body = h('div', {},
    summary,
    h('div', { style: { margin: '8px 0' } }, button('Check catalog for new voices', async () => {
      summary.textContent = 'Checking Kalamo catalog…';
      await render(true);
      toast('Voice catalog checked.');
    }, 'ghost wide')),
    box,
    importDetails);

  sheet({ title: 'Offline voice packs', tall: true, body });
  render(false);
}

/** Multi-select searchable sheet for up to 5 AI Read Aloud languages (47+ languages A-Z; English always included). */
function openAiLangsSheet(onChanged) {
  const picked = new Set(aiReadLangs());
  const counter = h('p', { class: 'note' });
  const search = h('input', { type: 'search', class: 'field-input', placeholder: 'Search languages (e.g. Afrikaans, Zulu, French)…', style: { marginBottom: '10px' } });
  const listEl = h('div', { class: 'list' });

  function paint() {
    const q = search.value.trim().toLowerCase();
    const pickedNames = Array.from(picked).map((c) => SORTED_LANGUAGES.find((l) => l.code === c)?.name || c).sort();
    counter.textContent = `${picked.size} of 5 selected${pickedNames.length ? ` (${pickedNames.join(', ')})` : ''}. English is always included in the Read Aloud popup.`;
    const shown = q ? SORTED_LANGUAGES.filter((l) => l.name.toLowerCase().includes(q) || l.code.toLowerCase().includes(q) || l.bcp47.toLowerCase().includes(q)) : SORTED_LANGUAGES;
    listEl.replaceChildren(...(shown.length ? shown.map((l) => {
      const on = picked.has(l.code);
      return h('button', {
        type: 'button',
        class: `item set-switch`,
        role: 'switch',
        'aria-checked': String(on),
        onclick: async () => {
          if (picked.has(l.code)) {
            picked.delete(l.code);
          } else {
            if (picked.size >= 5) {
              toast('You can pick up to 5 languages (English is always included automatically).');
              return;
            }
            picked.add(l.code);
          }
          await kvSet('ai_read_langs', Array.from(picked).join(','));
          paint();
          onChanged?.();
        },
      }, h('div', { class: 't' }, h('b', {}, l.name), h('span', {}, l.bcp47)), h('span', { class: 'switch', 'aria-hidden': 'true' }, h('i', {})));
    }) : [h('p', { class: 'note' }, 'No matching languages.')]));
  }

  search.addEventListener('input', paint);
  paint();
  sheet({ title: 'AI read-aloud languages', tall: true, body: h('div', {}, counter, search, listEl) });
}
