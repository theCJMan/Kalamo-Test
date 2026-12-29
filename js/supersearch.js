// Project-Wide Search & AI Super Search (Desktop PWA):
//   Tab 1 — Project Search (Instant): live full-text search across every document in the project
//           (case-insensitive, optional Match Case / Whole Word / Regex) with highlighted snippets.
//   Tab 2 — AI Super Search: natural-language Q&A across the project's documents via ai.startRun,
//           returning cited answers with clickable document links.
import { h, icon, button, toast, docTitle, countWords, pushLayer, popLayer } from './util.js';
import * as fs from './vfs.js';
import * as L from './library.js';
import * as ai from './ai.js';
import { search as bm25Search } from './search.js';
import { pickModel } from './modelpick.js';
import { markdownToElement } from '../vendor/kalamo-editor.js';

const STYLE_ID = 'desk-ss-styles';
const MAX_SNIPPETS_PER_DOC = 5;
const SNIPPET_RADIUS = 64;
const AI_CHAR_BUDGET = 42000;

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const css = `
.desk-ss-backdrop {
  position: fixed; inset: 0; z-index: 95;
  background: var(--shade, rgba(0, 0, 0, .45));
  display: flex; align-items: flex-start; justify-content: center;
  padding: min(7vh, 56px) 16px 20px;
}
.desk-ss-dlg {
  width: min(820px, 96vw); max-height: min(84vh, 820px);
  display: flex; flex-direction: column;
  background: var(--raised, #fffdf8); color: var(--text, #2c2117);
  border: 1px solid var(--line-strong, #cdbb9f);
  border-radius: 16px; box-shadow: var(--shadow, 0 18px 50px rgba(0, 0, 0, .25));
  overflow: hidden;
}
.desk-ss-head {
  display: flex; align-items: center; gap: 10px;
  padding: 12px 16px; border-bottom: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5);
}
.desk-ss-tabs {
  display: inline-flex; gap: 4px; padding: 3px; border-radius: 10px;
  background: var(--line, #e3d7c4); flex: none;
}
.desk-ss-tab {
  border: 0; border-radius: 8px; padding: 6px 14px;
  background: transparent; color: var(--muted, #7a6650);
  font-size: .85rem; font-weight: 600; display: inline-flex; align-items: center; gap: 6px;
}
.desk-ss-tab .ic { width: 15px; height: 15px; }
.desk-ss-tab[aria-selected="true"] {
  background: var(--raised, #fffdf8); color: var(--text, #2c2117);
  box-shadow: 0 1px 3px rgba(0, 0, 0, .1);
}
.desk-ss-spacer { flex: 1; }
.desk-ss-bar {
  display: flex; align-items: center; gap: 8px;
  padding: 12px 16px; border-bottom: 1px solid var(--line, #e3d7c4);
  background: var(--raised, #fffdf8);
}
.desk-ss-input {
  flex: 1; min-width: 0; min-height: 40px; padding: 8px 12px;
  border-radius: 10px; border: 1px solid var(--line-strong, #cdbb9f);
  background: var(--page, #fbf7f0); color: var(--text, #2c2117); font-size: .95rem;
}
.desk-ss-input:focus {
  outline: none; border-color: var(--accent, #8a5a2b);
  box-shadow: 0 0 0 3px var(--accent-soft, rgba(138, 90, 43, .14));
}
.desk-ss-toggles { display: inline-flex; gap: 4px; flex: none; }
.desk-ss-tog {
  min-width: 34px; height: 34px; padding: 0 8px; border-radius: 8px;
  border: 1px solid var(--line, #e3d7c4); background: var(--bg, #f6f0e5);
  color: var(--muted, #7a6650); font: 600 .8rem/1 ui-monospace, monospace;
}
.desk-ss-tog[aria-pressed="true"] {
  border-color: var(--accent, #8a5a2b);
  background: var(--accent-soft, rgba(138, 90, 43, .16));
  color: var(--accent, #8a5a2b);
}
.desk-ss-meta {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 8px 16px; font-size: .8rem; color: var(--muted, #7a6650);
  border-bottom: 1px solid var(--line, #e3d7c4); background: var(--bg, #f6f0e5);
}
.desk-ss-body {
  flex: 1; overflow-y: auto; padding: 14px 16px;
  display: flex; flex-direction: column; gap: 10px;
}
.desk-ss-err {
  padding: 10px 12px; border-radius: 9px;
  background: rgba(163, 64, 42, .1); color: var(--danger, #a3402a);
  font-size: .86rem;
}
.desk-ss-empty {
  padding: 36px 16px; text-align: center; color: var(--muted, #7a6650); font-size: .92rem;
}
.desk-ss-group {
  border: 1px solid var(--line, #e3d7c4); border-radius: 11px;
  background: var(--page, #fbf7f0); overflow: hidden;
}
.desk-ss-doc-head {
  display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;
  padding: 9px 12px; border: 0; border-bottom: 1px solid var(--line, #e3d7c4);
  background: var(--bg, #f6f0e5); color: var(--text, #2c2117);
}
.desk-ss-doc-head:hover { background: var(--accent-soft, rgba(138, 90, 43, .1)); }
.desk-ss-doc-head .ic { width: 16px; height: 16px; color: var(--accent, #8a5a2b); }
.desk-ss-doc-title { font-weight: 600; font-size: .88rem; }
.desk-ss-doc-path { font-size: .75rem; color: var(--muted, #7a6650); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.desk-ss-count {
  font-size: .74rem; font-weight: 600; padding: 2px 8px; border-radius: 999px;
  background: var(--accent-soft, rgba(138, 90, 43, .14)); color: var(--accent, #8a5a2b);
}
.desk-ss-hit {
  display: flex; align-items: baseline; gap: 10px; width: 100%; text-align: left;
  padding: 8px 12px; border: 0; border-bottom: 1px solid var(--line, #e3d7c4);
  background: transparent; color: var(--text, #2c2117); font-size: .84rem; line-height: 1.45;
}
.desk-ss-hit:last-child { border-bottom: 0; }
.desk-ss-hit:hover, .desk-ss-hit.active {
  background: var(--accent-soft, rgba(138, 90, 43, .12));
}
.desk-ss-line {
  flex: none; min-width: 34px; font: 600 .72rem/1 ui-monospace, monospace;
  color: var(--faint, #a8957d); text-align: right;
}
.desk-ss-snip { flex: 1; min-width: 0; word-break: break-word; }
.desk-ss-snip mark {
  background: var(--sel, rgba(138, 90, 43, .26)); color: var(--text, #2c2117);
  border-radius: 3px; padding: 0 2px; font-weight: 600;
}
.desk-ss-more {
  padding: 6px 12px; font-size: .76rem; color: var(--muted, #7a6650); font-style: italic;
}
.desk-ss-ai-bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding: 12px 16px; border-bottom: 1px solid var(--line, #e3d7c4);
}
.desk-ss-ai-bar .btn { min-height: 38px; padding: 0 16px; border-radius: 9px; font-size: .86rem; }
.desk-ss-model-btn {
  max-width: 240px; min-height: 30px; padding: 0 10px; border-radius: 7px;
  border: 1px solid var(--line-strong, #cdbb9f); background: var(--raised, #fffdf8);
  color: var(--muted, #7a6650); font-size: .78rem;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.desk-ss-model-btn:hover { border-color: var(--accent, #8a5a2b); color: var(--text, #2c2117); }
.desk-ss-answer {
  padding: 14px 16px; border-radius: 11px; border: 1px solid var(--line, #e3d7c4);
  background: var(--page, #fbf7f0); font-size: .92rem; line-height: 1.55;
}
.desk-ss-answer p:first-child { margin-top: 0; }
.desk-ss-answer p:last-child { margin-bottom: 0; }
.desk-ss-cite {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 1px 7px; margin: 0 2px; border-radius: 6px;
  border: 1px solid var(--accent, #8a5a2b);
  background: var(--accent-soft, rgba(138, 90, 43, .12));
  color: var(--accent, #8a5a2b); font-size: .8rem; font-weight: 600;
  vertical-align: baseline;
}
.desk-ss-cite:hover { background: var(--accent, #8a5a2b); color: var(--accent-ink, #fff8ec); }
.desk-ss-cites-box {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
  padding-top: 4px;
}
.desk-ss-cites-label { font-size: .78rem; font-weight: 600; color: var(--muted, #7a6650); margin-right: 4px; }
`;
  document.head.append(h('style', { id: STYLE_ID }, css));
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Build a RegExp for Tab 1 instant search. Throws SyntaxError on invalid regex. */
function buildSearchRegex(query, { caseSensitive = false, wholeWord = false, regex = false } = {}) {
  if (!query) return null;
  let pattern = regex ? query : escapeRegExp(query);
  if (wholeWord) pattern = `\\b(?:${pattern})\\b`;
  return new RegExp(pattern, caseSensitive ? 'g' : 'gi');
}

