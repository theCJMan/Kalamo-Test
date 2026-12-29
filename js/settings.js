// Phone/browser settings: secrets (OpenRouter & direct provider keys, Google/Microsoft/Dropbox sign-ins, license tokens,
// and directory handles) stay strictly in the device's own IndexedDB "kv" and NEVER leave the device.
// Non-secret library preferences (SYNCABLE_SETTINGS_KEYS) are also mirrored to .kalamo/settings.json so they survive
// browser Site Data wipes and sync across PC Local Folder and Cloud Sync.
import { kvGet, kvSet as vfsKvSet, kvDel as vfsKvDel, read as vfsRead, write as vfsWrite } from './vfs.js';
import { CONFIG } from './config.js';

export const SETTINGS_FILE = '.kalamo/settings.json';
export const SYNCABLE_SETTINGS_KEYS = [
  'scheme', 'text_size', 'ui_scale', 'ui_mode',
  'tools_math', 'tools_sci', 'tools_graph', 'tools_draw', 'tools_pipeline', 'tools_worksheet',
  'editor_font', 'editor_font_size', 'autosave_seconds', 'safety_minutes', 'web_pictures',
  'spellcheck', 'spell_lang', 'dictation_mode', 'spoken_punct', 'speech_lang', 'voice_model',
  'read_aloud', 'read_voice', 'read_rate', 'speak_model', 'ai_voice', 'offline_voice', 'ai_read_langs',
  'prompt_order', 'selection_bar',
  'chat_model', 'chat_context', 'import_model', 'picture_model', 'picture_count',
  'super_search', 'supersearch_embed_model', 'supersearch_rerank_model',
];
const SYNCABLE_KEY_SET = new Set(SYNCABLE_SETTINGS_KEYS);
const SECRET_KEY_RE = /key|token|secret|auth|password|handle/i;
const MISSING = Symbol('missing');

function isSafeSyncableKey(k) {
  return typeof k === 'string' && SYNCABLE_KEY_SET.has(k) && !SECRET_KEY_RE.test(k);
}

let saveTimer = null;
let saveInFlight = Promise.resolve();

function collectSyncableSettings() {
  const out = {};
  for (const k of SYNCABLE_SETTINGS_KEYS) {
    if (!isSafeSyncableKey(k)) continue;
    const v = kvGet(k, MISSING);
    if (v === MISSING || v === undefined || v === null) continue;
    out[k] = v;
  }
  return out;
}

export function saveSettingsToDisk() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveSettingsToDiskNow().catch((e) => console.warn('settings save failed', e));
  }, 250);
}

export async function saveSettingsToDiskNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const run = async () => {
    const updated = Math.max(Date.now(), (Number(kvGet('settings_file_updated', 0)) || 0) + 1);
    const payload = {
      version: 1,
      updated,
      settings: collectSyncableSettings(),
    };
    await vfsWrite(SETTINGS_FILE, JSON.stringify(payload, null, 2));
    await vfsKvSet('settings_file_updated', updated);
    return payload;
  };
  saveInFlight = saveInFlight.then(run, run);
  return saveInFlight;
}

export async function flushPendingSettingsSave() {
  if (saveTimer) return saveSettingsToDiskNow();
  return saveInFlight;
}

export async function loadSettingsFromDisk({ force = false } = {}) {
  const raw = vfsRead(SETTINGS_FILE);
  if (!raw) return false;
  let fileData;
  try { fileData = JSON.parse(raw); } catch (e) { return false; }
  if (!fileData || typeof fileData !== 'object') return false;
  const src = fileData.settings;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return false;
  const fileUpdated = Number(fileData.updated) || 0;
  const localUpdated = Number(kvGet('settings_file_updated', 0)) || 0;
  const hasScheme = kvGet('scheme', MISSING) !== MISSING;
  const hasUiMode = kvGet('ui_mode', MISSING) !== MISSING;
  const freshLocal = !hasScheme && !hasUiMode && !localUpdated;
  if (!force && !(fileUpdated > localUpdated) && !freshLocal) return false;

  const cleaned = {};
  for (const [k, v] of Object.entries(src)) {
    if (!isSafeSyncableKey(k)) continue;
    if (v === undefined || v === null) continue;
    cleaned[k] = v;
  }
  for (const k of SYNCABLE_SETTINGS_KEYS) {
    if (!isSafeSyncableKey(k)) continue;
    if (Object.prototype.hasOwnProperty.call(cleaned, k)) {
      if (kvGet(k, MISSING) !== cleaned[k]) await vfsKvSet(k, cleaned[k]);
    } else if (kvGet(k, MISSING) !== MISSING) {
      await vfsKvDel(k);
    }
  }
  await vfsKvSet('settings_file_updated', fileUpdated || Date.now());
  if (typeof document !== 'undefined') applyLook();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kalamo:spell-changed', {
      detail: { on: spellcheckOn(), lang: spellLang() },
    }));
  }
  return true;
}

