// Chapter Pipeline (Desktop PWA): define and run an ordered multi-step AI workflow
// across the current document, AI-selected documents, or every document in the project.
// Persists configuration in <project>/.kalamo/pipeline.json (preserving any Desktop keys).
import { h, icon, button, toast, confirmSheet, docTitle, countWords, fmtWords, newId, nowIso, pushLayer, popLayer } from './util.js';
import * as fs from './vfs.js';
import * as L from './library.js';
import * as ai from './ai.js';
import * as history from './history.js';
import { selectedDocs } from './runner.js';
import { pickModel } from './modelpick.js';

const STYLE_ID = 'desk-pipe-styles';

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const css = `
.desk-pipe-backdrop {
  position: fixed; inset: 0; z-index: 95;
  background: var(--shade, rgba(0, 0, 0, .45));
  display: flex; align-items: center; justify-content: center;
  padding: 20px;
}
.desk-pipe-dlg {
  width: min(820px, 96vw); max-height: min(88vh, 860px);
  display: flex; flex-direction: column;
  background: var(--raised, #fffdf8); color: var(--text, #2c2117);
  border: 1px solid var(--line-strong, #cdbb9f);
  border-radius: 16px; box-shadow: var(--shadow, 0 18px 50px rgba(0, 0, 0, .25));
  overflow: hidden;
}
.desk-pipe-head {
  display: flex; align-items: center; gap: 10px;
  padding: 14px 18px; border-bottom: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5);
}
.desk-pipe-head h2 {
  margin: 0; flex: 1; font: 600 1.05rem/1.25 var(--serif, Georgia, serif);
}
.desk-pipe-badge {
  font-size: .75rem; padding: 2px 9px; border-radius: 999px;
  background: var(--accent-soft, rgba(138, 90, 43, .12));
  color: var(--accent, #8a5a2b); font-weight: 600;
}
.desk-pipe-body {
  flex: 1; overflow-y: auto; padding: 16px 18px;
  display: flex; flex-direction: column; gap: 16px;
}
.desk-pipe-section-head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  margin-bottom: 8px;
}
.desk-pipe-section-head h3 {
  margin: 0; font-size: .82rem; text-transform: uppercase; letter-spacing: .04em;
  color: var(--muted, #7a6650);
}
.desk-pipe-scopes {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr)); gap: 8px;
}
.desk-pipe-scope {
  display: flex; align-items: flex-start; gap: 9px; padding: 10px 12px;
  border-radius: 10px; border: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5); cursor: pointer;
  transition: border-color .12s ease, background .12s ease;
}
.desk-pipe-scope:hover:not(.disabled) { border-color: var(--accent, #8a5a2b); }
.desk-pipe-scope.active {
  border-color: var(--accent, #8a5a2b);
  background: var(--accent-soft, rgba(138, 90, 43, .1));
}
.desk-pipe-scope.disabled { opacity: .5; cursor: not-allowed; }
.desk-pipe-scope input { margin-top: 3px; accent-color: var(--accent, #8a5a2b); }
.desk-pipe-scope b { display: block; font-size: .875rem; font-weight: 600; }
.desk-pipe-scope small { display: block; font-size: .75rem; color: var(--muted, #7a6650); margin-top: 2px; }
.desk-pipe-steps {
  display: flex; flex-direction: column; gap: 8px;
}
.desk-pipe-step {
  display: grid; grid-template-columns: 28px minmax(0, 1.3fr) minmax(0, .9fr) minmax(0, 1.1fr) auto;
  align-items: center; gap: 8px; padding: 10px 12px;
  border-radius: 10px; border: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5);
}
@media (max-width: 720px) {
  .desk-pipe-step { grid-template-columns: 24px 1fr; }
}
.desk-pipe-num {
  width: 24px; height: 24px; border-radius: 50%;
  display: grid; place-items: center; font-size: .75rem; font-weight: 700;
  background: var(--accent-soft, rgba(138, 90, 43, .14)); color: var(--accent, #8a5a2b);
}
.desk-pipe-step select, .desk-pipe-model-btn {
  min-height: 36px; padding: 5px 10px; border-radius: 8px;
  border: 1px solid var(--line-strong, #cdbb9f); background: var(--raised, #fffdf8);
  color: var(--text, #2c2117); font-size: .84rem; width: 100%;
  text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.desk-pipe-model-btn.default { color: var(--muted, #7a6650); }
.desk-pipe-model-btn:hover:not(:disabled) { border-color: var(--accent, #8a5a2b); }
.desk-pipe-step-acts { display: inline-flex; align-items: center; gap: 2px; }
.desk-pipe-mini {
  width: 30px; height: 30px; border-radius: 7px; border: 1px solid transparent;
  background: transparent; color: var(--muted, #7a6650);
  display: grid; place-items: center; padding: 0;
}
.desk-pipe-mini:hover:not(:disabled) {
  background: var(--raised, #fffdf8); border-color: var(--line, #e3d7c4); color: var(--text, #2c2117);
}
.desk-pipe-mini.danger:hover:not(:disabled) { color: var(--danger, #a3402a); }
.desk-pipe-mini:disabled { opacity: .35; cursor: not-allowed; }
.desk-pipe-mini .ic { width: 16px; height: 16px; }
.desk-pipe-empty {
  padding: 22px 16px; text-align: center; border-radius: 10px;
  border: 1px dashed var(--line-strong, #cdbb9f); color: var(--muted, #7a6650);
  font-size: .88rem;
}
.desk-pipe-runbox {
  border: 1px solid var(--line, #e3d7c4); border-radius: 10px;
  background: var(--page, #fbf7f0); padding: 12px 14px;
  display: flex; flex-direction: column; gap: 8px;
}
.desk-pipe-bar-track {
  height: 7px; border-radius: 999px; background: var(--line, #e3d7c4); overflow: hidden;
}
.desk-pipe-bar-fill {
  height: 100%; width: 0%; background: var(--accent, #8a5a2b);
  transition: width .2s ease;
}
.desk-pipe-status { font-size: .85rem; font-weight: 500; margin: 0; }
.desk-pipe-preview {
  max-height: 130px; overflow-y: auto; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--line, #e3d7c4); background: var(--raised, #fffdf8);
  font: .8rem/1.45 ui-monospace, "Cascadia Mono", Menlo, monospace;
  white-space: pre-wrap; color: var(--muted, #7a6650);
}
.desk-pipe-log {
  max-height: 170px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px;
  font-size: .8rem;
}
.desk-pipe-log-row {
  display: flex; align-items: center; gap: 8px; padding: 4px 8px; border-radius: 6px;
  background: var(--raised, #fffdf8); border: 1px solid var(--line, #e3d7c4);
}
.desk-pipe-log-row .st { font-weight: 600; font-size: .74rem; text-transform: uppercase; min-width: 64px; }
.desk-pipe-log-row.done .st { color: var(--ok, #4f6a24); }
.desk-pipe-log-row.running .st { color: var(--accent, #8a5a2b); }
.desk-pipe-log-row.error .st { color: var(--danger, #a3402a); }
.desk-pipe-log-row.skipped .st, .desk-pipe-log-row.stopped .st { color: var(--muted, #7a6650); }
.desk-pipe-log-row .detail { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.desk-pipe-log-row .cost { color: var(--muted, #7a6650); white-space: nowrap; }
.desk-pipe-summary {
  padding: 10px 12px; border-radius: 8px;
  background: var(--accent-soft, rgba(138, 90, 43, .12));
  color: var(--text, #2c2117); font-size: .85rem; font-weight: 500;
}
.desk-pipe-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 12px 18px; border-top: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5);
}
.desk-pipe-foot .btn { min-height: 36px; padding: 0 16px; border-radius: 9px; font-size: .86rem; }
.desk-pipe-foot-right { display: flex; align-items: center; gap: 8px; }
.desk-pipe-foot-note { font-size: .78rem; color: var(--muted, #7a6650); }
`;
  document.head.append(h('style', { id: STYLE_ID }, css));
}

