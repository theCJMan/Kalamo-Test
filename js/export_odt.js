// Client-side OpenDocument Text (.odt, ODF 1.2) exporter in pure browser JS.
// Uses makeZip from ./zip.js (which stores entries uncompressed, satisfying ODF's
// requirement that `mimetype` is the first entry and stored uncompressed).
import { makeZip } from './zip.js';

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

const ODF_NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
  + 'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" '
  + 'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
  + 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
  + 'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" '
  + 'xmlns:xlink="http://www.w3.org/1999/xlink" '
  + 'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';

function escXml(s) {
  return String(s ?? '')
    .replace(BAD_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Escape text for ODF XML while preserving tabs and runs of multiple spaces. */
function encodeOdfText(s) {
  const clean = String(s ?? '').replace(BAD_XML, '');
  let out = '';
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '\t') {
      out += '<text:tab/>';
      i++;
    } else if (ch === ' ') {
      let j = i;
      while (j < clean.length && clean[j] === ' ') j++;
      const count = j - i;
      if (count === 1) {
        out += ' ';
      } else {
        out += ` <text:s text:c="${count - 1}"/>`;
      }
      i = j;
    } else {
      let j = i;
      while (j < clean.length && clean[j] !== ' ' && clean[j] !== '\t') j++;
      out += escXml(clean.slice(i, j));
      i = j;
    }
  }
  return out;
}