export async function kvSet(k, v) {
  await vfsKvSet(k, v);
  if (isSafeSyncableKey(k)) saveSettingsToDisk();
}

export const getKey = () => kvGet('openrouter_key', '');
export const setKey = (k, how = 'pasted') => Promise.all([vfsKvSet('openrouter_key', String(k || '').trim()), vfsKvSet('openrouter_key_how', how)]);
export const clearKey = () => Promise.all([vfsKvDel('openrouter_key'), vfsKvDel('openrouter_key_how')]);
export const keyHow = () => kvGet('openrouter_key_how', '');

export const getProviderKey = (pid) => (!pid || pid === 'openrouter' ? getKey() : String(kvGet(`provider_key_${pid}`, '') || '').trim());
export const setProviderKey = (pid, k) => (!pid || pid === 'openrouter' ? setKey(k) : vfsKvSet(`provider_key_${pid}`, String(k || '').trim()));
export const clearProviderKey = (pid) => (!pid || pid === 'openrouter' ? clearKey() : vfsKvDel(`provider_key_${pid}`));
export const configuredProviders = (pids = []) => Array.from(pids).filter((pid) => !!getProviderKey(pid));

/** 'phone' | 'drive' (Google Drive) | 'onedrive' | 'dropbox' | null (setup not done). The cloud ones: storage.js */
export const storageMode = () => kvGet('storage', null);
export const driveFolder = () => kvGet('drive_folder', null);   // {id, name, path}
export const googleClientId = () => kvGet('google_client_id', '') || CONFIG.GOOGLE_CLIENT_ID;

