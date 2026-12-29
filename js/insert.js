// Things to insert from the "/" list (lion, owner 24 Nov 2026: "all Sci, Math, Draw, and Graph that is NOT in mobile
// must go into mobile"): the desktop's starters and dialogs, made for a phone. Everything here is free and works
// offline; it only puts text (Markdown blocks the shared editor draws) into the document.
//   /diagram (Mermaid), /molecule, /circuit, /forces, /motiongraph, /drawgraph, /math (symbols, starters, tools),
//   /geometry and /tariff (CAPS tables), /science /chem /physics /periodic (the Science sheet with the periodic table),
//   /mathguide and /sciguide (the guides, read-only), /table (a new table).
// On Desktop viewports (>= 960px, hawk): /math, /science (/molecule), and /diagram open richer visual builders
// with live KaTeX, SmilesDrawer SVG, and Mermaid SVG previews while keeping phone (< 960px) flows 100% unchanged.
import { h, sheet, button, toast } from './util.js';
import {
  createEditor, DIAGRAM_STARTERS, MATH_STARTERS, GRAPH_STARTERS, MOTION_STARTERS, CIRCUIT_STARTERS, FORCES_STARTERS,
  findMolecules, MOLECULES, renderMath, renderMolecule, renderDiagramsIn,
} from '../vendor/kalamo-editor.js';
import { ELEMENTS, capsMass } from './elements.js';
import { CHEM_BUTTONS, PHYS_BUTTONS, UNIT_BUTTONS, pieceFor } from './scibuttons.js';
import { MATH_GUIDE_MD } from './mathguide.js';
import { SCI_GUIDE_MD } from './sciguide.js';
import { isDesktopViewport } from './desktop_shell.js';

// the desktop's palette (kalamo/static/js/mathui.js PALETTE_SYMBOLS)
/** The phone's keyboard goes down when a maths, science or drawing tool opens (it takes half the screen, and most of
 *  these tools are tapped, not typed); it comes back when a box to type in is tapped (lion test round, F3). */
export function keyboardDown() {
  const a = document.activeElement;
  if (a && a !== document.body && typeof a.blur === 'function') a.blur();
}

export const PALETTE = [
  ['a/b', '\\frac{a}{b}', 'Fraction'], ['x²', 'x^{2}', 'Power'], ['√x', '\\sqrt{x}', 'Square root'], ['ⁿ√x', '\\sqrt[n]{x}', 'Nth root'],
  ['θ', '\\theta', 'Theta'], ['α', '\\alpha', 'Alpha'], ['β', '\\beta', 'Beta'], ['π', '\\pi', 'Pi'], ['°', '^{\\circ}', 'Degree'],
  ['Â₁', '\\hat{A}_1', 'Angle hat'], ['∠', '\\angle ABC', 'Angle'], ['△', '\\triangle ABC', 'Triangle'], ['∥', '\\parallel', 'Parallel'],
  ['⟂', '\\perp', 'Perpendicular'], ['≡', '\\equiv', 'Congruent'], ['sin', '\\sin(\\theta)', 'Sine'], ['cos', '\\cos(\\theta)', 'Cosine'],
  ['tan', '\\tan(\\theta)', 'Tangent'], ['lim', '\\lim_{x \\to 0}', 'Limit'], ['dy/dx', '\\frac{dy}{dx}', 'Derivative'],
  ['∫', '\\int_{a}^{b}', 'Integral'], ['R', 'R\\ ', 'Rand (ZAR)'],
];