/** Search all documents in `pid` and return [{ rel, title, folder, count, snippets: [{ line, before, match, after }] }]. */
function searchProjectInstant(pid, query, opts) {
  const re = buildSearchRegex(query, opts);
  if (!re) return { groups: [], totalMatches: 0, totalDocs: L.docsInOrder(pid).length };
  const allDocs = L.docsInOrder(pid);
  const groups = [];
  let totalMatches = 0;

  for (const rel of allDocs) {
    const text = L.readDoc(pid, rel);
    if (!text) continue;
    re.lastIndex = 0;
    let count = 0;
    const snippets = [];
    let m;
    let guard = 0;
    while ((m = re.exec(text)) !== null) {
      if (guard++ > 5000) break;
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      count++;
      if (snippets.length < MAX_SNIPPETS_PER_DOC) {
        const start = m.index;
        const end = start + m[0].length;
        const beforeFull = text.slice(0, start);
        const line = beforeFull.split('\n').length;
        const sStart = Math.max(0, start - SNIPPET_RADIUS);
        const sEnd = Math.min(text.length, end + SNIPPET_RADIUS);
        const prefix = (sStart > 0 ? '…' : '') + text.slice(sStart, start).replace(/\s+/g, ' ');
        const suffix = text.slice(end, sEnd).replace(/\s+/g, ' ') + (sEnd < text.length ? '…' : '');
        snippets.push({ line, before: prefix, match: m[0], after: suffix });
      }
    }
    if (count > 0) {
      totalMatches += count;
      const slash = rel.lastIndexOf('/');
      const name = slash >= 0 ? rel.slice(slash + 1) : rel;
      const folder = slash >= 0 ? rel.slice(0, slash) : '';
      groups.push({ rel, title: docTitle(name), folder, count, snippets });
    }
  }
  return { groups, totalMatches, totalDocs: allDocs.length };
}