// The colour schemes: the desktop's nine (otter-20). The phone's old Light and Dark were the browns: Sand and Walnut.
export const SCHEMES = [
  ['system', 'Follow the phone (Sand or Walnut)'], ['walnut', 'Walnut (dark brown)'], ['sand', 'Sand (light brown)'],
  ['dark', 'Dark (grey-blue)'], ['light', 'Light (grey-blue)'], ['contrast', 'High contrast (for low vision)'],
  ['forest', 'Forest (dark green)'], ['lavender', 'Lavender (light purple)'], ['sky', 'Sky (light blue)'],
];
const DARK_SCHEMES = new Set(['walnut', 'dark', 'contrast', 'forest']);
export const scheme = () => {
  const s = kvGet('scheme', '');
  if (SCHEMES.some(([v]) => v === s)) return s;
  const old = kvGet('theme', 'system');   // before otter-20: system | light | dark (the browns)
  return old === 'light' ? 'sand' : old === 'dark' ? 'walnut' : 'system';
};
export const theme = scheme;
export const TEXT_SIZES = [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['xlarge', 'Extra large']];
export const textSize = () => kvGet('text_size', 'medium');     // small | medium | large | xlarge
export const UI_SCALES = [['100', '100%'], ['125', '125%'], ['150', '150%'], ['175', '175%'], ['200', '200%']];
export const uiScale = () => kvGet('ui_scale', '100');
export function applyLook() {
  let s = scheme();
  if (s === 'system') s = matchMedia('(prefers-color-scheme: dark)').matches ? 'walnut' : 'sand';
  document.documentElement.dataset.theme = s;
  document.documentElement.dataset.dark = DARK_SCHEMES.has(s) ? '1' : '0';
  document.documentElement.dataset.size = textSize();
  const sc = uiScale();
  document.documentElement.style.fontSize = sc === '100' ? '' : sc + '%';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#f4ede1';
  applyMode();
}
// Mode & Tools (Desktop Settings parity)
export const UI_MODES = [
  ['1', 'Mode 1 — Novice'],
  ['2', 'Mode 2 — Writer (default)'],
  ['3', 'Mode 3 — Scientist'],
  ['4', 'Mode 4 — Book Master'],
];
export const MODE_INFO = {
  '1': {
    key: 'novice',
    num: 1,
    name: 'Novice',
    tag: 'Clean, focused writing with no clutter',
    desc: 'Hides Split View, Markdown Source, Table tools, Git & GitHub, and Extra STEM Tools by default. Keeps core writing, formatting, and AI simple and uncluttered.',
    defaultTools: { math: false, sci: false, graph: false, draw: false },
  },
  '2': {
    key: 'writer',
    num: 2,
    name: 'Writer',
    tag: 'Full writing studio (default)',
    desc: 'Full writing studio with Split View, Tables, Formatting, AI, Chat, Export, Backup, Trash, and Examples. Keeps Markdown Source and Git & GitHub out of the way.',
    defaultTools: { math: false, sci: false, graph: false, draw: false },
  },
  '3': {
    key: 'scientist',
    num: 3,
    name: 'Scientist',
    tag: 'Writer + Maths, Science, Graphs & Drawing',
    desc: 'Everything in Writer, plus Mathematics, Physical Sciences, Graphs & Diagrams, and Drawing (Excalidraw) tools switched on by default.',
    defaultTools: { math: true, sci: true, graph: true, draw: true },
  },
  '4': {
    key: 'master',
    num: 4,
    name: 'Book Master',
    tag: 'Everything unlocked for power users',
    desc: 'Unlocks every feature including Markdown Source (</> MD), Git & GitHub sync, and all Maths, Science, Graphs & Drawing tools.',
    defaultTools: { math: true, sci: true, graph: true, draw: true },
  },
};
const MODE_RANK = { novice: 1, writer: 2, scientist: 3, master: 4 };
export const uiMode = () => kvGet('ui_mode', '2');
export function modeKey(m = uiMode()) {
  const s = String(m || '2').toLowerCase();
  if (MODE_INFO[s]) return MODE_INFO[s].key;
  if (s in MODE_RANK) return s;
  return 'writer';
}
export function modeAllows(feature) {
  const f = String(feature || '').toLowerCase();
  if (!f) return true;
  if (f === 'math' || f === 'tools_math') return toolOn('math');
  if (f === 'sci' || f === 'science' || f === 'tools_sci') return toolOn('sci');
  if (f === 'graph' || f === 'graphs' || f === 'tools_graph') return toolOn('graph');
  if (f === 'draw' || f === 'drawing' || f === 'tools_draw') return toolOn('draw');
  const rank = MODE_RANK[modeKey()] || 2;
  if (f === 'split' || f === 'split_view' || f === 'splitview') return rank >= 2;
  if (f === 'table' || f === 'tables') return rank >= 2;
  if (f === 'trash' || f === 'examples' || f === 'export' || f === 'backup' || f === 'chat') return rank >= 2;
  if (f === 'stem' || f === 'extra_tools') return rank >= 3 || toolOn('math') || toolOn('sci') || toolOn('graph') || toolOn('draw');
  if (f === 'markdown' || f === 'md' || f === 'md_source' || f === 'markdown_source' || f === 'source') return rank >= 4;
  if (f === 'git' || f === 'github' || f === 'git_sync') return rank >= 4;
  return true;
}
export function applyMode() {
  const key = modeKey();
  const ds = document.documentElement.dataset;
  ds.mode = key;
  ds.toolMath = toolOn('math') ? '1' : '0';
  ds.toolSci = toolOn('sci') ? '1' : '0';
  ds.toolGraph = toolOn('graph') ? '1' : '0';
  ds.toolDraw = toolOn('draw') ? '1' : '0';
  ds.toolPipeline = optionalToolOn('pipeline') ? '1' : '0';
  ds.toolWorksheet = optionalToolOn('worksheet') ? '1' : '0';
  window.dispatchEvent(new CustomEvent('kalamo:mode-changed', { detail: { mode: uiMode(), key } }));
}