// Desktop Math Builder symbol palette tabs
const DESK_MATH_TABS = [
  {
    id: 'fractions',
    label: 'Fractions & Roots',
    items: [
      ['a/b', '\\frac{a}{b}', 'Fraction'],
      ['Display a/b', '\\dfrac{a}{b}', 'Display fraction'],
      ['√x', '\\sqrt{x}', 'Square root'],
      ['ⁿ√x', '\\sqrt[n]{x}', 'Nth root'],
      ['±', '\\pm ', 'Plus or minus'],
      ['∓', '\\mp ', 'Minus or plus'],
      ['×', '\\times ', 'Multiply'],
      ['÷', '\\div ', 'Divide'],
      ['·', '\\cdot ', 'Dot multiply'],
      ['≠', '\\neq ', 'Not equal'],
      ['≈', '\\approx ', 'Approximately equal'],
      ['≤', '\\leq ', 'Less than or equal'],
      ['≥', '\\geq ', 'Greater than or equal'],
      ['|x|', '\\left| x \\right|', 'Absolute value'],
      ['( )', '\\left( x \\right)', 'Sized brackets'],
      ['R', 'R\\ ', 'Rand (ZAR)'],
    ],
  },
  {
    id: 'powers',
    label: 'Powers & Greek',
    items: [
      ['x²', 'x^{2}', 'Squared'],
      ['xⁿ', 'x^{n}', 'Exponent'],
      ['xᵢ', 'x_{i}', 'Subscript'],
      ['×10ⁿ', '\\times 10^{n}', 'Scientific notation'],
      ['α', '\\alpha', 'Alpha'],
      ['β', '\\beta', 'Beta'],
      ['γ', '\\gamma', 'Gamma'],
      ['δ', '\\delta', 'Delta (lowercase)'],
      ['Δ', '\\Delta', 'Delta (uppercase)'],
      ['θ', '\\theta', 'Theta'],
      ['λ', '\\lambda', 'Lambda'],
      ['μ', '\\mu', 'Mu'],
      ['π', '\\pi', 'Pi'],
      ['σ', '\\sigma', 'Sigma'],
      ['φ', '\\phi', 'Phi'],
      ['ω', '\\omega', 'Omega (lowercase)'],
      ['Ω', '\\Omega', 'Ohm / Omega'],
      ['∞', '\\infty', 'Infinity'],
    ],
  },
  {
    id: 'calculus',
    label: 'Calculus & Algebra',
    items: [
      ['lim', '\\lim_{x \\to 0}', 'Limit'],
      ['dy/dx', '\\frac{dy}{dx}', 'First derivative'],
      ['d²y/dx²', '\\frac{d^2y}{dx^2}', 'Second derivative'],
      ['∂f/∂x', '\\frac{\\partial f}{\\partial x}', 'Partial derivative'],
      ['f′(x)', "f'(x)", 'Prime derivative'],
      ['∫', '\\int_{a}^{b} f(x)\\,dx', 'Definite integral'],
      ['Σ', '\\sum_{i=1}^{n}', 'Summation'],
      ['Π', '\\prod_{i=1}^{n}', 'Product'],
      ['sin', '\\sin(\\theta)', 'Sine'],
      ['cos', '\\cos(\\theta)', 'Cosine'],
      ['tan', '\\tan(\\theta)', 'Tangent'],
      ['log', '\\log_{a}(x)', 'Logarithm'],
      ['ln', '\\ln(x)', 'Natural log'],
      ['⇒', '\\Rightarrow ', 'Implies'],
      ['⇔', '\\Leftrightarrow ', 'If and only if'],
      ['∈', '\\in ', 'Element of'],
    ],
  },
  {
    id: 'geometry',
    label: 'Geometry & Matrices',
    items: [
      ['°', '^{\\circ}', 'Degrees'],
      ['Â₁', '\\hat{A}_1', 'Angle hat'],
      ['∠', '\\angle ABC', 'Angle'],
      ['△', '\\triangle ABC', 'Triangle'],
      ['∥', '\\parallel', 'Parallel'],
      ['⟂', '\\perp', 'Perpendicular'],
      ['≡', '\\equiv', 'Congruent'],
      ['∼', '\\sim', 'Similar'],
      ['v⃗', '\\vec{v}', 'Vector'],
      ['2×2 Matrix', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', '2x2 matrix'],
      ['3×3 Matrix', '\\begin{pmatrix} a & b & c \\\\ d & e & f \\\\ g & h & i \\end{pmatrix}', '3x3 matrix'],
      ['Determinant', '\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}', '2x2 determinant'],
      ['Piecewise', '\\begin{cases} x & x \\ge 0 \\\\ -x & x < 0 \\end{cases}', 'Piecewise cases'],
    ],
  },
];

// Desktop Molecule presets (SMILES + display names)
const DESK_MOL_PRESETS = [
  { name: 'Water', smiles: 'O', caption: 'H₂O' },
  { name: 'Ethanol', smiles: 'CCO', caption: 'C₂H₅OH' },
  { name: 'Benzene', smiles: 'c1ccccc1', caption: 'C₆H₆' },
  { name: 'Aspirin', smiles: 'CC(=O)Oc1ccccc1C(=O)O', caption: 'Acetylsalicylic acid' },
  { name: 'Glucose', smiles: 'OC[C@H]1OC(O)[C@H](O)[C@@H](O)[C@@H]1O', caption: 'C₆H₁₂O₆' },
  { name: 'Methane', smiles: 'C', caption: 'CH₄' },
  { name: 'Ethanoic acid', smiles: 'CC(=O)O', caption: 'CH₃COOH' },
  { name: 'Caffeine', smiles: 'Cn1cnc2c1c(=O)n(C)c(=O)n2C', caption: 'C₈H₁₀N₄O₂' },
];

// Desktop Diagram templates (extends DIAGRAM_STARTERS with Class & Pie Chart)
const DESK_DIAGRAM_TEMPLATES = [
  ...DIAGRAM_STARTERS.filter((s) => ['flowchart', 'sequence', 'timeline', 'mindmap'].includes(s.id)),
  {
    id: 'class',
    name: 'Class',
    hint: 'Classes, properties and inheritance',
    text: 'classDiagram\n    class Animal {\n        +String name\n        +speak()\n    }\n    class Dog {\n        +fetch()\n    }\n    Animal <|-- Dog',
  },
  {
    id: 'pie',
    name: 'Pie Chart',
    hint: 'Shares and percentages',
    text: 'pie showData\n    title Study Time Distribution\n    "Maths" : 35\n    "Science" : 30\n    "Languages" : 20\n    "History" : 15',
  },
  ...DIAGRAM_STARTERS.filter((s) => s.id === 'family'),
];

function ensureDeskStemStyles() {
  if (document.getElementById('desk-stem-styles')) return;
  const style = document.createElement('style');
  style.id = 'desk-stem-styles';
  style.textContent = `
body.is-desktop .sheet.desk-stem-modal {
  width: min(900px, 94vw);
  height: min(84vh, 760px);
  max-height: 90vh;
}
.desk-stem-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.desk-stem-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--line);
}
.desk-stem-tab {
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--line-strong);
  background: var(--bg);
  color: var(--muted);
  font: 550 .8125rem/1 var(--ui);
  cursor: pointer;
  transition: border-color .12s ease, background .12s ease, color .12s ease;
}
.desk-stem-tab:hover {
  border-color: var(--accent);
  color: var(--text);
}
.desk-stem-tab.on {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-ink);
}
.desk-stem-palette {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--bg);
}
.desk-stem-sym {
  min-width: 40px;
  height: 32px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--line-strong);
  background: var(--raised);
  color: var(--text);
  font: 500 .875rem/1 var(--serif);
  cursor: pointer;
}
.desk-stem-sym:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.desk-stem-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
}
.desk-stem-pane {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.desk-stem-pane-label {
  font: 600 .75rem/1.1 var(--ui);
  color: var(--muted);
  letter-spacing: .03em;
  text-transform: uppercase;
}
.desk-stem-code {
  flex: 1;
  min-height: 140px;
  font-family: ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace;
  font-size: .875rem;
  line-height: 1.5;
  padding: 10px 12px;
  border-radius: 10px;
  resize: vertical;
}
.desk-stem-diag-code {
  min-height: 270px;
}
.desk-stem-preview {
  flex: 1;
  min-height: 140px;
  margin: 0;
  padding: 14px;
  border-radius: 10px;
  border: 1px solid var(--line-strong);
  background: #ffffff;
  color: #111111;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
}
.desk-stem-diag-preview {
  min-height: 270px;
}
.desk-stem-preview svg {
  max-width: 100%;
  height: auto;
  display: block;
}
.desk-stem-starters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.desk-stem-chip {
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  background: var(--raised);
  color: var(--text);
  font: 500 .8rem/1 var(--ui);
  cursor: pointer;
}
.desk-stem-chip:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.desk-stem-chip.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}
.desk-stem-sci-groups {
  max-height: 205px;
  overflow-y: auto;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--bg);
}
.desk-stem-mol-row {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  gap: 8px;
}
.desk-stem-mol-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  max-height: 92px;
  overflow-y: auto;
  padding: 6px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--bg);
}
.desk-stem-error {
  color: #c5221f;
  font: 500 .82rem/1.4 var(--ui);
  white-space: pre-wrap;
  max-width: 100%;
}
.desk-stem-hint {
  margin: 0;
  font-size: .78rem;
  color: var(--muted);
}
`;
  document.head.append(style);
}

// the desktop's CAPS tables (mathui.js geometryProofTableMarkdown, tariffTableMarkdown)
export const GEOMETRY_TABLE = '| Statement | Reason |\n| :--- | :--- |\n| $\\hat{B}_1 = \\hat{D}_1$ | [ext $\\angle$ of cyclic quad] |\n| $AB \\parallel CD$ | [alt $\\angle$s equal] |\n';
export const TARIFF_TABLE = '| Tariff Step | Consumption (kL or kWh) | Rate (R/unit, excl. VAT) |\n| :--- | :--- | ---: |\n| Step 1 | 0 – 6 kL | R 0,00 (Free basic water) |\n| Step 2 | > 6 – 15 kL | R 18,50 |\n| Step 3 | > 15 – 30 kL | R 24,75 |\n| Step 4 | > 30 kL | R 32,10 |\n';

/** A list of starters ({id, name, hint}) in a sheet; onPick(starter). */
export function pickStarter(title, intro, starters, onPick, cls = '') {
  keyboardDown();
  const s = sheet({
    title, cls: `starter-sheet ${cls}`.trim(),
    body: h('div', { class: 'starter-list' }, intro ? h('p', { class: 'muted small' }, intro) : null,
      starters.map((st) => h('button', { type: 'button', class: 'item starter', dataset: { kind: st.id },
        onclick: () => { s.close('done'); onPick(st); } }, h('div', { class: 't' }, h('b', {}, st.name), st.hint ? h('span', {}, st.hint) : null)))),
  });
  return s;
}

/** Desktop Diagram & Flowchart Builder with starter templates + live Mermaid SVG preview. */
function openDesktopDiagramBuilder(ed) {
  ensureDeskStemStyles();
  const code = h('textarea', {
    class: 'field-input desk-stem-code desk-stem-diag-code',
    spellcheck: 'false',
    autocapitalize: 'off',
    'aria-label': 'Mermaid diagram source',
    placeholder: 'flowchart TD\n    A[Start] --> B[End]',
  });
  const preview = h('div', { class: 'desk-stem-preview desk-stem-diag-preview', 'aria-live': 'polite' },
    h('span', { class: 'muted small' }, 'Drawing preview…'));
  let activeId = DESK_DIAGRAM_TEMPLATES[0].id;
  const tplBtns = {};
  let seq = 0;
  let timer = null;

  const renderPreview = async () => {
    const src = code.value.trim();
    const n = ++seq;
    if (!src) {
      preview.replaceChildren(h('span', { class: 'muted small' }, 'Type Mermaid diagram syntax on the left to preview it here.'));
      return;
    }
    try {
      const tmp = h('div', {}, h('pre', { dataset: { params: 'mermaid' } }, src));
      await renderDiagramsIn(tmp);
      if (n !== seq) return;
      const drawn = tmp.querySelector('.print-diagram');
      const err = tmp.querySelector('.pm-diagram-error');
      if (drawn && drawn.firstChild) {
        preview.replaceChildren(drawn);
      } else if (err) {
        const msg = err.querySelector('pre')?.textContent || err.textContent || 'Check diagram syntax.';
        preview.replaceChildren(h('div', { class: 'desk-stem-error' }, msg));
      } else {
        preview.replaceChildren(h('span', { class: 'muted small' }, 'Live Mermaid preview unavailable — diagram text will still insert cleanly.'));
      }
    } catch {
      if (n !== seq) return;
      preview.replaceChildren(h('span', { class: 'muted small' }, 'Live Mermaid preview unavailable — diagram text will still insert cleanly.'));
    }
  };
  const scheduleRender = (immediate = false) => {
    clearTimeout(timer);
    if (immediate) renderPreview();
    else timer = setTimeout(renderPreview, 240);
  };

  const selectTemplate = (tpl) => {
    activeId = tpl.id;
    code.value = tpl.text;
    for (const [id, b] of Object.entries(tplBtns)) {
      b.classList.toggle('on', id === tpl.id);
      b.setAttribute('aria-pressed', String(id === tpl.id));
    }
    scheduleRender(true);
  };

  const insertNow = () => {
    const src = code.value.trim();
    if (!src) { code.focus(); return; }
    s.close('done');
    const exactStarter = DIAGRAM_STARTERS.find((st) => st.text.trim() === src);
    if (exactStarter && typeof ed.insertDiagram === 'function') {
      ed.insertDiagram(exactStarter.id);
    } else if (typeof ed.insertMarkdown === 'function') {
      ed.insertMarkdown(`\`\`\`mermaid\n${src}\n\`\`\``);
      if (typeof ed.focus === 'function') ed.focus();
    } else if (typeof ed.insertDiagram === 'function') {
      ed.insertDiagram(activeId);
    }
  };

  code.addEventListener('input', () => scheduleRender(false));
  code.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const a = code.selectionStart ?? code.value.length;
      const z = code.selectionEnd ?? a;
      code.setRangeText('    ', a, z, 'end');
      scheduleRender(false);
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      insertNow();
    }
  });

  const tplBar = h('div', { class: 'desk-stem-starters', role: 'group', 'aria-label': 'Diagram templates' },
    DESK_DIAGRAM_TEMPLATES.map((tpl) => (tplBtns[tpl.id] = h('button', {
      type: 'button',
      class: 'desk-stem-chip',
      dataset: { kind: tpl.id },
      title: tpl.hint || tpl.name,
      onclick: () => selectTemplate(tpl),
    }, tpl.name))));

  const s = sheet({
    title: 'Diagram & Flowchart Builder',
    tall: true,
    cls: 'starter-sheet desk-stem-modal desk-diagram-sheet',
    body: h('div', { class: 'desk-stem-wrap' },
      h('p', { class: 'desk-stem-hint' }, 'Pick a starter template or edit the Mermaid code below — the live SVG updates as you type.'),
      tplBar,
      h('div', { class: 'desk-stem-split' },
        h('div', { class: 'desk-stem-pane' },
          h('span', { class: 'desk-stem-pane-label' }, 'Mermaid source'),
          code),
        h('div', { class: 'desk-stem-pane' },
          h('span', { class: 'desk-stem-pane-label' }, 'Live preview'),
          preview))),
    actions: [
      button('Cancel', () => s.close('done'), 'ghost'),
      button('Insert diagram', insertNow, 'primary desk-diag-insert'),
    ],
    onClose: () => clearTimeout(timer),
  });

  selectTemplate(DESK_DIAGRAM_TEMPLATES[0]);
  setTimeout(() => { try { code.focus(); } catch {} }, 40);
  return s;
}

