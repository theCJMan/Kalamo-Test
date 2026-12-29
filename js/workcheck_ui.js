// Mobile / PWA & Desktop Step Checker for Math & Science (Student Tutor & Teacher Marking).
// Offline WASM-first verification (workcheck_offline, Com 0) runs instantly with zero network;
// AI analysis streams via mobile/js/ai.js (startRun) when online and entitled (Com 1 Tutor / Com 2 Teacher).
// On Desktop viewports (>= 960px), renders as a Settings-matching floating draggable/resizable window
// with Dock right / Float toggle, independent zoom (60%–200% + Ctrl+Wheel), and rich Markdown/table/KaTeX rendering.
import { h, sheet, button, toast, go } from './util.js';
import { markdownToElement, renderMath } from '../vendor/kalamo-editor.js';
import { WORKCHECK_TIERS, checkWorkOffline, buildWorkCheckMessages } from './workcheck.js';
import * as ai from './ai.js';
import * as ent from './entitlement.js';
import { chatModel, getKey } from './settings.js';
import { isDesktopViewport } from './desktop_shell.js';

const WORKCHECK_MAX_TOKENS = 1200;
const WC_ZOOM_KEY = 'kalamo.wcZoom';
const WC_RECT_KEY = 'kalamo.deskWcFloatRect';
const WC_ZOOM_STEPS = [60, 75, 85, 90, 100, 110, 125, 140, 150, 175, 200];

let activeCloseFn = null;

/** Close any open Step Checker window or sheet cleanly (called by write.js destroy()). */
export function closeWorkCheck() {
  activeCloseFn?.();
}

/** Pick the user's configured chat model, falling back to the Default collection model or FREE_MODEL. */
function resolveWorkCheckModel() {
  const saved = chatModel();
  if (saved) return saved;
  const home = ai.lib.collections.find((c) => c.standard === 'default') || ai.lib.collections[0];
  return home?.default_model || ai.FREE_MODEL;
}

/** Render inline Markdown (**bold**, *italic*, `code`) + KaTeX ($...$ / $$...$$) safely into parent element. */
async function appendInlineMdMath(parent, text) {
  const mathParts = String(text || '').split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g);
  for (const part of mathParts) {
    if (!part) continue;
    if ((part.startsWith('$$') && part.endsWith('$$')) || (part.startsWith('$') && part.endsWith('$'))) {
      const isDisp = part.startsWith('$$');
      const tex = isDisp ? part.slice(2, -2) : part.slice(1, -1);
      const span = h('span', { class: isDisp ? 'wc-math-disp' : 'wc-math-inl' });
      try {
        const r = await renderMath(tex, { displayMode: isDisp });
        if (r && r.html) span.innerHTML = r.html;
        else span.textContent = part;
      } catch {
        span.textContent = part;
      }
      parent.append(span);
    } else {
      const rx = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
      let last = 0;
      let m;
      while ((m = rx.exec(part))) {
        if (m.index > last) parent.append(document.createTextNode(part.slice(last, m.index)));
        const tok = m[0];
        if (tok.startsWith('**')) parent.append(h('strong', {}, tok.slice(2, -2)));
        else if (tok.startsWith('*')) parent.append(h('em', {}, tok.slice(1, -1)));
        else parent.append(h('code', {}, tok.slice(1, -1)));
        last = m.index + tok.length;
      }
      if (last < part.length) parent.append(document.createTextNode(part.slice(last)));
    }
  }
}

