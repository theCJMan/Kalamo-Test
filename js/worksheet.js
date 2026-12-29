// School Worksheet Fill-in Mode (B4.0, branch hawk):
// Detects fill-in blanks (___, [___], {{blank}}, Answer:/Antwoord: lines) and Memo / Answer Key sections
// used in Grade 8 / Grade 12 CAPS worksheets and custom teacher worksheets.
// Overlays an interactive .desk-worksheet-view inside pageHost with real <input>/<textarea> boxes,
// collapsible Memo / Answer Key protection, progress tracking, and lossless write-back to Markdown.
import { h, toast } from './util.js';
import {
  markdownToElement, renderMathIn, renderDiagramsIn, renderGraphsIn, renderMoleculesIn, renderSciIn,
} from '../vendor/kalamo-editor.js';

const MEMO_HEADING_RE = /^(?:memo(?:randum)?|marking\s+memo(?:randum)?|answer\s*key|answers|solutions|check\s+your\s+answers|kyk\s+jou\s+antwoorde\s+na|merkskema|antwoorde)\b/i;
const MEMO_QUOTE_RE = /^>\s*(?:\*\*|__)?(?:memo|memorandum|answer\s*key|antwoordsleutel)\s*:(?:\*\*|__)?/i;
const MEMO_PARA_RE = /^[ \t]*(?:\*\*|__)?(?:memo|memorandum|answer\s*key|antwoordsleutel)\s*:(?:\*\*|__)?/i;
const MEMO_HTML_OPEN_RE = /^[ \t]*<!--\s*memo\s*-->[ \t]*$/i;
const MEMO_HTML_CLOSE_RE = /^[ \t]*<!--\s*\/memo\s*-->[ \t]*$/i;
const TIP_QUOTE_RE = /^>\s*(?:\*\*|__)?(?:AI\s*tip|KI-wenk|Kalamo\s*tip)\s*:/i;
const ANSWER_LINE_RE = /^([ \t]*(?:(?:[-*+]|\d+\.)[ \t]+)?(?:\*\*|__|\*)?(?:Answer|Antwoord)(?:\*\*|__|\*)?[ \t]*:[ \t]*(?:\*\*|__|\*)?)(.*)$/i;
const HR_UNDER_RE = /^[ \t]*_{3,}[ \t]*$/;
const BLANK_ONLY_RE = /^(?:_{2,}|\[_{2,}\]|\{\{\s*blank(?::[^}]*)?\s*\}\})$/i;
const INLINE_BLANK_RE = /\{\{\s*blank(?::([^}]*))?\s*\}\}|\[_{2,}\]|(?<![_\\])_{3,}(?![_])/gi;

