// /dictatemath and /dictatescience on the phone (lion): speak a formula, Kalamo writes it as LaTeX with the desktop's
// free offline rules (kalamo/static/js/mathvoice.js + scivoice.js, copied in by the build), live, while you speak.
// The words can also be typed or corrected in the box (or spoken with the keyboard's own microphone).
// "Convert with AI" (online, with an OpenRouter key) asks a cheap model once: the estimate first, Stop, the real cost
// after, never retried. What comes back is only shown as a formula and put in as text, never run.
import { h, sheet, button, toast } from './util.js';
import { CONFIG } from './config.js';
import { renderMath } from '../vendor/kalamo-editor.js';
import { spokenToLatexBySubject, DEFAULT_FORMULA_MODEL, FORMULA_MAX_TOKENS } from './mathvoice.js';
import { aiFormulaMessages, cleanAiLatex } from './scivoice.js';
import * as ai from './ai.js';
import { getKey, kvGet, dictationMode, speechLang, spellLang, voiceModel } from './settings.js';

const SUBJECTS = [['maths', 'Maths'], ['chemistry', 'Chemistry'], ['physics', 'Physics']];
const HINTS = {
  maths: 'For example “x squared minus 4x plus 3 equals 0” or “fraction of a over b”.',
  chemistry: 'For example “two H two plus O two yields two H two O”.',
  physics: 'For example “F net equals m a” or “nine point eight metres per second squared”.',
};
const Recognition = () => (typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null);
export const formulaModel = () => kvGet('formula_model', '') || DEFAULT_FORMULA_MODEL;