/** Fallback full Markdown (headings, tables, lists, rules, math blocks) + KaTeX renderer. */
async function renderMarkdownMathFallback(md) {
  const lines = String(md || '').split(/\r?\n/);
  const wrap = h('div', { class: 'wc-ai-rendered' });
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      wrap.append(h('hr', { class: 'wc-md-hr' }));
      i++;
      continue;
    }

    const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      const el = h(hm[1].length <= 2 ? 'h3' : 'h4', { class: 'wc-md-h' });
      await appendInlineMdMath(el, hm[2]);
      wrap.append(el);
      i++;
      continue;
    }

    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|\s*[-:]+/.test(lines[i + 1].trim())) {
      const splitRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const headers = splitRow(trimmed);
      i += 2;
      const tbody = h('tbody', {});
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const tr = h('tr', {});
        for (const c of splitRow(lines[i])) {
          const td = h('td', {});
          await appendInlineMdMath(td, c);
          tr.append(td);
        }
        tbody.append(tr);
        i++;
      }
      const trHead = h('tr', {});
      for (const hd of headers) {
        const th = h('th', {});
        await appendInlineMdMath(th, hd);
        trHead.append(th);
      }
      wrap.append(h('div', { class: 'wc-table-wrap' }, h('table', { class: 'wc-md-table' }, h('thead', {}, trHead), tbody)));
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const ordered = /^\d+\.\s+/.test(trimmed);
      const listEl = h(ordered ? 'ol' : 'ul', { class: 'wc-md-list' });
      while (i < lines.length && (ordered ? /^\d+\.\s+/.test(lines[i].trim()) : /^[-*+]\s+/.test(lines[i].trim()))) {
        const li = h('li', {});
        const bodyTxt = lines[i].trim().replace(ordered ? /^\d+\.\s+/ : /^[-*+]\s+/, '');
        await appendInlineMdMath(li, bodyTxt);
        listEl.append(li);
        i++;
      }
      wrap.append(listEl);
      continue;
    }

    if (trimmed === '$$') {
      i++;
      const mathLines = [];
      while (i < lines.length && lines[i].trim() !== '$$') { mathLines.push(lines[i]); i++; }
      if (i < lines.length) i++;
      const box = h('div', { class: 'wc-math-block' });
      try {
        const r = await renderMath(mathLines.join('\n'), { displayMode: true });
        if (r && r.html) box.innerHTML = r.html;
        else box.textContent = mathLines.join('\n');
      } catch {
        box.textContent = mathLines.join('\n');
      }
      wrap.append(box);
      continue;
    }

    const p = h('p', { class: 'wc-md-p' });
    await appendInlineMdMath(p, trimmed);
    wrap.append(p);
    i++;
  }
  return wrap;
}

/** Hydrate any remaining inline $...$ or display $$...$$ text tokens inside an element via KaTeX. */
async function hydrateRawMathText(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const hits = [];
  let node;
  while ((node = walker.nextNode())) {
    const p = node.parentElement;
    if (!p || p.closest('code, pre, .katex, .wc-math-inl, .wc-math-disp, .wc-math-block')) continue;
    if (node.nodeValue && node.nodeValue.includes('$')) hits.push(node);
  }
  for (const txtNode of hits) {
    const val = txtNode.nodeValue || '';
    const parts = val.split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g);
    if (parts.length <= 1) continue;
    const frag = document.createDocumentFragment();
    for (const part of parts) {
      if (!part) continue;
      if ((part.startsWith('$$') && part.endsWith('$$')) || (part.startsWith('$') && part.endsWith('$'))) {
        const isDisp = part.startsWith('$$');
        const tex = isDisp ? part.slice(2, -2) : part.slice(1, -1);
        const span = h(isDisp ? 'div' : 'span', { class: isDisp ? 'wc-math-block' : 'wc-math-inl' });
        try {
          const r = await renderMath(tex, { displayMode: isDisp });
          if (r && r.html) span.innerHTML = r.html;
          else span.textContent = part;
        } catch {
          span.textContent = part;
        }
        frag.append(span);
      } else {
        frag.append(document.createTextNode(part));
      }
    }
    txtNode.replaceWith(frag);
  }
}

/** Render rich Markdown (headings, tables, lists, rules, bold/italic) + KaTeX math into container safely. */
async function renderMarkdownMath(container, md) {
  container.replaceChildren();
  const src = String(md || '');
  if (!src.trim()) return;

  try {
    const el = markdownToElement(src);
    el.className = 'wc-ai-rendered';

    // Style & wrap Markdown tables for clean borders, generous cell padding, and enlarged math
    for (const tbl of [...el.querySelectorAll('table')]) {
      tbl.classList.add('wc-md-table');
      if (!tbl.parentElement?.classList.contains('wc-table-wrap')) {
        const wrap = h('div', { class: 'wc-table-wrap' });
        tbl.replaceWith(wrap);
        wrap.append(tbl);
      }
    }

    // Hydrate ProseMirror inline math nodes
    for (const span of [...el.querySelectorAll('span[data-latex], .pm-math-inline')]) {
      const tex = span.getAttribute('data-latex') || span.textContent.replace(/^\$|\$$/g, '');
      span.classList.add('wc-math-inl');
      try {
        const r = await renderMath(tex, { displayMode: false });
        if (r && r.html) span.innerHTML = r.html;
      } catch { /* keep source */ }
    }

    // Hydrate ProseMirror display math code blocks
    for (const pre of [...el.querySelectorAll('pre[data-params]')]) {
      const lang = String(pre.dataset.params || '').trim().toLowerCase();
      if (!['math', 'latex', 'tex', 'katex'].includes(lang)) continue;
      const box = h('div', { class: 'wc-math-block' });
      try {
        const r = await renderMath(pre.textContent, { displayMode: true });
        if (r && r.html) box.innerHTML = r.html;
        else box.textContent = pre.textContent;
      } catch {
        box.textContent = pre.textContent;
      }
      pre.replaceWith(box);
    }

    // Catch any raw $...$ / $$...$$ inside table cells or paragraphs
    await hydrateRawMathText(el);
    container.append(el);
  } catch {
    container.append(await renderMarkdownMathFallback(src));
  }
}