export const pickDiagram = (ed) => {
  if (isDesktopViewport()) return openDesktopDiagramBuilder(ed);
  return pickStarter('Diagram', 'Kalamo draws it from a few lines of text. Tap the drawing later to change the text.',
    DIAGRAM_STARTERS, (st) => ed.insertDiagram(st.id));
};
export const pickCircuit = (ed) => pickStarter('Circuit', 'An electric circuit, drawn from text (tap it later to change it).',
  CIRCUIT_STARTERS, (st) => ed.insertSci('circuit', st.id));
export const pickForces = (ed) => pickStarter('Forces / free-body', 'A force diagram, drawn from text (tap it later to change it).',
  FORCES_STARTERS, (st) => ed.insertSci('forces', st.id));
export const pickMotion = (ed) => pickStarter('Motion graph', 'x-t, v-t and a-t graphs, or practical data with a best-fit line.',
  MOTION_STARTERS, (st) => ed.insertGraph(st.id));
export const pickGraph = (ed) => pickStarter('Function graph', 'Kalamo plots the curve with its asymptotes and labelled points.',
  GRAPH_STARTERS, (st) => ed.insertGraph(st.id));

/** /molecule: type a name (ethanol, benzene…) or SMILES; the 55 built-in compounds are listed. */
export function pickMolecule(ed) {
  if (isDesktopViewport()) return pickScience(ed, { tab: 'molecule' });
  keyboardDown();
  const q = h('input', { type: 'search', class: 'field-input mol-q', placeholder: 'Name (ethanol) or SMILES (CCO)', 'aria-label': 'Molecule', autocomplete: 'off', spellcheck: 'false' });
  const list = h('div', { class: 'starter-list mol-list' });
  const put = (text) => { s.close('done'); ed.insertMolecule(text); };
  const show = () => {
    const t = q.value.trim();
    const hits = t ? findMolecules(t) : MOLECULES;
    list.replaceChildren(...hits.slice(0, 80).map((m) => h('button', { type: 'button', class: 'item starter', dataset: { kind: m.name }, onclick: () => put(m.name) },
      h('div', { class: 't' }, h('b', {}, m.name), h('span', {}, [m.group, m.smiles].filter(Boolean).join(' · '))))));
    if (t && !hits.length) list.append(h('p', { class: 'muted small' }, 'Not in the list: Insert puts it in as SMILES.'));
  };
  q.addEventListener('input', show);
  const s = sheet({
    title: 'Molecule', tall: true, cls: 'starter-sheet',
    body: h('div', {}, q, list),
    actions: [button('Cancel', () => s.close('done'), 'ghost'), button('Insert', () => { const t = q.value.trim(); if (t) put(t); else q.focus(); }, 'primary')],
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const t = q.value.trim(); if (t) put(t); } });
  show();
  return s;
}