/** onPick(latex, isBlock). opts.subject: 'maths' | 'chemistry' | 'physics'. */
export function openDictation(onPick, opts = {}) {
  let subject = SUBJECTS.some(([k]) => k === opts.subject) ? opts.subject : 'maths';
  let latex = '', rec = null, listening = false, run = null;
  const words = h('textarea', { class: 'field-input dict-words', rows: 2, 'aria-label': 'Spoken words', placeholder: 'Your words appear here (you can type or correct them)' });
  const hint = h('p', { class: 'muted small dict-hint' });
  const out = h('textarea', { class: 'field-input mono dict-latex', rows: 2, spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Formula (LaTeX)' });
  const preview = h('div', { class: 'sci-preview dict-preview', 'aria-live': 'polite' });
  const warn = h('p', { class: 'muted small dict-warn' });
  const status = h('p', { class: 'small dict-status' });
  const micBtn = button('🎙️ Start speaking', () => (listening ? stopMic() : startMic()), 'primary dict-mic');
  const aiBtn = button('✦ Convert with AI', () => convertAi(), 'dict-ai');
  const stopBtn = button('Stop', () => run && run.stop(), 'danger dict-stop hidden');
  const tabs = {};
  const seg = h('div', { class: 'seg dict-subjects', role: 'tablist' }, SUBJECTS.map(([k, label]) => (tabs[k] = h('button', { type: 'button', role: 'tab', class: 'dict-subject', dataset: { subject: k },
    onclick: () => { subject = k; paint(); convert(); } }, label))));
  function paint() {
    for (const [k, b] of Object.entries(tabs)) { b.classList.toggle('on', k === subject); b.setAttribute('aria-selected', String(k === subject)); }
    hint.textContent = HINTS[subject];
    aiBtn.classList.toggle('hidden', !navigator.onLine || !ai.hasKeyFor(formulaModel()));
  }
  let seq = 0;
  async function draw() {
    const src = out.value.trim();
    const n = ++seq;
    if (!src) { preview.replaceChildren(h('span', { class: 'muted' }, 'The formula shows here.')); return; }
    try {
      const r = await renderMath(src, { displayMode: true });
      if (n !== seq) return;
      if (r.error) preview.replaceChildren(h('span', { class: 'sci-error' }, 'Not valid yet: ' + r.error)); else preview.innerHTML = r.html;
    } catch (e) { preview.replaceChildren(h('span', { class: 'muted' }, 'No preview')); }
  }
  /** the free offline rules, live */
  function convert() {
    const r = spokenToLatexBySubject(words.value.trim(), subject);
    latex = r.latex || '';
    out.value = latex;
    warn.textContent = (r.warnings || []).join(' ');
    draw();
  }
  words.addEventListener('input', convert);
  out.addEventListener('input', draw);

  function startMic() {
    const R = Recognition();
    if (!R) { toast('This phone cannot listen here: use the microphone on the keyboard to speak into the box.', 'error'); words.focus(); return; }
    try {
      rec = new R();
      rec.lang = kvGet('spell_lang', '') || navigator.language || 'en-US';
      rec.continuous = true;
      rec.interimResults = true;
      let base = words.value.trim();
      rec.onresult = (e) => {
        let fin = '', interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) fin += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
        }
        if (fin) base = (base + ' ' + fin).trim();
        words.value = (base + (interim ? ' ' + interim : '')).trim();
        convert();
      };
      rec.onerror = (e) => { status.textContent = e.error === 'not-allowed' ? 'The microphone was not allowed.' : `Listening stopped (${e.error}).`; };
      rec.onend = () => { listening = false; micBtn.textContent = '🎙️ Start speaking'; };
      rec.start();
      listening = true;
      micBtn.textContent = '■ Stop listening';
      status.textContent = 'Listening…';
    } catch (e) { toast(`Could not listen: ${e.message}`, 'error'); }
  }
  function stopMic() { try { rec && rec.stop(); } catch (e) { /* stopped */ } listening = false; micBtn.textContent = '🎙️ Start speaking'; status.textContent = ''; }

  async function convertAi() {
    const spoken = words.value.trim();
    if (!spoken) { toast('Say or type the formula first.'); return; }
    if (!navigator.onLine || !ai.hasKeyFor(formulaModel())) { toast('The AI needs the internet and an AI API key (Settings → AI & keys).', 'error'); return; }
    const model = formulaModel();
    const messages = aiFormulaMessages(spoken, subject);
    let info = null;
    try { info = await ai.infoFor(model); } catch (e) { info = null; }
    const est = ai.estimate(messages, info, FORMULA_MAX_TOKENS);
    status.textContent = `Asking ${model} (at most about ${ai.money(est.max)})…`;
    aiBtn.classList.add('hidden'); stopBtn.classList.remove('hidden');
    let raw = '', error = null;
    run = ai.startRun({ model, messages, max_tokens: FORMULA_MAX_TOKENS, temperature: 0 }, info, (e) => {
      if (e.type === 'delta') { raw += e.text; out.value = cleanAiLatex(raw); draw(); }
      else if (e.type === 'error') error = e.message;
      else if (e.type === 'done') {
        run = null;
        stopBtn.classList.add('hidden'); paint();
        status.textContent = error ? error : `${e.stopped ? 'Stopped. ' : ''}Cost: ${ai.money(e.cost)}.`;
      }
    });
  }

  const take = (block) => {
    const v = out.value.trim();
    if (!v) { toast('There is no formula yet.'); return; }
    s.close('done');
    onPick(v, block);
  };
  const s = sheet({
    title: subject === 'maths' ? 'Dictate maths' : 'Dictate science', tall: true, cls: 'dict-sheet',
    body: h('div', {}, seg, hint, h('div', { class: 'dict-row' }, micBtn, aiBtn, stopBtn), status, words,
      h('label', { class: 'field-label' }, 'Formula (LaTeX, you may change it)'), out, preview, warn),
    actions: [button('Insert in the line ($)', () => take(false), 'dict-inline'), button('Insert as a block ($$)', () => take(true), 'primary dict-block')],
    onClose: () => { stopMic(); if (run) run.stop(); },
  });
  paint(); convert();
  return s;
}

// ---------- Prose dictation: Browser live (SpeechRecognition) + OpenRouter AI dictation ----------
const MAX_AUDIO_BASE64 = 35_000_000;   // ~25 MB WAV (~13 minutes at 16 kHz mono, matching kalamo/voice.py)

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function formatFromMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('wav')) return 'wav';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'mp4';
  if (m.includes('flac')) return 'flac';
  return 'webm';
}

