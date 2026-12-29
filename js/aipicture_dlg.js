// Dedicated floating LDA-style AI Picture window for Desktop PWA (>= 960px).
// Matches kalamo/static/js/picturegen.js 1:1: Describe, Picture style + Save project style, Shape,
// Start from pictures (up to 3), Model, How many (1–4) + estimate, Make picture / Stop with animated
// busy spinner, and Results grid (Insert at cursor, Save to project, Change part…, Discard).
// Nothing is saved until the writer chooses Insert or Save.
import { h, icon, toast, confirmSheet, button } from './util.js';
import * as ai from './ai.js';
import * as PG from './picturegen.js';
import { savePicture as saveProjectPicture, stampStem, linkFrom } from './pictures.js';
import { pictureModel, kvSet } from './settings.js';
import { requestSync } from './main.js';

const WIN_KEY = 'kalamo.deskAiPictureRect';
const SHAPE_KEY = 'kalamo.pictureShape';
const COUNT_KEY = 'kalamo.pictureCount';

const STYLE_PRESETS = [
  ['watercolour', 'Watercolour illustration', 'Soft watercolour illustration, gentle brushwork, warm natural light, textured paper feel'],
  ['pencil', 'Pencil & ink sketch', 'Detailed fine pencil and ink illustration on cream paper, clean line work, light cross-hatching'],
  ['storybook', 'Storybook painting', 'Warm painterly storybook illustration, rich colour palette, expressive lighting, inviting detail'],
  ['photo', 'Realistic photograph', 'Natural realistic photograph, authentic lighting, crisp focus, subtle depth of field'],
  ['cinematic', 'Cinematic film still', 'Cinematic widescreen film still, dramatic lighting, rich atmosphere, detailed composition'],
  ['minimal', 'Clean vector diagram', 'Clean modern flat vector illustration, clear shapes, balanced colours, crisp edges'],
  ['oil', 'Classic oil painting', 'Classic oil painting, rich brushstrokes, atmospheric lighting, timeless composition'],
];

const SHAPES = [
  ['1:1', 'Square (1:1)'],
  ['16:9', 'Wide (16:9)'],
  ['4:3', 'Landscape (4:3)'],
  ['3:4', 'Portrait (3:4)'],
  ['9:16', 'Tall (9:16)'],
];

let openWin = null;
export function closeAiPictureDialog() { if (openWin) openWin.close(true); }

function clampRect(r) {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const maxW = Math.max(480, vw - 24);
  const maxH = Math.max(400, vh - 60);
  const width = Math.max(Math.min(680, maxW), Math.min(maxW, Math.round(r.width || Math.min(980, vw * 0.82))));
  const height = Math.max(Math.min(480, maxH), Math.min(maxH, Math.round(r.height || Math.min(720, vh * 0.84))));
  const left = Math.max(12, Math.min(Math.max(12, vw - width - 12), Math.round(r.left ?? (vw - width) / 2)));
  const top = Math.max(48, Math.min(Math.max(48, vh - height - 12), Math.round(r.top ?? (vh - height) / 2)));
  return { left, top, width, height };
}

function loadRect() {
  try {
    const raw = sessionStorage.getItem(WIN_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (p && Number.isFinite(p.width) && Number.isFinite(p.height)) return clampRect(p);
    }
  } catch { /* ignore */ }
  return clampRect({});
}

function saveRect(el) {
  const r = el.getBoundingClientRect();
  if (r.width < 320 || r.height < 280) return;
  try { sessionStorage.setItem(WIN_KEY, JSON.stringify({ left: r.left, top: r.top, width: r.width, height: r.height })); } catch { /* ignore */ }
}

/**
 * Open the floating LDA-style AI Picture window.
 * opts: { pid, docRel(), canInsert(), onInsert(src, alt), onChangePart(path), onGallery(), description, startFrom: [] }
 */