function ensureWorksheetStyles() {
  if (document.getElementById('desk-worksheet-styles')) return;
  const style = document.createElement('style');
  style.id = 'desk-worksheet-styles';
  style.textContent = `
.desk-worksheet-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 60vh;
  background: var(--page);
  color: var(--text);
  border-radius: 12px;
}
.ws-topbar {
  position: sticky;
  top: 0;
  z-index: 6;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px;
  margin-bottom: 14px;
  background: var(--raised);
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, .08);
}
.ws-title-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-right: auto;
  min-width: 0;
}
.ws-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font: 650 .8125rem/1.1 var(--ui);
  letter-spacing: .01em;
}
.ws-progress {
  font: 500 .8125rem/1.2 var(--ui);
  color: var(--muted);
}
.ws-bar-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.ws-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--line-strong);
  background: var(--raised);
  color: var(--text);
  font: 550 .8125rem/1 var(--ui);
  cursor: pointer;
  white-space: nowrap;
  transition: border-color .12s ease, background .12s ease;
}
.ws-btn:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.ws-btn:disabled {
  opacity: .45;
  cursor: default;
}
.ws-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-ink);
}
.ws-btn.primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--accent);
}
.ws-btn.ghost {
  border-color: transparent;
  background: transparent;
  color: var(--muted);
}
.ws-btn.is-on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.ws-body {
  font: var(--text-size)/1.68 var(--serif);
  color: var(--text);
  padding: 4px 6px 40px;
}
.ws-body h1, .ws-body h2, .ws-body h3 {
  font-family: var(--serif);
  line-height: 1.25;
  margin: 1.1em 0 .45em;
}
.ws-body h1 { font-size: 1.55em; font-weight: 600; }
.ws-body h2 { font-size: 1.28em; font-weight: 600; }
.ws-body h3 { font-size: 1.1em; font-weight: 600; }
.ws-body p { margin: 0 0 .8em; }
.ws-body ul, .ws-body ol { padding-left: 1.5em; margin: 0 0 .9em; }
.ws-body li { margin-bottom: .5em; }
.ws-body blockquote {
  margin: .8em 0;
  padding: .6em 1em;
  border-left: 3px solid var(--accent);
  background: var(--raised);
  border-radius: 0 8px 8px 0;
}
.ws-body table {
  border-collapse: collapse;
  width: 100%;
  margin: .9em 0;
  font-size: .92em;
}
.ws-body th, .ws-body td {
  border: 1px solid var(--line-strong);
  padding: 6px 10px;
  text-align: left;
}
.ws-body th {
  background: var(--raised);
  font-weight: 600;
}
.ws-body img {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
}
.ws-inline-input {
  display: inline-block;
  min-width: 84px;
  max-width: 100%;
  padding: 2px 8px;
  margin: 0 3px;
  border: 1.5px solid var(--line-strong);
  border-bottom: 2px solid var(--accent);
  border-radius: 6px;
  background: var(--raised);
  color: var(--text);
  font: 500 .95em/1.35 var(--ui);
  vertical-align: baseline;
  outline: none;
  transition: border-color .12s ease, box-shadow .12s ease;
}
.ws-inline-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.ws-inline-input.is-filled {
  background: var(--page);
  border-color: var(--ok, var(--accent));
}
.ws-answer-wrap {
  margin: 6px 0 14px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--raised);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ws-answer-label {
  font: 600 .8rem/1.1 var(--ui);
  color: var(--muted);
  letter-spacing: .02em;
  text-transform: uppercase;
}
.ws-answer-input {
  width: 100%;
  min-height: 54px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1.5px solid var(--line-strong);
  background: var(--page);
  color: var(--text);
  font: 450 .95rem/1.45 var(--ui);
  resize: vertical;
  outline: none;
  transition: border-color .12s ease, box-shadow .12s ease;
}
.ws-answer-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.ws-answer-input.is-filled {
  border-color: var(--ok, var(--accent));
}
.ws-memo-section {
  margin: 18px 0 12px;
  border-radius: 12px;
  border: 1px dashed var(--line-strong);
  background: var(--raised);
  overflow: hidden;
}
.ws-memo-curtain {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  font: 500 .875rem/1.3 var(--ui);
  color: var(--muted);
}
.ws-memo-content {
  padding: 12px 16px 14px;
  border-top: 1px solid var(--line);
  background: var(--raised);
}
.ws-memo-tag {
  display: inline-block;
  margin-bottom: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font: 600 .75rem/1.2 var(--ui);
  letter-spacing: .02em;
  text-transform: uppercase;
}
.ws-empty-note {
  margin: 0 0 12px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--raised);
  border: 1px solid var(--line);
  font: 450 .875rem/1.4 var(--ui);
  color: var(--muted);
}
`;
  document.head.append(style);
}

/**
 * Scan one line outside inline code (`...`), inline math ($...$), and markdown link targets (](...))
 * to locate inline blanks (___, [___], {{blank}}).
 */