const pipePath = (pid) => `${pid}/.kalamo/pipeline.json`;

function loadConfig(pid) {
  let raw = {};
  try { raw = JSON.parse(fs.read(pipePath(pid)) || '{}') || {}; } catch (e) { raw = {}; }
  const steps = Array.isArray(raw.steps) ? raw.steps.map((s) => ({
    id: String(s.id || newId()),
    promptId: String(s.promptId || ''),
    promptName: String(s.promptName || ''),
    model: String(s.model || ''),
    mode: s.mode === 'append' ? 'append' : 'replace',
  })) : [];
  const scope = ['current', 'selected', 'all'].includes(raw.scope) ? raw.scope : 'current';
  return { raw, steps, scope };
}

async function saveConfig(pid, raw, steps, scope) {
  const next = { ...raw, steps, scope, updated: nowIso() };
  await fs.write(pipePath(pid), JSON.stringify(next, null, 2));
  return next;
}

/** Run one streaming AI request and resolve with { text, cost, error, stopped, finishReason, seconds }. */
function runAiOnce(body, info, signal, onDelta) {
  return new Promise((resolve) => {
    let text = '';
    let error = '';
    let settled = false;
    let active = null;
    const onAbort = () => { if (active) active.stop(); };
    if (signal) {
      if (signal.aborted) { resolve({ text: '', cost: null, error: '', stopped: true, finishReason: null, seconds: 0 }); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    active = ai.startRun(body, info, (ev) => {
      if (ev.type === 'delta') {
        text += ev.text;
        onDelta?.(text);
      } else if (ev.type === 'error') {
        error = ev.message || 'AI request failed.';
      } else if (ev.type === 'done' && !settled) {
        settled = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve({
          text,
          cost: ev.cost ?? null,
          error,
          stopped: !!ev.stopped || !!signal?.aborted,
          finishReason: ev.finish_reason || null,
          seconds: ev.seconds ?? 0,
        });
      }
    });
  });
}

/**
 * Open the Chapter Pipeline dialog for `pid`.
 * @param {{ pid: string, currentRel?: string|null, onUpdated?: (rel: string, text: string) => void }} opts
 */
export async function openPipelineDialog({ pid, currentRel = null, onUpdated } = {}) {
  if (!pid) { toast('Open a project first.'); return null; }
  ensureStyles();
  try { await ai.loadLibrary(); } catch (e) { toast(e.message || 'Could not load AI prompts.', 'error'); return null; }

  const loaded = loadConfig(pid);
  let rawCfg = loaded.raw;
  let steps = loaded.steps;
  let scope = loaded.scope;
  if (scope === 'current' && !currentRel) {
    scope = selectedDocs(pid).length ? 'selected' : 'all';
  }

  let running = false;
  let paused = false;
  let abortCtrl = null;
  let pauseWaiter = null;
  let closed = false;
  let layerId = 0;

  const persist = async () => {
    try { rawCfg = await saveConfig(pid, rawCfg, steps, scope); } catch (e) { toast(`Could not save pipeline: ${e.message}`, 'error'); }
  };

  const targetDocs = () => {
    if (scope === 'current') return currentRel && fs.get(`${pid}/${currentRel}`)?.kind === 'file' ? [currentRel] : [];
    if (scope === 'selected') return selectedDocs(pid);
    return L.docsInOrder(pid);
  };

  const promptById = (id) => ai.lib.prompts.find((p) => p.id === id) || null;

  // ---------- DOM ----------
  const badgeEl = h('span', { class: 'desk-pipe-badge' });
  const scopeBox = h('div', { class: 'desk-pipe-scopes', role: 'radiogroup', 'aria-label': 'Target scope' });
  const stepsBox = h('div', { class: 'desk-pipe-steps' });
  const addStepBtn = button([icon('plus', 'ic'), 'Add step'], () => {
    if (running) return;
    const first = ai.lib.prompts[0] || null;
    steps.push({
      id: newId(),
      promptId: first ? first.id : '',
      promptName: first ? first.name : '',
      model: '',
      mode: 'replace',
    });
    persist();
    render();
  }, 'ghost');
  addStepBtn.style.minHeight = '32px';
  addStepBtn.style.padding = '0 12px';
  addStepBtn.style.fontSize = '.82rem';

  const runBox = h('div', { class: 'desk-pipe-runbox hidden' });
  const progressFill = h('div', { class: 'desk-pipe-bar-fill' });
  const statusEl = h('p', { class: 'desk-pipe-status', role: 'status', 'aria-live': 'polite' });
  const previewEl = h('div', { class: 'desk-pipe-preview hidden' });
  const logEl = h('div', { class: 'desk-pipe-log' });
  const summaryEl = h('div', { class: 'desk-pipe-summary hidden' });
  runBox.append(h('div', { class: 'desk-pipe-bar-track' }, progressFill), statusEl, previewEl, logEl, summaryEl);

  const footNote = h('span', { class: 'desk-pipe-foot-note' });
  const runBtn = button([icon('spark', 'ic'), 'Run Pipeline'], () => runPipeline(), 'primary');
  const pauseBtn = button('Pause', () => togglePause(), 'ghost hidden');
  const stopBtn = button([icon('stop', 'ic'), 'Stop'], () => stopPipeline(), 'danger hidden');
  const closeBtn = button('Close', () => requestClose(), 'ghost');
  const xBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => requestClose() }, icon('close'));

  const dlg = h('section', {
    class: 'desk-pipe-dlg',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Chapter Pipeline',
  },
  h('header', { class: 'desk-pipe-head' }, h('h2', {}, 'Chapter Pipeline'), badgeEl, xBtn),
  h('div', { class: 'desk-pipe-body' },
    h('div', {},
      h('div', { class: 'desk-pipe-section-head' }, h('h3', {}, '1. Target Scope')),
      scopeBox),
    h('div', {},
      h('div', { class: 'desk-pipe-section-head' }, h('h3', {}, '2. Pipeline Steps (run in order)'), addStepBtn),
      stepsBox),
    runBox),
  h('footer', { class: 'desk-pipe-foot' },
    footNote,
    h('div', { class: 'desk-pipe-foot-right' }, closeBtn, pauseBtn, stopBtn, runBtn)));

  const backdrop = h('div', { class: 'desk-pipe-backdrop' }, dlg);

  function closeNow(reason) {
    if (closed) return;
    closed = true;
    if (abortCtrl) abortCtrl.abort();
    if (pauseWaiter) { pauseWaiter(); pauseWaiter = null; }
    if (reason !== 'back') popLayer(layerId);
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }

  async function requestClose(reason) {
    if (running) {
      const ok = await confirmSheet('Stop the running pipeline?', 'The current AI request will be aborted and remaining steps will not run.', { ok: 'Stop & close', danger: true });
      if (!ok) {
        if (reason === 'back') layerId = pushLayer((r) => requestClose(r));
        return;
      }
      stopPipeline();
    }
    closeNow(reason);
  }

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      requestClose('esc');
    }
  };
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) requestClose('shade'); });
  document.addEventListener('keydown', onKey);
  document.body.append(backdrop);
  layerId = pushLayer((r) => requestClose(r));

  function renderScopes() {
    const selList = selectedDocs(pid);
    const allList = L.docsInOrder(pid);
    const curLabel = currentRel ? docTitle(currentRel.split('/').pop()) : 'No document open';
    const defs = [
      { id: 'current', label: 'Current document', sub: curLabel, disabled: !currentRel },
      { id: 'selected', label: 'Selected AI documents', sub: `${selList.length} document${selList.length === 1 ? '' : 's'} toggled on`, disabled: selList.length === 0 },
      { id: 'all', label: 'All documents in project', sub: `${allList.length} document${allList.length === 1 ? '' : 's'}`, disabled: allList.length === 0 },
    ];
    scopeBox.replaceChildren(...defs.map((d) => {
      const radio = h('input', {
        type: 'radio', name: 'desk-pipe-scope', value: d.id,
        checked: scope === d.id, disabled: running || d.disabled,
        onchange: () => { scope = d.id; persist(); render(); },
      });
      return h('label', { class: `desk-pipe-scope${scope === d.id ? ' active' : ''}${d.disabled ? ' disabled' : ''}` },
        radio, h('span', {}, h('b', {}, d.label), h('small', {}, d.sub)));
    }));
  }

  function renderSteps() {
    if (!steps.length) {
      stepsBox.replaceChildren(h('div', { class: 'desk-pipe-empty' },
        'No steps yet. Click “Add step” to chain AI prompts together (e.g. Draft → Polish → Continuity check).'));
      return;
    }
    stepsBox.replaceChildren(...steps.map((st, idx) => {
      const p = promptById(st.promptId);
      const pOpts = ai.lib.prompts.map((pr) => h('option', { value: pr.id }, pr.name));
      if (st.promptId && !p) {
        pOpts.unshift(h('option', { value: st.promptId }, `(Missing prompt: ${st.promptName || st.promptId})`));
      }
      if (!st.promptId) pOpts.unshift(h('option', { value: '' }, '— Choose a prompt —'));
      const pSel = h('select', {
        'aria-label': `Step ${idx + 1} prompt`,
        disabled: running,
        onchange: () => {
          st.promptId = pSel.value;
          const found = promptById(st.promptId);
          st.promptName = found ? found.name : '';
          persist();
          render();
        },
      }, pOpts);
      pSel.value = st.promptId;

      const mSel = h('select', {
        'aria-label': `Step ${idx + 1} write mode`,
        disabled: running,
        onchange: () => { st.mode = mSel.value === 'append' ? 'append' : 'replace'; persist(); },
      },
      h('option', { value: 'replace' }, 'Replace document'),
      h('option', { value: 'append' }, 'Append to document'));
      mSel.value = st.mode;

      const dfltModel = p ? ai.runSettings(p).model : ai.FREE_MODEL;
      const modelLabel = st.model ? st.model : `Default (${dfltModel})`;
      const modelBtn = h('button', {
        type: 'button',
        class: `desk-pipe-model-btn${st.model ? '' : ' default'}`,
        title: st.model ? `Override model: ${st.model}` : `Using prompt default: ${dfltModel}`,
        disabled: running,
        onclick: () => pickModel({
          title: `Model for Step ${idx + 1}`,
          current: st.model || '',
          dflt: { id: '', label: `Use prompt default (${dfltModel})` },
          onPick: (mid) => { st.model = mid || ''; persist(); render(); },
        }),
      }, modelLabel);

      const moveStep = (delta) => {
        const j = idx + delta;
        if (j < 0 || j >= steps.length) return;
        [steps[idx], steps[j]] = [steps[j], steps[idx]];
        persist();
        render();
      };

      const upBtn = h('button', { type: 'button', class: 'desk-pipe-mini', title: 'Move step up', 'aria-label': 'Move step up', disabled: running || idx === 0, onclick: () => moveStep(-1) }, icon('up'));
      const dnBtn = h('button', { type: 'button', class: 'desk-pipe-mini', title: 'Move step down', 'aria-label': 'Move step down', disabled: running || idx === steps.length - 1, onclick: () => moveStep(1) }, icon('down'));
      const rmBtn = h('button', { type: 'button', class: 'desk-pipe-mini danger', title: 'Remove step', 'aria-label': 'Remove step', disabled: running, onclick: () => { steps.splice(idx, 1); persist(); render(); } }, icon('trash'));

      return h('div', { class: 'desk-pipe-step', dataset: { stepId: st.id } },
        h('span', { class: 'desk-pipe-num' }, String(idx + 1)),
        pSel,
        mSel,
        modelBtn,
        h('div', { class: 'desk-pipe-step-acts' }, upBtn, dnBtn, rmBtn));
    }));
  }

  function render() {
    const docs = targetDocs();
    const totalOps = docs.length * steps.length;
    badgeEl.textContent = `${steps.length} step${steps.length === 1 ? '' : 's'} · ${docs.length} doc${docs.length === 1 ? '' : 's'}`;
    renderScopes();
    renderSteps();
    addStepBtn.disabled = running;
    runBtn.disabled = running || !steps.length || !docs.length;
    runBtn.classList.toggle('hidden', running);
    pauseBtn.classList.toggle('hidden', !running);
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    stopBtn.classList.toggle('hidden', !running);
    footNote.textContent = running
      ? (paused ? 'Paused — press Resume to continue or Stop to finish.' : 'Safety backups are saved before each document is changed.')
      : (totalOps ? `${totalOps} AI run${totalOps === 1 ? '' : 's'} queued · auto-backup before overwrite` : 'Add at least one step and target document.');
  }

  function togglePause() {
    if (!running) return;
    paused = !paused;
    if (!paused && pauseWaiter) { pauseWaiter(); pauseWaiter = null; }
    render();
  }

  function stopPipeline() {
    if (abortCtrl) abortCtrl.abort();
    paused = false;
    if (pauseWaiter) { pauseWaiter(); pauseWaiter = null; }
  }

  async function waitIfPaused() {
    while (paused && abortCtrl && !abortCtrl.signal.aborted) {
      statusEl.textContent = 'Paused… click Resume to continue.';
      await new Promise((r) => { pauseWaiter = r; });
    }
  }

  function addLog(status, detail, costText = '') {
    const row = h('div', { class: `desk-pipe-log-row ${status}` },
      h('span', { class: 'st' }, status),
      h('span', { class: 'detail', title: detail }, detail),
      costText ? h('span', { class: 'cost' }, costText) : null);
    logEl.append(row);
    logEl.scrollTop = logEl.scrollHeight;
    return row;
  }

  async function runPipeline() {
    if (running) return;
    if (!navigator.onLine) { toast('Chapter Pipeline needs an internet connection.', 'error'); return; }
    const docs = targetDocs();
    if (!docs.length) { toast('No target documents selected.', 'error'); return; }
    if (!steps.length) { toast('Add at least one pipeline step first.', 'error'); return; }

    // Validate prompts & API keys before spending anything
    const resolvedSteps = [];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      const p = promptById(s.promptId);
      if (!p) { toast(`Step ${i + 1} does not have a valid prompt selected.`, 'error'); return; }
      const rs = ai.runSettings(p);
      const model = s.model || rs.model;
      if (!ai.hasKeyFor(model)) {
        toast(`Add an API key for ${model} (Settings → AI & keys) before running.`, 'error');
        return;
      }
      const info = (rs.info && rs.info.id === model && rs.info.prompt_price != null) ? rs.info : await ai.infoFor(model);
      resolvedSteps.push({ step: s, prompt: p, settings: { ...rs, model }, info });
    }

    running = true;
    paused = false;
    abortCtrl = new AbortController();
    runBox.classList.remove('hidden');
    summaryEl.classList.add('hidden');
    previewEl.classList.add('hidden');
    previewEl.textContent = '';
    logEl.replaceChildren();
    progressFill.style.width = '0%';
    render();

    const totalOps = docs.length * resolvedSteps.length;
    let completedOps = 0;
    let totalCost = 0;
    let unknownCostCount = 0;
    let requestsRun = 0;
    let docsUpdated = 0;
    let hadError = false;
    const t0 = Date.now();
    const stepSummaryNames = resolvedSteps.map((x) => x.prompt.name).join(' → ');

    // Gather AI-selected reference docs once for {{selected_documents}}
    const refPaths = selectedDocs(pid);

    try {
      for (let dIdx = 0; dIdx < docs.length; dIdx++) {
        if (abortCtrl.signal.aborted) break;
        await waitIfPaused();
        if (abortCtrl.signal.aborted) break;

        const rel = docs[dIdx];
        const title = docTitle(rel.split('/').pop());
        if (L.isLocked(pid, rel)) {
          addLog('skipped', `${title} — document is locked`);
          completedOps += resolvedSteps.length;
          progressFill.style.width = `${Math.round((completedOps / totalOps) * 100)}%`;
          continue;
        }

        let docText = L.readDoc(pid, rel);
        if (docText == null) {
          addLog('skipped', `${title} — document not found`);
          completedOps += resolvedSteps.length;
          progressFill.style.width = `${Math.round((completedOps / totalOps) * 100)}%`;
          continue;
        }

        let backedUp = false;
        let docChanged = false;

        for (let sIdx = 0; sIdx < resolvedSteps.length; sIdx++) {
          if (abortCtrl.signal.aborted) break;
          await waitIfPaused();
          if (abortCtrl.signal.aborted) break;

          const { step, prompt, settings, info } = resolvedSteps[sIdx];
          statusEl.textContent = `Doc ${dIdx + 1}/${docs.length} (“${title}”) · Step ${sIdx + 1}/${resolvedSteps.length} (“${prompt.name}”)…`;
          const row = addLog('running', `${title} → ${prompt.name} (${settings.model})`);

          const refDocs = refPaths.map((r) => ({
            name: docTitle(r),
            text: r === rel ? docText : (L.readDoc(pid, r) || ''),
          }));
          const messages = ai.buildMessages(prompt, {
            before: docText,
            after: '',
            selected_text: docText,
            selected_documents: ai.documentsBlock(refDocs),
            user_input: '',
          });
          const est = ai.estimate(messages, info, settings.max_tokens);
          if (est.tooLong) {
            row.className = 'desk-pipe-log-row error';
            row.querySelector('.st').textContent = 'error';
            row.querySelector('.detail').textContent = `${title} → ${prompt.name}: prompt too long for ${settings.model}`;
            hadError = true;
            completedOps++;
            progressFill.style.width = `${Math.round((completedOps / totalOps) * 100)}%`;
            continue;
          }

          previewEl.classList.remove('hidden');
          previewEl.textContent = 'Waiting for reply…';

          const res = await runAiOnce({
            model: settings.model,
            messages,
            temperature: settings.temperature,
            max_tokens: settings.max_tokens,
            reasoning_effort: settings.reasoning_effort,
            use_thinking: settings.use_thinking,
          }, info, abortCtrl.signal, (partial) => {
            previewEl.textContent = partial.slice(-1200);
            previewEl.scrollTop = previewEl.scrollHeight;
          });

          requestsRun++;
          if (res.cost != null) totalCost += res.cost;
          else unknownCostCount++;

          if (res.stopped) {
            row.className = 'desk-pipe-log-row stopped';
            row.querySelector('.st').textContent = 'stopped';
            if (res.cost != null) row.append(h('span', { class: 'cost' }, ai.money(res.cost)));
            break;
          }

          if (res.error || !res.text.trim()) {
            hadError = true;
            row.className = 'desk-pipe-log-row error';
            row.querySelector('.st').textContent = 'error';
            row.querySelector('.detail').textContent = `${title} → ${prompt.name}: ${res.error || 'empty reply'}`;
            if (res.cost != null) row.append(h('span', { class: 'cost' }, ai.money(res.cost)));
            completedOps++;
            progressFill.style.width = `${Math.round((completedOps / totalOps) * 100)}%`;
            continue;
          }

          // Safety backup before first overwrite of this document
          if (!backedUp) {
            await history.saveVersion(pid, rel, 'change', `Before pipeline (${stepSummaryNames})`);
            backedUp = true;
          }

          const replyClean = res.text.trim();
          const nextText = step.mode === 'append'
            ? (docText.trimEnd() ? `${docText.trimEnd()}\n\n${replyClean}` : replyClean)
            : replyClean;

          await L.saveDoc(pid, rel, nextText);
          docText = nextText;
          docChanged = true;
          if (onUpdated) {
            try { onUpdated(rel, nextText); } catch (e) { console.error(e); }
          }

          row.className = 'desk-pipe-log-row done';
          row.querySelector('.st').textContent = 'done';
          row.querySelector('.detail').textContent = `${title} → ${prompt.name} (${step.mode === 'append' ? 'appended' : 'replaced'}, ${fmtWords(countWords(nextText))})`;
          row.append(h('span', { class: 'cost' }, res.cost != null ? ai.money(res.cost) : 'cost n/a'));

          completedOps++;
          progressFill.style.width = `${Math.round((completedOps / totalOps) * 100)}%`;
        }

        if (docChanged) docsUpdated++;
      }
    } finally {
      const wasAborted = !!abortCtrl?.signal.aborted;
      const elapsed = Math.round((Date.now() - t0) / 100) / 10;
      running = false;
      paused = false;
      abortCtrl = null;
      previewEl.classList.add('hidden');
      statusEl.textContent = wasAborted
        ? 'Pipeline stopped.'
        : (hadError ? 'Pipeline finished with some errors.' : 'Pipeline complete.');
      const costStr = unknownCostCount && totalCost === 0
        ? 'unknown'
        : `${ai.money(totalCost)}${unknownCostCount ? ` (+ ${unknownCostCount} unknown)` : ''}`;
      summaryEl.textContent = `${wasAborted ? 'Stopped' : 'Finished'} in ${elapsed} s · ${docsUpdated} document${docsUpdated === 1 ? '' : 's'} updated · ${requestsRun} AI request${requestsRun === 1 ? '' : 's'} · Total cost: ${costStr}`;
      summaryEl.classList.remove('hidden');
      render();
    }
  }

  render();
  return { el: dlg, close: () => requestClose('api') };
}
