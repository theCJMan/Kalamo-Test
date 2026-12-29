// Reusable Contextual Math & Science Ribbon for the Desktop PWA (>= 960px).
// Data-driven from MATH_DOMAIN (palette_math.js) and SCIENCE_DOMAIN (palette_science.js).
// 100% browser PWA + Rust WASM (via ed.insertMathTemplate / ed.jumpMathSlot), zero server calls.
// Zero focus steal: every strip button & floating popover carries data-palette-ui="1" and prevents mousedown default.
import { MATH_DOMAIN } from './palette_math.js';
import { SCIENCE_DOMAIN } from './palette_science.js';
import { renderMath } from '../vendor/kalamo-editor.js';
import { h, toast, ask } from './util.js';
import { openMobileWorkCheck } from './workcheck_ui.js';

const DOMAINS = {
  math: MATH_DOMAIN,
  science: SCIENCE_DOMAIN,
};

const STRUCT_GLYPHS = {
  fraction: 'x/y',
  script: 'eˣ',
  radical: 'ⁿ√x',
  integral: '∫',
  largeop: '∑',
  bracket: '{()}',
  function: 'sin',
  accent: 'ä',
  limit: 'lim',
  operator: '≜',
  matrix: '[⋮]',
};

function loadSaved(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => x && x.name && x.latex) : [];
  } catch {
    return [];
  }
}

function saveList(key, list) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    /* ignore storage quota errors */
  }
}

/** Lazily render KaTeX inside preview nodes (cached via dataset.katexDone). */
function hydrateLatex(root) {
  const nodes = root.querySelectorAll('[data-preview-latex]:not([data-katex-done])');
  for (const el of nodes) {
    el.dataset.katexDone = '1';
    const tex = el.dataset.previewLatex || '';
    const displayMode = el.dataset.previewDisplay === '1';
    renderMath(tex, { displayMode }).then((r) => {
      if (r && r.html) el.innerHTML = r.html;
      else el.textContent = tex;
    }).catch(() => {
      el.textContent = tex;
    });
  }
}

/**
 * Mount the auto-swapping Contextual Math & Science Ribbon inside the Desktop PWA toolbar.
 * Hidden until `toolbar.dataset.domain` is `'math'` or `'science'`.
 */