/** Independent Step Checker zoom control (− 100% + and Ctrl+ScrollWheel, 60%–200%, persisted in localStorage['kalamo.wcZoom']). */
function createWcZoom(targetEl) {
  const clamp = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 100;
    return Math.max(60, Math.min(200, Math.round(n)));
  };
  let saved = 100;
  try {
    const raw = localStorage.getItem(WC_ZOOM_KEY);
    if (raw != null && raw !== '') saved = clamp(raw);
  } catch { /* ignore storage errors */ }
  let pct = saved;

  const outBtn = h('button', {
    type: 'button',
    class: 'desk-zoom-btn',
    dataset: { zoom: 'out' },
    title: 'Zoom out Step Checker (or Ctrl + scroll)',
    'aria-label': 'Zoom out Step Checker',
    onmousedown: (e) => e.preventDefault(),
    onclick: () => step(-1),
  }, '−');
  const pctBtn = h('button', {
    type: 'button',
    class: 'desk-zoom-pct',
    dataset: { zoom: 'reset' },
    title: 'Click to reset Step Checker zoom to 100%',
    'aria-label': 'Step Checker zoom percentage (click to reset to 100%)',
    onmousedown: (e) => e.preventDefault(),
    onclick: () => set(100),
    ondblclick: () => set(100),
  }, `${pct}%`);
  const inBtn = h('button', {
    type: 'button',
    class: 'desk-zoom-btn',
    dataset: { zoom: 'in' },
    title: 'Zoom in Step Checker (or Ctrl + scroll)',
    'aria-label': 'Zoom in Step Checker',
    onmousedown: (e) => e.preventDefault(),
    onclick: () => step(1),
  }, '+');

  const el = h('div', {
    class: 'desk-zoom desk-wc-zoom',
    role: 'group',
    'aria-label': 'Step Checker zoom',
  }, outBtn, pctBtn, inBtn);

  function set(next, persist = true) {
    pct = clamp(next);
    pctBtn.textContent = `${pct}%`;
    outBtn.disabled = pct <= 60;
    inBtn.disabled = pct >= 200;
    targetEl.style.setProperty('--wc-zoom', String(pct / 100));
    targetEl.dataset.zoom = String(pct);
    if (persist) {
      try { localStorage.setItem(WC_ZOOM_KEY, String(pct)); } catch { /* ignore */ }
    }
  }

  function step(dir) {
    if (dir > 0) {
      const hi = WC_ZOOM_STEPS.find((s) => s > pct);
      set(hi ?? 200);
    } else {
      const lo = [...WC_ZOOM_STEPS].reverse().find((s) => s < pct);
      set(lo ?? 60);
    }
  }

  const onWheel = (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    if (!e.deltaY) return;
    step(e.deltaY < 0 ? 1 : -1);
  };
  targetEl.addEventListener('wheel', onWheel, { passive: false });
  set(pct, false);

  return {
    el,
    get: () => pct,
    set,
    step,
    destroy: () => targetEl.removeEventListener('wheel', onWheel),
  };
}

function clampFloatRect(rect) {
  const vw = window.innerWidth || 1366;
  const vh = window.innerHeight || 860;
  const defW = Math.min(780, Math.max(520, Math.round(vw * 0.56)));
  const defH = Math.min(740, Math.max(460, Math.round(vh * 0.78)));
  const width = Math.max(420, Math.min(vw - 16, Number(rect?.width) || defW));
  const height = Math.max(380, Math.min(vh - 16, Number(rect?.height) || defH));
  const maxL = Math.max(8, vw - width - 8);
  const maxT = Math.max(8, vh - height - 8);
  const rawL = Number(rect?.left);
  const rawT = Number(rect?.top);
  const left = Math.max(8, Math.min(maxL, Number.isFinite(rawL) ? rawL : Math.round((vw - width) / 2)));
  const top = Math.max(8, Math.min(maxT, Number.isFinite(rawT) ? rawT : Math.round((vh - height) / 2)));
  return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
}