function scanInlineBlanks(line, nextId) {
  if (HR_UNDER_RE.test(line)) return null;
  // Build protected intervals [start, end) where blanks should NOT be matched
  const protectedRanges = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < n) { i += 2; continue; }
    if (ch === '`') {
      let ticks = 1;
      while (i + ticks < n && line[i + ticks] === '`') ticks++;
      const close = line.indexOf('`'.repeat(ticks), i + ticks);
      if (close >= 0) {
        protectedRanges.push([i, close + ticks]);
        i = close + ticks;
        continue;
      }
    }
    if (ch === '$' && line[i + 1] !== '$') {
      let j = i + 1;
      while (j < n && line[j] !== '$') {
        if (line[j] === '\\') j++;
        j++;
      }
      if (j < n && j > i + 1) {
        protectedRanges.push([i, j + 1]);
        i = j + 1;
        continue;
      }
    }
    if (ch === ']' && line[i + 1] === '(') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (line[j] === '\\') j++;
        else if (line[j] === '(') depth++;
        else if (line[j] === ')') depth--;
        j++;
      }
      protectedRanges.push([i + 1, j]);
      i = j;
      continue;
    }
    i++;
  }
  const isProtected = (start, end) => protectedRanges.some(([a, b]) => start < b && end > a);

  INLINE_BLANK_RE.lastIndex = 0;
  const matches = [];
  let m;
  while ((m = INLINE_BLANK_RE.exec(line)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (isProtected(start, end)) continue;
    matches.push({ start, end, original: m[0], hint: (m[1] || '').trim() });
  }
  if (!matches.length) return null;

  const segments = [];
  const fields = [];
  let displayLine = '';
  let cursor = 0;
  for (const hit of matches) {
    if (hit.start > cursor) {
      const txt = line.slice(cursor, hit.start);
      segments.push(txt);
      displayLine += txt;
    }
    const id = nextId();
    const field = { id, kind: 'blank', original: hit.original, hint: hit.hint, initial: '' };
    fields.push(field);
    segments.push({ fieldId: id, original: hit.original });
    displayLine += `@@WSFIELD:${id}@@`;
    cursor = hit.end;
  }
  if (cursor < line.length) {
    const tail = line.slice(cursor);
    segments.push(tail);
    displayLine += tail;
  }
  return { segments, fields, displayLine };
}

/**
 * Parse Markdown into lossless reconstruction lines, interactive fields, and display chunks (normal vs memo).
 */
