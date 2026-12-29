// Shared Prompt Library & Model Collections UI (used identically inside Settings -> AI & Keys AND in
// floating / right-dockable Desktop windows). Zero null strings in DOM; full CRUD + model picking + {{ variables.
import { h, icon, toast, button, confirmSheet, varHints } from './util.js';
import * as ai from './ai.js';
import { pickModel } from './modelpick.js';

const openWins = {};

function clampWinRect(r, defaults = { w: 780, h: 580 }) {
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const maxW = Math.max(420, vw - 24);
  const maxH = Math.max(360, vh - 60);
  const width = Math.max(Math.min(520, maxW), Math.min(maxW, Math.round(r.width || Math.min(defaults.w, vw * 0.68))));
  const height = Math.max(Math.min(400, maxH), Math.min(maxH, Math.round(r.height || Math.min(defaults.h, vh * 0.78))));
  const left = Math.max(12, Math.min(Math.max(12, vw - width - 12), Math.round(r.left ?? (vw - width) / 2)));
  const top = Math.max(48, Math.min(Math.max(48, vh - height - 12), Math.round(r.top ?? (vh - height) / 2)));
  return { left, top, width, height };
}

function createFloatingWindow({ key, dockId, title, iconName, cls = '' }) {
  if (openWins[key] && openWins[key].el.isConnected) {
    const w = openWins[key];
    w.el.style.zIndex = '56';
    return { existing: w };
  }
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem(key) || '{}') || {}; } catch {}
  let docked = false;

  const headTitle = h('strong', {}, icon(iconName, 'ic tiny'), ' ', title);
  const dockBtn = h('button', {
    type: 'button',
    class: 'btn small desk-lib-dock-btn',
    title: `Dock ${title} to the right side`,
    onclick: () => { if (docked) floatWin(); else dockWin(); },
  }, 'Dock right');
  const closeBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Close ${title}`, onclick: () => close() }, icon('close'));
  const head = h('div', { class: 'desk-aipic-head', title: 'Drag to move' }, headTitle, dockBtn, closeBtn);
  const body = h('div', { class: 'desk-lib-body' });
  const foot = h('div', { class: 'desk-aipic-foot' }, button('Close', () => close(), 'primary'));
  const el = h('section', { class: `desk-float-win desk-lib-win ${cls}`.trim(), role: 'dialog', 'aria-modal': 'false', 'aria-label': title },
    head, body, foot);

  function syncDockBtn() {
    dockBtn.classList.toggle('hidden', !window.__KALAMO_RIGHT_DOCK__);
    dockBtn.textContent = docked ? 'Float' : 'Dock right';
    dockBtn.title = docked ? 'Undock into a floating window' : `Dock ${title} to the right side`;
    dockBtn.setAttribute('aria-pressed', String(docked));
  }

  function applyFloatRect() {
    const r = clampWinRect(saved);
    Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  function saveFloatRect() {
    if (docked) return;
    const rc = el.getBoundingClientRect();
    if (rc.width >= 320 && rc.height >= 260) {
      saved = { left: rc.left, top: rc.top, width: rc.width, height: rc.height };
      try { sessionStorage.setItem(key, JSON.stringify(saved)); } catch {}
    }
  }

  function dockWin() {
    if (!window.__KALAMO_RIGHT_DOCK__) return;
    saveFloatRect();
    docked = true;
    el.classList.add('is-docked');
    el.style.left = '';
    el.style.top = '';
    el.style.width = '';
    el.style.height = '';
    window.__KALAMO_RIGHT_DOCK__.dock(dockId, el, {
      onReplace: () => {
        docked = false;
        close();
      },
    });
    syncDockBtn();
  }

  function floatWin() {
    docked = false;
    window.__KALAMO_RIGHT_DOCK__?.undock(dockId);
    el.classList.remove('is-docked');
    if (el.parentElement !== document.body) document.body.append(el);
    applyFloatRect();
    syncDockBtn();
  }

  applyFloatRect();
  syncDockBtn();
  document.body.append(el);

  head.addEventListener('pointerdown', (e) => {
    if (docked || e.button !== 0 || e.target.closest('button, input, select, textarea')) return;
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const ox = e.clientX - rect.left;
    const oy = e.clientY - rect.top;
    const onMove = (ev) => {
      const next = clampWinRect({ left: ev.clientX - ox, top: ev.clientY - oy, width: rect.width, height: rect.height });
      el.style.left = `${next.left}px`;
      el.style.top = `${next.top}px`;
    };
    const onUp = () => {
      head.removeEventListener('pointermove', onMove);
      head.removeEventListener('pointerup', onUp);
      head.removeEventListener('pointercancel', onUp);
      saveFloatRect();
    };
    head.addEventListener('pointermove', onMove);
    head.addEventListener('pointerup', onUp);
    head.addEventListener('pointercancel', onUp);
  });

  const onKey = (e) => {
    if (e.key === 'Escape' && el.isConnected && !document.querySelector('.sheet.in, .desk-lang-backdrop')) {
      e.preventDefault();
      close();
    }
  };
  window.addEventListener('keydown', onKey);

  function close() {
    if (!el.isConnected) return;
    saveFloatRect();
    if (docked) {
      docked = false;
      window.__KALAMO_RIGHT_DOCK__?.undock(dockId);
    }
    window.removeEventListener('keydown', onKey);
    el.remove();
    if (openWins[key]?.el === el) delete openWins[key];
  }

  const win = { el, body, close, dock: dockWin, float: floatWin };
  openWins[key] = win;
  return { win };
}

const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');

/**
 * Shared Prompt Library UI (mounts into either Settings -> AI & Keys or the dockable Prompt Library window).
 */
export async function mountPromptLibraryContent(host, { onPopout = null } = {}) {
  await ai.loadLibrary().catch(() => {});

  function renderList() {
    const rows = ai.lib.prompts.map((p) => {
      const c = ai.lib.collections.find((x) => x.id === p.collection_id);
      const isFixed = !!p.fixed;
      const isLocked = !!p.locked && !isFixed;
      return h('tr', { class: isFixed ? 'fixed-row' : '' },
        h('th', { scope: 'row' },
          isFixed ? icon('lock', 'ic tiny') : null,
          isFixed ? ' ' : '',
          h('strong', {}, p.name || 'Untitled'),
          isFixed ? h('small', { class: 'muted block' }, 'Standard prompt (model settings editable; duplicate to customize text).') : null),
        h('td', {}, c ? c.name : h('span', { class: 'muted' }, 'Default')),
        h('td', {}, p.model || h('span', { class: 'muted' }, 'collection default')),
        h('td', { class: 'muted small' }, fmtWhen(p.updated)),
        h('td', { class: 'desk-lib-acts' },
          h('div', { class: 'desk-lib-acts-inner' },
            h('button', { type: 'button', class: 'icon-btn', title: isFixed ? `Model settings of ${p.name}` : `Edit ${p.name}`, onclick: () => renderEditor(p) }, icon('edit', 'ic tiny')),
            h('button', { type: 'button', class: 'icon-btn', title: `Duplicate ${p.name}`, onclick: async () => {
              const copy = {
                ...JSON.parse(JSON.stringify(p)),
                id: null,
                fixed: null,
                locked: false,
                name: `${p.name} (copy)`,
              };
              await ai.savePrompt(copy);
              await ai.loadLibrary();
              renderList();
              toast(`Duplicated "${p.name}".`);
            } }, icon('copy', 'ic tiny')),
            !isFixed && !isLocked ? h('button', { type: 'button', class: 'icon-btn', title: `Delete ${p.name}`, onclick: async () => {
              const ok = await confirmSheet(`Delete prompt "${p.name}"?`, 'It will be removed from this library.', { ok: 'Delete', danger: true });
              if (!ok) return;
              await ai.deletePrompt(p.id);
              await ai.loadLibrary();
              renderList();
              toast(`Deleted "${p.name}".`);
            } }, icon('trash', 'ic tiny')) : null)));
    });

    const topRight = h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
      h('span', { class: 'muted small' }, `${ai.lib.prompts.length} prompt${ai.lib.prompts.length === 1 ? '' : 's'} in this library`),
      onPopout ? button('Pop out / Dock ↗', () => onPopout(), 'ghost small') : null);

    host.replaceChildren(...[
      h('div', { class: 'desk-lib-top' },
        button([icon('plus', 'ic tiny'), 'New prompt'], () => renderEditor(null), 'primary small'),
        topRight),
      ai.lib.prompts.length
        ? h('div', { class: 'desk-lib-table-wrap' },
          h('table', { class: 'desk-lib-table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Collection'), h('th', {}, 'Model'), h('th', {}, 'Last modified'), h('th', {}, ''))),
            h('tbody', {}, ...rows)))
        : h('p', { class: 'muted' }, 'No prompts yet. Click New prompt to create one.'),
    ].filter(Boolean));
  }

  function renderEditor(orig) {
    const p = orig
      ? JSON.parse(JSON.stringify(orig))
      : { id: null, name: '', template: '{{before}}\n\nContinue from here.', system: '', collection_id: ai.lib.collections[0]?.id || '', model: '', temperature: '', max_tokens: '' };
    const isFixed = !!p.fixed;
    const isLocked = !!p.locked && !isFixed;
    const textVal = p.template ?? p.text ?? '';
    const nameIn = h('input', { class: 'field-input', value: p.name || '', disabled: isFixed || isLocked, placeholder: 'Prompt name' });
    const textIn = h('textarea', { class: 'field-input', rows: 6, disabled: isFixed || isLocked, placeholder: 'Write prompt instructions… type {{ for variables.' }, textVal);
    const sysIn = h('textarea', { class: 'field-input', rows: 2, disabled: isFixed || isLocked, placeholder: 'Optional system message…' }, p.system || '');
    if (!isFixed && !isLocked) {
      varHints(textIn, ai.VARIABLES);
      varHints(sysIn, ai.VARIABLES);
    }
    const collSel = h('select', { class: 'desk-set-select', disabled: isLocked },
      ...ai.lib.collections.map((c) => h('option', { value: c.id, selected: c.id === p.collection_id }, c.name)));
    collSel.value = p.collection_id || (ai.lib.collections[0]?.id || '');
    const modelIn = h('input', { class: 'field-input', value: p.model || '', disabled: isLocked, placeholder: 'Use collection default (or pick a model)' });
    const pickBtn = button('Choose…', () => pickModel({
      title: 'Choose prompt model',
      current: modelIn.value,
      onPick: (m) => { modelIn.value = m.id; },
    }), 'small');
    pickBtn.disabled = isLocked;
    const tempIn = h('input', { class: 'field-input', type: 'number', step: '0.1', min: '0', max: '2', disabled: isLocked, value: p.temperature ?? '', placeholder: 'collection default' });
    const maxIn = h('input', { class: 'field-input', type: 'number', min: '1', disabled: isLocked, value: p.max_tokens ?? '', placeholder: 'collection default' });

    const save = async () => {
      if (!isFixed && !nameIn.value.trim()) { toast('Enter a name for the prompt.', 'error'); nameIn.focus(); return; }
      try {
        await ai.savePrompt({
          ...p,
          name: isFixed ? p.name : nameIn.value.trim(),
          template: isFixed ? textVal : textIn.value,
          system: isFixed ? (p.system || '') : sysIn.value,
          collection_id: collSel.value || null,
          model: modelIn.value.trim(),
          temperature: tempIn.value === '' ? null : Number(tempIn.value),
          max_tokens: maxIn.value === '' ? null : Number(maxIn.value),
        });
        await ai.loadLibrary();
        toast('Prompt saved.');
        renderList();
      } catch (e) { toast(e.message, 'error'); }
    };

    host.replaceChildren(...[
      h('div', { class: 'desk-lib-top' },
        button([icon('back', 'ic tiny'), 'Back to prompts'], () => renderList(), 'ghost small'),
        !isLocked ? button('Save prompt', save, 'primary small') : null),
      isFixed ? h('p', { class: 'note' }, 'Standard prompt: its text is locked, but you can change its Collection, Model, Temperature, and Max tokens.') : null,
      isLocked ? h('p', { class: 'note' }, 'Locked prompt: unlock it to edit.') : null,
      h('label', { class: 'field-label' }, 'Name'), nameIn,
      h('label', { class: 'field-label' }, 'Prompt text (type {{ for variables)'), textIn,
      h('label', { class: 'field-label' }, 'System message (optional)'), sysIn,
      h('div', { class: 'desk-aipic-row' },
        h('div', {}, h('label', { class: 'field-label' }, 'Model collection'), collSel),
        h('div', {}, h('label', { class: 'field-label' }, 'Override model (optional)'), h('div', { style: { display: 'flex', gap: '6px' } }, modelIn, pickBtn))),
      h('div', { class: 'desk-aipic-row' },
        h('div', {}, h('label', { class: 'field-label' }, 'Temperature'), tempIn),
        h('div', {}, h('label', { class: 'field-label' }, 'Max output tokens'), maxIn)),
    ].filter(Boolean));
    setTimeout(() => (isFixed ? collSel : nameIn).focus(), 20);
  }

  renderList();
}

/**
 * Shared Model Collections UI (mounts into either Settings -> AI & Keys or the dockable Model Collections window).
 */
export async function mountModelCollectionsContent(host, { onPopout = null } = {}) {
  await ai.loadLibrary().catch(() => {});

  function renderList() {
    const rows = ai.lib.collections.map((c) => h('tr', {},
      h('th', { scope: 'row' },
        h('strong', {}, c.name || 'Untitled'),
        c.description ? h('small', { class: 'muted block' }, c.description) : null),
      h('td', {}, c.default_model || h('span', { class: 'muted' }, '—')),
      h('td', {}, `${(c.models || []).length} model${(c.models || []).length === 1 ? '' : 's'}`),
      h('td', { class: 'desk-lib-acts' },
        h('div', { class: 'desk-lib-acts-inner' },
          h('button', { type: 'button', class: 'icon-btn', title: `Edit ${c.name}`, onclick: () => renderEditor(c) }, icon('edit', 'ic tiny')),
          !c.standard ? h('button', { type: 'button', class: 'icon-btn', title: `Delete ${c.name}`, onclick: async () => {
            const ok = await confirmSheet(`Delete collection "${c.name}"?`, 'Prompts using it will fall back to Default.', { ok: 'Delete', danger: true });
            if (!ok) return;
            try {
              await ai.deleteCollection(c.id);
              await ai.loadLibrary();
              renderList();
              toast(`Deleted "${c.name}".`);
            } catch (e) { toast(e.message, 'error'); }
          } }, icon('trash', 'ic tiny')) : null))));

    const topRight = h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
      h('span', { class: 'muted small' }, `${ai.lib.collections.length} collection${ai.lib.collections.length === 1 ? '' : 's'}`),
      onPopout ? button('Pop out / Dock ↗', () => onPopout(), 'ghost small') : null);

    host.replaceChildren(...[
      h('div', { class: 'desk-lib-top' },
        button([icon('plus', 'ic tiny'), 'New collection'], () => renderEditor(null), 'primary small'),
        topRight),
      ai.lib.collections.length
        ? h('div', { class: 'desk-lib-table-wrap' },
          h('table', { class: 'desk-lib-table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Collection'), h('th', {}, 'Default model'), h('th', {}, 'Models'), h('th', {}, ''))),
            h('tbody', {}, ...rows)))
        : h('div', { class: 'empty' },
          h('b', {}, 'No collections yet'),
          button('Make the standard collections', async () => {
            const made = await ai.ensureStandardCollections();
            toast(made.length ? 'Made Default, Free and Top Weekly.' : 'Could not reach OpenRouter.');
            await ai.loadLibrary();
            renderList();
          }, 'primary')),
    ].filter(Boolean));
  }

  function renderEditor(orig) {
    const c = orig
      ? JSON.parse(JSON.stringify(orig))
      : { id: null, name: '', description: '', models: [], default_model: '', temperature: '', max_tokens: '' };
    const nameIn = h('input', { class: 'field-input', value: c.name || '', placeholder: 'Collection name' });
    const descIn = h('textarea', { class: 'field-input', rows: 2, placeholder: 'Optional description' }, c.description || '');
    const tempIn = h('input', { class: 'field-input', type: 'number', step: '0.1', min: '0', max: '2', value: c.temperature ?? '', placeholder: 'model default' });
    const maxIn = h('input', { class: 'field-input', type: 'number', min: '1', value: c.max_tokens ?? '', placeholder: 'model maximum' });
    const modelsBox = h('div', { class: 'desk-lib-models' });

    const paintModels = () => {
      modelsBox.replaceChildren(...(c.models.length ? c.models.map((m) => h('div', { class: 'model-row' },
        h('button', {
          type: 'button',
          class: 'icon-btn',
          title: `Make ${m.id} default`,
          onclick: () => { c.default_model = m.id; paintModels(); },
        }, icon(c.default_model === m.id ? 'check' : 'spark')),
        h('div', { class: 't' },
          h('b', {}, m.name || m.id),
          h('span', {}, `${m.id} · in ${ai.perMillion(m.prompt_price)} / out ${ai.perMillion(m.completion_price)} per M`),
          c.default_model === m.id ? h('div', { class: 'def' }, 'DEFAULT') : null),
        h('button', {
          type: 'button',
          class: 'icon-btn',
          title: `Remove ${m.id}`,
          onclick: () => {
            c.models = c.models.filter((x) => x.id !== m.id);
            if (c.default_model === m.id) c.default_model = c.models[0]?.id || '';
            paintModels();
          },
        }, icon('close')))) : [h('p', { class: 'muted small' }, 'No models yet. Click Add a model below.')]));
    };
    paintModels();

    const save = async () => {
      if (!nameIn.value.trim()) { toast('Enter a collection name.', 'error'); nameIn.focus(); return; }
      try {
        await ai.saveCollection({
          ...c,
          name: nameIn.value.trim(),
          description: descIn.value.trim(),
          temperature: tempIn.value === '' ? null : Number(tempIn.value),
          max_tokens: maxIn.value === '' ? null : Number(maxIn.value),
        });
        await ai.loadLibrary();
        toast('Collection saved.');
        renderList();
      } catch (e) { toast(e.message, 'error'); }
    };

    host.replaceChildren(...[
      h('div', { class: 'desk-lib-top' },
        button([icon('back', 'ic tiny'), 'Back to collections'], () => renderList(), 'ghost small'),
        button('Save collection', save, 'primary small')),
      c.standard === 'top-weekly' ? h('p', { class: 'note' }, 'Top Weekly refreshes automatically once a week.') : null,
      h('label', { class: 'field-label' }, 'Name'), nameIn,
      h('label', { class: 'field-label' }, 'Description'), descIn,
      h('label', { class: 'field-label' }, 'Models'),
      modelsBox,
      h('div', { style: { margin: '8px 0' } }, button([icon('plus', 'ic tiny'), 'Add a model'], () => pickModel({
        title: 'Add a model',
        onPick: (m) => {
          if (!c.models.some((x) => x.id === m.id)) c.models.push(m);
          if (!c.default_model) c.default_model = m.id;
          paintModels();
        },
      }), 'small')),
      h('div', { class: 'desk-aipic-row' },
        h('div', {}, h('label', { class: 'field-label' }, 'Temperature'), tempIn),
        h('div', {}, h('label', { class: 'field-label' }, 'Max output tokens'), maxIn)),
    ].filter(Boolean));
    setTimeout(() => nameIn.focus(), 20);
  }

  renderList();
}

// ======================= Prompt Library (floating & dockable window) =======================
export async function openPromptLibraryDialog() {
  const { existing, win } = createFloatingWindow({ key: 'kalamo.deskPromptsWin', dockId: 'prompts', title: 'Prompt library', iconName: 'prompts', cls: 'desk-prompts-win' });
  if (existing) return existing;
  await mountPromptLibraryContent(win.body);
  return win;
}

// ======================= Model Collections (floating & dockable window) =======================
export async function openModelCollectionsDialog() {
  const { existing, win } = createFloatingWindow({ key: 'kalamo.deskModelsWin', dockId: 'models', title: 'Model collections', iconName: 'models', cls: 'desk-models-win' });
  if (existing) return existing;
  await mountModelCollectionsContent(win.body);
  return win;
}