/** Live formula preview (KaTeX), shared by the Math and Science sheets. */
function previewer(box, preview) {
  let seq = 0;
  return async () => {
    const src = box.value.trim();
    const n = ++seq;
    if (!src) { preview.replaceChildren(h('span', { class: 'muted' }, 'The formula shows here as you build it…')); return; }
    try {
      const r = await renderMath(src, { displayMode: true });
      if (n !== seq) return;
      if (r.error) preview.replaceChildren(h('span', { class: 'sci-error' }, 'Not finished or not valid yet: ' + r.error));
      else preview.innerHTML = r.html;   // KaTeX's own output (it escapes what it is given)
    } catch (e) { preview.replaceChildren(h('span', { class: 'muted' }, 'No preview')); }
  };
}
function insertPiece(box, item) {
  const a = box.selectionStart ?? box.value.length, z = box.selectionEnd ?? a;
  const { text, caret } = pieceFor(item, box.value, a);
  box.setRangeText(text, a, z, 'end');
  box.selectionStart = box.selectionEnd = a + caret;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.focus();
}

/** Desktop Maths Equation Builder: tabbed symbol palette + live KaTeX preview + starters. */
function openDesktopMathBuilder(ed, tools = {}) {
  ensureDeskStemStyles();
  const box = h('textarea', {
    class: 'field-input mono math-compose desk-stem-code',
    rows: 4,
    spellcheck: 'false',
    autocapitalize: 'off',
    'aria-label': 'Formula (LaTeX)',
    placeholder: 'Type LaTeX or click symbols above: x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
  });
  const preview = h('div', { class: 'sci-preview desk-stem-preview', 'aria-live': 'polite' });
  const update = previewer(box, preview);
  box.addEventListener('input', update);

  const tabBtns = {};
  const panels = {};
  for (const tab of DESK_MATH_TABS) {
    panels[tab.id] = h('div', { class: 'desk-stem-palette', dataset: { tab: tab.id } },
      tab.items.map(([disp, latex, title]) => h('button', {
        type: 'button',
        class: 'desk-stem-sym pal',
        title: `${title} (${latex})`,
        'aria-label': title,
        onmousedown: (e) => e.preventDefault(),
        onclick: () => insertPiece(box, { kind: 'math', frag: latex }),
      }, disp)));
  }
  const showTab = (id) => {
    for (const [k, p] of Object.entries(panels)) p.hidden = k !== id;
    for (const [k, b] of Object.entries(tabBtns)) {
      b.classList.toggle('on', k === id);
      b.setAttribute('aria-selected', String(k === id));
    }
  };
  const tabBar = h('div', { class: 'desk-stem-tabs', role: 'tablist', 'aria-label': 'Symbol categories' },
    DESK_MATH_TABS.map((tab) => (tabBtns[tab.id] = h('button', {
      type: 'button',
      role: 'tab',
      class: 'desk-stem-tab',
      dataset: { tab: tab.id },
      onclick: () => showTab(tab.id),
    }, tab.label))));

  const take = (block) => {
    const v = box.value.trim();
    if (!v) { box.focus(); return; }
    s.close('done');
    if (block) ed.insertMath(v); else ed.insertMathInline(v);
  };
  box.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      take(true);
    }
  });

  const tool = (label, fn, cls) => (fn ? h('button', { type: 'button', class: `btn small ${cls}`, onclick: () => { s.close('done'); fn(); } }, label) : null);
  const toolsRow = [
    tool('🎙️ Dictate', tools.dictate, 'math-dictate'),
    tool('📈 Graph', tools.graph, 'math-graph'),
    tool('⚗️ Science', tools.science, 'math-science'),
    tool('📐 Geometry table', tools.geometry, 'math-geometry'),
    tool('📊 Tariff table', tools.tariff, 'math-tariff'),
    tool('📖 Guide', tools.guide, 'math-guide'),
  ].filter(Boolean);

  const startersBar = h('div', { class: 'desk-stem-starters', role: 'group', 'aria-label': 'Equation starters' },
    MATH_STARTERS.map((st) => h('button', {
      type: 'button',
      class: 'desk-stem-chip',
      dataset: { kind: st.id },
      title: st.hint || st.name,
      onclick: () => {
        box.value = st.text;
        update();
        box.focus();
      },
    }, st.name.replace(/\s*\([^)]*\)$/, ''))));

  const s = sheet({
    title: 'Maths Equation Builder',
    tall: true,
    cls: 'math-sheet desk-stem-modal',
    body: h('div', { class: 'desk-stem-wrap' },
      toolsRow.length ? h('div', { class: 'math-tools' }, toolsRow) : null,
      tabBar,
      h('div', {}, Object.values(panels)),
      h('div', { class: 'desk-stem-split' },
        h('div', { class: 'desk-stem-pane' },
          h('span', { class: 'desk-stem-pane-label' }, 'LaTeX formula'),
          box),
        h('div', { class: 'desk-stem-pane' },
          h('span', { class: 'desk-stem-pane-label' }, 'Live KaTeX preview'),
          preview)),
      h('div', { class: 'desk-stem-pane' },
        h('span', { class: 'desk-stem-pane-label' }, 'Quick starters (click to load & customise)'),
        startersBar)),
    actions: [
      button('Cancel', () => s.close('done'), 'ghost'),
      button('Insert inline ($…$)', () => take(false), 'math-inline'),
      button('Insert block ($$…$$)', () => take(true), 'primary math-block'),
    ],
  });
  showTab(DESK_MATH_TABS[0].id);
  update();
  setTimeout(() => { try { box.focus(); } catch {} }, 40);
  return s;
}