function loadFloatRect() {
  try {
    const raw = sessionStorage.getItem(WC_RECT_KEY);
    if (raw) return clampFloatRect(JSON.parse(raw));
  } catch { /* ignore */ }
  return clampFloatRect(null);
}

function saveFloatRect(rect) {
  try {
    sessionStorage.setItem(WC_RECT_KEY, JSON.stringify(clampFloatRect(rect)));
  } catch { /* ignore */ }
}

export function openMobileWorkCheck({ initialText = '', subject = null, role = 'tutor', onInsert = null } = {}) {
  // Singleton: close any previously open Step Checker window/sheet before opening a fresh one
  if (activeCloseFn) {
    try { activeCloseFn(); } catch { /* ignore */ }
  }

  const desktop = isDesktopViewport();
  let curRole = role === 'teacher' ? 'teacher' : 'tutor';
  let curSubject = subject === 'science'
    ? 'science'
    : subject === 'math'
      ? 'math'
      : (/\\(ce|pu)\{|->|<=>/.test(initialText) ? 'science' : 'math');
  let lastOffline = null;
  let lastAi = '';
  let running = null; // { ctrl: AbortController, handle: { done, stop }, stop() }
  let closeThis = () => {};

  const subjectTitle = () => (curSubject === 'science' ? 'Science Step Checker' : 'Maths Step Checker');
  const subjectPillLabel = () => (curSubject === 'science' ? '⚗ Science' : 'π Maths');
  const boxPlaceholder = () => (curSubject === 'science'
    ? 'One step per line, e.g.:\n\\ce{2H2 + O2 -> 2H2O}\nF = \\pu{5 kg} \\times \\pu{9,8 m.s^-2} = \\pu{49 N}'
    : 'One step per line, e.g.:\n2x + 4 = 10\n2x = 6\nx = 3');

  const roleBtns = {};
  const tierDesc = h('p', { class: 'muted small wc-tier-desc' }, '');
  const box = h('textarea', {
    class: 'field-input mono wc-work-box',
    rows: desktop ? 5 : 4,
    spellcheck: 'false',
    placeholder: boxPlaceholder(),
  }, String(initialText || '').trim());

  const marksIn = h('input', { type: 'number', class: 'field-input wc-marks-in', min: '1', max: '100', value: '5' });
  const rubricIn = h('input', {
    type: 'text',
    class: 'field-input wc-rubric-in',
    placeholder: 'Optional memo / rubric notes (e.g. award 1 CA mark)',
  });
  const teacherRow = h('div', { class: 'm-wc-teacher wc-teacher-row hidden' },
    h('label', { class: 'wc-inline-lbl' }, 'Total marks: ', marksIn),
    h('label', { class: 'wc-inline-lbl wc-rubric-wrap' }, 'Memo / rubric: ', rubricIn));

  const offlineEl = h('div', { class: 'm-wc-offline wc-offline-box' });
  const aiMeta = h('span', { class: 'muted small m-wc-meta wc-ai-info' }, '');
  const aiOut = h('div', { class: 'm-wc-ai wc-ai-out hidden' });
  const aiBtn = button('✨ Ask Student Tutor', () => runAi(), 'primary');
  const stopBtn = button('■ Stop', () => { if (running) running.stop(); }, 'danger hidden');
  const copyBtn = button('Copy Feedback', () => {
    if (!lastAi) { toast('Run AI analysis first.'); return; }
    navigator.clipboard?.writeText(lastAi)
      .then(() => toast('Feedback copied.'))
      .catch(() => toast('Could not copy feedback.', 'error'));
  }, 'ghost');
  copyBtn.disabled = true;

  let insertBtn = null;
  if (onInsert) {
    insertBtn = button('Insert Feedback', () => {
      if (!lastAi) { toast('Run AI analysis first.'); return; }
      const hdr = curRole === 'teacher' ? '> **Teacher Marking Feedback**\n' : '> **Student Tutor Hint**\n';
      onInsert('\n' + hdr + lastAi.split('\n').map((l) => '> ' + l).join('\n') + '\n');
      closeThis();
    }, 'primary');
    insertBtn.disabled = true;
  }

  const titleHeading = h('h2', { class: 'wc-title' }, subjectTitle());
  const subjSwitchBtn = h('button', {
    type: 'button',
    class: 'wc-subj-badge',
    dataset: { subject: curSubject },
    title: 'Click to switch between Maths and Science',
    'aria-label': 'Switch subject between Maths and Science',
    onclick: () => setSubject(curSubject === 'science' ? 'math' : 'science'),
  }, subjectPillLabel());

  const featureForRole = (r) => (r === 'teacher' ? 'workcheck_teacher' : 'workcheck_tutor');

  const syncRoleUi = () => {
    const t = WORKCHECK_TIERS[curRole];
    const fk = featureForRole(curRole);
    const allowed = ent.canUse(fk);
    for (const [k, b] of Object.entries(roleBtns)) {
      const on = k === curRole;
      b.classList.toggle('primary', on);
      b.setAttribute('aria-pressed', String(on));
    }
    tierDesc.textContent = allowed
      ? t.summary
      : `${t.summary} (Requires a licence upgrade; Offline Step Check below is always free.)`;
    teacherRow.classList.toggle('hidden', curRole !== 'teacher');
    aiBtn.textContent = curRole === 'teacher' ? '✨ Run Teacher Marking' : '✨ Ask Student Tutor';
  };

  let phoneTitleUpdater = null;
  const setSubject = (s) => {
    curSubject = s === 'science' ? 'science' : 'math';
    const nextTitle = subjectTitle();
    titleHeading.textContent = nextTitle;
    subjSwitchBtn.textContent = subjectPillLabel();
    subjSwitchBtn.dataset.subject = curSubject;
    box.placeholder = boxPlaceholder();
    phoneTitleUpdater?.(nextTitle);
  };

  // Layer 1: Always-free offline WASM step verifier (workcheck_offline, Com 0)
  const refreshOffline = () => {
    lastOffline = checkWorkOffline(box.value.trim());
    offlineEl.replaceChildren();
    offlineEl.append(
      h('div', { class: 'wc-offline-head' },
        h('strong', {}, 'Offline Step Check'),
        h('span', { class: 'wc-engine-pill' }, lastOffline.engine === 'wasm' ? 'WASM · Free' : 'Offline · Free'),
        h('span', { class: 'muted wc-summary-txt' }, lastOffline.summary)),
    );

    if (!lastOffline.steps.length) {
      offlineEl.append(h('div', { class: 'muted small', style: 'margin-top:6px;' },
        'Enter one equation step per line (e.g. 2x + 4 = 10, then 2x = 6, then x = 3 — or \\ce{H2 + O2 -> H2O}).'));
      return;
    }

    const list = h('div', { class: 'wc-step-list' });
    for (const st of lastOffline.steps) {
      const icon = st.status === 'ok' ? '✅' : st.status === 'error' ? '❌' : 'ℹ️';
      const m = h('span', { class: 'm-wc-math wc-step-math' }, st.latex);
      renderMath(st.latex, { displayMode: false }).then((r) => {
        if (r && r.html) m.innerHTML = r.html;
      }).catch(() => {});
      list.append(
        h('div', { class: `m-wc-step wc-step-row wc-st-${st.status}` },
          h('span', { class: 'wc-step-badge' }, `${icon} Step ${st.index}`),
          m,
          h('span', { class: 'wc-step-note' }, st.note)),
      );
    }
    offlineEl.append(list);
  };

  const setRole = (r) => {
    curRole = r === 'teacher' ? 'teacher' : 'tutor';
    syncRoleUi();
  };

  const runAi = async () => {
    const txt = box.value.trim();
    if (!txt || running) {
      if (!txt) toast('Enter at least one step above first.');
      return;
    }

    // Commercial entitlement gate (Com 1 for Student Tutor, Com 2 for Teacher Marking)
    // Offline WASM Step Check above remains 100% free and active regardless of tier.
    const featureKey = featureForRole(curRole);
    const featureLabel = curRole === 'teacher' ? 'Teacher Marking AI' : 'Student Tutor AI';
    if (!ent.canUse(featureKey)) {
      ent.requireFeature(featureKey, featureLabel, {
        onOpenLicense: () => {
          closeThis();
          go('#/settings/license');
        },
      });
      return;
    }

    if (!navigator.onLine) {
      toast('Offline: use the free Offline Step Check above.');
      return;
    }

    refreshOffline();
    const ctrl = new AbortController();
    running = {
      ctrl,
      handle: null,
      stop() {
        ctrl.abort();
        if (this.handle) this.handle.stop();
      },
    };

    lastAi = '';
    copyBtn.disabled = true;
    if (insertBtn) insertBtn.disabled = true;
    aiBtn.disabled = true;
    stopBtn.classList.remove('hidden');
    aiOut.classList.remove('hidden');
    aiOut.classList.add('is-streaming');
    aiOut.replaceChildren(h('div', { class: 'busy-row' }, h('span', { class: 'busy-spin', 'aria-hidden': 'true' }), h('span', {}, 'Analysing steps…')));
    aiMeta.replaceChildren(h('span', { class: 'busy-row' }, h('span', { class: 'busy-spin', 'aria-hidden': 'true' }), h('span', {}, 'Preparing AI request…')));

    try {
      await ai.loadLibrary().catch(() => {});
      if (ctrl.signal.aborted) {
        aiMeta.textContent = 'Stopped.';
        return;
      }

      const model = resolveWorkCheckModel();
      const hasKey = ai.hasKeyFor(model) || (!ai.splitModel(model).provider && !!getKey());
      if (!hasKey) {
        aiOut.textContent = 'Configure an AI key in Settings → AI & keys for AI feedback (Offline check works without a key).';
        aiMeta.textContent = 'No API key configured for ' + model;
        return;
      }

      const msgs = buildWorkCheckMessages({
        text: txt,
        subject: curSubject,
        role: curRole,
        offlineReport: lastOffline,
        totalMarks: marksIn.value,
        rubric: curRole === 'teacher' ? rubricIn.value.trim() : '',
      });

      const info = await ai.infoFor(model).catch(() => null);
      if (ctrl.signal.aborted) {
        aiMeta.textContent = 'Stopped.';
        return;
      }

      const est = ai.estimate(msgs, info, WORKCHECK_MAX_TOKENS);
      aiMeta.textContent = est.known
        ? `${model} · estimated at most ${ai.money(est.max)}…`
        : `${model} · streaming…`;

      let raw = '';
      let errMsg = '';
      let finalEv = null;

      const handle = ai.startRun({
        model,
        messages: msgs,
        max_tokens: WORKCHECK_MAX_TOKENS,
        temperature: curRole === 'teacher' ? 0.1 : 0.3,
      }, info, (ev) => {
        if (ev.type === 'provider') {
          aiMeta.textContent = `${model} · ${ev.provider} · streaming…`;
        } else if (ev.type === 'delta') {
          raw += ev.text;
          aiOut.textContent = raw;
        } else if (ev.type === 'error') {
          errMsg = ev.message || 'AI check failed.';
        } else if (ev.type === 'done') {
          finalEv = ev;
        }
      });
      running.handle = handle;
      if (ctrl.signal.aborted) handle.stop();

      await handle.done;

      lastAi = raw.trim();
      const costStr = `Cost: ${ai.money(finalEv?.cost ?? null)}`;
      const secStr = finalEv?.seconds != null ? ` · ${finalEv.seconds} s` : '';

      if (errMsg) {
        if (!lastAi) aiOut.textContent = '⚠ ' + errMsg;
        aiMeta.textContent = `⚠ ${errMsg} · ${costStr}`;
      } else if (finalEv?.stopped || ctrl.signal.aborted) {
        aiMeta.textContent = `Stopped · ${costStr}${secStr}`;
      } else if (lastAi) {
        aiOut.classList.remove('is-streaming');
        await renderMarkdownMath(aiOut, lastAi);
        aiMeta.textContent = `Done (${model}) · ${costStr}${secStr}`;
      } else {
        aiOut.textContent = '(No AI response received.)';
        aiMeta.textContent = `${model} · ${costStr}${secStr}`;
      }

      copyBtn.disabled = !lastAi;
      if (insertBtn) insertBtn.disabled = !lastAi;
    } catch (e) {
      if (ctrl.signal.aborted) {
        aiMeta.textContent = 'Stopped.';
      } else {
        const msg = e?.message || 'AI check failed.';
        aiOut.textContent = '⚠ ' + msg;
        aiMeta.textContent = '⚠ ' + msg;
      }
    } finally {
      running = null;
      aiBtn.disabled = false;
      stopBtn.classList.add('hidden');
    }
  };

  const roleGroup = h('div', { class: 'm-wc-row wc-top-controls' },
    h('div', { class: 'wc-role-group', role: 'group', 'aria-label': 'Step Checker mode' },
      ...['tutor', 'teacher'].map((k) => {
        const t = WORKCHECK_TIERS[k];
        roleBtns[k] = button(`${k === 'tutor' ? '🎓' : '📋'} ${t.label}`, () => setRole(k));
        roleBtns[k].dataset.role = k;
        roleBtns[k].dataset.comLevel = String(t.minComLevel);
        return roleBtns[k];
      })),
    !desktop ? subjSwitchBtn : null,
  );

  const content = h('div', { class: 'm-wc-body wc-dialog' },
    roleGroup,
    tierDesc,
    h('label', { class: 'wc-lbl' }, 'Worked steps (one step per line):'),
    box,
    teacherRow,
    offlineEl,
    h('div', { class: 'm-wc-row wc-ai-bar' }, aiBtn, stopBtn, aiMeta),
    aiOut,
  );

  const onLicenseChanged = () => syncRoleUi();
  window.addEventListener('kalamo:license-changed', onLicenseChanged);
  box.addEventListener('input', refreshOffline);
  setRole(curRole);
  refreshOffline();

  // ---------- Desktop (>= 960px): Settings-matching floating, draggable, resizable window + Dock right + Zoom ----------
  if (desktop) {
    let closed = false;
    let docked = false;
    let curRect = loadFloatRect();
    let drag = null;
    let resizeObs = null;

    const wcZoom = createWcZoom(content);

    const dockBtn = h('button', {
      type: 'button',
      class: 'desk-wc-dock-btn',
      title: 'Dock Step Checker to right edge',
      onclick: () => (docked ? floatWin() : dockRight()),
    }, 'Dock right');

    const closeXBtn = h('button', {
      type: 'button',
      class: 'desk-wc-x',
      'aria-label': 'Close Step Checker',
      title: 'Close (Esc)',
      onclick: () => closeWin(),
    }, '✕');

    const head = h('header', {
      class: 'desk-wc-head',
      title: 'Drag to move · Double-click to center',
    },
    titleHeading,
    subjSwitchBtn,
    h('span', { class: 'desk-wc-head-actions' }, dockBtn, closeXBtn));

    const foot = h('footer', { class: 'desk-wc-foot' },
      h('span', { class: 'desk-wc-foot-zoom' }, wcZoom.el),
      h('span', { class: 'desk-wc-foot-actions' },
        copyBtn,
        insertBtn,
        button('Close', () => closeWin(), 'ghost')),
    );

    // Keep .sheet.in.workcheck-sheet classes so desktop E2E tests and theme hooks work seamlessly
    const winEl = h('section', {
      class: 'sheet in workcheck-sheet workcheck-desktop desk-wc-float',
      role: 'dialog',
      'aria-modal': 'false',
      'aria-label': subjectTitle(),
    }, head, content, foot);

    function applyFloatRect(rect, { save = false } = {}) {
      curRect = clampFloatRect(rect);
      winEl.style.left = `${curRect.left}px`;
      winEl.style.top = `${curRect.top}px`;
      winEl.style.width = `${curRect.width}px`;
      winEl.style.height = `${curRect.height}px`;
      winEl.style.right = 'auto';
      winEl.style.bottom = 'auto';
      if (save) saveFloatRect(curRect);
    }

    function startResizeObs() {
      stopResizeObs();
      if (typeof ResizeObserver === 'undefined') return;
      let first = true;
      resizeObs = new ResizeObserver(() => {
        if (first) { first = false; return; }
        if (closed || docked || drag || !winEl.isConnected) return;
        const r = winEl.getBoundingClientRect();
        if (r.width >= 420 && r.height >= 380) {
          curRect = clampFloatRect({ left: r.left, top: r.top, width: r.width, height: r.height });
          saveFloatRect(curRect);
        }
      });
      resizeObs.observe(winEl);
    }

    function stopResizeObs() {
      if (resizeObs) {
        resizeObs.disconnect();
        resizeObs = null;
      }
    }

    function dockRight() {
      if (docked) return;
      docked = true;
      stopResizeObs();
      winEl.classList.remove('desk-wc-float');
      winEl.classList.add('desk-wc-docked');
      winEl.style.left = '';
      winEl.style.top = '';
      winEl.style.right = '';
      winEl.style.bottom = '';
      winEl.style.width = '';
      winEl.style.height = '';
      dockBtn.textContent = 'Float';
      dockBtn.title = 'Float Step Checker as a draggable window';
      head.title = '';
      window.__KALAMO_RIGHT_DOCK__?.dock('workcheck', winEl, {
        onReplace: () => {
          docked = false;
          close();
        },
      });
    }

    function floatWin(fromCoordinator = false) {
      if (!docked) return;
      docked = false;
      if (!fromCoordinator) window.__KALAMO_RIGHT_DOCK__?.undock('workcheck');
      if (winEl.parentElement !== document.body) document.body.append(winEl);
      winEl.classList.remove('desk-wc-docked');
      winEl.classList.add('desk-wc-float');
      applyFloatRect(curRect);
      dockBtn.textContent = 'Dock right';
      dockBtn.title = 'Dock Step Checker to right edge';
      head.title = 'Drag to move · Double-click to center';
      startResizeObs();
    }

    head.addEventListener('pointerdown', (e) => {
      if (docked) return;
      if (e.target.closest('button')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const r = winEl.getBoundingClientRect();
      drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origLeft: r.left, origTop: r.top, width: r.width, height: r.height };
      winEl.classList.add('dragging');
      try { head.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      e.preventDefault();
    });
    head.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      applyFloatRect({
        left: drag.origLeft + (e.clientX - drag.startX),
        top: drag.origTop + (e.clientY - drag.startY),
        width: drag.width,
        height: drag.height,
      });
    });
    const endDrag = (e) => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      winEl.classList.remove('dragging');
      try { head.releasePointerCapture(drag.id); } catch { /* ignore */ }
      drag = null;
      applyFloatRect(curRect, { save: true });
    };
    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);
    head.addEventListener('dblclick', (e) => {
      if (docked || e.target.closest('button')) return;
      const vw = window.innerWidth || 1366;
      const vh = window.innerHeight || 860;
      applyFloatRect({
        left: Math.round((vw - curRect.width) / 2),
        top: Math.round((vh - curRect.height) / 2),
        width: curRect.width,
        height: curRect.height,
      }, { save: true });
    });

    const onKeydown = (e) => {
      if (e.key !== 'Escape') return;
      // Do not close Step Checker if a modal sheet/shade (e.g. licence prompt) is open above it
      if (document.querySelector('.shade.in')) return;
      e.preventDefault();
      closeWin();
    };
    const onWinResize = () => {
      if (!docked && winEl.isConnected) {
        applyFloatRect(curRect);
      }
    };
    const onModeChange = (e) => {
      if (e.detail && !e.detail.desktop) closeWin();
    };

    function closeWin() {
      if (closed) return;
      closed = true;
      if (docked) window.__KALAMO_RIGHT_DOCK__?.undock('workcheck');
      if (running) { running.stop(); running = null; }
      stopResizeObs();
      wcZoom.destroy();
      window.removeEventListener('keydown', onKeydown);
      window.removeEventListener('resize', onWinResize);
      window.removeEventListener('kalamo:desktop-mode', onModeChange);
      window.removeEventListener('kalamo:license-changed', onLicenseChanged);
      winEl.classList.remove('in');
      winEl.remove();
      if (activeCloseFn === closeWin) activeCloseFn = null;
    }

    closeThis = closeWin;
    activeCloseFn = closeWin;

    applyFloatRect(curRect);
    document.body.append(winEl);
    startResizeObs();
    window.addEventListener('keydown', onKeydown);
    window.addEventListener('resize', onWinResize);
    window.addEventListener('kalamo:desktop-mode', onModeChange);

    return { el: winEl, close: closeWin, dockRight, floatWin };
  }

  // ---------- Phone (< 960px): Backwards-compatible bottom sheet ----------
  let sheetRef = null;
  const closePhone = () => {
    if (sheetRef) sheetRef.close('done');
  };
  closeThis = closePhone;

  sheetRef = sheet({
    title: subjectTitle(),
    tall: true,
    cls: 'workcheck-sheet',
    body: content,
    onClose: () => {
      if (running) { running.stop(); running = null; }
      window.removeEventListener('kalamo:license-changed', onLicenseChanged);
      if (activeCloseFn === closePhone) activeCloseFn = null;
    },
    actions: [
      copyBtn,
      insertBtn,
      button('Close', () => closePhone(), 'ghost'),
    ].filter(Boolean),
  });

  phoneTitleUpdater = (nextTitle) => {
    const h2 = sheetRef?.el?.querySelector('.sheet-head h2');
    if (h2) h2.textContent = nextTitle;
  };
  activeCloseFn = closePhone;

  return sheetRef;
}

export const openWorkCheck = openMobileWorkCheck;