// Writing and saving (Desktop Settings parity)
export const EDITOR_FONTS = [
  'Georgia', 'Garamond', 'Times New Roman', 'Palatino', 'Book Antiqua',
  'Inter', 'Segoe UI', 'Arial', 'Helvetica', 'Verdana', 'Trebuchet MS',
  'Courier New', 'Consolas',
];
export const editorFont = () => kvGet('editor_font', '');
export const editorFontSize = () => kvGet('editor_font_size', '');
export const autosaveSeconds = () => {
  const n = Number(kvGet('autosave_seconds', 1));
  return Number.isFinite(n) ? Math.max(1, Math.min(120, Math.round(n))) : 1;
};
export const safetyMinutes = () => {
  const n = Number(kvGet('safety_minutes', 15));
  return Number.isFinite(n) ? Math.max(1, Math.min(120, Math.round(n))) : 15;
};
export const WEB_PICTURE_MODES = [['ask', 'Ask'], ['always', 'Always'], ['never', 'Never']];
export const webPictures = () => kvGet('web_pictures', 'ask');
export const GIT_SYNC_MODES = [
  ['off', 'Off (Recommended — hides Git & GitHub)'],
  ['on', 'On (Mode 4 / Book Master only)'],
];
export const gitSync = () => kvGet('git_sync', 'off');

// AI & Prompts (Desktop Settings parity)
export const PROMPT_ORDERS = [
  ['smart', '3 most used, then 3 most recent, then the rest'],
  ['frequent', 'Most used first'],
  ['library', 'Prompt library order'],
  ['alpha', 'Alphabetical'],
];
export const promptOrder = () => kvGet('prompt_order', 'smart');
export const SELECTION_BAR_MODES = [
  ['on', 'Show the prompts that use {{selected_text}} when text is selected'],
  ['off', 'Off'],
];
export const selectionBar = () => kvGet('selection_bar', 'on');
export const superSearchOn = () => kvGet('super_search', 'off') === 'on';
export const SUPERSEARCH_EMBED_MODELS = [
  ['qwen/qwen3-embedding-8b', 'Qwen: Qwen3 Embedding 8B · $0.01 per million tokens'],
  ['openai/text-embedding-3-small', 'OpenAI: Text Embedding 3 Small · $0.02 per million tokens'],
  ['openai/text-embedding-3-large', 'OpenAI: Text Embedding 3 Large · $0.13 per million tokens'],
  ['google/gemini-embedding-001', 'Google: Gemini Embedding 001'],
];
export const SUPERSEARCH_RERANK_MODELS = [
  ['', 'None (embedding order only)'],
  ['cohere/rerank-3.5-fast', 'Cohere: Rerank 3.5 Fast'],
  ['qwen/qwen3-reranker-8b', 'Qwen: Qwen3 Reranker 8B'],
];
export const superSearchEmbedModel = () => kvGet('supersearch_embed_model', '') || SUPERSEARCH_EMBED_MODELS[0][0];
export const superSearchRerankModel = () => kvGet('supersearch_rerank_model', '');

// Language: Dictation, Read aloud & Spelling (otter-20 + Desktop Settings parity)
export const SPELL_LANGS = [['', 'As the phone is set'], ['en-GB', 'English (UK)'], ['en-US', 'English (US)'], ['en-ZA', 'English (South Africa)'],
  ['en-AU', 'English (Australia)'], ['af', 'Afrikaans'], ['zu', 'isiZulu'], ['xh', 'isiXhosa'], ['st', 'Sesotho'], ['tn', 'Setswana'], ['nso', 'Sepedi'],
  ['nl', 'Dutch'], ['de', 'German'], ['fr', 'French'], ['es', 'Spanish'], ['pt', 'Portuguese']];