/**
 * /math: the symbol palette builds a formula in a box (with a live preview), the starters go in as formula blocks,
 * and buttons open Dictate, the function graph, Science, the CAPS tables and the guide.
 * tools: { dictate(), graph(), science(), geometry(), tariff(), guide() }
 */
export function pickMath(ed, tools = {}) {
  if (isDesktopViewport()) return openDesktopMathBuilder(ed, tools);
  keyboardDown();
  const box = h('textarea', { class: 'field-input mono math-compose', rows: 2, spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Formula (LaTeX)', placeholder: 'Tap the symbols, or type LaTeX: x^2 + \\frac{1}{2}' });
  const preview = h('div', { class: 'sci-preview', 'aria-live': 'polite' });
  const update = previewer(box, preview);
  box.addEventListener('input', update);
  const take = (block) => {
    const v = box.value.trim();
    if (!v) { box.focus(); return; }
    s.close('done');
    if (block) ed.insertMath(v);
    else ed.insertMathInline(v);
  };
  const tool = (label, fn, cls) => (fn ? h('button', { type: 'button', class: `btn small ${cls}`, onclick: () => { s.close('done'); fn(); } }, label) : null);
  const s = sheet({
    title: 'Math', tall: true, cls: 'math-sheet',
    body: h('div', {},
      h('div', { class: 'math-tools' },
        tool('🎙️ Dictate', tools.dictate, 'math-dictate'), tool('📈 Graph', tools.graph, 'math-graph'), tool('⚗️ Science', tools.science, 'math-science'),
        tool('📐 Geometry table', tools.geometry, 'math-geometry'), tool('📊 Tariff table', tools.tariff, 'math-tariff'), tool('📖 Guide', tools.guide, 'math-guide')),
      h('div', { class: 'math-palette' }, PALETTE.map(([disp, latex, title]) => h('button', { type: 'button', class: 'btn small pal', title, 'aria-label': title,
        onmousedown: (e) => e.preventDefault(), onclick: () => insertPiece(box, { kind: 'math', frag: latex }) }, disp))),
      box, preview,
      h('h3', { class: 'small-head' }, 'Starters (algebra, trig, geometry, Maths Lit, calculus)'),
      h('div', { class: 'starter-list' }, MATH_STARTERS.map((st) => h('button', { type: 'button', class: 'item starter', dataset: { kind: st.id },
        onclick: () => { s.close('done'); ed.insertMath(st.id); } }, h('div', { class: 't' }, h('b', {}, st.name), h('span', {}, st.hint)))))),
    actions: [button('Insert in the line ($)', () => take(false), 'math-inline'), button('Insert as a block ($$)', () => take(true), 'primary math-block')],
  });
  update();
  return s;
}

const SCI_TABS = [['chemistry', 'Chemistry'], ['physics', 'Physics'], ['units', 'Units'], ['table', 'Periodic table']];
const DESK_SCI_TABS = [
  ['chemistry', 'Chemistry Equation'],
  ['molecule', 'Molecule Structure'],
  ['physics', 'Physics Units & Constants'],
  ['table', 'Periodic Table'],
];

/** The periodic table: 118 elements in an 18-column grid (scrolls sideways on a phone). onPick(element). */
export function periodicTable(onPick) {
  keyboardDown();
  return h('div', { class: 'pt-wrap' },
    h('div', { class: 'pt-grid', role: 'group', 'aria-label': 'Periodic table' },
      ELEMENTS.map((e) => h('button', { type: 'button', class: 'pt-cell pt-r' + e.row, dataset: { z: String(e.z), symbol: e.symbol },
        style: { gridColumn: String(e.col), gridRow: String(e.row >= 8 ? e.row + 1 : e.row) },
        'aria-label': `${e.name}, ${e.symbol}, atomic number ${e.z}, mass ${capsMass(e)}`,
        onmousedown: (ev) => ev.preventDefault(), onclick: () => onPick(e) },
      h('span', { class: 'pt-z' }, String(e.z)), h('strong', { class: 'pt-sym' }, e.symbol), h('span', { class: 'pt-mass' }, capsMass(e)))),
      h('div', { class: 'pt-gap', style: { gridColumn: '1 / -1', gridRow: '8' } })),
    h('p', { class: 'muted small' }, 'Tap an element: inside \\ce{…} its symbol goes into the formula. Masses as on the CAPS data sheet. Swipe sideways for the rest of the table.'));
}

/** Desktop Science & Molecule Builder: Chemistry (\ce{}), Molecule (SMILES + SmilesDrawer SVG), Physics Units & Constants, Periodic Table. */
function openDesktopScienceBuilder(ed, opts = {}) {
  ensureDeskStemStyles();
  const box = h('textarea', {
    class: 'field-input mono sci-compose desk-stem-code',
    rows: 3,
    spellcheck: 'false',
    autocapitalize: 'off',
    'aria-label': 'Formula (LaTeX / mhchem)',
    placeholder: '\\ce{2H2 + O2 -> 2H2O} or g = \\pu{9,8 m.s^-2}',
  });
  const formulaPreview = h('div', { class: 'sci-preview desk-stem-preview', 'aria-live': 'polite' });
  const updateFormula = previewer(box, formulaPreview);
  box.addEventListener('input', updateFormula);

  const formulaSplit = h('div', { class: 'desk-stem-split' },
    h('div', { class: 'desk-stem-pane' },
      h('span', { class: 'desk-stem-pane-label' }, 'Equation / Formula (\\ce{} / \\pu{})'),
      box),
    h('div', { class: 'desk-stem-pane' },
      h('span', { class: 'desk-stem-pane-label' }, 'Live KaTeX / mhchem preview'),
      formulaPreview));

  // Molecule Structure tab (SMILES + SmilesDrawer live SVG preview + common presets)
  const molSmiles = h('input', {
    type: 'text',
    class: 'field-input mono mol-smiles-input',
    placeholder: 'SMILES (e.g. CCO for Ethanol, c1ccccc1 for Benzene)',
    'aria-label': 'Molecule SMILES',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const molName = h('input', {
    type: 'text',
    class: 'field-input mol-name-input',
    placeholder: 'Optional label (e.g. Ethanol)',
    'aria-label': 'Molecule name',
    autocomplete: 'off',
  });
  const molSearch = h('input', {
    type: 'search',
    class: 'field-input mol-q',
    placeholder: 'Search 55 built-in CAPS molecules (e.g. ethanol, glucose, benzene)…',
    'aria-label': 'Search built-in molecules',
    autocomplete: 'off',
  });
  const molHits = h('div', { class: 'desk-stem-mol-list' });
  const molPreview = h('div', { class: 'desk-stem-preview desk-stem-mol-svg', 'aria-live': 'polite' },
    h('span', { class: 'muted small' }, 'Pick a preset or type SMILES to preview structure…'));

  const buildMoleculeBlock = () => {
    const sm = molSmiles.value.trim();
    const nm = molName.value.trim();
    if (!sm && !nm) return '';
    return [sm, nm ? `name: ${nm}` : ''].filter(Boolean).join('\n');
  };

  let molSeq = 0;
  let molTimer = null;
  const renderMolPreview = async () => {
    const src = buildMoleculeBlock();
    const n = ++molSeq;
    if (!src) {
      molPreview.replaceChildren(h('span', { class: 'muted small' }, 'Pick a preset or type SMILES to preview structure…'));
      return;
    }
    try {
      const res = await renderMolecule(src);
      if (n !== molSeq) return;
      if (res && res.svg) {
        molPreview.innerHTML = res.svg;
      } else if (res && res.error) {
        molPreview.replaceChildren(h('div', { class: 'desk-stem-error' }, res.error));
      } else {
        molPreview.replaceChildren(h('span', { class: 'muted small' }, 'Molecule preview unavailable — SMILES will still insert cleanly.'));
      }
    } catch {
      if (n !== molSeq) return;
      molPreview.replaceChildren(h('span', { class: 'muted small' }, 'Molecule preview unavailable — SMILES will still insert cleanly.'));
    }
  };
  const scheduleMol = (immediate = false) => {
    clearTimeout(molTimer);
    if (immediate) renderMolPreview();
    else molTimer = setTimeout(renderMolPreview, 180);
  };
  const applyPreset = (item) => {
    molSmiles.value = item.smiles || '';
    molName.value = item.name || '';
    scheduleMol(true);
  };
  const drawMolSearch = () => {
    const t = molSearch.value.trim();
    const list = (t ? findMolecules(t) : MOLECULES).slice(0, 24);
    molHits.replaceChildren(...list.map((m) => h('button', {
      type: 'button',
      class: 'desk-stem-chip',
      title: `${m.name} (${m.smiles})`,
      onclick: () => applyPreset(m),
    }, m.name)));
    if (!list.length) molHits.append(h('span', { class: 'muted small' }, 'No built-in match — enter any SMILES directly below.'));
  };
  molSearch.addEventListener('input', drawMolSearch);
  molSmiles.addEventListener('input', () => scheduleMol(false));
  molName.addEventListener('input', () => scheduleMol(false));

  const presetBar = h('div', { class: 'desk-stem-starters', role: 'group', 'aria-label': 'Common molecule presets' },
    DESK_MOL_PRESETS.map((p) => h('button', {
      type: 'button',
      class: 'desk-stem-chip',
      title: `${p.name} — ${p.smiles} (${p.caption})`,
      onclick: () => applyPreset(p),
    }, p.name)));

  const groups = (gs) => gs.map((g) => h('div', { class: 'sci-group' }, h('div', { class: 'sci-group-name' }, g.group),
    h('div', { class: 'sci-buttons' }, g.items.map((it) => h('button', {
      type: 'button',
      class: 'btn small sci-btn',
      title: it.title,
      'aria-label': it.title,
      dataset: { frag: it.frag, kind: it.kind },
      onmousedown: (e) => e.preventDefault(),
      onclick: () => insertPiece(box, it),
    }, it.disp)))));

  const panels = {
    chemistry: h('div', { class: 'sci-panel desk-stem-sci-groups', dataset: { tab: 'chemistry' } }, groups(CHEM_BUTTONS)),
    molecule: h('div', { class: 'sci-panel desk-stem-wrap', dataset: { tab: 'molecule' } },
      h('span', { class: 'desk-stem-pane-label' }, 'Common presets'),
      presetBar,
      molSearch,
      molHits,
      h('div', { class: 'desk-stem-split' },
        h('div', { class: 'desk-stem-pane' },
          h('span', { class: 'desk-stem-pane-label' }, 'SMILES & Name'),
          molSmiles,
          molName,
          h('p', { class: 'desk-stem-hint' }, 'Powered by SmilesDrawer (offline). Inserts a ```molecule block.')),
        h('div', { class: 'desk-stem-pane' },
          h('span', { class: 'desk-stem-pane-label' }, 'Live structure preview (SVG)'),
          molPreview))),
    physics: h('div', { class: 'sci-panel desk-stem-sci-groups', dataset: { tab: 'physics' } },
      groups(PHYS_BUTTONS),
      groups(UNIT_BUTTONS)),
    table: h('div', { class: 'sci-panel', dataset: { tab: 'table' } },
      periodicTable((e) => insertPiece(box, { kind: 'element', frag: e.symbol }))),
  };

  let currentTab = 'chemistry';
  const tabs = {};
  const btnInline = button('Insert inline ($…$)', () => takeFormula(false), 'sci-inline');
  const btnBlock = button('Insert block ($$…$$)', () => takeFormula(true), 'primary sci-block');
  const btnInsertMol = button('Insert molecule', () => takeMolecule(), 'primary mol-insert-btn');

  const show = (k) => {
    currentTab = k;
    for (const [key, p] of Object.entries(panels)) p.hidden = key !== k;
    for (const [key, b] of Object.entries(tabs)) {
      b.classList.toggle('on', key === k);
      b.setAttribute('aria-selected', String(key === k));
    }
    const isMol = k === 'molecule';
    formulaSplit.hidden = isMol;
    btnInline.hidden = isMol;
    btnBlock.hidden = isMol;
    btnInsertMol.hidden = !isMol;
    if (isMol && !molSmiles.value.trim()) applyPreset(DESK_MOL_PRESETS[1]); // Ethanol starter preview
  };

  const tablist = h('div', { class: 'desk-stem-tabs sci-tabs', role: 'tablist' },
    DESK_SCI_TABS.map(([k, label]) => (tabs[k] = h('button', {
      type: 'button',
      role: 'tab',
      class: 'desk-stem-tab sci-tab',
      dataset: { tab: k },
      onclick: () => show(k),
    }, label))));

  const takeFormula = (block) => {
    const v = box.value.trim();
    if (!v) { box.focus(); return; }
    s.close('done');
    if (block) ed.insertMath(v); else ed.insertMathInline(v);
  };
  const takeMolecule = () => {
    const src = buildMoleculeBlock();
    if (!src) { molSmiles.focus(); return; }
    s.close('done');
    ed.insertMolecule(src);
  };
  box.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      takeFormula(true);
    }
  });
  molSmiles.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); takeMolecule(); }
  });

  const tool = (label, fn, cls) => (fn ? h('button', { type: 'button', class: `btn small ${cls}`, onclick: () => { s.close('done'); fn(); } }, label) : null);
  const toolsRow = [
    tool('🎙️ Dictate', opts.dictate, 'sci-dictate'),
    tool('📖 Science guide', opts.guide, 'sci-guide'),
  ].filter(Boolean);

  const s = sheet({
    title: 'Science & Molecule Builder',
    tall: true,
    cls: 'sci-sheet desk-stem-modal',
    body: h('div', { class: 'desk-stem-wrap' },
      toolsRow.length ? h('div', { class: 'math-tools' }, toolsRow) : null,
      tablist,
      h('div', {}, Object.values(panels)),
      formulaSplit),
    actions: [
      button('Cancel', () => s.close('done'), 'ghost'),
      btnInline,
      btnBlock,
      btnInsertMol,
    ],
    onClose: () => clearTimeout(molTimer),
  });

  drawMolSearch();
  const initialTab = opts.tab === 'units' ? 'physics'
    : DESK_SCI_TABS.some(([k]) => k === opts.tab) ? opts.tab : 'chemistry';
  show(initialTab);
  updateFormula();
  return s;
}