function parseWorksheet(markdown) {
  const src = String(markdown || '').replace(/\r\n/g, '\n');
  const rawLines = src.split('\n');
  const fields = [];
  const reconLines = [];
  const chunks = []; // { memo: bool, lines: string[] }
  let fieldSeq = 0;
  const nextId = () => fieldSeq++;

  const pushDisplay = (memo, text) => {
    const last = chunks[chunks.length - 1];
    if (last && last.memo === memo) last.lines.push(text);
    else chunks.push({ memo, lines: [text] });
  };

  let inFence = null; // { ch, len }
  let inMath = false;
  let inHtmlMemo = false;
  let memoHeadingLevel = 0;
  let inQuoteMemo = false;
  let inParaMemo = false;
  let hasMemo = false;

  for (let idx = 0; idx < rawLines.length; idx++) {
    const line = rawLines[idx];

    // Track fenced code blocks (``` or ~~~)
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (!inMath && fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!inFence) inFence = { ch, len };
      else if (inFence.ch === ch && len >= inFence.len && /^[ \t]*[`~]+[ \t]*$/.test(line)) inFence = null;
      const isMemo = inHtmlMemo || memoHeadingLevel > 0 || inQuoteMemo || inParaMemo;
      reconLines.push({ type: 'raw', text: line });
      pushDisplay(isMemo, line);
      continue;
    }
    if (inFence) {
      const isMemo = inHtmlMemo || memoHeadingLevel > 0 || inQuoteMemo || inParaMemo;
      reconLines.push({ type: 'raw', text: line });
      pushDisplay(isMemo, line);
      continue;
    }

    // Track display math blocks ($$ on its own line)
    if (/^[ \t]*\$\$[ \t]*$/.test(line)) {
      inMath = !inMath;
      const isMemo = inHtmlMemo || memoHeadingLevel > 0 || inQuoteMemo || inParaMemo;
      reconLines.push({ type: 'raw', text: line });
      pushDisplay(isMemo, line);
      continue;
    }
    if (inMath) {
      const isMemo = inHtmlMemo || memoHeadingLevel > 0 || inQuoteMemo || inParaMemo;
      reconLines.push({ type: 'raw', text: line });
      pushDisplay(isMemo, line);
      continue;
    }

    // Track <!-- memo --> ... <!-- /memo --> (standalone or inline)
    if (MEMO_HTML_OPEN_RE.test(line)) {
      inHtmlMemo = true;
      hasMemo = true;
      reconLines.push({ type: 'raw', text: line });
      continue;
    }
    if (/<!--\s*memo\b/i.test(line)) {
      hasMemo = true;
      const closedHere = /<!--\s*\/memo\s*-->/i.test(line);
      if (!closedHere) inHtmlMemo = true;
      reconLines.push({ type: 'raw', text: line });
      const cleaned = line.replace(/<!--\s*\/?memo\s*-->/gi, '').trim();
      if (cleaned) pushDisplay(true, cleaned);
      continue;
    }
    if (inHtmlMemo && (MEMO_HTML_CLOSE_RE.test(line) || /<!--\s*\/memo\s*-->/i.test(line))) {
      inHtmlMemo = false;
      reconLines.push({ type: 'raw', text: line });
      const cleaned = line.replace(/<!--\s*\/memo\s*-->/gi, '').trim();
      if (cleaned) pushDisplay(true, cleaned);
      continue;
    }

    // Check headings (may start or end a memo section)
    const headMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headMatch) {
      const level = headMatch[1].length;
      const title = headMatch[2].trim();
      inQuoteMemo = false;
      inParaMemo = false;
      if (memoHeadingLevel > 0 && level <= memoHeadingLevel) memoHeadingLevel = 0;
      if (MEMO_HEADING_RE.test(title)) {
        memoHeadingLevel = level;
        hasMemo = true;
      }
      const isMemo = inHtmlMemo || memoHeadingLevel > 0;
      reconLines.push({ type: 'raw', text: line });
      pushDisplay(isMemo, line);
      continue;
    }

    // Keep trailing AI tip / Kalamo tip callouts visible outside memo curtain
    if (memoHeadingLevel > 0 && TIP_QUOTE_RE.test(line)) {
      memoHeadingLevel = 0;
    }

    // Contiguous quote memo (`> Memo: ...`)
    if (inQuoteMemo) {
      if (/^>/.test(line)) {
        reconLines.push({ type: 'raw', text: line });
        pushDisplay(true, line);
        continue;
      }
      inQuoteMemo = false;
    }
    if (!inHtmlMemo && !memoHeadingLevel && MEMO_QUOTE_RE.test(line)) {
      inQuoteMemo = true;
      hasMemo = true;
      reconLines.push({ type: 'raw', text: line });
      pushDisplay(true, line);
      continue;
    }

    // Contiguous paragraph memo (`**Memo:** ...`)
    if (inParaMemo) {
      if (line.trim() !== '') {
        reconLines.push({ type: 'raw', text: line });
        pushDisplay(true, line);
        continue;
      }
      inParaMemo = false;
    }
    if (!inHtmlMemo && !memoHeadingLevel && MEMO_PARA_RE.test(line)) {
      inParaMemo = true;
      hasMemo = true;
      reconLines.push({ type: 'raw', text: line });
      pushDisplay(true, line);
      continue;
    }

    const isMemo = inHtmlMemo || memoHeadingLevel > 0;
    if (isMemo) {
      reconLines.push({ type: 'raw', text: line });
      pushDisplay(true, line);
      continue;
    }

    // Answer / Antwoord line field
    const ansMatch = ANSWER_LINE_RE.exec(line);
    if (ansMatch) {
      const rawPrefix = ansMatch[1];
      const prefix = rawPrefix.replace(/[ \t]+$/, '');
      const rest = ansMatch[2].trim();
      const initial = BLANK_ONLY_RE.test(rest) ? '' : rest;
      const leadMatch = /^([ \t]*)(?:(?:[-*+]|\d+\.)[ \t]+)?/.exec(rawPrefix);
      const leadSpaces = leadMatch ? leadMatch[1] : '';
      const hasListMarker = /^[ \t]*(?:[-*+]|\d+\.)[ \t]+/.test(rawPrefix);
      const contIndent = hasListMarker ? `${leadSpaces}   ` : leadSpaces;
      const label = /antwoord/i.test(rawPrefix) ? 'Antwoord' : 'Answer';
      const id = nextId();
      fields.push({ id, kind: 'answer-line', prefix, indent: contIndent, initial, label });
      reconLines.push({ type: 'answer-line', id, prefix, indent: contIndent });
      const displayPrefix = hasListMarker ? rawPrefix.replace(/(?:\*\*|__|\*)?(?:Answer|Antwoord)(?:\*\*|__|\*)?[ \t]*:[ \t]*(?:\*\*|__|\*)?$/i, '') : leadSpaces;
      pushDisplay(false, `${displayPrefix}@@WSANS:${id}@@`);
      continue;
    }

    // Inline blanks (___, [___], {{blank}})
    const scanned = scanInlineBlanks(line, nextId);
    if (scanned) {
      fields.push(...scanned.fields);
      reconLines.push({ type: 'inline', segments: scanned.segments });
      pushDisplay(false, scanned.displayLine);
      continue;
    }

    reconLines.push({ type: 'raw', text: line });
    pushDisplay(false, line);
  }

  return { fields, reconLines, chunks, hasMemo };
}

/** Reconstruct clean Markdown from parsed worksheet + map of fieldId -> current string value. */
function serializeWorksheet(parsed, values) {
  return parsed.reconLines.map((entry) => {
    if (entry.type === 'raw') return entry.text;
    if (entry.type === 'answer-line') {
      const val = String(values.get(entry.id) ?? '').replace(/\r\n/g, '\n').trim();
      if (!val) return entry.prefix;
      const lines = val.split('\n');
      if (lines.length === 1) return `${entry.prefix} ${lines[0]}`;
      return `${entry.prefix} ${lines[0]}\n${lines.slice(1).map((l) => (l ? `${entry.indent}${l}` : '')).join('\n')}`;
    }
    if (entry.type === 'inline') {
      return entry.segments.map((seg) => {
        if (typeof seg === 'string') return seg;
        const val = String(values.get(seg.fieldId) ?? '').replace(/[\r\n]+/g, ' ').trim();
        return val || seg.original;
      }).join('');
    }
    return '';
  }).join('\n');
}

/**
 * Returns true when `markdown` contains worksheet fill-in blanks (___, [___], {{blank}},
 * Answer:/Antwoord: lines) or Memo / Answer Key sections.
 */
export function hasWorksheetFields(markdown) {
  if (!markdown || typeof markdown !== 'string') return false;
  const parsed = parseWorksheet(markdown);
  return parsed.fields.length > 0 || parsed.hasMemo;
}

/**
 * Create an interactive School Worksheet Mode controller for a document inside `pageHost`.
 * opts: { pageHost, ed, S, saveSoon, resolveImage? }
 * Returns { isActive(), toggle(), enter(), exit(), refresh() }.
 */
export function createWorksheetController({ pageHost, ed, S, saveSoon, resolveImage = null } = {}) {
  let active = false;
  let viewEl = null;
  let parsed = null;
  let values = new Map();
  let memoVisible = false;
  let dirty = false;
  let prevPmDisplay = '';

  const getPmSurface = () => (pageHost ? pageHost.querySelector('.pm-surface') : null);

  function buildImageResolver() {
    const map = new Map();
    const pm = getPmSurface();
    if (pm) {
      for (const img of pm.querySelectorAll('img')) {
        const key = img.dataset.src || img.getAttribute('src') || '';
        if (img.src && key) map.set(key, img.src);
      }
    }
    return (src) => {
      if (typeof resolveImage === 'function') {
        const u = resolveImage(src);
        if (u) return u;
      }
      return map.get(src) || '';
    };
  }

  function hydrateMarkers(container, fieldById, onInput) {
    const TOKEN_RE = /@@WS(FIELD|ANS):(\d+)@@/g;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && node.nodeValue.includes('@@WS')) nodes.push(node);
    }

    for (const textNode of nodes) {
      const txt = textNode.nodeValue;
      const parent = textNode.parentElement;
      if (!parent) continue;

      // Full-paragraph answer box -> replace the enclosing <p> directly with a clean <div>
      const soleAns = /^[ \t]*@@WSANS:(\d+)@@[ \t]*$/.exec(txt);
      if (soleAns && parent.tagName === 'P' && parent.childNodes.length === 1) {
        const field = fieldById.get(Number(soleAns[1]));
        if (field) {
          parent.replaceWith(makeAnswerBox(field, onInput));
          continue;
        }
      }

      TOKEN_RE.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let lastIdx = 0;
      let m;
      while ((m = TOKEN_RE.exec(txt)) !== null) {
        if (m.index > lastIdx) frag.append(document.createTextNode(txt.slice(lastIdx, m.index)));
        const kind = m[1];
        const id = Number(m[2]);
        const field = fieldById.get(id);
        if (field) {
          frag.append(kind === 'ANS' ? makeAnswerBox(field, onInput, true) : makeInlineInput(field, onInput));
        } else {
          frag.append(document.createTextNode(m[0]));
        }
        lastIdx = m.index + m[0].length;
      }
      if (lastIdx < txt.length) frag.append(document.createTextNode(txt.slice(lastIdx)));
      textNode.replaceWith(frag);
    }
  }

  function makeInlineInput(field, onInput) {
    const val = values.get(field.id) ?? '';
    const inp = h('input', {
      type: 'text',
      class: `ws-inline-input${val.trim() ? ' is-filled' : ''}`,
      value: val,
      placeholder: field.hint || 'Answer…',
      'aria-label': field.hint ? `Blank: ${field.hint}` : `Blank ${field.id + 1}`,
      dataset: { wsField: String(field.id) },
    });
    const fit = () => { inp.size = Math.max(10, Math.min(44, (inp.value.length || 10) + 2)); };
    fit();
    inp.addEventListener('input', () => {
      values.set(field.id, inp.value);
      inp.classList.toggle('is-filled', !!inp.value.trim());
      dirty = true;
      fit();
      onInput();
    });
    return inp;
  }

  function makeAnswerBox(field, onInput, inlineWrap = false) {
    const val = values.get(field.id) ?? '';
    const area = h('textarea', {
      class: `ws-answer-input${val.trim() ? ' is-filled' : ''}`,
      rows: '2',
      placeholder: field.label === 'Antwoord' ? 'Skryf jou antwoord hier…' : 'Write your answer here…',
      'aria-label': `${field.label} ${field.id + 1}`,
      dataset: { wsField: String(field.id) },
    });
    area.value = val;
    const grow = () => {
      area.style.height = 'auto';
      area.style.height = `${Math.max(54, area.scrollHeight)}px`;
    };
    area.addEventListener('input', () => {
      values.set(field.id, area.value);
      area.classList.toggle('is-filled', !!area.value.trim());
      dirty = true;
      grow();
      onInput();
    });
    requestAnimationFrame(grow);
    const tag = inlineWrap ? 'span' : 'div';
    return h(tag, { class: 'ws-answer-wrap' },
      h('label', { class: 'ws-answer-label' }, field.label || 'Answer'),
      area);
  }

  async function renderRichBlocks(root) {
    for (const fn of [renderMathIn, renderDiagramsIn, renderGraphsIn, renderMoleculesIn, renderSciIn]) {
      try {
        if (typeof fn === 'function') await fn(root);
      } catch {
        /* vendor lib optional / graceful fallback */
      }
    }
  }

  function render() {
    if (!pageHost || !ed) return;
    ensureWorksheetStyles();
    const md = typeof ed.getMarkdown === 'function' ? ed.getMarkdown() : '';
    parsed = parseWorksheet(md);
    values = new Map();
    for (const f of parsed.fields) values.set(f.id, f.initial || '');
    memoVisible = false;
    dirty = false;

    const fieldById = new Map(parsed.fields.map((f) => [f.id, f]));
    const total = parsed.fields.length;
    const progressEl = h('span', { class: 'ws-progress', role: 'status' });
    const updateProgress = () => {
      if (!total) {
        progressEl.textContent = parsed.hasMemo ? 'Read & check memo' : 'No blanks detected';
        return;
      }
      let answered = 0;
      for (const f of parsed.fields) {
        if (String(values.get(f.id) || '').trim()) answered++;
      }
      progressEl.textContent = `${answered} / ${total} answered`;
    };

    const memoSections = [];
    const syncMemoUi = () => {
      memoBtn.textContent = memoVisible ? 'Hide Memo' : 'Show Memo';
      memoBtn.classList.toggle('is-on', memoVisible);
      memoBtn.setAttribute('aria-pressed', String(memoVisible));
      for (const sec of memoSections) {
        sec.curtain.hidden = memoVisible;
        sec.content.hidden = !memoVisible;
      }
    };

    const memoBtn = h('button', {
      type: 'button',
      class: 'ws-btn ws-memo-toggle',
      disabled: !parsed.hasMemo,
      title: parsed.hasMemo ? 'Reveal or hide the Memo / Answer Key' : 'No memo section in this document',
      onclick: () => {
        if (!parsed.hasMemo) return;
        memoVisible = !memoVisible;
        syncMemoUi();
      },
    }, 'Show Memo');

    const clearBtn = h('button', {
      type: 'button',
      class: 'ws-btn ws-clear-btn',
      disabled: total === 0,
      title: 'Clear all typed answers in this worksheet',
      onclick: () => {
        if (!viewEl) return;
        for (const f of parsed.fields) values.set(f.id, '');
        for (const el of viewEl.querySelectorAll('.ws-inline-input, .ws-answer-input')) {
          el.value = '';
          el.classList.remove('is-filled');
        }
        dirty = true;
        updateProgress();
        toast('Worksheet answers cleared.');
      },
    }, 'Clear answers');

    const cancelBtn = h('button', {
      type: 'button',
      class: 'ws-btn ghost ws-cancel-btn',
      title: 'Exit Worksheet Mode without saving changes',
      onclick: () => exit({ save: false }),
    }, 'Cancel');

    const saveExitBtn = h('button', {
      type: 'button',
      class: 'ws-btn primary ws-save-exit-btn',
      onclick: () => exit({ save: true }),
    }, 'Save & Exit to Editor');

    const topBar = h('div', { class: 'ws-topbar', role: 'toolbar', 'aria-label': 'Worksheet Mode controls' },
      h('div', { class: 'ws-title-group' },
        h('span', { class: 'ws-badge' }, 'Worksheet Mode'),
        progressEl),
      h('div', { class: 'ws-bar-actions' }, memoBtn, clearBtn, cancelBtn, saveExitBtn));

    const body = h('div', { class: 'ws-body' });
    if (!total && !parsed.hasMemo) {
      body.append(h('p', { class: 'ws-empty-note' },
        'No blanks (___, [___], {{blank}}, or Answer:) or Memo sections were detected in this document.'));
    }

    const imgResolver = buildImageResolver();
    for (const chunk of parsed.chunks) {
      const chunkMd = chunk.lines.join('\n');
      if (!chunkMd.trim()) continue;
      const rendered = markdownToElement(chunkMd, imgResolver);
      if (chunk.memo) {
        const revealBtn = h('button', {
          type: 'button',
          class: 'ws-btn',
          onclick: () => { memoVisible = true; syncMemoUi(); },
        }, 'Show Memo');
        const curtain = h('div', { class: 'ws-memo-curtain' },
          h('span', {}, 'Memo / Answer Key hidden — try the questions first.'),
          revealBtn);
        const content = h('div', { class: 'ws-memo-content', hidden: true },
          h('span', { class: 'ws-memo-tag' }, 'Memo / Answer Key'),
          rendered);
        const wrap = h('section', { class: 'ws-memo-section', dataset: { memo: '1' } }, curtain, content);
        memoSections.push({ curtain, content });
        body.append(wrap);
      } else {
        hydrateMarkers(rendered, fieldById, updateProgress);
        body.append(rendered);
      }
    }

    const nextView = h('section', {
      class: 'desk-worksheet-view',
      role: 'region',
      'aria-label': 'Worksheet Mode',
    }, topBar, body);

    if (viewEl) viewEl.replaceWith(nextView);
    else pageHost.append(nextView);
    viewEl = nextView;

    updateProgress();
    syncMemoUi();
    renderRichBlocks(body);
  }

  function enter() {
    if (active || !pageHost || !ed) return false;
    const pm = getPmSurface();
    if (pm) {
      prevPmDisplay = pm.style.display;
      pm.style.display = 'none';
    }
    active = true;
    render();
    const firstInput = viewEl?.querySelector('.ws-inline-input, .ws-answer-input');
    if (firstInput) setTimeout(() => { try { firstInput.focus(); } catch {} }, 30);
    return true;
  }

  function exit({ save = false } = {}) {
    if (!active) return false;
    if (save && parsed && ed) {
      if (S?.locked) {
        toast('This document is locked — unlock it to save worksheet answers.', 'error');
      } else {
        const updated = serializeWorksheet(parsed, values);
        const currentMd = typeof ed.getMarkdown === 'function' ? ed.getMarkdown() : '';
        if (updated !== currentMd && typeof ed.setMarkdown === 'function') {
          ed.setMarkdown(updated);
          if (typeof saveSoon === 'function') saveSoon();
          toast('Worksheet answers saved to document.');
        }
      }
    }
    active = false;
    parsed = null;
    values = new Map();
    dirty = false;
    if (viewEl) {
      viewEl.remove();
      viewEl = null;
    }
    const pm = getPmSurface();
    if (pm) pm.style.display = prevPmDisplay;
    if (ed && typeof ed.focus === 'function') {
      try { ed.focus(); } catch {}
    }
    return true;
  }

  function toggle() {
    if (active) return exit({ save: dirty });
    return enter();
  }

  function refresh() {
    if (!active) return;
    if (S && !S.rel) {
      exit({ save: false });
      return;
    }
    render();
  }

  return {
    isActive: () => active,
    toggle,
    enter,
    exit,
    refresh,
  };
}