export const spellcheckOn = () => kvGet('spellcheck', 'on') !== 'off';
export const spellLang = () => kvGet('spell_lang', '');
export const DICTATION_MODES = [
  ['browser', "The browser's dictation (free and live)"],
  ['ai', 'AI dictation (record, then an AI model writes it out)'],
];
export const dictationMode = () => (kvGet('dictation_mode', 'browser') === 'ai' ? 'ai' : 'browser');
export const spokenPunctOn = () => kvGet('spoken_punct', 'on') !== 'off';
export const speechLang = () => kvGet('speech_lang', '');
export const VOICE_MODEL = 'google/gemini-3.1-flash-lite';
export const voiceModel = () => kvGet('voice_model', '') || VOICE_MODEL;
export const READ_ALOUD_MODES = [
  ['browser', "The computer's own voices (free, offline; auto-detects language)"],
  ['offline', 'Offline neural voice pack (free, downloaded in Kalamo)'],
  ['ai', 'AI voice (OpenRouter, OpenAI, or Google Gemini; natural Afrikaans/isiZulu/any language)'],
];
export const readAloudMode = () => {
  const m = kvGet('read_aloud', '') || kvGet('read_aloud_mode', 'browser');
  return m === 'ai' || m === 'offline' ? m : 'browser';
};
export const readVoice = () => kvGet('read_voice', '');
export const READ_RATES = [
  ['0.7', 'Slow'], ['0.8', 'A little slower'], ['0.9', 'Slightly slower'],
  ['1', 'Normal'], ['1.1', 'Slightly faster'], ['1.25', 'Faster'], ['1.5', 'Fast'],
];
export const readRate = () => kvGet('read_rate', '1');
export const SPEAK_MODEL = 'openai/gpt-audio-mini';
export const speakModel = () => kvGet('speak_model', '');
export const aiVoice = () => kvGet('ai_voice', 'alloy');
export const offlineVoice = () => kvGet('offline_voice', '');
export const aiReadLangs = () => String(kvGet('ai_read_langs', '') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 5);
// the tools in the / list's Insert group, by kind (lion test round F4): all on unless switched off in Settings
export const TOOLS = [['math', 'Maths', 'Formulas and symbols, geometry and tariff tables, dictating maths, the maths guide'],
  ['sci', 'Science', 'Chemistry and physics, the periodic table, molecules, circuits, forces, the science guide'],
  ['graph', 'Graphs and diagrams', 'Function graphs, motion graphs, flowcharts and timelines'],
  ['draw', 'Drawing (Excalidraw)', 'Sketches and callouts on photos']];
export const toolOn = (kind) => kvGet('tools_' + kind, 'on') !== 'off';
export const OPTIONAL_TOOLBAR_TOOLS = [
  ['pipeline', 'Chapter pipeline button', 'Show the Chapter pipeline button in the document bar (Mode 3 & 4 only; always available via /chapter).'],
  ['worksheet', 'Worksheet button', 'Show the Story Worksheet button in the document bar (Mode 3 & 4 only; always available via /worksheet).'],
];
export const optionalToolOn = (kind) => kvGet('tools_' + kind, 'off') === 'on';
export const startView = () => kvGet('start_view', 'projects');   // projects | last | new
export const multiLibraryOn = () => kvGet('multi_library', 'off') === 'on';   // App-level setting (B35)
export const chatContext = () => { const n = Number(kvGet('chat_context', 6)); return Number.isFinite(n) ? Math.max(0, Math.min(50, Math.round(n))) : 6; };
/** Reset library settings: look, spelling, tools and AI choices; Global settings (start_view, multi_library), writing, storage, sign-ins and keys stay. */
export async function resetSettings() {
  for (const k of [
    'scheme', 'theme', 'text_size', 'ui_scale', 'ui_mode',
    'editor_font', 'editor_font_size', 'autosave_seconds', 'safety_minutes', 'web_pictures', 'git_sync',
    'prompt_order', 'selection_bar', 'super_search', 'supersearch_embed_model', 'supersearch_rerank_model',
    'spellcheck', 'spell_lang', 'dictation_mode', 'spoken_punct', 'speech_lang', 'voice_model',
    'read_aloud', 'read_aloud_mode', 'read_voice', 'read_rate', 'speak_model', 'ai_voice', 'offline_voice', 'ai_read_langs',
    'chat_context', 'chat_model', 'import_model', 'picture_model', 'picture_count',
    'tools_math', 'tools_sci', 'tools_graph', 'tools_draw', 'tools_pipeline', 'tools_worksheet',
  ]) await vfsKvDel(k);
  await saveSettingsToDiskNow();
}
export { kvGet };

// The models for reading photos and scanned pages, and for making pictures (the desktop's defaults, DECISIONS 33, 40)
export const IMPORT_MODEL = 'google/gemini-3.1-flash-lite';
export const PICTURE_MODEL = 'google/gemini-3.1-flash-image';   // Nano Banana 2
export const importModel = () => kvGet('import_model', '') || IMPORT_MODEL;
export const pictureModel = () => kvGet('picture_model', '') || PICTURE_MODEL;
export const chatModel = () => kvGet('chat_model', '');
