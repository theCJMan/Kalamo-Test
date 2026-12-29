// Client-side Microsoft Word (.docx) exporter in pure browser JS.
// Uses makeZip from ./zip.js to build a valid OOXML archive with no external dependencies.
import { makeZip } from './zip.js';

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
  + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const BAD_XML = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g;

const RULE_RE = /^[ \t]*(?:\*[ \t]*){3,}$|^[ \t]*(?:-[ \t]*){3,}$|^[ \t]*(?:_[ \t]*){3,}$/;
const PAGEBREAK_RE = /^\s*(?:<div\s+class\s*=\s*["']page-break["']\s*(?:\/>|>\s*<\/div>)|---\s*pagebreak\s*---|<!--\s*pagebreak\s*-->)\s*$/i;
const DIV_ALIGN_SINGLE_RE = /^\s*<(?:div|p)\s+align\s*=\s*["']?(center|right|justify)["']?\s*>([\s\S]*?)<\/(?:div|p)>\s*$/i;
const DIV_ALIGN_OPEN_RE = /^\s*<div\s+align\s*=\s*["']?(center|right|justify)["']?\s*>\s*$/i;
const DIV_CLOSE_RE = /^\s*<\/div>\s*$/i;
const HEADING_RE = /^(#{1,6})\s+(.*?)(?:\s+#+\s*)?$/;
const BULLET_RE = /^(\s*)[-+*]\s+(.*)$/;
const ORDERED_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$|^\s*\|\s*:?-{3,}:?\s*\|\s*$/;

function escXml(s) {
  return String(s ?? '')
    .replace(BAD_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAligns(sepLine) {
  return splitTableRow(sepLine).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function isBlockStart(lines, idx) {
  const line = lines[idx];
  if (!line.trim()) return true;
  if (PAGEBREAK_RE.test(line) || RULE_RE.test(line)) return true;
  if (FENCE_RE.test(line) || HEADING_RE.test(line)) return true;
  if (QUOTE_RE.test(line) || BULLET_RE.test(line) || ORDERED_RE.test(line)) return true;
  if (DIV_ALIGN_SINGLE_RE.test(line) || DIV_ALIGN_OPEN_RE.test(line) || DIV_CLOSE_RE.test(line)) return true;
  if (line.includes('|') && idx + 1 < lines.length && TABLE_SEP_RE.test(lines[idx + 1])) return true;
  return false;
}

function parseMarkdown(md, inheritedAlign = '') {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Page break
    if (PAGEBREAK_RE.test(line)) {
      blocks.push({ type: 'pagebreak' });
      i++;
      continue;
    }

    // Single-line aligned block: <div align="center">...</div> or <p align="...">...</p>
    const singleAlign = DIV_ALIGN_SINGLE_RE.exec(line);
    if (singleAlign) {
      const al = singleAlign[1].toLowerCase();
      const inner = singleAlign[2].trim();
      if (inner) {
        const sub = parseMarkdown(inner, al);
        blocks.push(...sub);
      }
      i++;
      continue;
    }

    // Multi-line aligned block: <div align="center"> ... </div>
    const openAlign = DIV_ALIGN_OPEN_RE.exec(line);
    if (openAlign) {
      const al = openAlign[1].toLowerCase();
      const innerLines = [];
      i++;
      while (i < lines.length && !DIV_CLOSE_RE.test(lines[i])) {
        innerLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && DIV_CLOSE_RE.test(lines[i])) i++;
      blocks.push(...parseMarkdown(innerLines.join('\n'), al));
      continue;
    }

    if (DIV_CLOSE_RE.test(line)) { i++; continue; }

    // Fenced code block
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const len = fence[1].length;
      const codeLines = [];
      i++;
      while (i < lines.length) {
        const closeRe = new RegExp(`^\\s*${marker}{${len},}\\s*$`);
        if (closeRe.test(lines[i])) { i++; break; }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: 'code', text: codeLines.join('\n') });
      continue;
    }

    // Heading
    const hMatch = HEADING_RE.exec(line);
    if (hMatch) {
      blocks.push({ type: 'heading', level: hMatch[1].length, text: hMatch[2].trim(), align: inheritedAlign });
      i++;
      continue;
    }

    // Horizontal rule
    if (RULE_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Markdown table
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      const aligns = parseTableAligns(lines[i + 1]);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !isBlockStart(lines, i)) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, aligns, rows, align: inheritedAlign });
      continue;
    }

    // Blockquote
    if (QUOTE_RE.test(line)) {
      const qLines = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        qLines.push(QUOTE_RE.exec(lines[i])[1]);
        i++;
      }
      const qBlocks = parseMarkdown(qLines.join('\n'), inheritedAlign);
      blocks.push({ type: 'blockquote', blocks: qBlocks });
      continue;
    }

    // Bullet or ordered list
    const bMatch = BULLET_RE.exec(line);
    const oMatch = !bMatch ? ORDERED_RE.exec(line) : null;
    if (bMatch || oMatch) {
      const ordered = Boolean(oMatch);
      const items = [];
      while (i < lines.length) {
        const bm = BULLET_RE.exec(lines[i]);
        const om = !bm ? ORDERED_RE.exec(lines[i]) : null;
        if (ordered && om) {
          items.push({
            level: Math.min(8, Math.floor(om[1].replace(/\t/g, '  ').length / 2)),
            start: parseInt(om[2], 10) || 1,
            text: om[3].trim(),
          });
          i++;
        } else if (!ordered && bm) {
          items.push({
            level: Math.min(8, Math.floor(bm[1].replace(/\t/g, '  ').length / 2)),
            start: 1,
            text: bm[2].trim(),
          });
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered, items, align: inheritedAlign });
      continue;
    }

    // Paragraph: collect contiguous non-block lines
    const pLines = [];
    while (i < lines.length && lines[i].trim() && (pLines.length === 0 || !isBlockStart(lines, i))) {
      pLines.push(lines[i]);
      i++;
    }
    const text = pLines
      .map((l, idx) => {
        if (idx === pLines.length - 1) return l.trim();
        if (/(?: {2}|\\)$/.test(l)) return l.replace(/(?: {2}|\\)$/, '').trim() + '<br/>';
        return l.trim() + ' ';
      })
      .join('');
    if (text.trim()) {
      blocks.push({ type: 'paragraph', text, align: inheritedAlign });
    }
  }

  return blocks;
}

function parseInline(text, style = {}) {
  const runs = [];
  const pushText = (s, st = style) => {
    if (!s) return;
    const prev = runs[runs.length - 1];
    if (prev && !prev.br
      && Boolean(prev.b) === Boolean(st.b)
      && Boolean(prev.i) === Boolean(st.i)
      && Boolean(prev.u) === Boolean(st.u)
      && Boolean(prev.s) === Boolean(st.s)
      && Boolean(prev.code) === Boolean(st.code)
      && (prev.link || '') === (st.link || '')) {
      prev.text += s;
    } else {
      runs.push({
        text: s,
        b: Boolean(st.b),
        i: Boolean(st.i),
        u: Boolean(st.u),
        s: Boolean(st.s),
        code: Boolean(st.code),
        link: st.link || null,
      });
    }
  };

  let i = 0;
  const n = text.length;
  while (i < n) {
    // Backslash escape
    if (text[i] === '\\' && i + 1 < n && /[\\`*_{}[\]()#+\-.!<>~|]/.test(text[i + 1])) {
      pushText(text[i + 1]);
      i += 2;
      continue;
    }

    // Line break tag
    const brMatch = /^<br\s*\/?>/i.exec(text.slice(i));
    if (brMatch) {
      runs.push({ br: true });
      i += brMatch[0].length;
      continue;
    }

    // Underline <u>...</u>
    const uMatch = /^<u>([\s\S]*?)<\/u>/i.exec(text.slice(i));
    if (uMatch) {
      runs.push(...parseInline(uMatch[1], { ...style, u: true }));
      i += uMatch[0].length;
      continue;
    }

    // Inline code `...`
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        pushText(text.slice(i + 1, end), { ...style, code: true });
        i = end + 1;
        continue;
      }
    }

    // Bold + Italic ***...***
    if (text.startsWith('***', i)) {
      const end = text.indexOf('***', i + 3);
      if (end > i + 3) {
        runs.push(...parseInline(text.slice(i + 3, end), { ...style, b: true, i: true }));
        i = end + 3;
        continue;
      }
    }

    // Bold **...** or __...__
    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const delim = text.slice(i, i + 2);
      const end = text.indexOf(delim, i + 2);
      if (end > i + 2) {
        runs.push(...parseInline(text.slice(i + 2, end), { ...style, b: true }));
        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (text.startsWith('~~', i)) {
      const end = text.indexOf('~~', i + 2);
      if (end > i + 2) {
        runs.push(...parseInline(text.slice(i + 2, end), { ...style, s: true }));
        i = end + 2;
        continue;
      }
    }

    // Italic *...*
    if (text[i] === '*' && text[i + 1] && text[i + 1] !== ' ' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1 && text[end - 1] !== ' ') {
        runs.push(...parseInline(text.slice(i + 1, end), { ...style, i: true }));
        i = end + 1;
        continue;
      }
    }

    // Italic _..._ (not inside words)
    if (text[i] === '_' && (i === 0 || !/[A-Za-z0-9]/.test(text[i - 1])) && text[i + 1] && text[i + 1] !== ' ' && text[i + 1] !== '_') {
      let end = text.indexOf('_', i + 1);
      while (end > i + 1 && text[end + 1] && /[A-Za-z0-9]/.test(text[end + 1])) {
        end = text.indexOf('_', end + 1);
      }
      if (end > i + 1 && text[end - 1] !== ' ') {
        runs.push(...parseInline(text.slice(i + 1, end), { ...style, i: true }));
        i = end + 1;
        continue;
      }
    }

    // Image ![alt](src)
    if (text[i] === '!' && text[i + 1] === '[') {
      const imgMatch = /^!\[([^\]]*)\]\([^)]*\)/.exec(text.slice(i));
      if (imgMatch) {
        const alt = imgMatch[1].trim();
        pushText(alt ? `[Picture: ${alt}]` : '[Picture]', { ...style, i: true });
        i += imgMatch[0].length;
        continue;
      }
    }

    // Link [label](url)
    if (text[i] === '[') {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)/.exec(text.slice(i));
      if (linkMatch) {
        const href = linkMatch[2].trim();
        const safeHref = /^(https?:\/\/|mailto:)/i.test(href) ? href : null;
        runs.push(...parseInline(linkMatch[1], { ...style, link: safeHref }));
        i += linkMatch[0].length;
        continue;
      }
    }

    pushText(text[i]);
    i++;
  }

  return runs;
}

function renderRunXml(r, extraBold = false) {
  if (r.br) return '<w:r><w:br/></w:r>';
  const props = [];
  if (r.code) props.push('<w:rStyle w:val="CodeChar"/>');
  if (r.b || extraBold) props.push('<w:b/><w:bCs/>');
  if (r.i) props.push('<w:i/><w:iCs/>');
  if (r.s) props.push('<w:strike/>');
  if (r.u) props.push('<w:u w:val="single"/>');
  const rpr = props.length ? `<w:rPr>${props.join('')}</w:rPr>` : '';
  const pieces = String(r.text || '').split('\t');
  const parts = [];
  for (let j = 0; j < pieces.length; j++) {
    if (j > 0) parts.push('<w:tab/>');
    if (pieces[j]) parts.push(`<w:t xml:space="preserve">${escXml(pieces[j])}</w:t>`);
  }
  return `<w:r>${rpr}${parts.join('')}</w:r>`;
}

function alignToJc(align) {
  if (align === 'center') return 'center';
  if (align === 'right') return 'right';
  if (align === 'justify') return 'both';
  return '';
}

function renderParagraphXml(runs, { style = '', align = '', numPr = '', extraBold = false, noIndent = false, tabsXml = '' } = {}) {
  const props = [];
  if (style) props.push(`<w:pStyle w:val="${style}"/>`);
  if (numPr) props.push(numPr);
  if (tabsXml) props.push(tabsXml);
  const jc = alignToJc(align);
  if (noIndent || jc === 'center' || jc === 'right') {
    props.push('<w:ind w:firstLine="0"/>');
  }
  if (jc) props.push(`<w:jc w:val="${jc}"/>`);
  const ppr = props.length ? `<w:pPr>${props.join('')}</w:pPr>` : '';
  const body = runs.map((r) => renderRunXml(r, extraBold)).join('');
  return `<w:p>${ppr}${body}</w:p>`;
}

function renderTableXml(block, textWidthTwips = 9026) {
  const ncols = Math.max(
    block.headers.length,
    ...block.rows.map((r) => r.length),
    1
  );
  const colW = Math.floor(textWidthTwips / ncols);
  const grid = Array.from({ length: ncols }, () => `<w:gridCol w:w="${colW}"/>`).join('');

  const renderRow = (cells, isHeader) => {
    const trPr = isHeader ? '<w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>' : '<w:trPr><w:cantSplit/></w:trPr>';
    const tcs = [];
    for (let c = 0; c < ncols; c++) {
      const text = cells[c] ?? '';
      const al = block.aligns[c] || '';
      const jc = alignToJc(al);
      const shade = isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' : '';
      const p = renderParagraphXml(parseInline(text), {
        style: 'TableText',
        align: jc ? al : '',
        extraBold: isHeader,
      });
      tcs.push(`<w:tc><w:tcPr><w:tcW w:w="${colW}" w:type="dxa"/>${shade}</w:tcPr>${p}</w:tc>`);
    }
    return `<w:tr>${trPr}${tcs.join('')}</w:tr>`;
  };

  const rowsXml = [
    renderRow(block.headers, true),
    ...block.rows.map((r) => renderRow(r, false)),
  ].join('');

  return `<w:tbl><w:tblPr><w:tblStyle w:val="KalamoTable"/><w:tblW w:w="5000" w:type="pct"/>`
    + `<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/>`
    + `</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rowsXml}</w:tbl>`
    + `<w:p><w:pPr><w:pStyle w:val="Plain"/><w:spacing w:after="0" w:line="120" w:lineRule="exact"/></w:pPr></w:p>`;
}

function buildStylesXml({ font = 'Aptos', isMs = false } = {}) {
  const f = escXml(font || 'Aptos');
  const rFonts = `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f}"/>`;
  const size = isMs ? 24 : 22; // half-points: 12 pt manuscript / 11 pt normal
  const spacing = isMs
    ? '<w:spacing w:after="0" w:line="480" w:lineRule="auto"/>'
    : '<w:spacing w:after="160" w:line="276" w:lineRule="auto"/>';
  const bodyIndent = isMs ? '<w:ind w:firstLine="720"/>' : '';
  const heads = isMs
    ? { 1: 24, 2: 24, 3: 24, 4: 24, 5: 24, 6: 24 }
    : { 1: 32, 2: 28, 3: 26, 4: 24, 5: 22, 6: 22 };

  const headingsXml = [1, 2, 3, 4, 5, 6].map((n) => {
    const before = n === 1 ? 480 : 240;
    const afterH = isMs ? (n === 1 ? 240 : 0) : 80;
    const jc = isMs && n === 1 ? '<w:jc w:val="center"/>' : '';
    const italic = n >= 4 && !isMs ? '<w:i/>' : '';
    const nextStyle = isMs ? 'FirstParagraph' : 'Normal';
    return `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/>`
      + `<w:next w:val="${nextStyle}"/><w:uiPriority w:val="9"/><w:qFormat/>`
      + `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="${afterH}"/><w:ind w:firstLine="0"/>${jc}<w:outlineLvl w:val="${n - 1}"/></w:pPr>`
      + `<w:rPr>${rFonts}<w:b/><w:bCs/>${italic}<w:sz w:val="${heads[n]}"/><w:szCs w:val="${heads[n]}"/></w:rPr></w:style>`;
  }).join('');

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:docDefaults><w:rPrDefault><w:rPr>'
    + rFonts
    + `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/><w:lang w:val="en-GB"/>`
    + '</w:rPr></w:rPrDefault>'
    + `<w:pPrDefault><w:pPr>${spacing}</w:pPr></w:pPrDefault></w:docDefaults>`
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>`
    + `<w:pPr><w:widowControl/>${spacing}${bodyIndent}</w:pPr><w:rPr>${rFonts}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`
    + '<w:style w:type="paragraph" w:styleId="FirstParagraph"><w:name w:val="First Paragraph"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:ind w:firstLine="0"/></w:pPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Plain"><w:name w:val="Plain"/><w:basedOn w:val="Normal"/>'
    + '<w:pPr><w:ind w:firstLine="0"/></w:pPr></w:style>'
    + headingsXml
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Subtitle"/><w:qFormat/>'
    + `<w:pPr><w:spacing w:after="240"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr>`
    + `<w:rPr>${rFonts}<w:b/><w:bCs/><w:sz w:val="${isMs ? 28 : 52}"/><w:szCs w:val="${isMs ? 28 : 52}"/></w:rPr></w:style>`
    + '<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:spacing w:after="120"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr>'
    + `<w:rPr>${rFonts}<w:sz w:val="${isMs ? 24 : 28}"/><w:szCs w:val="${isMs ? 24 : 28}"/></w:rPr></w:style>`
    + '<w:style w:type="paragraph" w:styleId="TitleGap"><w:name w:val="Title Gap"/><w:basedOn w:val="Plain"/>'
    + `<w:pPr><w:spacing w:before="${isMs ? 3600 : 4320}" w:after="0"/></w:pPr></w:style>`
    + '<w:style w:type="paragraph" w:styleId="SceneBreak"><w:name w:val="Scene Break"/><w:basedOn w:val="Normal"/><w:next w:val="FirstParagraph"/><w:qFormat/>'
    + `<w:pPr><w:keepNext/><w:spacing w:before="${isMs ? 0 : 120}" w:after="${isMs ? 0 : 280}"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr></w:style>`
    + '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    + '<w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="A6A6A6"/></w:pBdr><w:ind w:left="720" w:right="720" w:firstLine="0"/></w:pPr>'
    + '<w:rPr><w:color w:val="404040"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    + `<w:pPr><w:spacing w:after="${isMs ? 0 : 60}"/><w:ind w:firstLine="0"/><w:contextualSpacing/></w:pPr></w:style>`
    + '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/>'
    + '<w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="160" w:line="240" w:lineRule="auto"/><w:ind w:left="360" w:firstLine="0"/></w:pPr>'
    + '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/>'
    + '<w:pPr><w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Plain"/>'
    + '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Plain"/>'
    + '<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/></w:rPr></w:style>'
    + '<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/>'
    + '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/></w:rPr></w:style>'
    + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/>'
    + '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + '<w:style w:type="table" w:styleId="KalamoTable"><w:name w:val="Kalamo Table"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders>'
    + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>`).join('')
    + '</w:tblBorders></w:tblPr></w:style>'
    + '</w:styles>';
}

function buildNumberingXml(numDefs) {
  const bullets = ['•', '◦', '▪', '•', '◦', '▪', '•', '◦', '▪'];
  const fmts = ['decimal', 'lowerLetter', 'lowerRoman'];

  const makeLvl = (i, kind) => {
    const ind = 720 * (i + 1);
    if (kind === 'bullet') {
      return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${bullets[i]}"/>`
        + `<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${ind}" w:hanging="360"/></w:pPr></w:lvl>`;
    }
    return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmts[i % 3]}"/><w:lvlText w:val="%${i + 1}."/>`
      + `<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${ind}" w:hanging="360"/></w:pPr></w:lvl>`;
  };

  const abstract = [
    [1, 'bullet'],
    [2, 'number'],
  ].map(([aid, kind]) => `<w:abstractNum w:abstractNumId="${aid}"><w:multiLevelType w:val="hybridMultilevel"/>`
    + Array.from({ length: 9 }, (_, i) => makeLvl(i, kind)).join('')
    + '</w:abstractNum>').join('');

  const nums = numDefs.map(({ numId, abstractId, start }) => `<w:num w:numId="${numId}"><w:abstractNumId w:val="${abstractId}"/>`
    + Array.from({ length: 9 }, (_, i) => `<w:lvlOverride w:ilvl="${i}"><w:startOverride w:val="${i === 0 ? start : 1}"/></w:lvlOverride>`).join('')
    + '</w:num>').join('');

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${abstract}${nums}</w:numbering>`;
}

function buildFieldXml(code) {
  return `<w:r><w:fldChar w:fldCharType="begin"/></w:r>`
    + `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>`
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
    + '<w:r><w:t>1</w:t></w:r>'
    + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
}

function buildHeaderXml({ author = '', title = '' } = {}) {
  const parts = [author, title].map((s) => String(s || '').trim()).filter(Boolean);
  const label = parts.join(' / ');
  const prefix = label ? `<w:r><w:t xml:space="preserve">${escXml(label)} / </w:t></w:r>` : '';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + `<w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="right"/></w:pPr>${prefix}${buildFieldXml('PAGE')}</w:p>`
    + '</w:hdr>';
}

function buildFooterXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + `<w:p><w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="center"/></w:pPr>${buildFieldXml('PAGE')}</w:p>`
    + '</w:ftr>';
}

function countWordsInDocs(docList) {
  let total = 0;
  for (const d of docList) {
    const raw = String(d?.markdown || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#*_~`>|[\]()]/g, ' ');
    const matches = raw.match(/\S+/g);
    if (matches) total += matches.length;
  }
  return total;
}