/** Convert any browser recording Blob to 16 kHz mono 16-bit WAV base64 (matching Desktop voice.js), with raw-Blob fallback. */
async function encodeAudioForOpenRouter(blob) {
  const buf = await blob.arrayBuffer();
  const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
  const OAC = typeof window !== 'undefined' ? (window.OfflineAudioContext || window.webkitOfflineAudioContext) : null;
  if (AC && OAC) {
    let ac = null;
    try {
      ac = new AC();
      const audio = await ac.decodeAudioData(buf.slice(0));
      const frames = Math.max(1, Math.ceil(audio.duration * 16000));
      const off = new OAC(1, frames, 16000);
      const src = off.createBufferSource();
      src.buffer = audio;
      src.connect(off.destination);
      src.start();
      const pcm = (await off.startRendering()).getChannelData(0);
      const out = new DataView(new ArrayBuffer(44 + pcm.length * 2));
      const str = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
      str(0, 'RIFF'); out.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
      out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, 16000, true);
      out.setUint32(28, 32000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
      str(36, 'data'); out.setUint32(40, pcm.length * 2, true);
      for (let i = 0; i < pcm.length; i++) {
        out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 0x7fff, true);
      }
      return { data: bytesToBase64(new Uint8Array(out.buffer)), format: 'wav' };
    } catch (e) {
      // Fallback below if the browser cannot decode this recording container via WebAudio
    } finally {
      if (ac) { try { await ac.close(); } catch (e) { /* closed */ } }
    }
  }
  return { data: bytesToBase64(new Uint8Array(buf)), format: formatFromMime(blob.type) };
}

function pickRecorderMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const cand of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
    try { if (MediaRecorder.isTypeSupported(cand)) return cand; } catch (e) { /* try next */ }
  }
  return '';
}

function explainDictationError(status, msg) {
  const d = msg ? ` (${msg})` : '';
  return ({
    401: `OpenRouter rejected the API key. Check it in Settings → AI & keys.${d}`,
    402: `Your OpenRouter account does not have enough credit for AI dictation.${d}`,
    403: `OpenRouter refused this request (moderation or no access to this model).${d}`,
    404: `OpenRouter does not recognise this dictation model. Choose another in Settings → Dictation.${d}`,
    429: `OpenRouter's rate limit was reached. Wait a moment and try again.${d}`,
    502: `The dictation model's provider is unavailable right now.${d}`,
    503: `No provider can serve this dictation model right now.${d}`,
  })[status] || (status ? `OpenRouter returned an error (HTTP ${status})${d}.` : (msg || 'Could not reach OpenRouter.'));
}

function extractTranscript(json) {
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '')))
      .join('')
      .trim();
  }
  return '';
}