/** Assemble compact project excerpts for AI Super Search: top BM25 hits first, then compact excerpts of other docs. */
function buildProjectContext(pid, question) {
  const allDocs = L.docsInOrder(pid);
  const bm = bm25Search(pid, question, { limit: 12, budget: 3500 });
  const parts = [];
  const usedChars = { n: 0 };
  const includedDocs = new Set();

  const pushBlock = (header, body) => {
    const chunk = `${header}\n${body.trim()}\n`;
    if (usedChars.n + chunk.length > AI_CHAR_BUDGET) return false;
    parts.push(chunk);
    usedChars.n += chunk.length;
    return true;
  };

  if (bm.passages.length) {
    for (const p of bm.passages) {
      const heading = p.heading ? ` > ${p.heading}` : '';
      if (!pushBlock(`[DOC: ${p.path} | ${p.title}${heading}]`, p.text)) break;
      includedDocs.add(p.path);
    }
  }

  // Fill remaining budget with compact excerpts from all project documents so semantic questions work broadly
  const remaining = allDocs.filter((r) => !includedDocs.has(r));
  if (remaining.length && usedChars.n < AI_CHAR_BUDGET - 400) {
    const perDoc = Math.max(400, Math.floor((AI_CHAR_BUDGET - usedChars.n) / remaining.length) - 80);
    for (const rel of remaining) {
      const text = (L.readDoc(pid, rel) || '').trim();
      if (!text) continue;
      const title = docTitle(rel.split('/').pop());
      const excerpt = text.length > perDoc ? `${text.slice(0, perDoc).trimEnd()}…` : text;
      if (!pushBlock(`[DOC: ${rel} | ${title}]`, excerpt)) break;
      includedDocs.add(rel);
    }
  }

  return {
    contextText: parts.join('\n---\n'),
    docCount: allDocs.length,
    sentDocs: [...includedDocs],
  };
}