function aboutWords(n) {
  if (n < 100) return 'under 100 words';
  const step = n >= 10000 ? 1000 : 100;
  const rounded = Math.round(n / step) * step;
  return `about ${rounded.toLocaleString('en-US')} words`;
}

function formatTodayDate() {
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const d = new Date();
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * Build a valid Microsoft Word (.docx) file in pure JavaScript.
 * Accepts `{ title, markdown, ... }` (single doc) or `{ title, docs: [{ title, markdown, folder }], ... }`.
 * Honors LDA Word options: `{ layout, font, paper, author, newPage, names, titlePage }`.
 * @returns {Uint8Array}
 */
export function buildDocx({
  title = 'Document',
  markdown = '',
  docs = null,
  layout = 'normal',
  font = 'Aptos',
  paper = 'a4',
  author = '',
  newPage = false,
  names = false,
  titlePage = false,
} = {}) {
  const isMs = String(layout || 'normal').toLowerCase() === 'manuscript';
  const chosenFont = String(font || 'Aptos').trim() || 'Aptos';
  const isLetter = String(paper || 'a4').toLowerCase() === 'letter';
  const pgW = isLetter ? 12240 : 11906;
  const pgH = isLetter ? 15840 : 16838;
  const margin = 1440;
  const textWidthTwips = pgW - 2 * margin;
  const authorStr = String(author || '').trim();
  const docTitle = String(title || 'Document').trim() || 'Document';
  const useNewPage = Boolean(newPage);
  const useNames = Boolean(names);
  const useTitlePage = Boolean(titlePage);

  const docList = Array.isArray(docs) && docs.length
    ? docs
    : (markdown ? [{ title: docTitle, markdown }] : []);

  const numDefs = [];
  const bodyParts = [];
  let afterBreak = true;

  if (useTitlePage) {
    if (isMs) {
      const wordsLabel = aboutWords(countWordsInDocs(docList));
      const tabsXml = `<w:tabs><w:tab w:val="right" w:pos="${textWidthTwips}"/></w:tabs>`;
      const topRuns = authorStr
        ? [{ text: `${authorStr}\t${wordsLabel}` }]
        : [{ text: `\t${wordsLabel}` }];
      bodyParts.push(renderParagraphXml(topRuns, { style: 'Plain', tabsXml }));
      bodyParts.push('<w:p><w:pPr><w:pStyle w:val="TitleGap"/></w:pPr></w:p>');
      bodyParts.push(renderParagraphXml([{ text: docTitle }], { style: 'Title' }));
      if (authorStr) {
        bodyParts.push(renderParagraphXml([{ text: `by ${authorStr}` }], { style: 'Subtitle' }));
      }
    } else {
      bodyParts.push('<w:p><w:pPr><w:pStyle w:val="TitleGap"/></w:pPr></w:p>');
      bodyParts.push(renderParagraphXml([{ text: docTitle }], { style: 'Title' }));
      if (authorStr) {
        bodyParts.push(renderParagraphXml([{ text: authorStr }], { style: 'Subtitle' }));
      }
      bodyParts.push(renderParagraphXml([{ text: formatTodayDate() }], { style: 'Subtitle' }));
    }
    bodyParts.push('<w:p><w:pPr><w:pStyle w:val="Plain"/></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>');
    afterBreak = true;
  }

  const renderBlocks = (blocks, inQuote = false) => {
    for (const b of blocks) {
      if (b.type === 'pagebreak') {
        bodyParts.push('<w:p><w:pPr><w:pStyle w:val="Plain"/></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>');
        afterBreak = true;
      } else if (b.type === 'hr') {
        const marker = isMs ? '#' : '* * *';
        bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="SceneBreak"/></w:pPr><w:r><w:t>${marker}</w:t></w:r></w:p>`);
        afterBreak = true;
      } else if (b.type === 'heading') {
        const lvl = Math.max(1, Math.min(6, b.level || 1));
        bodyParts.push(renderParagraphXml(parseInline(b.text), {
          style: `Heading${lvl}`,
          align: b.align || '',
        }));
        afterBreak = true;
      } else if (b.type === 'paragraph') {
        let pStyle = '';
        if (inQuote) pStyle = 'Quote';
        else if (isMs && afterBreak) pStyle = 'FirstParagraph';
        bodyParts.push(renderParagraphXml(parseInline(b.text), {
          style: pStyle,
          align: b.align || '',
        }));
        afterBreak = false;
      } else if (b.type === 'code') {
        const codeLines = String(b.text || '').split('\n');
        const runs = [];
        for (let k = 0; k < codeLines.length; k++) {
          if (k > 0) runs.push({ br: true });
          runs.push({ text: codeLines[k], code: true });
        }
        bodyParts.push(renderParagraphXml(runs, { style: 'Code' }));
        afterBreak = false;
      } else if (b.type === 'blockquote') {
        renderBlocks(b.blocks, true);
      } else if (b.type === 'list') {
        const numId = numDefs.length + 1;
        const start = b.ordered && b.items.length ? (b.items[0].start || 1) : 1;
        numDefs.push({ numId, abstractId: b.ordered ? 2 : 1, start });
        for (const item of b.items) {
          const numPr = `<w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${numId}"/></w:numPr>`;
          bodyParts.push(renderParagraphXml(parseInline(item.text), {
            style: 'ListParagraph',
            align: b.align || '',
            numPr,
          }));
        }
        afterBreak = false;
      } else if (b.type === 'table') {
        bodyParts.push(renderTableXml(b, textWidthTwips));
        afterBreak = true;
      }
    }
  };

  for (let idx = 0; idx < docList.length; idx++) {
    const d = docList[idx] || {};
    const md = String(d.markdown || '');
    const blocks = parseMarkdown(md);
    if (idx > 0) {
      if (useNewPage) {
        bodyParts.push('<w:p><w:pPr><w:pStyle w:val="Plain"/></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>');
        afterBreak = true;
      } else if (!useNames) {
        const marker = isMs ? '#' : '* * *';
        bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="SceneBreak"/></w:pPr><w:r><w:t>${marker}</w:t></w:r></w:p>`);
        afterBreak = true;
      }
    }
    if (useNames && d.title) {
      const firstIsSameH1 = blocks.length > 0
        && blocks[0].type === 'heading'
        && blocks[0].level === 1
        && blocks[0].text.trim().toLowerCase() === String(d.title).trim().toLowerCase();
      if (!firstIsSameH1) {
        bodyParts.push(renderParagraphXml(parseInline(String(d.title)), { style: 'Heading1' }));
        afterBreak = true;
      }
    }
    renderBlocks(blocks);
  }

  if (!bodyParts.length) {
    bodyParts.push('<w:p/>');
  }

  const hfRef = isMs
    ? '<w:headerReference w:type="default" r:id="rId3"/>'
    : '<w:footerReference w:type="default" r:id="rId4"/>';
  const titlePgXml = useTitlePage ? '<w:titlePg/>' : '';
  const sectPr = `<w:sectPr>${hfRef}<w:pgSz w:w="${pgW}" w:h="${pgH}"/>`
    + `<w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="720" w:footer="720" w:gutter="0"/>`
    + `${titlePgXml}</w:sectPr>`;

  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<w:document ${W_NS}><w:body>${bodyParts.join('')}${sectPr}</w:body></w:document>`;

  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
    + '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
    + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '</Types>';

  const rootRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + '</Relationships>';

  const docRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
    + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>'
    + '</Relationships>';

  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const coreXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
    + 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
    + 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + `<dc:title>${escXml(docTitle)}</dc:title>`
    + `<dc:creator>${escXml(authorStr || 'Kalamo Bhala')}</dc:creator>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`
    + '</cp:coreProperties>';

  return makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'word/_rels/document.xml.rels', data: docRelsXml },
    { name: 'word/styles.xml', data: buildStylesXml({ font: chosenFont, isMs }) },
    { name: 'word/numbering.xml', data: buildNumberingXml(numDefs) },
    { name: 'word/header1.xml', data: buildHeaderXml({ author: authorStr, title: docTitle }) },
    { name: 'word/footer1.xml', data: buildFooterXml() },
    { name: 'word/document.xml', data: documentXml },
    { name: 'docProps/core.xml', data: coreXml },
  ]);
}