async function transcribeWithOpenRouter(blob, signal) {
  const key = getKey();
  if (!key) throw new Error('Add an OpenRouter API key in Settings → AI & keys to use AI dictation.');
  const model = voiceModel();
  if (model.includes(':') && (!model.includes('/') || model.indexOf(':') < model.indexOf('/'))) {
    throw new Error('AI dictation runs through OpenRouter. Choose an OpenRouter model in Settings → Dictation.');
  }
  const { data, format } = await encodeAudioForOpenRouter(blob);
  if (!data) return { empty: true, text: '', cost: null };
  if (data.length > MAX_AUDIO_BASE64) {
    throw new Error('The recording is too long (at most about 13 minutes at a time).');
  }
  const lang = speechLang() || spellLang() || (typeof navigator !== 'undefined' ? navigator.language : '') || '';
  const langHint = /^[a-zA-Z]{2,3}(-[a-zA-Z]{2,4})?$/.test(lang)
    ? ` The speaker uses the language with code ${lang}.`
    : '';
  const instruction =
    'Write out exactly what is said in this recording, in the language spoken, with normal punctuation and paragraphs. ' +
    'When the speaker says a punctuation word on purpose (comma, full stop, new paragraph), use the mark instead of the word. ' +
    'Reply with the transcribed words only, nothing else.' + langHint;

  const resp = await fetch(`${CONFIG.OPENROUTER}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': CONFIG.APP_URL,
      'X-Title': 'Kalamo Bhala',
    },
    body: JSON.stringify({
      model,
      stream: false,
      usage: { include: true },
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: instruction },
          { type: 'input_audio', input_audio: { data, format } },
        ],
      }],
    }),
  });
  if (!resp.ok) {
    let msg = '';
    try { const err = await resp.json(); msg = err?.error?.message || err?.message || ''; } catch (e) { /* not JSON */ }
    throw new Error(explainDictationError(resp.status, msg));
  }
  const json = await resp.json();
  if (json?.error) {
    const code = typeof json.error.code === 'number' ? json.error.code : 0;
    throw new Error(explainDictationError(code, json.error.message || ''));
  }
  const cost = typeof json?.usage?.cost === 'number' ? json.usage.cost : null;
  return { empty: false, text: extractTranscript(json), cost };
}

/**
 * Prose dictation controller supporting both live browser SpeechRecognition ('browser' mode)
 * and OpenRouter AI transcription via MediaRecorder ('ai' mode).
 * Returns { toggle(), stop(), isRecording() }.
 */
export function createProseDictation({ onInsert = () => {}, onState = () => {} } = {}) {
  let state = 'idle';          // 'idle' | 'recording' | 'transcribing'
  let starting = false;
  let browserRec = null;
  let mediaRec = null;
  let mediaStream = null;
  let audioParts = [];
  let aiCancelled = false;
  let fetchCtrl = null;

  function setState(next) {
    if (state === next) return;
    state = next;
    try { onState(next); } catch (e) { console.error(e); }
  }

  function releaseStream() {
    if (!mediaStream) return;
    for (const track of mediaStream.getTracks()) {
      try { track.stop(); } catch (e) { /* stopped */ }
    }
    mediaStream = null;
  }

  function startBrowser() {
    const R = Recognition();
    if (!R) {
      toast('Live browser dictation is not supported here. Try Chrome or Edge, or choose AI dictation in Settings → Dictation.', 'error');
      return;
    }
    try {
      const rec = new R();
      rec.lang = speechLang() || spellLang() || (typeof navigator !== 'undefined' ? navigator.language : '') || 'en-US';
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (e) => {
        if (browserRec !== rec) return;
        let chunk = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) chunk += e.results[i][0].transcript;
        }
        const text = chunk.trim();
        if (text) onInsert(text);
      };
      rec.onerror = (e) => {
        if (browserRec !== rec) return;
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          toast('Microphone access was denied. Allow microphone permission and try again.', 'error');
        } else if (e.error === 'network') {
          toast('Browser dictation needs an internet connection.', 'error');
        } else if (e.error === 'language-not-supported') {
          toast(`Browser dictation does not support "${rec.lang}". Choose another language in Settings → Dictation.`, 'error');
        } else if (e.error !== 'aborted' && e.error !== 'no-speech') {
          toast(`Dictation stopped (${e.error}).`, 'error');
        }
        if (e.error !== 'no-speech' && e.error !== 'aborted') {
          browserRec = null;
          try { rec.stop(); } catch (err) { /* stopped */ }
          setState('idle');
        }
      };
      rec.onend = () => {
        if (browserRec === rec) {
          browserRec = null;
          setState('idle');
        }
      };
      browserRec = rec;
      rec.start();
      setState('recording');
      toast('Listening… tap again to stop.');
    } catch (e) {
      browserRec = null;
      setState('idle');
      toast(`Could not start dictation: ${e.message}`, 'error');
    }
  }

  async function startAi() {
    if (starting) return;
    if (!getKey()) {
      toast('Add an OpenRouter API key in Settings → AI & keys to use AI dictation (or switch to browser dictation in Settings → Dictation).', 'error');
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      toast('AI dictation needs an internet connection.', 'error');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast('This browser cannot record audio for AI dictation. Try Chrome or Edge, or switch to browser dictation.', 'error');
      return;
    }
    starting = true;
    aiCancelled = false;
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      starting = false;
      const name = e?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        toast('Microphone access was denied. Allow microphone permission and try again.', 'error');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        toast('No microphone was found on this device.', 'error');
      } else {
        toast(`Could not access the microphone: ${e.message || e}`, 'error');
      }
      return;
    }
    starting = false;
    if (aiCancelled) {
      for (const track of stream.getTracks()) { try { track.stop(); } catch (e) { /* stopped */ } }
      return;
    }
    mediaStream = stream;
    audioParts = [];
    const mime = pickRecorderMime();
    let rec;
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (e) {
      try { rec = new MediaRecorder(stream); } catch (e2) {
        releaseStream();
        toast(`Could not start recording: ${e2.message}`, 'error');
        return;
      }
    }
    mediaRec = rec;
    rec.ondataavailable = (e) => { if (e.data && e.data.size) audioParts.push(e.data); };
    rec.onerror = (e) => {
      releaseStream();
      mediaRec = null;
      audioParts = [];
      setState('idle');
      toast(`Recording stopped: ${e?.error?.message || 'microphone error'}.`, 'error');
    };
    rec.onstop = async () => {
      releaseStream();
      mediaRec = null;
      const parts = audioParts;
      audioParts = [];
      if (aiCancelled) { setState('idle'); return; }
      const blob = new Blob(parts, { type: rec.mimeType || mime || 'audio/webm' });
      if (!blob.size) {
        toast('No audio was recorded.');
        setState('idle');
        return;
      }
      setState('transcribing');
      toast('Transcribing recording…');
      fetchCtrl = new AbortController();
      try {
        const res = await transcribeWithOpenRouter(blob, fetchCtrl.signal);
        if (aiCancelled) return;
        if (res.empty) {
          toast('No audio was recorded.');
        } else if (res.text) {
          onInsert(res.text);
          toast(res.cost != null ? `Transcribed (AI dictation, ${ai.money(res.cost)}).` : 'Transcribed (AI dictation).');
        } else {
          toast('AI dictation heard no speech.');
        }
      } catch (e) {
        if (!aiCancelled && e.name !== 'AbortError') {
          toast(`AI dictation failed: ${e.message}`, 'error');
        }
      } finally {
        fetchCtrl = null;
        setState('idle');
      }
    };
    try {
      rec.start(1000);
      setState('recording');
      toast('Recording for AI dictation… tap again to transcribe.');
    } catch (e) {
      releaseStream();
      mediaRec = null;
      audioParts = [];
      setState('idle');
      toast(`Could not start recording: ${e.message}`, 'error');
    }
  }

  function stop(opts = {}) {
    if (starting) {
      aiCancelled = true;
      return;
    }
    if (browserRec) {
      const rec = browserRec;
      browserRec = null;
      try { rec.stop(); } catch (e) { /* already stopped */ }
      setState('idle');
      return;
    }
    if (mediaRec) {
      aiCancelled = !!opts?.cancel;
      if (mediaRec.state !== 'inactive') {
        try { mediaRec.stop(); } catch (e) {
          releaseStream();
          mediaRec = null;
          audioParts = [];
          setState('idle');
        }
      } else {
        releaseStream();
        mediaRec = null;
        audioParts = [];
        setState('idle');
      }
      return;
    }
    if (fetchCtrl) {
      aiCancelled = true;
      try { fetchCtrl.abort(); } catch (e) { /* aborted */ }
      fetchCtrl = null;
      setState('idle');
    }
  }

  function toggle() {
    if (state === 'recording') {
      stop();
      return;
    }
    if (state === 'transcribing') {
      stop({ cancel: true });
      toast('AI dictation cancelled.');
      return;
    }
    if (dictationMode() === 'ai') startAi();
    else startBrowser();
  }

  function isRecording() {
    return state === 'recording';
  }

  return { toggle, stop, isRecording };
}