/**
 * /science (/chem, /physics, /periodic): buttons build a formula in a box with a live preview, then it goes in as
 * $…$ or $$…$$. opts: { tab, dictate(), guide() }
 */
export function pickScience(ed, opts = {}) {
  if (isDesktopViewport()) return openDesktopScienceBuilder(ed, opts);
  keyboardDown();
  const box = h('textarea', { class: 'field-input mono sci-compose', rows: 2, spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Formula (LaTeX)', placeholder: '\\ce{2H2 + O2 -> 2H2O} or g = \\pu{9,8 m.s^-2}' });
  const preview = h('div', { class: 'sci-preview', 'aria-live': 'polite' });
  const update = previewer(box, preview);
  box.addEventListener('input', update);
  const groups = (gs) => gs.map((g) => h('div', { class: 'sci-group' }, h('div', { class: 'sci-group-name' }, g.group),
    h('div', { class: 'sci-buttons' }, g.items.map((it) => h('button', { type: 'button', class: 'btn small sci-btn', title: it.title, 'aria-label': it.title,
      dataset: { frag: it.frag, kind: it.kind }, onmousedown: (e) => e.preventDefault(), onclick: () => insertPiece(box, it) }, it.disp)))));
  const panels = {
    chemistry: h('div', { class: 'sci-panel', dataset: { tab: 'chemistry' } }, groups(CHEM_BUTTONS)),
    physics: h('div', { class: 'sci-panel', dataset: { tab: 'physics' } }, groups(PHYS_BUTTONS)),
    units: h('div', { class: 'sci-panel', dataset: { tab: 'units' } }, groups(UNIT_BUTTONS)),
    table: h('div', { class: 'sci-panel', dataset: { tab: 'table' } }, periodicTable((e) => insertPiece(box, { kind: 'element', frag: e.symbol }))),
  };
  const tabs = {};
  const show = (k) => {
    for (const [key, p] of Object.entries(panels)) p.hidden = key !== k;
    for (const [key, b] of Object.entries(tabs)) { b.classList.toggle('on', key === k); b.setAttribute('aria-selected', String(key === k)); }
  };
  const tablist = h('div', { class: 'seg sci-tabs', role: 'tablist' }, SCI_TABS.map(([k, label]) => (tabs[k] = h('button', { type: 'button', role: 'tab', class: 'sci-tab', dataset: { tab: k }, onclick: () => show(k) }, label))));
  const take = (block) => {
    const v = box.value.trim();
    if (!v) { box.focus(); return; }
    s.close('done');
    if (block) ed.insertMathTemplate(v, { mode: 'block', domain: 'science' });
    else ed.insertMathInline(v);
  };
  const tool = (label, fn, cls) => (fn ? h('button', { type: 'button', class: `btn small ${cls}`, onclick: () => { s.close('done'); fn(); } }, label) : null);
  const s = sheet({
    title: 'Science: chemistry & physics', tall: true, cls: 'sci-sheet',
    body: h('div', {},
      h('div', { class: 'math-tools' }, tool('🎙️ Dictate', opts.dictate, 'sci-dictate'), tool('📖 Science guide', opts.guide, 'sci-guide')),
      tablist, h('div', { class: 'sci-panels' }, Object.values(panels)), box, preview),
    actions: [button('Insert in the line ($)', () => take(false), 'sci-inline'), button('Insert as a block ($$)', () => take(true), 'primary sci-block')],
  });
  show(SCI_TABS.some(([k]) => k === opts.tab) ? opts.tab : 'chemistry');
  update();
  return s;
}

/** /mathguide and /sciguide: the desktop's guide, drawn (formulas too) and read-only, in a tall sheet. */
export function openGuide(which) {
  keyboardDown();
  const md = which === 'sci' ? SCI_GUIDE_MD : MATH_GUIDE_MD;
  const host = h('div', { class: 'guide-host' });
  const s = sheet({ title: which === 'sci' ? 'Physical Sciences guide' : 'Maths & LaTeX guide', tall: true, cls: 'guide-sheet',
    body: host, onClose: () => { try { ed.destroy(); } catch (e) { /* gone */ } } });
  const ed = createEditor(host, { label: 'Guide' });
  ed.setMarkdown(md);
  ed.setEditable(false);
  return s;
}

/** /table: a new table at the cursor (3 × 3 with a header row, the editor's own command). */
export function insertTable(ed) {
  if (ed.active().inTable) { toast('The cursor is already in a table.'); return false; }
  return ed.exec('table');
}