export function mountDesktopPaletteBar({
  toolbar,
  ed,
  blocked,
  saveSoon,
  runInsert,
  openDictate,
  openGuide,
  canEdit,
  onDomainChange,
}) {
  let activeDomain = 'math';
  let manualDomain = null;
  let manualPinned = false;
  let wasInEditorDomain = false;
  let renderedDomain = null;

  const strip = h('div', {
    class: 'desk-pal-strip',
    role: 'group',
    'aria-label': 'Math and Science ribbon',
    'data-palette-ui': '1',
    'data-domain': activeDomain,
  });
  toolbar.append(strip);

  // Floating popover attached to body so toolbar overflow never clips KaTeX galleries
  const pop = h('div', {
    class: 'desk-pal-pop hidden',
    role: 'dialog',
    'aria-label': 'Equation and Science gallery',
    'data-palette-ui': '1',
  });
  document.body.append(pop);

  let openKey = null;
  let openAnchor = null;
  let modeBtnRef = null;
  const panelCache = new Map();

  function keepFocus(e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    e.preventDefault();
  }
  strip.addEventListener('mousedown', keepFocus);
  pop.addEventListener('mousedown', keepFocus);

  function closePopover() {
    pop.classList.add('hidden');
    if (openAnchor) openAnchor.setAttribute('aria-expanded', 'false');
    openKey = null;
    openAnchor = null;
  }

  function positionPopover(anchor) {
    const r = anchor.getBoundingClientRect();
    pop.classList.remove('hidden');
    const pw = pop.offsetWidth || 340;
    const ph = pop.offsetHeight || 280;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - pw - 8));
    let top = r.bottom + 5;
    if (top + ph > window.innerHeight - 8 && r.top - ph - 5 > 8) {
      top = r.top - ph - 5;
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(Math.max(8, top))}px`;
  }

  function togglePopover(key, anchor, buildPanel, { cache = true } = {}) {
    if (openKey === key && !pop.classList.contains('hidden')) {
      closePopover();
      return;
    }
    if (openAnchor) openAnchor.setAttribute('aria-expanded', 'false');
    let panel = cache ? panelCache.get(key) : null;
    if (!panel) {
      panel = buildPanel();
      if (cache) panelCache.set(key, panel);
    }
    pop.replaceChildren(panel);
    openKey = key;
    openAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    positionPopover(anchor);
    hydrateLatex(panel);
  }

  const onDocMouseDown = (e) => {
    if (pop.classList.contains('hidden')) return;
    if (!pop.contains(e.target) && !strip.contains(e.target)) closePopover();
  };
  const onDocKeyDown = (e) => {
    if (e.key === 'Escape' && !pop.classList.contains('hidden')) {
      e.stopPropagation();
      closePopover();
    }
  };
  const onWinResize = () => {
    if (!pop.classList.contains('hidden')) closePopover();
  };
  document.addEventListener('mousedown', onDocMouseDown);
  document.addEventListener('keydown', onDocKeyDown, true);
  window.addEventListener('resize', onWinResize);

  function currentCatalog() {
    return DOMAINS[activeDomain] || MATH_DOMAIN;
  }

  function insertTemplate(tpl, opts) {
    if (blocked?.()) return;
    if (typeof canEdit === 'function' && !canEdit()) return;
    ed.insertMathTemplate(tpl, opts);
    saveSoon?.();
    syncFromEditor();
  }

  function setMathModeLabel(mode) {
    if (!modeBtnRef) return;
    const isBlock = mode !== 'inline';
    modeBtnRef.textContent = isBlock ? 'Inline ($)' : 'Block ($$)';
    modeBtnRef.title = isBlock
      ? 'Convert Display Block equation to Inline ($…$)'
      : 'Convert Inline equation to Display Block ($$…$$)';
  }

  function buildEquationsPanel(domain, anchorBtn) {
    const saved = loadSaved(domain.storageKey);
    const wrap = h('div', { class: 'desk-pal-panel desk-pal-eq-panel', 'data-palette-ui': '1' });

    const actions = h('div', { class: 'desk-pal-eq-actions' },
      h('button', {
        type: 'button',
        class: 'desk-pal-action-btn',
        title: 'Insert inline equation ($…$)',
        onclick: () => {
          closePopover();
          insertTemplate('$1', { mode: 'inline' });
        },
      }, '+ Inline ($…$)'),
      h('button', {
        type: 'button',
        class: 'desk-pal-action-btn',
        title: 'Insert display block equation ($$…$$)',
        onclick: () => {
          closePopover();
          insertTemplate('$1', { mode: 'block' });
        },
      }, '+ Block ($$…$$)'),
      h('button', {
        type: 'button',
        class: 'desk-pal-action-btn desk-pal-save-btn',
        title: 'Save current equation to My Equations',
        onclick: async () => {
          const cur = (ed.getActiveMathLatex?.() || '').trim();
          if (!cur) {
            toast('Click inside an equation first to save it.');
            return;
          }
          closePopover();
          const name = await ask('Save to My Equations', {
            label: 'Equation name',
            value: cur.slice(0, 28),
            placeholder: 'e.g. Quadratic formula',
            ok: 'Save',
          });
          if (!name || !name.trim()) return;
          const next = [
            { id: `u-${Date.now()}`, name: name.trim(), latex: cur },
            ...loadSaved(domain.storageKey),
          ];
          saveList(domain.storageKey, next);
          toast(`Saved "${name.trim()}" to My Equations.`);
        },
      }, '★ Save current to My Equations…'),
    );
    wrap.append(actions);

    if (saved.length) {
      wrap.append(h('div', { class: 'desk-pal-group-title' }, 'My Equations'));
      const list = h('div', { class: 'desk-pal-builtin-list' });
      for (const item of saved) {
        const row = h('div', { class: 'desk-pal-builtin-row' },
          h('button', {
            type: 'button',
            class: 'desk-pal-builtin-card',
            title: item.latex,
            onclick: () => {
              closePopover();
              insertTemplate(item.latex, { mode: 'block' });
            },
          },
          h('span', { class: 'desk-pal-builtin-name' }, item.name),
          h('span', { class: 'desk-pal-builtin-math', 'data-preview-latex': item.latex }, item.latex)),
          h('button', {
            type: 'button',
            class: 'desk-pal-builtin-del',
            title: `Remove "${item.name}"`,
            'aria-label': `Remove ${item.name}`,
            onclick: () => {
              const filtered = loadSaved(domain.storageKey).filter((x) => x.id !== item.id);
              saveList(domain.storageKey, filtered);
              closePopover();
              togglePopover(`${domain.id}:equations`, anchorBtn, () => buildEquationsPanel(domain, anchorBtn), { cache: false });
            },
          }, '×'));
        list.append(row);
      }
      wrap.append(list);
    }

    wrap.append(h('div', { class: 'desk-pal-group-title' }, domain.id === 'science' ? 'Built-In Formulas' : 'Built-In Equations'));
    const list = h('div', { class: 'desk-pal-builtin-list' });
    for (const item of domain.builtins) {
      list.append(h('button', {
        type: 'button',
        class: 'desk-pal-builtin-card',
        title: `${item.name} (${item.latex})`,
        onclick: () => {
          closePopover();
          insertTemplate(item.latex, { mode: 'block' });
        },
      },
      h('span', { class: 'desk-pal-builtin-name' }, item.name),
      h('span', { class: 'desk-pal-builtin-math', 'data-preview-latex': item.latex }, item.latex)));
    }
    wrap.append(list);
    return wrap;
  }

  function buildSymbolsPanel(domain) {
    let activeCat = domain.symbolCategories[0]?.id || 'basic';
    const wrap = h('div', { class: 'desk-pal-panel desk-pal-sym-panel', 'data-palette-ui': '1' });
    const tabs = h('div', { class: 'desk-pal-sym-tabs', role: 'tablist' });
    const grid = h('div', { class: 'desk-pal-sym-grid' });

    const renderCat = (catId) => {
      activeCat = catId;
      for (const b of tabs.querySelectorAll('button')) {
        const on = b.dataset.cat === catId;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      }
      const cat = domain.symbolCategories.find((c) => c.id === catId) || domain.symbolCategories[0];
      grid.replaceChildren(...(cat?.items || []).map(([glyph, tpl, title]) => h('button', {
        type: 'button',
        class: 'desk-pal-sym-cell',
        title: `${title} (${tpl.trim()})`,
        onclick: () => {
          closePopover();
          insertTemplate(tpl);
        },
      }, glyph)));
    };

    for (const cat of domain.symbolCategories) {
      tabs.append(h('button', {
        type: 'button',
        role: 'tab',
        class: 'desk-pal-sym-tab',
        dataset: { cat: cat.id },
        onclick: () => renderCat(cat.id),
      }, cat.title));
    }
    wrap.append(tabs, grid);
    renderCat(activeCat);
    return wrap;
  }

  function buildStructurePanel(st) {
    const wrap = h('div', {
      class: 'desk-pal-panel desk-pal-struct-panel',
      dataset: { structure: st.id },
      'data-palette-ui': '1',
    });
    for (const grp of st.groups) {
      wrap.append(h('div', { class: 'desk-pal-group-title' }, grp.title));
      const grid = h('div', { class: 'desk-pal-grid' });
      for (const item of grp.items) {
        grid.append(h('button', {
          type: 'button',
          class: `desk-pal-card${item.wide ? ' wide' : ''}`,
          title: item.action ? item.title : `${item.title} (${(item.template || '').replace(/\$\d/g, '□')})`,
          onclick: () => {
            closePopover();
            if (item.action) {
              if (!blocked?.()) runInsert?.(item.action);
            } else {
              insertTemplate(item.template);
            }
          },
        }, h('span', {
          class: 'desk-pal-preview',
          'data-preview-latex': item.preview,
          'data-preview-display': '0',
        }, item.title)));
      }
      wrap.append(grid);
    }
    return wrap;
  }

  function renderStrip() {
    if (renderedDomain === activeDomain && strip.childElementCount > 0) return;
    renderedDomain = activeDomain;
    const domain = currentCatalog();
    strip.dataset.domain = domain.id;
    strip.setAttribute('aria-label', `${domain.label} tools`);

    // 1. Gallery dropdown (Equation ▾ / Science ▾ — matches LDA kalamo/static/js/palette_bar.js 1:1)
    const galleryLabel = domain.label || (domain.id === 'science' ? 'Science' : 'Equation');
    const galleryBtn = h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-eq-btn',
      dataset: { palCmd: 'gallery' },
      'aria-haspopup': 'true',
      'aria-expanded': 'false',
      title: `${galleryLabel} gallery: built-in formulas, My Equations, insert inline/block`,
      onclick: () => togglePopover(`${domain.id}:equations`, galleryBtn, () => buildEquationsPanel(domain, galleryBtn), { cache: false }),
    }, h('span', { class: 'desk-pal-glyph' }, domain.icon), h('span', { class: 'desk-pal-lbl' }, galleryLabel), ' ▾');

    // 2. Categorized Symbols popover (Ω ▾ holds all normal operators & symbols cleanly — no redundant operator strip)
    const moreSymBtn = h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-sym-more',
      dataset: { palCmd: 'symbols' },
      'aria-haspopup': 'true',
      'aria-expanded': 'false',
      title: domain.id === 'science'
        ? 'All science symbols (Quick Science, Chemistry, Physics, SI Units)'
        : 'All math symbols (Basic Math, Operators, Greek, Arrows, Number Sets, Geometry)',
      onclick: () => togglePopover(`${domain.id}:symbols`, moreSymBtn, () => buildSymbolsPanel(domain)),
    }, 'Ω ▾');

    // 3. All Structure dropdown buttons
    const structWrap = h('span', { class: 'desk-pal-structs', role: 'group', 'aria-label': 'Structures' });
    for (const st of domain.structures) {
      const glyph = st.glyph || STRUCT_GLYPHS[st.id] || st.label[0];
      const btn = h('button', {
        type: 'button',
        class: 'desk-tb-btn desk-pal-btn desk-pal-struct-btn',
        dataset: { structure: st.id },
        'aria-haspopup': 'true',
        'aria-expanded': 'false',
        title: `${st.label} templates`,
        onclick: () => togglePopover(`${domain.id}:struct:${st.id}`, btn, () => buildStructurePanel(st)),
      }, h('span', { class: 'desk-pal-glyph' }, glyph), h('span', { class: 'desk-pal-lbl' }, st.label), ' ▾');
      structWrap.append(btn);
    }

    // 4. Right-side utility controls (matching LDA palette_bar.js): 1-click Domain Switch, Check, Next Slot, Mode, Dictate, Guide, Done
    const otherDomain = domain.id === 'science' ? 'math' : 'science';
    const switchBtn = h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-switch',
      dataset: { domainToggle: otherDomain, palCmd: 'switch' },
      title: otherDomain === 'science'
        ? 'Switch to Science ribbon (Chemistry, Physics, SI Units & Diagrams)'
        : 'Switch to Math Equation ribbon',
      onclick: () => switchDomain(otherDomain),
    }, otherDomain === 'science' ? '⚗ Science' : 'π Math');

    const checkBtn = h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-check',
      dataset: { palCmd: 'workcheck' },
      title: domain.id === 'science'
        ? 'Check Science steps (Offline WASM + Student Tutor / Teacher Marking)'
        : 'Check Math steps (Offline WASM + Student Tutor / Teacher Marking)',
      onclick: () => {
        closePopover();
        openMobileWorkCheck({
          initialText: ed.getActiveMathLatex?.() || '',
          subject: activeDomain,
          role: 'tutor',
          onInsert: (md) => {
            if (!blocked?.()) {
              ed.insertMarkdown(md);
              saveSoon?.();
            }
          },
        });
      },
    }, '🎓 Check');

    const slotBtn = h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-slot',
      dataset: { palCmd: 'nextslot' },
      title: 'Jump to next empty slot (Tab; Shift+Click for previous)',
      'aria-label': 'Next slot',
      onclick: (e) => {
        ed.jumpMathSlot?.(!!e.shiftKey);
      },
    }, '⇥');

    const modeBtn = h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-mode',
      dataset: { palCmd: 'mathmode' },
      title: 'Switch between Inline ($…$) and Display Block ($$…$$)',
      onclick: () => {
        if (blocked?.()) return;
        ed.toggleMathMode?.();
        saveSoon?.();
        syncFromEditor();
      },
    }, 'Inline ($)');
    modeBtnRef = modeBtn;

    const dictateBtn = openDictate ? h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-dictate',
      dataset: { palCmd: 'dictate' },
      title: domain.id === 'science' ? 'Dictate Science (Chemistry or Physics)' : 'Dictate Math equation',
      'aria-label': domain.id === 'science' ? 'Dictate Science' : 'Dictate Math',
      onclick: () => {
        closePopover();
        openDictate(activeDomain);
      },
    }, '🎙️') : null;

    const guideBtn = openGuide ? h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-guide',
      dataset: { palCmd: 'guide' },
      title: domain.id === 'science' ? 'Open Physical Sciences Guide' : 'Open Math & LaTeX Guide',
      'aria-label': domain.id === 'science' ? 'Physical Sciences Guide' : 'Math Guide',
      onclick: () => {
        closePopover();
        openGuide?.(activeDomain === 'science' ? 'sciguide' : 'mathguide');
      },
    }, '📖') : null;

    const doneBtn = h('button', {
      type: 'button',
      class: 'desk-tb-btn desk-pal-btn desk-pal-done',
      dataset: { palCmd: 'done' },
      title: 'Finish editing equation and return to text toolbar (Escape)',
      onclick: () => {
        closePopover();
        manualDomain = null;
        manualPinned = false;
        wasInEditorDomain = false;
        ed.leaveMath?.();
        saveSoon?.();
        if (toolbar.dataset.domain) {
          delete toolbar.dataset.domain;
          onDomainChange?.(null);
        }
      },
    }, '✓ Done');

    const sep = () => h('span', { class: 'desk-pal-sep', 'aria-hidden': 'true' });
    const utilsWrap = h('span', {
      class: 'desk-pal-utils',
      role: 'group',
      'aria-label': 'Equation utilities',
    }, switchBtn, checkBtn, slotBtn, modeBtn, dictateBtn, guideBtn, doneBtn);

    strip.replaceChildren(
      galleryBtn,
      moreSymBtn,
      sep(),
      structWrap,
      utilsWrap,
    );

    const curMode = ed?.active?.()?.mathMode || 'block';
    setMathModeLabel(curMode);
  }

  function switchDomain(dom) {
    if (dom !== 'math' && dom !== 'science') return;
    if (activeDomain !== dom) closePopover();
    activeDomain = dom;
    manualDomain = dom;
    toolbar.dataset.domain = dom;
    renderStrip();
    onDomainChange?.(dom);
  }

  function setDomain(domainOrNull) {
    if (domainOrNull === 'math' || domainOrNull === 'science') {
      if (toolbar.dataset.domain !== domainOrNull) closePopover();
      activeDomain = domainOrNull;
      manualDomain = domainOrNull;
      manualPinned = true;
      toolbar.dataset.domain = domainOrNull;
      renderStrip();
      const a = ed?.active?.() || {};
      if (a.math || a.sci || a.molecule) {
        wasInEditorDomain = true;
        manualPinned = false;
      }
      setMathModeLabel(a.mathMode || 'block');
      onDomainChange?.(domainOrNull);
      return domainOrNull;
    }
    manualDomain = null;
    manualPinned = false;
    wasInEditorDomain = false;
    closePopover();
    if (toolbar.dataset.domain) {
      delete toolbar.dataset.domain;
      onDomainChange?.(null);
    }
    return null;
  }

  function getDomain() {
    return toolbar.dataset.domain || null;
  }

  function syncFromEditor() {
    if (typeof canEdit === 'function' && !canEdit()) {
      return setDomain(null);
    }
    const a = ed?.active ? ed.active() : {};
    const inDomain = !!(a.math || a.sci || a.molecule);
    if (inDomain) {
      wasInEditorDomain = true;
      manualPinned = false;
      let dom = manualDomain;
      if (!dom) {
        const tex = ed?.getActiveMathLatex?.() || '';
        dom = (a.sci || a.molecule || /\\(ce|pu)\{/.test(tex)) ? 'science' : 'math';
      }
      const changed = toolbar.dataset.domain !== dom || activeDomain !== dom;
      if (changed) {
        closePopover();
        activeDomain = dom;
        toolbar.dataset.domain = dom;
        renderStrip();
        onDomainChange?.(dom);
      }
      setMathModeLabel(a.mathMode || 'block');
      return dom;
    }

    if (wasInEditorDomain) {
      wasInEditorDomain = false;
      manualDomain = null;
      manualPinned = false;
      if (toolbar.dataset.domain) {
        closePopover();
        delete toolbar.dataset.domain;
        onDomainChange?.(null);
      }
      return null;
    }

    if (manualPinned && manualDomain) {
      if (toolbar.dataset.domain !== manualDomain || activeDomain !== manualDomain) {
        activeDomain = manualDomain;
        toolbar.dataset.domain = manualDomain;
        renderStrip();
        onDomainChange?.(manualDomain);
      }
      return manualDomain;
    }

    if (toolbar.dataset.domain) {
      closePopover();
      delete toolbar.dataset.domain;
      onDomainChange?.(null);
    }
    return null;
  }

  const onInlineMathChange = () => syncFromEditor();
  ed?.view?.dom?.addEventListener('kalamo-math-inline-change', onInlineMathChange);

  return {
    el: strip,
    setDomain,
    getDomain,
    syncFromEditor,
    closePopover,
    destroy() {
      closePopover();
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onDocKeyDown, true);
      window.removeEventListener('resize', onWinResize);
      ed?.view?.dom?.removeEventListener('kalamo-math-inline-change', onInlineMathChange);
      if (toolbar.dataset.domain) delete toolbar.dataset.domain;
      strip.remove();
      pop.remove();
    },
  };
}