/** Replace [[rel]] citations inside a rendered DOM tree with interactive buttons, returning cited doc paths. */
function hydrateCitations(root, validDocs, onJump) {
  const byExact = new Map(validDocs.map((r) => [r, r]));
  const byLower = new Map(validDocs.map((r) => [r.toLowerCase(), r]));
  const byTitle = new Map(validDocs.map((r) => [docTitle(r.split('/').pop()).toLowerCase(), r]));
  const cited = new Set();

  const resolveRel = (raw) => {
    const clean = String(raw || '').trim().replace(/^["'`]|["'`]$/g, '');
    if (byExact.has(clean)) return byExact.get(clean);
    if (byLower.has(clean.toLowerCase())) return byLower.get(clean.toLowerCase());
    const stripped = docTitle(clean.split('/').pop()).toLowerCase();
    if (byTitle.has(stripped)) return byTitle.get(stripped);
    return validDocs.find((r) => r.toLowerCase().endsWith('/' + clean.toLowerCase())) || null;
  };

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && node.nodeValue.includes('[[')) textNodes.push(node);
  }

  for (const tn of textNodes) {
    const val = tn.nodeValue;
    const re = /\[\[([^\]]+)\]\]/g;
    if (!re.test(val)) continue;
    re.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    let m;
    while ((m = re.exec(val)) !== null) {
      if (m.index > last) frag.append(document.createTextNode(val.slice(last, m.index)));
      const rel = resolveRel(m[1]);
      if (rel) {
        cited.add(rel);
        const label = docTitle(rel.split('/').pop());
        frag.append(h('button', {
          type: 'button',
          class: 'desk-ss-cite',
          title: `Open ${rel}`,
          onclick: () => onJump(rel),
        }, label));
      } else {
        frag.append(document.createTextNode(m[0]));
      }
      last = m.index + m[0].length;
    }
    if (last < val.length) frag.append(document.createTextNode(val.slice(last)));
    tn.replaceWith(frag);
  }

  return [...cited];
}

/**
 * Open Project-Wide Search & AI Super Search modal.
 * @param {{ pid: string, onOpenDoc?: (rel: string, query?: string) => void }} opts
 */