function safeFileStem(title) {
  const cleaned = String(title || 'Document')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 80);
  return cleaned || 'Document';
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

    if (PAGEBREAK_RE.test(line)) {
      blocks.push({ type: 'pagebreak' });
      i++;
      continue;
    }

    const singleAlign = DIV_ALIGN_SINGLE_RE.exec(line);
    if (singleAlign) {
      const al = singleAlign[1].toLowerCase();
      const inner = singleAlign[2].trim();
      if (inner) blocks.push(...parseMarkdown(inner, al));
      i++;
      continue;
    }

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

    const hMatch = HEADING_RE.exec(line);
    if (hMatch) {
      blocks.push({ type: 'heading', level: hMatch[1].length, text: hMatch[2].trim(), align: inheritedAlign });
      i++;
      continue;
    }

    if (RULE_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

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

    if (QUOTE_RE.test(line)) {
      const qLines = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        qLines.push(QUOTE_RE.exec(lines[i])[1]);
        i++;
      }
      blocks.push({ type: 'blockquote', blocks: parseMarkdown(qLines.join('\n'), inheritedAlign) });
      continue;
    }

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
            text: om[3].trim(),
          });
          i++;
        } else if (!ordered && bm) {
          items.push({
            level: Math.min(8, Math.floor(bm[1].replace(/\t/g, '  ').length / 2)),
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
    if (text[i] === '\\' && i + 1 < n && /[\\`*_{}[\]()#+\-.!<>~|]/.test(text[i + 1])) {
      pushText(text[i + 1]);
      i += 2;
      continue;
    }

    const brMatch = /^<br\s*\/?>/i.exec(text.slice(i));
    if (brMatch) {
      runs.push({ br: true });
      i += brMatch[0].length;
      continue;
    }

    const uMatch = /^<u>([\s\S]*?)<\/u>/i.exec(text.slice(i));
    if (uMatch) {
      runs.push(...parseInline(uMatch[1], { ...style, u: true }));
      i += uMatch[0].length;
      continue;
    }

    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        pushText(text.slice(i + 1, end), { ...style, code: true });
        i = end + 1;
        continue;
      }
    }

    if (text.startsWith('***', i)) {
      const end = text.indexOf('***', i + 3);
      if (end > i + 3) {
        runs.push(...parseInline(text.slice(i + 3, end), { ...style, b: true, i: true }));
        i = end + 3;
        continue;
      }
    }

    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const delim = text.slice(i, i + 2);
      const end = text.indexOf(delim, i + 2);
      if (end > i + 2) {
        runs.push(...parseInline(text.slice(i + 2, end), { ...style, b: true }));
        i = end + 2;
        continue;
      }
    }

    if (text.startsWith('~~', i)) {
      const end = text.indexOf('~~', i + 2);
      if (end > i + 2) {
        runs.push(...parseInline(text.slice(i + 2, end), { ...style, s: true }));
        i = end + 2;
        continue;
      }
    }

    if (text[i] === '*' && text[i + 1] && text[i + 1] !== ' ' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1 && text[end - 1] !== ' ') {
        runs.push(...parseInline(text.slice(i + 1, end), { ...style, i: true }));
        i = end + 1;
        continue;
      }
    }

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

    if (text[i] === '!' && text[i + 1] === '[') {
      const imgMatch = /^!\[([^\]]*)\]\([^)]*\)/.exec(text.slice(i));
      if (imgMatch) {
        const alt = imgMatch[1].trim();
        pushText(alt ? `[Picture: ${alt}]` : '[Picture]');
        i += imgMatch[0].length;
        continue;
      }
    }

    if (text[i] === '[') {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(text.slice(i));
      if (linkMatch) {
        const href = linkMatch[2].trim();
        const safeHref = /^(?:https?:|mailto:)/i.test(href) ? href : null;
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

function buildFontFaceDecls(font = 'Aptos') {
  const f = escXml(font || 'Aptos');
  const isSerif = /georgia|times|garamond|palatino|cambria|serif/i.test(font || '');
  const generic = isSerif ? 'roman' : 'swiss';
  return '<office:font-face-decls>'
    + `<style:font-face style:name="${f}" svg:font-family="&apos;${f}&apos;" style:font-family-generic="${generic}" style:font-pitch="variable"/>`
    + '<style:font-face style:name="Liberation Mono" svg:font-family="&apos;Liberation Mono&apos;, Consolas, &apos;Courier New&apos;, monospace" style:font-family-generic="modern" style:font-pitch="fixed"/>'
    + '</office:font-face-decls>';
}

function buildListStylesXml() {
  const bullets = ['•', '◦', '▪', '•', '◦', '▪', '•', '◦', '▪', '•'];
  const bulletLevels = bullets.map((ch, idx) => {
    const lv = idx + 1;
    const indent = (lv * 0.75).toFixed(2);
    return `<text:list-level-style-bullet text:level="${lv}" text:bullet-char="${ch}">`
      + `<style:list-level-properties text:list-level-position-and-space-mode="label-alignment">`
      + `<style:list-level-label-alignment text:label-followed-by="listtab" text:list-tab-stop-position="${indent}cm" fo:text-indent="-0.45cm" fo:margin-left="${indent}cm"/>`
      + '</style:list-level-properties>'
      + '</text:list-level-style-bullet>';
  }).join('');

  const numFormats = ['1', 'a', 'i', '1', 'a', 'i', '1', 'a', 'i', '1'];
  const numberLevels = numFormats.map((fmt, idx) => {
    const lv = idx + 1;
    const indent = (lv * 0.85).toFixed(2);
    return `<text:list-level-style-number text:level="${lv}" style:num-format="${fmt}" style:num-suffix=".">`
      + `<style:list-level-properties text:list-level-position-and-space-mode="label-alignment">`
      + `<style:list-level-label-alignment text:label-followed-by="listtab" text:list-tab-stop-position="${indent}cm" fo:text-indent="-0.55cm" fo:margin-left="${indent}cm"/>`
      + '</style:list-level-properties>'
      + '</text:list-level-style-number>';
  }).join('');

  return `<text:list-style style:name="L_Bullet">${bulletLevels}</text:list-style>`
    + `<text:list-style style:name="L_Number">${numberLevels}</text:list-style>`;
}

function buildStylesXml({ font = 'Aptos', isMs = false, isLetter = false, author = '', title = '' } = {}) {
  const f = escXml(font || 'Aptos');
  const pageW = isLetter ? '8.5in' : '21cm';
  const pageH = isLetter ? '11in' : '29.7cm';
  const tabPos = isLetter ? '6.5in' : '15.92cm';
  const bodySize = isMs ? '12pt' : '11pt';
  const lineHeight = isMs ? '200%' : '135%';
  const marginBottom = isMs ? '0cm' : '0.22cm';
  const textIndent = isMs ? '0.5in' : '0in';
  const fontProps = `style:font-name="${f}" fo:font-family="${f}"`;

  const headings = [
    [1, isMs ? '12pt' : '20pt', '0.50cm', isMs ? '0.24cm' : '0.24cm'],
    [2, isMs ? '12pt' : '16pt', '0.42cm', isMs ? '0cm' : '0.20cm'],
    [3, isMs ? '12pt' : '13.5pt', '0.36cm', isMs ? '0cm' : '0.16cm'],
    [4, isMs ? '12pt' : '12pt', '0.30cm', isMs ? '0cm' : '0.14cm'],
    [5, isMs ? '12pt' : '11pt', '0.26cm', isMs ? '0cm' : '0.12cm'],
    [6, isMs ? '12pt' : '10.5pt', '0.22cm', isMs ? '0cm' : '0.10cm'],
  ].map(([lv, sz, top, bot]) => {
    const alignAttr = isMs && lv === 1 ? ' fo:text-align="center"' : '';
    const nextStyle = isMs ? 'First_20_Paragraph' : 'Text_20_body';
    return `<style:style style:name="Heading_20_${lv}" style:display-name="Heading ${lv}" style:family="paragraph" style:parent-style-name="Standard" style:next-style-name="${nextStyle}" style:default-outline-level="${lv}">`
      + `<style:paragraph-properties fo:margin-top="${top}" fo:margin-bottom="${bot}" fo:text-indent="0in" fo:keep-with-next="always"${alignAttr}/>`
      + `<style:text-properties ${fontProps} fo:font-size="${sz}" fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold" fo:color="#1f1f1f"/>`
      + '</style:style>';
  }).join('');

  const headerParts = [author, title].map((s) => String(s || '').trim()).filter(Boolean);
  const headerLabel = headerParts.join(' / ');
  const headerXml = isMs
    ? `<style:header><text:p text:style-name="Header">${headerLabel ? `${escXml(headerLabel)} / ` : ''}<text:page-number text:select-page="current">1</text:page-number></text:p></style:header>`
    : '';
  const footerXml = isMs
    ? ''
    : '<style:footer><text:p text:style-name="Footer"><text:page-number text:select-page="current">1</text:page-number></text:p></style:footer>';

  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + `<office:document-styles ${ODF_NS} office:version="1.2">`
    + buildFontFaceDecls(font)
    + '<office:styles>'
    + '<style:default-style style:family="paragraph">'
    + `<style:paragraph-properties fo:line-height="${lineHeight}" fo:margin-top="0cm" fo:margin-bottom="${marginBottom}"/>`
    + `<style:text-properties ${fontProps} fo:font-size="${bodySize}" fo:color="#222222"/>`
    + '</style:default-style>'
    + '<style:default-style style:family="table">'
    + '<style:table-properties table:border-model="collapsing"/>'
    + '</style:default-style>'
    + '<style:style style:name="Standard" style:family="paragraph" style:class="text">'
    + `<style:paragraph-properties fo:line-height="${lineHeight}" fo:margin-top="0cm" fo:margin-bottom="${marginBottom}" fo:orphans="2" fo:widows="2"/>`
    + `<style:text-properties ${fontProps} fo:font-size="${bodySize}" fo:color="#222222"/>`
    + '</style:style>'
    + '<style:style style:name="Text_20_body" style:display-name="Text body" style:family="paragraph" style:parent-style-name="Standard" style:class="text">'
    + `<style:paragraph-properties fo:text-indent="${textIndent}"/>`
    + '</style:style>'
    + '<style:style style:name="First_20_Paragraph" style:display-name="First Paragraph" style:family="paragraph" style:parent-style-name="Text_20_body" style:next-style-name="Text_20_body" style:class="text">'
    + '<style:paragraph-properties fo:text-indent="0in"/>'
    + '</style:style>'
    + '<style:style style:name="Plain" style:display-name="Plain" style:family="paragraph" style:parent-style-name="Standard" style:class="text">'
    + '<style:paragraph-properties fo:text-indent="0in"/>'
    + '</style:style>'
    + '<style:style style:name="ManuscriptTop" style:display-name="Manuscript Top" style:family="paragraph" style:parent-style-name="Plain" style:master-page-name="First_20_Page">'
    + `<style:paragraph-properties fo:text-indent="0in" fo:margin-bottom="0cm"><style:tab-stops><style:tab-stop style:position="${tabPos}" style:type="right"/></style:tab-stops></style:paragraph-properties>`
    + '</style:style>'
    + '<style:style style:name="TitleGap" style:display-name="Title Gap" style:family="paragraph" style:parent-style-name="Plain">'
    + `<style:paragraph-properties fo:margin-top="${isMs ? '6cm' : '7cm'}" fo:margin-bottom="0cm" fo:text-indent="0in"/>`
    + '</style:style>'
    + '<style:style style:name="TitleGapFirst" style:display-name="Title Gap First" style:family="paragraph" style:parent-style-name="TitleGap" style:master-page-name="First_20_Page"/>'
    + '<style:style style:name="Title" style:display-name="Title" style:family="paragraph" style:parent-style-name="Standard">'
    + '<style:paragraph-properties fo:text-align="center" fo:text-indent="0in" fo:margin-bottom="0.42cm"/>'
    + `<style:text-properties ${fontProps} fo:font-size="${isMs ? '14pt' : '24pt'}" fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"/>`
    + '</style:style>'
    + '<style:style style:name="Title_Break" style:display-name="Title Break" style:family="paragraph" style:parent-style-name="Title">'
    + '<style:paragraph-properties fo:break-after="page"/>'
    + '</style:style>'
    + '<style:style style:name="Subtitle" style:display-name="Subtitle" style:family="paragraph" style:parent-style-name="Standard">'
    + '<style:paragraph-properties fo:text-align="center" fo:text-indent="0in" fo:margin-bottom="0.21cm"/>'
    + `<style:text-properties ${fontProps} fo:font-size="${isMs ? '12pt' : '13pt'}"/>`
    + '</style:style>'
    + '<style:style style:name="Subtitle_Break" style:display-name="Subtitle Break" style:family="paragraph" style:parent-style-name="Subtitle">'
    + '<style:paragraph-properties fo:break-after="page"/>'
    + '</style:style>'
    + headings
    + '<style:style style:name="Scene_20_Break" style:display-name="Scene Break" style:family="paragraph" style:parent-style-name="Standard" style:next-style-name="First_20_Paragraph">'
    + `<style:paragraph-properties fo:text-align="center" fo:text-indent="0in" fo:keep-with-next="always" fo:margin-top="${isMs ? '0cm' : '0.25cm'}" fo:margin-bottom="${isMs ? '0cm' : '0.35cm'}"/>`
    + '</style:style>'
    + '<style:style style:name="Quotations" style:display-name="Quotations" style:family="paragraph" style:parent-style-name="Standard">'
    + '<style:paragraph-properties fo:margin-left="1.2cm" fo:margin-right="0.8cm" fo:margin-top="0.2cm" fo:margin-bottom="0.24cm" fo:padding-left="0.35cm" fo:text-indent="0in" fo:border-left="2pt solid #999999"/>'
    + '<style:text-properties fo:font-style="italic" fo:color="#444444"/>'
    + '</style:style>'
    + '<style:style style:name="Preformatted_20_Text" style:display-name="Preformatted Text" style:family="paragraph" style:parent-style-name="Standard">'
    + '<style:paragraph-properties fo:line-height="115%" fo:margin-top="0cm" fo:margin-bottom="0.06cm" fo:padding="0.12cm" fo:text-indent="0in" fo:background-color="#f4f4f4"/>'
    + '<style:text-properties style:font-name="Liberation Mono" fo:font-size="9.5pt" fo:color="#222222"/>'
    + '</style:style>'
    + '<style:style style:name="Horizontal_20_Line" style:display-name="Horizontal Line" style:family="paragraph" style:parent-style-name="Standard">'
    + '<style:paragraph-properties fo:margin-top="0.35cm" fo:margin-bottom="0.35cm" fo:text-indent="0in" fo:border-bottom="0.75pt solid #888888" fo:padding-bottom="0.05cm"/>'
    + '<style:text-properties fo:font-size="4pt"/>'
    + '</style:style>'
    + '<style:style style:name="Page_20_Break" style:display-name="Page Break" style:family="paragraph" style:parent-style-name="Standard">'
    + '<style:paragraph-properties fo:break-before="page" fo:margin-top="0cm" fo:margin-bottom="0cm" fo:text-indent="0in"/>'
    + '</style:style>'
    + '<style:style style:name="Table_20_Heading" style:display-name="Table Heading" style:family="paragraph" style:parent-style-name="Standard">'
    + '<style:paragraph-properties fo:line-height="115%" fo:margin-top="0cm" fo:margin-bottom="0cm" fo:text-indent="0in"/>'
    + '<style:text-properties fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"/>'
    + '</style:style>'
    + '<style:style style:name="Table_20_Contents" style:display-name="Table Contents" style:family="paragraph" style:parent-style-name="Standard">'
    + '<style:paragraph-properties fo:line-height="115%" fo:margin-top="0cm" fo:margin-bottom="0cm" fo:text-indent="0in"/>'
    + '</style:style>'
    + '<style:style style:name="Header" style:display-name="Header" style:family="paragraph" style:parent-style-name="Plain">'
    + '<style:paragraph-properties fo:text-align="end" fo:line-height="100%" fo:margin-bottom="0cm"/>'
    + '</style:style>'
    + '<style:style style:name="Footer" style:display-name="Footer" style:family="paragraph" style:parent-style-name="Plain">'
    + '<style:paragraph-properties fo:text-align="center" fo:line-height="100%" fo:margin-bottom="0cm"/>'
    + '<style:text-properties fo:font-size="9pt"/>'
    + '</style:style>'
    + '<style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>'
    + '<style:style style:name="Italic" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>'
    + '<style:style style:name="Underline" style:family="text"><style:text-properties style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"/></style:style>'
    + '<style:style style:name="Strikethrough" style:family="text"><style:text-properties style:text-line-through-style="solid" style:text-line-through-type="single"/></style:style>'
    + '<style:style style:name="Code" style:family="text"><style:text-properties style:font-name="Liberation Mono" fo:font-size="9.5pt" fo:background-color="#f4f4f4"/></style:style>'
    + buildListStylesXml()
    + '</office:styles>'
    + '<office:automatic-styles>'
    + '<style:page-layout style:name="Mpm1">'
    + `<style:page-layout-properties fo:page-width="${pageW}" fo:page-height="${pageH}" fo:margin-top="2.54cm" fo:margin-bottom="2.54cm" fo:margin-left="2.54cm" fo:margin-right="2.54cm"/>`
    + '<style:header-style><style:header-footer-properties fo:min-height="0cm" fo:margin-bottom="0.5cm"/></style:header-style>'
    + '<style:footer-style><style:header-footer-properties fo:min-height="0cm" fo:margin-top="0.5cm"/></style:footer-style>'
    + '</style:page-layout>'
    + '</office:automatic-styles>'
    + '<office:master-styles>'
    + `<style:master-page style:name="Standard" style:page-layout-name="Mpm1">${headerXml}${footerXml}</style:master-page>`
    + '<style:master-page style:name="First_20_Page" style:display-name="First Page" style:page-layout-name="Mpm1" style:next-style-name="Standard"/>'
    + '</office:master-styles>'
    + '</office:document-styles>';
}

function buildManifestXml() {
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">'
    + '<manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="application/vnd.oasis.opendocument.text"/>'
    + '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
    + '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>'
    + '<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>'
    + '</manifest:manifest>';
}

function buildMetaXml(title, author = '') {
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const creator = escXml(author || 'Kalamo Bhala');
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
    + 'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" '
    + 'xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2">'
    + '<office:meta>'
    + `<dc:title>${escXml(title || 'Document')}</dc:title>`
    + `<dc:creator>${creator}</dc:creator>`
    + `<meta:initial-creator>${creator}</meta:initial-creator>`
    + `<meta:creation-date>${now}</meta:creation-date>`
    + `<dc:date>${now}</dc:date>`
    + '<meta:generator>Kalamo Bhala</meta:generator>'
    + '</office:meta>'
    + '</office:document-meta>';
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
 * Build a valid OpenDocument Text (.odt) archive from Markdown.
 * Accepts `{ title, markdown, ... }` (single doc) or `{ title, docs: [{ title, markdown, folder }], ... }` (multi-doc).
 * Honors LDA OpenDocument options: `{ layout, font, paper, author, newPage, names, titlePage }`.
 * Returns `{ bytes: Uint8Array, filename: string }`.
 */
export function buildOdt({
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
  const authorStr = String(author || '').trim();
  const docTitle = String(title || 'Document').trim() || 'Document';
  const useNewPage = Boolean(newPage);
  const useNames = Boolean(names);
  const useTitlePage = Boolean(titlePage);

  const docList = Array.isArray(docs) && docs.length
    ? docs
    : [{ title: docTitle, markdown: markdown || '' }];

  const autoTextStyles = new Map();
  const autoParaStyles = new Map();
  let tableCount = 0;

  function textStyleName(run) {
    if (!run.b && !run.i && !run.u && !run.s && !run.code) return null;
    const key = `${run.b ? 'B' : ''}${run.i ? 'I' : ''}${run.u ? 'U' : ''}${run.s ? 'S' : ''}${run.code ? 'C' : ''}`;
    if (!autoTextStyles.has(key)) {
      const name = `T_${key}`;
      const props = [];
      if (run.b) props.push('fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"');
      if (run.i) props.push('fo:font-style="italic" style:font-style-asian="italic" style:font-style-complex="italic"');
      if (run.u) props.push('style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"');
      if (run.s) props.push('style:text-line-through-style="solid" style:text-line-through-type="single"');
      if (run.code) props.push('style:font-name="Liberation Mono" fo:font-size="9.5pt" fo:background-color="#f4f4f4"');
      autoTextStyles.set(key, `<style:style style:name="${name}" style:family="text"><style:text-properties ${props.join(' ')}/></style:style>`);
    }
    return `T_${key}`;
  }

  function paraStyleName(parent, align) {
    if (!align || align === 'left') return parent;
    const foAlign = align === 'center' ? 'center' : align === 'right' ? 'end' : align === 'justify' ? 'justify' : '';
    if (!foAlign) return parent;
    const key = `${parent}__${align}`;
    if (!autoParaStyles.has(key)) {
      const safeName = `P_${parent.replace(/[^A-Za-z0-9_]/g, '_')}_${align}`;
      const indentReset = align !== 'justify' ? ' fo:text-indent="0in"' : '';
      autoParaStyles.set(key, {
        name: safeName,
        xml: `<style:style style:name="${safeName}" style:family="paragraph" style:parent-style-name="${parent}">`
          + `<style:paragraph-properties fo:text-align="${foAlign}"${indentReset}/>`
          + '</style:style>',
      });
    }
    return autoParaStyles.get(key).name;
  }

  function renderRuns(runs) {
    return runs.map((run) => {
      if (run.br) return '<text:line-break/>';
      const innerText = encodeOdfText(run.text);
      const stName = textStyleName(run);
      const span = stName ? `<text:span text:style-name="${stName}">${innerText}</text:span>` : innerText;
      if (run.link) {
        return `<text:a xlink:type="simple" xlink:href="${escXml(run.link)}">${span}</text:a>`;
      }
      return span;
    }).join('');
  }

  function renderListXml(items, ordered, align) {
    const listStyle = ordered ? 'L_Number' : 'L_Bullet';
    const pStyle = paraStyleName('Plain', align);
    // Build nested <text:list> hierarchy based on item.level
    let xml = '';
    let depth = -1;
    for (const item of items) {
      const target = Math.max(0, item.level || 0);
      if (depth === -1) {
        xml += `<text:list text:style-name="${listStyle}">`;
        depth = 0;
        while (depth < target) {
          xml += '<text:list-item><text:list>';
          depth++;
        }
      } else if (target > depth) {
        while (depth < target) {
          xml += '<text:list>';
          depth++;
        }
      } else if (target < depth) {
        xml += '</text:list-item>';
        while (depth > target) {
          xml += '</text:list></text:list-item>';
          depth--;
        }
      } else {
        xml += '</text:list-item>';
      }
      xml += `<text:list-item><text:p text:style-name="${pStyle}">${renderRuns(parseInline(item.text))}</text:p>`;
    }
    if (depth >= 0) {
      xml += '</text:list-item>';
      while (depth > 0) {
        xml += '</text:list></text:list-item>';
        depth--;
      }
      xml += '</text:list>';
    }
    return xml;
  }

  function renderTableXml(block) {
    tableCount++;
    const colCount = Math.max(
      block.headers.length,
      ...block.rows.map((r) => r.length),
      1,
    );
    const renderRow = (cells, isHeader) => {
      const cellStyle = isHeader ? 'TblCellHead' : 'TblCellBody';
      const baseP = isHeader ? 'Table_20_Heading' : 'Table_20_Contents';
      let rXml = '<table:table-row>';
      for (let c = 0; c < colCount; c++) {
        const align = block.aligns[c] || 'left';
        const pSt = paraStyleName(baseP, align);
        const content = renderRuns(parseInline(cells[c] || ''));
        rXml += `<table:table-cell table:style-name="${cellStyle}" office:value-type="string">`
          + `<text:p text:style-name="${pSt}">${content}</text:p>`
          + '</table:table-cell>';
      }
      rXml += '</table:table-row>';
      return rXml;
    };

    return `<table:table table:name="Table${tableCount}" table:style-name="TblStyle">`
      + `<table:table-column table:style-name="TblCol" table:number-columns-repeated="${colCount}"/>`
      + `<table:table-header-rows>${renderRow(block.headers, true)}</table:table-header-rows>`
      + block.rows.map((r) => renderRow(r, false)).join('')
      + '</table:table>';
  }

  const bodyParts = [];
  let afterBreak = true;

  if (useTitlePage) {
    if (isMs) {
      const wordsLabel = aboutWords(countWordsInDocs(docList));
      bodyParts.push(`<text:p text:style-name="ManuscriptTop">${encodeOdfText(authorStr)}<text:tab/>${encodeOdfText(wordsLabel)}</text:p>`);
      bodyParts.push('<text:p text:style-name="TitleGap"/>');
      if (authorStr) {
        bodyParts.push(`<text:p text:style-name="Title">${encodeOdfText(docTitle)}</text:p>`);
        bodyParts.push(`<text:p text:style-name="Subtitle_Break">${encodeOdfText(`by ${authorStr}`)}</text:p>`);
      } else {
        bodyParts.push(`<text:p text:style-name="Title_Break">${encodeOdfText(docTitle)}</text:p>`);
      }
    } else {
      bodyParts.push('<text:p text:style-name="TitleGapFirst"/>');
      bodyParts.push(`<text:p text:style-name="Title">${encodeOdfText(docTitle)}</text:p>`);
      if (authorStr) {
        bodyParts.push(`<text:p text:style-name="Subtitle">${encodeOdfText(authorStr)}</text:p>`);
      }
      bodyParts.push(`<text:p text:style-name="Subtitle_Break">${encodeOdfText(formatTodayDate())}</text:p>`);
    }
    afterBreak = true;
  }

  function renderBlocks(blocks, inQuote = false) {
    for (const block of blocks) {
      if (block.type === 'pagebreak') {
        bodyParts.push('<text:p text:style-name="Page_20_Break"/>');
        afterBreak = true;
      } else if (block.type === 'hr') {
        const marker = isMs ? '#' : '* * *';
        bodyParts.push(`<text:p text:style-name="Scene_20_Break">${marker}</text:p>`);
        afterBreak = true;
      } else if (block.type === 'heading') {
        const lv = Math.min(6, Math.max(1, block.level));
        const st = paraStyleName(`Heading_20_${lv}`, block.align);
        bodyParts.push(`<text:h text:style-name="${st}" text:outline-level="${lv}">${renderRuns(parseInline(block.text))}</text:h>`);
        afterBreak = true;
      } else if (block.type === 'paragraph') {
        let base = 'Text_20_body';
        if (inQuote) base = 'Quotations';
        else if (isMs && afterBreak) base = 'First_20_Paragraph';
        const st = paraStyleName(base, block.align);
        bodyParts.push(`<text:p text:style-name="${st}">${renderRuns(parseInline(block.text))}</text:p>`);
        afterBreak = false;
      } else if (block.type === 'blockquote') {
        renderBlocks(block.blocks, true);
      } else if (block.type === 'code') {
        const codeLines = String(block.text || '').split('\n');
        for (const cl of codeLines) {
          bodyParts.push(`<text:p text:style-name="Preformatted_20_Text">${encodeOdfText(cl)}</text:p>`);
        }
        afterBreak = false;
      } else if (block.type === 'list') {
        bodyParts.push(renderListXml(block.items, block.ordered, block.align));
        afterBreak = false;
      } else if (block.type === 'table') {
        bodyParts.push(renderTableXml(block));
        afterBreak = true;
      }
    }
  }

  for (let idx = 0; idx < docList.length; idx++) {
    const d = docList[idx] || {};
    const blocks = parseMarkdown(d.markdown || '');
    if (idx > 0) {
      if (useNewPage) {
        bodyParts.push('<text:p text:style-name="Page_20_Break"/>');
        afterBreak = true;
      } else if (!useNames) {
        const marker = isMs ? '#' : '* * *';
        bodyParts.push(`<text:p text:style-name="Scene_20_Break">${marker}</text:p>`);
        afterBreak = true;
      }
    }
    if (useNames && d.title) {
      const firstIsSameH1 = blocks.length > 0
        && blocks[0].type === 'heading'
        && blocks[0].level === 1
        && blocks[0].text.trim().toLowerCase() === String(d.title).trim().toLowerCase();
      if (!firstIsSameH1) {
        bodyParts.push(`<text:h text:style-name="Heading_20_1" text:outline-level="1">${renderRuns(parseInline(String(d.title)))}</text:h>`);
        afterBreak = true;
      }
    }
    renderBlocks(blocks);
  }

  if (!bodyParts.length) {
    bodyParts.push('<text:p text:style-name="Text_20_body"/>');
  }

  const tableWidth = isLetter ? '6.5in' : '15.92cm';
  const tableAutoStyles = tableCount > 0
    ? '<style:style style:name="TblStyle" style:family="table">'
      + `<style:table-properties style:width="${tableWidth}" table:align="margins" fo:margin-top="0.2cm" fo:margin-bottom="0.25cm"/>`
      + '</style:style>'
      + '<style:style style:name="TblCol" style:family="table-column"/>'
      + '<style:style style:name="TblCellHead" style:family="table-cell">'
      + '<style:table-cell-properties fo:background-color="#f0f0f0" fo:padding="0.14cm" fo:border="0.5pt solid #888888"/>'
      + '</style:style>'
      + '<style:style style:name="TblCellBody" style:family="table-cell">'
      + '<style:table-cell-properties fo:padding="0.14cm" fo:border="0.5pt solid #888888"/>'
      + '</style:style>'
    : '';

  const contentXml = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + `<office:document-content ${ODF_NS} office:version="1.2">`
    + buildFontFaceDecls(chosenFont)
    + '<office:automatic-styles>'
    + [...autoParaStyles.values()].map((s) => s.xml).join('')
    + [...autoTextStyles.values()].join('')
    + tableAutoStyles
    + '</office:automatic-styles>'
    + '<office:body><office:text>'
    + bodyParts.join('')
    + '</office:text></office:body>'
    + '</office:document-content>';

  // Per ODF specification, `mimetype` MUST be the very first entry and uncompressed (makeZip stores uncompressed).
  const bytes = makeZip([
    { name: 'mimetype', data: 'application/vnd.oasis.opendocument.text' },
    { name: 'META-INF/manifest.xml', data: buildManifestXml() },
    { name: 'styles.xml', data: buildStylesXml({ font: chosenFont, isMs, isLetter, author: authorStr, title: docTitle }) },
    { name: 'meta.xml', data: buildMetaXml(docTitle, authorStr) },
    { name: 'content.xml', data: contentXml },
  ]);

  return { bytes, filename: `${safeFileStem(docTitle)}.odt` };
}

/** Build and trigger browser download of an `.odt` document. Returns `{ bytes, filename }`. */
export function downloadOdt(opts = {}) {
  const result = buildOdt(opts);
  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
    const blob = new Blob([result.bytes], { type: 'application/vnd.oasis.opendocument.text' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = result.filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  return result;
}