export async function openAiPictureDialog(opts) {
  const { pid } = opts;
  if (!pid) { toast('Open a project to make pictures for it.'); return null; }
  if (openWin && openWin.pid === pid && openWin.el.isConnected) {
    if (opts.description) openWin.setDescription(opts.description);
    if (opts.startFrom?.length) openWin.setStart(opts.startFrom);
    openWin.focus();
    return openWin;
  }
  if (openWin) openWin.close(true);

  const S = {
    pid,
    start: Array.isArray(opts.startFrom) ? [...new Set(opts.startFrom)].slice(0, PG.MAX_START) : [],
    results: [],
    urls: new Map(),
    running: false,
    control: null,
  };

  const info0 = PG.readInfo(pid);
  let projPreset = info0.preset || '';
  let projStyleText = info0.text || '';

  const desc = h('textarea', {
    class: 'field-input desk-aipic-desc',
    rows: 3,
    placeholder: 'Describe the picture: who or what, where, the mood…',
    'aria-label': 'Describe the picture',
  }, opts.description || '');

  // Picture style selector + editable description + Save as project style
  const presetSel = h('select', { class: 'desk-set-select desk-aipic-preset', 'aria-label': 'Picture style' },
    h('option', { value: '' }, 'No style'),
    h('optgroup', { label: 'Ready-made styles' }, ...STYLE_PRESETS.map(([k, name]) => h('option', { value: k }, name))),
    h('option', { value: 'own' }, 'My own style…'));
  const styleText = h('textarea', {
    class: 'field-input desk-aipic-style-text',
    rows: 2,
    placeholder: 'Describe the look you want for every picture in this project (e.g. soft watercolour, muted sea colours).',
    'aria-label': 'Style description',
  });
  const styleNote = h('small', { class: 'muted' });
  const saveStyleBtn = h('button', { type: 'button', class: 'btn small' }, "Make this the project's style");
  const presetTextOf = (k) => STYLE_PRESETS.find(([key]) => key === k)?.[2] || '';

  const syncStyleNote = () => {
    const same = presetSel.value === projPreset && styleText.value.trim() === projStyleText.trim();
    saveStyleBtn.disabled = same;
    const pname = projPreset === 'own' ? 'your own style' : (STYLE_PRESETS.find(([k]) => k === projPreset)?.[1] || '');
    styleNote.textContent = projStyleText
      ? `Project style: ${pname || 'set'}.${same ? '' : ' (Changed for this picture only until saved.)'}`
      : `This project has no picture style yet.${same ? '' : ' (Click the button to save this style.)'}`;
  };
  presetSel.value = projPreset;
  styleText.value = projStyleText;
  styleText.disabled = !presetSel.value;
  presetSel.addEventListener('change', () => {
    styleText.disabled = !presetSel.value;
    if (!presetSel.value) styleText.value = '';
    else if (presetSel.value !== 'own') styleText.value = presetTextOf(presetSel.value);
    else if (!styleText.value.trim() || STYLE_PRESETS.some(([, , t]) => t === styleText.value)) { styleText.value = ''; styleText.focus(); }
    syncStyleNote();
  });
  styleText.addEventListener('input', () => {
    if (presetSel.value && presetSel.value !== 'own' && styleText.value !== presetTextOf(presetSel.value)) presetSel.value = 'own';
    syncStyleNote();
  });
  saveStyleBtn.addEventListener('click', async () => {
    try {
      await PG.updateInfo(pid, (info) => {
        info.preset = presetSel.value;
        info.text = styleText.value.trim();
      });
      projPreset = presetSel.value;
      projStyleText = styleText.value.trim();
      requestSync();
      syncStyleNote();
      toast(projStyleText ? "Saved as this project's picture style." : 'Cleared project picture style.');
    } catch (e) { toast(e.message, 'error'); }
  });
  syncStyleNote();

  // Shape & How many
  const shapeSel = h('select', { class: 'desk-set-select desk-aipic-shape', 'aria-label': 'Picture shape' },
    ...SHAPES.map(([k, name]) => h('option', { value: k }, name)));
  try { shapeSel.value = localStorage.getItem(SHAPE_KEY) || '1:1'; } catch { shapeSel.value = '1:1'; }
  shapeSel.addEventListener('change', () => { try { localStorage.setItem(SHAPE_KEY, shapeSel.value); } catch {} });

  const countSel = h('select', { class: 'desk-set-select desk-aipic-count', 'aria-label': 'How many pictures' },
    ...[1, 2, 3, 4].map((n) => h('option', { value: String(n) }, String(n))));
  try { countSel.value = localStorage.getItem(COUNT_KEY) || '1'; } catch { countSel.value = '1'; }
  if (!countSel.value) countSel.value = '1';

  // Model selector + live estimate
  const curModelId = pictureModel();
  const modelSel = h('select', { class: 'desk-set-select desk-aipic-model', 'aria-label': 'Picture model' },
    h('option', { value: curModelId }, curModelId));
  let modelInfo = null;
  const estEl = h('small', { class: 'muted' });
  const makeBtn = h('button', { type: 'button', class: 'btn primary desk-aipic-make', onclick: () => runMake() }, 'Make picture');
  const stopBtn = h('button', { type: 'button', class: 'btn danger hidden desk-aipic-stop', onclick: () => stopMake() }, 'Stop');

  const syncEst = () => {
    const n = Number(countSel.value) || 1;
    estEl.textContent = `${PG.estimateText(modelInfo, n)}. No picture model is free.`;
    makeBtn.textContent = n === 1 ? 'Make picture' : `Make ${n} pictures`;
  };
  countSel.addEventListener('change', () => {
    try { localStorage.setItem(COUNT_KEY, countSel.value); } catch {}
    syncEst();
  });

  // Load picture models in background
  ai.models().then((all) => {
    const pics = all.filter((m) => (m.output_modalities || []).includes('image') || /image|flux|dall-e|imagen/i.test(m.id));
    const list = pics.length ? pics : [{ id: curModelId, name: curModelId }];
    if (!list.some((m) => m.id === curModelId)) list.unshift({ id: curModelId, name: curModelId });
    modelSel.replaceChildren(...list.slice(0, 40).map((m) => h('option', { value: m.id }, m.name || m.id)));
    modelSel.value = curModelId;
    modelInfo = list.find((m) => m.id === curModelId) || null;
    syncEst();
  }).catch(() => { syncEst(); });

  modelSel.addEventListener('change', async () => {
    await kvSet('picture_model', modelSel.value);
    modelInfo = await ai.infoFor(modelSel.value).catch(() => null);
    syncEst();
  });
  syncEst();

  // Start-from pictures chips
  const startList = h('div', { class: 'desk-aipic-starts' });
  const startBtn = h('button', { type: 'button', class: 'btn small', onclick: () => pickStartPictures() }, icon('gallery', 'ic tiny'), 'Start from pictures…');
  function urlForPath(path) {
    if (S.urls.has(path)) return S.urls.get(path);
    const p = PG.galleryList(pid).find((x) => x.path === path);
    if (!p || !p.blob) return '';
    const u = URL.createObjectURL(p.blob);
    S.urls.set(path, u);
    return u;
  }
  function drawStarts() {
    startList.replaceChildren(...S.start.map((p) => {
      const u = urlForPath(p);
      return h('span', { class: 'desk-aipic-chip' },
        u ? h('img', { src: u, alt: '' }) : null,
        h('span', {}, p.replace(/^images\//, '')),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove ${p}`, onclick: () => { S.start = S.start.filter((x) => x !== p); drawStarts(); } }, icon('close')));
    }));
    if (!S.start.length) startList.append(h('small', { class: 'muted' }, 'None — makes a new picture from your description only.'));
    startBtn.disabled = S.start.length >= PG.MAX_START;
  }
  function pickStartPictures() {
    const pics = PG.galleryList(pid);
    if (!pics.length) { toast('This project has no pictures yet.'); return; }
    const chosen = new Set(S.start);
    const gridEl = h('div', { class: 'desk-aipic-pick-grid' });
    const note = h('p', { class: 'muted small' });
    const repaint = () => {
      note.textContent = `${chosen.size} of ${PG.MAX_START} chosen. Drawings (SVG) cannot be sent to a picture model.`;
      gridEl.replaceChildren(...pics.map((p) => {
        const on = chosen.has(p.path);
        const u = urlForPath(p.path);
        return h('button', {
          type: 'button',
          class: `desk-aipic-pick-card${on ? ' on' : ''}`,
          disabled: p.svg || (!on && chosen.size >= PG.MAX_START),
          onclick: () => { if (on) chosen.delete(p.path); else chosen.add(p.path); repaint(); },
        }, u ? h('img', { src: u, alt: '' }) : null, h('span', {}, p.name));
      }));
    };
    repaint();
    const back = h('div', { class: 'desk-lang-backdrop', onclick: (e) => { if (e.target === back) back.remove(); } },
      h('div', { class: 'desk-lang-modal', style: { width: 'min(620px, 94vw)' } },
        h('div', { class: 'desk-lang-head' },
          h('h3', {}, 'Start from pictures'),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => back.remove() }, '✕')),
        h('div', { style: { padding: '12px 16px', overflowY: 'auto' } }, note, gridEl),
        h('div', { class: 'desk-aipic-foot' },
          button('Cancel', () => back.remove(), 'ghost'),
          button('Use selected', () => { S.start = [...chosen]; drawStarts(); back.remove(); }, 'primary'))));
    document.body.append(back);
  }
  drawStarts();

  // Status + Results Grid
  const statusEl = h('div', { class: 'desk-aipic-status muted', role: 'status', 'aria-live': 'polite' });
  const resultsEl = h('div', { class: 'desk-aipic-results', 'aria-label': 'Generated pictures' });

  function setStatus(text, { busy = false, error = false } = {}) {
    statusEl.classList.toggle('is-error', !!error);
    if (busy && text) {
      statusEl.replaceChildren(h('span', { class: 'busy-row' }, h('span', { class: 'busy-spin', 'aria-hidden': 'true' }), h('span', {}, text)));
    } else {
      statusEl.textContent = text || '';
    }
  }

  function drawResults() {
    resultsEl.replaceChildren();
    if (!S.results.length && !S.running) {
      resultsEl.append(h('p', { class: 'muted small', style: { margin: '8px 0' } },
        'Generated pictures appear here. Nothing is saved to your project until you click Insert at cursor or Save to project.'));
      return;
    }
    const canIns = !!(opts.canInsert && opts.canInsert());
    for (const item of S.results) {
      const card = h('figure', { class: 'desk-aipic-card' },
        h('img', { src: item.url, alt: item.description }),
        h('figcaption', {},
          h('small', { class: 'muted' }, `${item.model}${item.cost != null ? ` · ${ai.money(item.cost)}` : ''}${item.saved ? ` · Saved (${item.saved})` : ''}`),
          h('div', { class: 'desk-aipic-card-btns' },
            h('button', {
              type: 'button',
              class: 'btn small primary',
              disabled: !canIns,
              onclick: async () => {
                const savedPath = await ensureSaved(item);
                if (!savedPath) return;
                const docRel = opts.docRel ? opts.docRel() : '';
                opts.onInsert?.(linkFrom(docRel, savedPath), item.description.slice(0, 120));
                toast('Picture inserted into document.');
              },
            }, 'Insert at cursor'),
            h('button', {
              type: 'button',
              class: 'btn small',
              disabled: !!item.saved,
              onclick: async () => {
                const savedPath = await ensureSaved(item);
                if (savedPath) toast(`Saved to project (${savedPath.replace(/^images\//, '')}).`);
              },
            }, item.saved ? 'Saved ✓' : 'Save to project'),
            h('button', {
              type: 'button',
              class: 'btn small',
              onclick: async () => {
                const savedPath = await ensureSaved(item);
                if (!savedPath) return;
                close(true);
                opts.onChangePart?.(savedPath);
              },
            }, 'Change part…'),
            h('button', {
              type: 'button',
              class: 'btn small ghost',
              onclick: () => {
                S.results = S.results.filter((x) => x !== item);
                try { URL.revokeObjectURL(item.url); } catch {}
                drawResults();
              },
            }, 'Discard'))));
      resultsEl.append(card);
    }
  }

  async function ensureSaved(item) {
    if (item.saved) return item.saved;
    try {
      const docRel = opts.docRel ? opts.docRel() : '';
      const saved = await saveProjectPicture(pid, docRel, item.blob, stampStem(item.description.slice(0, 40) || 'picture'));
      await PG.setPictureInfo(pid, saved.path, {
        ai: true,
        description: item.description,
        prompt: item.description,
        model: item.model,
        from: item.from || [],
      });
      item.saved = saved.path;
      requestSync();
      drawResults();
      return saved.path;
    } catch (e) {
      toast(`Could not save picture: ${e.message}`, 'error');
      return null;
    }
  }

  async function runMake() {
    if (S.running) return;
    const text = desc.value.trim();
    if (!text) { toast('Describe the picture first.'); desc.focus(); return; }
    const model = modelSel.value || pictureModel();
    if (!ai.hasKeyFor(model)) { toast('Add your AI API key first: Settings → AI & keys.', 'error'); return; }
    const n = Number(countSel.value) || 1;
    const info = modelInfo || await ai.infoFor(model).catch(() => null);
    let starts = [];
    try {
      for (const p of S.start) starts.push(await PG.pictureData(pid, p));
    } catch (e) { toast(e.message, 'error'); return; }

    const payload = PG.newRequest({
      model,
      description: text,
      style: styleText.value.trim(),
      shape: shapeSel.value || '1:1',
      starts,
    });

    S.running = true;
    S.control = { stopped: false, run: null };
    makeBtn.classList.add('hidden');
    stopBtn.classList.remove('hidden');
    setStatus(n === 1 ? `Generating picture with ${model}…` : `Generating 1 of ${n} pictures with ${model}…`, { busy: true });

    const res = await PG.makePictures({
      payload,
      info,
      n,
      control: S.control,
      onStatus: (i, ev) => {
        const of = n > 1 ? ` (${i + 1} of ${n})` : '';
        if (ev) setStatus(`Generating picture${of}… (${ev.provider})`, { busy: true });
        else setStatus(`Generating picture${of} with ${info?.name || model}…`, { busy: true });
      },
      onPicture: async (pic, cost) => {
        const url = URL.createObjectURL(pic.blob);
        S.results.unshift({ blob: pic.blob, mime: pic.mime, url, description: text, model, cost, from: S.start.slice(), saved: '' });
        drawResults();
      },
    });

    S.running = false;
    S.control = null;
    stopBtn.classList.add('hidden');
    makeBtn.classList.remove('hidden');
    const costStr = `Cost: ${res.cost != null ? ai.money(res.cost) : 'not reported'}.`;
    if (!res.made) {
      setStatus((res.problems[0] === 'stopped' ? 'Stopped. ' : (res.problems[0] ? `${res.problems[0]}. ` : 'No picture returned. ')) + costStr, { error: true });
    } else {
      setStatus(`Done (${res.made} picture${res.made === 1 ? '' : 's'}). ${costStr}`);
    }
    drawResults();
  }

  function stopMake() {
    if (!S.control) return;
    S.control.stopped = true;
    S.control.run?.stop();
    setStatus('Stopping…', { busy: true });
  }

  let docked = false;
  const dockBtn = h('button', {
    type: 'button',
    class: 'btn small desk-aipic-dock-btn',
    title: 'Dock AI Picture to the right side',
    onclick: () => { if (docked) floatWin(); else dockWin(); },
  }, 'Dock right');

  const head = h('div', { class: 'desk-aipic-head', title: 'Drag to move' },
    h('strong', {}, icon('image', 'ic tiny'), ' AI Picture'),
    opts.onGallery ? h('button', { type: 'button', class: 'btn small', onclick: () => opts.onGallery() }, icon('gallery', 'ic tiny'), 'Gallery') : null,
    dockBtn,
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close AI Picture', onclick: () => close(false) }, icon('close')));

  const formCol = h('div', { class: 'desk-aipic-form' },
    h('label', { class: 'field-label' }, 'Describe the picture'),
    desc,
    h('div', { class: 'desk-aipic-row' },
      h('div', {}, h('label', { class: 'field-label' }, 'Picture style'), presetSel),
      h('div', {}, h('label', { class: 'field-label' }, 'Shape'), shapeSel)),
    styleText,
    h('div', { class: 'desk-aipic-style-bar' }, styleNote, saveStyleBtn),
    h('div', { class: 'desk-aipic-row desk-aipic-row-model' },
      h('div', {}, h('label', { class: 'field-label' }, 'Model'), modelSel),
      h('div', {}, h('label', { class: 'field-label' }, 'How many'), countSel)),
    h('div', { class: 'desk-aipic-start-row' }, startBtn, startList),
    h('div', { class: 'desk-aipic-actions' }, makeBtn, stopBtn, estEl),
    statusEl);

  const body = h('div', { class: 'desk-aipic-body' }, formCol, resultsEl);
  const foot = h('div', { class: 'desk-aipic-foot' },
    button('Close', () => close(false), 'primary'));

  const el = h('section', { class: 'desk-float-win desk-aipic-win', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'AI Picture' },
    head, body, foot);

  function syncDockBtn() {
    dockBtn.classList.toggle('hidden', !window.__KALAMO_RIGHT_DOCK__);
    dockBtn.textContent = docked ? 'Float' : 'Dock right';
    dockBtn.title = docked ? 'Undock into a floating window' : 'Dock AI Picture to the right side';
    dockBtn.setAttribute('aria-pressed', String(docked));
  }
  function dockWin() {
    if (!window.__KALAMO_RIGHT_DOCK__) return;
    saveRect(el);
    docked = true;
    el.classList.add('is-docked');
    el.style.left = '';
    el.style.top = '';
    el.style.width = '';
    el.style.height = '';
    window.__KALAMO_RIGHT_DOCK__.dock('aipicture', el, {
      onReplace: () => {
        docked = false;
        close();
      },
    });
    syncDockBtn();
  }
  function floatWin() {
    docked = false;
    window.__KALAMO_RIGHT_DOCK__?.undock('aipicture');
    el.classList.remove('is-docked');
    if (el.parentElement !== document.body) document.body.append(el);
    const r = loadRect();
    Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    syncDockBtn();
  }

  const r0 = loadRect();
  Object.assign(el.style, { left: `${r0.left}px`, top: `${r0.top}px`, width: `${r0.width}px`, height: `${r0.height}px` });
  syncDockBtn();
  document.body.append(el);
  drawResults();

  // Drag by header
  head.addEventListener('pointerdown', (e) => {
    if (docked || e.button !== 0 || e.target.closest('button, input, select, textarea')) return;
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const ox = e.clientX - rect.left;
    const oy = e.clientY - rect.top;
    const onMove = (ev) => {
      const next = clampRect({ left: ev.clientX - ox, top: ev.clientY - oy, width: rect.width, height: rect.height });
      el.style.left = `${next.left}px`;
      el.style.top = `${next.top}px`;
    };
    const onUp = () => {
      head.removeEventListener('pointermove', onMove);
      head.removeEventListener('pointerup', onUp);
      head.removeEventListener('pointercancel', onUp);
      saveRect(el);
    };
    head.addEventListener('pointermove', onMove);
    head.addEventListener('pointerup', onUp);
    head.addEventListener('pointercancel', onUp);
  });

  const onKey = (e) => {
    if (e.key === 'Escape' && el.isConnected && !document.querySelector('.sheet.in, .desk-lang-backdrop')) {
      e.preventDefault();
      close(false);
    }
  };
  window.addEventListener('keydown', onKey);

  async function close(force = false) {
    if (!el.isConnected) return;
    const unsaved = S.results.filter((x) => !x.saved).length;
    if (!force && unsaved > 0) {
      const ok = await confirmSheet('Close AI Picture?', `${unsaved} picture(s) not inserted or saved will be lost. What they cost is not refunded.`, { ok: 'Close', danger: true });
      if (!ok) return;
    }
    if (S.control) { S.control.stopped = true; S.control.run?.stop(); }
    if (!docked) saveRect(el);
    if (docked) {
      docked = false;
      window.__KALAMO_RIGHT_DOCK__?.undock('aipicture');
    }
    window.removeEventListener('keydown', onKey);
    for (const u of S.urls.values()) { try { URL.revokeObjectURL(u); } catch {} }
    for (const it of S.results) { try { URL.revokeObjectURL(it.url); } catch {} }
    el.remove();
    if (openWin && openWin.el === el) openWin = null;
  }

  openWin = {
    pid,
    el,
    close,
    focus: () => { desc.focus(); },
    setDescription: (t) => { desc.value = t; },
    setStart: (paths) => { S.start = [...new Set(paths)].slice(0, PG.MAX_START); drawStarts(); },
  };
  setTimeout(() => desc.focus(), 40);
  return openWin;
}