export function openSuperSearch({ pid, onOpenDoc } = {}) {
  if (!pid) { toast('Open a project first.'); return null; }
  ensureStyles();

  let activeTab = 'instant'; // 'instant' | 'ai'
  let caseSensitive = false;
  let wholeWord = false;
  let useRegex = false;
  let activeHitIdx = -1;
  let hitButtons = [];

  let aiRun = null;
  let aiBusy = false;
  let aiModel = fs.kvGet('supersearch_model', '') || ai.FREE_MODEL;
  let closed = false;
  let layerId = 0;

  // Ensure default model falls back nicely once library loads
  ai.loadLibrary().then(() => {
    if (!fs.kvGet('supersearch_model', '')) {
      const defColl = ai.lib.collections.find((c) => c.standard === 'default') || ai.lib.collections[0];
      if (defColl?.default_model) {
        aiModel = defColl.default_model;
        updateModelBtn();
      }
    }
  }).catch(() => {});

  // ---------- Header & Tabs ----------
  const tabInstant = h('button', {
    type: 'button', role: 'tab', class: 'desk-ss-tab', 'aria-selected': 'true',
    onclick: () => switchTab('instant'),
  }, icon('list'), 'Project Search');
  const tabAi = h('button', {
    type: 'button', role: 'tab', class: 'desk-ss-tab', 'aria-selected': 'false',
    onclick: () => switchTab('ai'),
  }, icon('spark'), 'AI Super Search');
  const xBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => close('x') }, icon('close'));

  // ---------- Tab 1: Instant Search ----------
  const instantInput = h('input', {
    type: 'search', class: 'desk-ss-input', placeholder: 'Search across every document in this project…',
    'aria-label': 'Search project', autocomplete: 'off',
  });
  const makeTog = (label, title, get, set) => {
    const b = h('button', {
      type: 'button', class: 'desk-ss-tog', title, 'aria-pressed': 'false',
      onclick: () => { set(!get()); b.setAttribute('aria-pressed', String(get())); runInstant(); instantInput.focus(); },
    }, label);
    return b;
  };
  const togCase = makeTog('Aa', 'Match case', () => caseSensitive, (v) => { caseSensitive = v; });
  const togWord = makeTog('W', 'Whole word', () => wholeWord, (v) => { wholeWord = v; });
  const togRegex = makeTog('.*', 'Regular expression', () => useRegex, (v) => { useRegex = v; });

  const instantBar = h('div', { class: 'desk-ss-bar' }, instantInput, h('div', { class: 'desk-ss-toggles' }, togCase, togWord, togRegex));
  const instantMeta = h('div', { class: 'desk-ss-meta' }, h('span', {}, 'Type to search all project documents.'));
  const instantBody = h('div', { class: 'desk-ss-body' });

  // ---------- Tab 2: AI Super Search ----------
  const aiInput = h('input', {
    type: 'text', class: 'desk-ss-input',
    placeholder: 'Ask a question across your project (e.g. "Where did we mention the red key?")',
    'aria-label': 'Ask AI Super Search', autocomplete: 'off',
  });
  const askBtn = button([icon('spark'), 'Ask'], () => runAiSearch(), 'primary');
  const stopBtn = button([icon('stop'), 'Stop'], () => { if (aiRun) aiRun.stop(); }, 'danger hidden');
  const modelBtn = h('button', {
    type: 'button', class: 'desk-ss-model-btn', title: 'Choose AI model',
    onclick: () => pickModel({
      title: 'Model for AI Super Search',
      current: aiModel,
      onPick: (id) => {
        aiModel = id || ai.FREE_MODEL;
        fs.kvSet('supersearch_model', aiModel);
        updateModelBtn();
      },
    }),
  }, aiModel);
  const updateModelBtn = () => { modelBtn.textContent = `Model: ${aiModel}`; modelBtn.title = aiModel; };
  updateModelBtn();

  const aiBar = h('div', { class: 'desk-ss-ai-bar hidden' }, aiInput, askBtn, stopBtn);
  const aiStatus = h('span', { role: 'status', 'aria-live': 'polite' }, 'Uses compact excerpts from your project documents and returns cited links.');
  const aiMeta = h('div', { class: 'desk-ss-meta hidden' }, aiStatus, modelBtn);
  const aiBody = h('div', { class: 'desk-ss-body hidden' },
    h('div', { class: 'desk-ss-empty' }, 'Ask any natural-language question about your characters, plot, notes, or research.'));

  const dlg = h('section', {
    class: 'desk-ss-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Project Search & AI Super Search',
  },
  h('header', { class: 'desk-ss-head' },
    h('div', { class: 'desk-ss-tabs', role: 'tablist' }, tabInstant, tabAi),
    h('span', { class: 'desk-ss-spacer' }),
    xBtn),
  instantBar, instantMeta, instantBody,
  aiBar, aiMeta, aiBody);

  const backdrop = h('div', { class: 'desk-ss-backdrop' }, dlg);

  function close(reason) {
    if (closed) return;
    closed = true;
    if (aiRun) { try { aiRun.stop(); } catch (e) { /* ignore */ } aiRun = null; }
    if (reason !== 'back') popLayer(layerId);
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }

  function jumpTo(rel, queryText = '') {
    close('jump');
    if (onOpenDoc) onOpenDoc(rel, queryText);
  }

  function switchTab(tab) {
    activeTab = tab;
    const isInstant = tab === 'instant';
    tabInstant.setAttribute('aria-selected', String(isInstant));
    tabAi.setAttribute('aria-selected', String(!isInstant));
    instantBar.classList.toggle('hidden', !isInstant);
    instantMeta.classList.toggle('hidden', !isInstant);
    instantBody.classList.toggle('hidden', !isInstant);
    aiBar.classList.toggle('hidden', isInstant);
    aiMeta.classList.toggle('hidden', isInstant);
    aiBody.classList.toggle('hidden', isInstant);
    setTimeout(() => (isInstant ? instantInput : aiInput).focus(), 20);
  }

  function highlightActiveHit() {
    hitButtons.forEach((b, i) => b.classList.toggle('active', i === activeHitIdx));
    if (activeHitIdx >= 0 && hitButtons[activeHitIdx]) {
      hitButtons[activeHitIdx].scrollIntoView({ block: 'nearest' });
    }
  }

  function runInstant() {
    const q = instantInput.value;
    activeHitIdx = -1;
    hitButtons = [];
    if (!q) {
      const n = L.docsInOrder(pid).length;
      instantMeta.replaceChildren(h('span', {}, `Searching across ${n} document${n === 1 ? '' : 's'}.`));
      instantBody.replaceChildren(h('div', { class: 'desk-ss-empty' }, 'Type a word, phrase, or pattern to search every document in this project.'));
      return;
    }

    let res;
    try {
      res = searchProjectInstant(pid, q, { caseSensitive, wholeWord, regex: useRegex });
    } catch (err) {
      instantMeta.replaceChildren(h('span', {}, 'Invalid regular expression.'));
      instantBody.replaceChildren(h('div', { class: 'desk-ss-err' }, `Regex error: ${err.message}`));
      return;
    }

    instantMeta.replaceChildren(
      h('span', {}, `${res.totalMatches.toLocaleString('en')} match${res.totalMatches === 1 ? '' : 'es'} in ${res.groups.length} of ${res.totalDocs} document${res.totalDocs === 1 ? '' : 's'}`),
      h('span', {}, '↑↓ navigate · Enter open'));

    if (!res.groups.length) {
      instantBody.replaceChildren(h('div', { class: 'desk-ss-empty' }, `No matches for “${q}”.`));
      return;
    }

    const nodes = res.groups.map((g) => {
      const headBtn = h('button', {
        type: 'button', class: 'desk-ss-doc-head',
        onclick: () => jumpTo(g.rel, q),
      },
      icon('doc'),
      h('span', { class: 'desk-ss-doc-title' }, g.title),
      g.folder ? h('span', { class: 'desk-ss-doc-path' }, g.folder) : h('span', { class: 'desk-ss-doc-path' }, ''),
      h('span', { class: 'desk-ss-count' }, `${g.count} match${g.count === 1 ? '' : 'es'}`));

      const hitEls = g.snippets.map((sn) => {
        const btn = h('button', {
          type: 'button', class: 'desk-ss-hit',
          onclick: () => jumpTo(g.rel, q),
        },
        h('span', { class: 'desk-ss-line' }, `L${sn.line}`),
        h('span', { class: 'desk-ss-snip' }, sn.before, h('mark', {}, sn.match), sn.after));
        hitButtons.push(btn);
        return btn;
      });

      const extra = g.count > g.snippets.length
        ? h('div', { class: 'desk-ss-more' }, `… and ${g.count - g.snippets.length} more match${g.count - g.snippets.length === 1 ? '' : 'es'} in this document`)
        : null;

      return h('div', { class: 'desk-ss-group' }, headBtn, ...hitEls, extra);
    });

    instantBody.replaceChildren(...nodes);
    if (hitButtons.length) { activeHitIdx = 0; highlightActiveHit(); }
  }

  async function runAiSearch() {
    if (aiBusy) return;
    const question = aiInput.value.trim();
    if (!question) { aiInput.focus(); return; }
    if (!navigator.onLine) { toast('AI Super Search needs an internet connection.', 'error'); return; }
    if (!ai.hasKeyFor(aiModel)) { toast(`Add an API key for ${aiModel} (Settings → AI & keys) first.`, 'error'); return; }

    const allDocs = L.docsInOrder(pid);
    if (!allDocs.length) {
      aiBody.replaceChildren(h('div', { class: 'desk-ss-empty' }, 'This project has no documents yet.'));
      return;
    }

    const { contextText, docCount, sentDocs } = buildProjectContext(pid, question);
    const messages = [
      {
        role: 'system',
        content: 'You are Kalamo Bhala\'s AI Super Search assistant. Answer the writer\'s question clearly and concisely using ONLY the provided project document excerpts. Whenever you reference a fact, scene, or quote from a document, cite its exact path inside double brackets like [[Chapter 1.md]] or [[Notes/Characters.md]]. If the answer is not present in the excerpts, say so plainly.',
      },
      {
        role: 'user',
        content: `Project excerpts (${sentDocs.length} of ${docCount} documents):\n\n${contextText}\n\nQuestion: ${question}`,
      },
    ];

    const info = await ai.infoFor(aiModel);
    const est = ai.estimate(messages, info, 1600);
    if (est.tooLong) {
      aiBody.replaceChildren(h('div', { class: 'desk-ss-err' }, `The project excerpts are too long for ${aiModel} (about ${est.promptTokens.toLocaleString('en')} tokens). Choose a model with a larger context window.`));
      return;
    }

    aiBusy = true;
    askBtn.classList.add('hidden');
    stopBtn.classList.remove('hidden');
    aiStatus.textContent = est.known
      ? `Searching ${sentDocs.length} doc${sentDocs.length === 1 ? '' : 's'}… Est. up to ${ai.money(est.max)}`
      : `Searching ${sentDocs.length} doc${sentDocs.length === 1 ? '' : 's'}…`;

    const ansEl = h('div', { class: 'desk-ss-answer' }, 'Thinking…');
    const errEl = h('div', { class: 'desk-ss-err hidden' });
    const citesEl = h('div', { class: 'desk-ss-cites-box hidden' });
    aiBody.replaceChildren(errEl, ansEl, citesEl);

    let reply = '';
    let paintTimer = 0;

    const renderAnswer = (final = false) => {
      if (!reply) return;
      try {
        const rendered = markdownToElement(reply);
        const cited = hydrateCitations(rendered, allDocs, (rel) => jumpTo(rel, question));
        ansEl.replaceChildren(...rendered.childNodes);
        if (final && cited.length) {
          citesEl.replaceChildren(
            h('span', { class: 'desk-ss-cites-label' }, 'Cited documents:'),
            ...cited.map((rel) => h('button', {
              type: 'button', class: 'desk-ss-cite', title: rel,
              onclick: () => jumpTo(rel, question),
            }, docTitle(rel.split('/').pop()))));
          citesEl.classList.remove('hidden');
        }
      } catch (e) {
        ansEl.textContent = reply;
      }
    };

    aiRun = ai.startRun({ model: aiModel, messages, temperature: 0.2, max_tokens: 1600 }, info, (ev) => {
      if (ev.type === 'delta') {
        reply += ev.text;
        if (!paintTimer) {
          paintTimer = setTimeout(() => { paintTimer = 0; renderAnswer(false); }, 100);
        }
      } else if (ev.type === 'error') {
        errEl.textContent = ev.message || 'AI request failed.';
        errEl.classList.remove('hidden');
      } else if (ev.type === 'done') {
        clearTimeout(paintTimer);
        paintTimer = 0;
        aiBusy = false;
        aiRun = null;
        askBtn.classList.remove('hidden');
        stopBtn.classList.add('hidden');
        if (reply.trim()) {
          renderAnswer(true);
        } else if (errEl.classList.contains('hidden')) {
          ansEl.textContent = '(No answer received.)';
        }
        const bits = [];
        bits.push(`Searched ${sentDocs.length} of ${docCount} docs (${countWords(contextText).toLocaleString('en')} words sent)`);
        if (ev.cost != null) bits.push(`Cost: ${ai.money(ev.cost)}`);
        if (ev.seconds != null) bits.push(`${ev.seconds} s`);
        if (ev.stopped) bits.push('stopped');
        aiStatus.textContent = bits.join(' · ');
      }
    });

    await aiRun.done;
  }

  // ---------- Events ----------
  instantInput.addEventListener('input', runInstant);
  instantInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && hitButtons.length) {
      e.preventDefault();
      activeHitIdx = (activeHitIdx + 1) % hitButtons.length;
      highlightActiveHit();
    } else if (e.key === 'ArrowUp' && hitButtons.length) {
      e.preventDefault();
      activeHitIdx = (activeHitIdx - 1 + hitButtons.length) % hitButtons.length;
      highlightActiveHit();
    } else if (e.key === 'Enter' && hitButtons.length) {
      e.preventDefault();
      const target = hitButtons[activeHitIdx >= 0 ? activeHitIdx : 0];
      target?.click();
    }
  });
  aiInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); runAiSearch(); }
  });

  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close('esc'); }
  };
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close('shade'); });
  document.addEventListener('keydown', onKey);
  document.body.append(backdrop);
  layerId = pushLayer((r) => close(r));

  runInstant();
  setTimeout(() => instantInput.focus(), 30);

  return { el: dlg, close: () => close('api'), switchTab };
}
