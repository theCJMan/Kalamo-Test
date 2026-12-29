// Client-side EPUB 3 (+ EPUB 2 NCX) e-book exporter in pure browser JS.
// Uses makeZip from ./zip.js (which stores entries uncompressed, satisfying EPUB's uncompressed mimetype requirement).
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

const STYLE_CSS_COMMON = `body { margin: 0 4%; line-height: 1.5; font-family: Georgia, serif; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.4em 0 0.6em; page-break-after: avoid; break-after: avoid; }
h1 { font-size: 1.6em; }
h2 { font-size: 1.35em; }
h3 { font-size: 1.15em; }
h4, h5, h6 { font-size: 1em; }
blockquote { margin: 0.8em 1.5em; padding-left: 0.8em; border-left: 2px solid #aaa; color: #444; }
ul, ol { margin: 0.6em 0; padding-left: 1.6em; }
li { margin: 0.2em 0; }
li > p { margin: 0.2em 0; text-indent: 0; }
pre { white-space: pre-wrap; font-family: monospace; font-size: 0.9em; background: #f4f4f4; padding: 0.6em 0.8em; margin: 0.8em 0; }
code { font-family: monospace; }
table { border-collapse: collapse; margin: 0.8em 0; max-width: 100%; }
th, td { border: 1px solid #888; padding: 0.25em 0.5em; vertical-align: top; text-indent: 0; }
th { font-weight: bold; background: #f2f2f2; }
img { max-width: 100%; height: auto; }
p.scene { text-align: center; text-indent: 0; margin: 1.2em 0; }
div.page-break { page-break-after: always; break-after: page; height: 0; margin: 0; }
.titlepage { text-align: center; margin-top: 25%; }
.titlepage h1 { font-size: 2em; margin-bottom: 0.8em; }
.titlepage p { text-indent: 0; font-size: 1.2em; margin: 0.4em 0; }
section.part { text-align: center; margin-top: 30%; }
section.part h1 { font-size: 1.8em; }
.cover { text-align: center; margin: 0; padding: 0; }
.cover img { max-width: 100%; max-height: 100%; }
nav ol { list-style-type: none; padding-left: 1.2em; }
nav > ol { padding-left: 0; }
`;

const STYLE_CSS_BOOK = `p { margin: 0; text-indent: 0; }
p + p { text-indent: 1.5em; margin: 0; }
p.scene + p { text-indent: 0; }
p[style*="center"], p[style*="right"] { text-indent: 0; }
`;

const STYLE_CSS_SPACED = `p { margin: 0 0 0.9em; text-indent: 0; }
`;

function buildStyleCss(style = 'book') {
  const isSpaced = String(style || 'book').toLowerCase() === 'spaced';
  return STYLE_CSS_COMMON + (isSpaced ? STYLE_CSS_SPACED : STYLE_CSS_BOOK);
}

function normalizeCover(coverBytes, coverMime = '') {
  let data = null;
  if (coverBytes instanceof Uint8Array && coverBytes.byteLength > 0) {
    data = coverBytes;
  } else if (coverBytes instanceof ArrayBuffer && coverBytes.byteLength > 0) {
    data = new Uint8Array(coverBytes);
  } else if (coverBytes && ArrayBuffer.isView(coverBytes) && coverBytes.byteLength > 0) {
    data = new Uint8Array(coverBytes.buffer, coverBytes.byteOffset, coverBytes.byteLength);
  }
  if (!data) return null;

  const mimeLow = String(coverMime || '').trim().toLowerCase().split(';')[0];
  let ext = '';
  let mediaType = '';

  if (mimeLow === 'image/png') {
    ext = 'png';
    mediaType = 'image/png';
  } else if (mimeLow === 'image/jpeg' || mimeLow === 'image/jpg') {
    ext = 'jpg';
    mediaType = 'image/jpeg';
  } else if (mimeLow === 'image/gif') {
    ext = 'gif';
    mediaType = 'image/gif';
  } else if (mimeLow === 'image/webp') {
    ext = 'webp';
    mediaType = 'image/webp';
  } else if (mimeLow === 'image/svg+xml') {
    ext = 'svg';
    mediaType = 'image/svg+xml';
  } else {
    // Magic byte detection fallback
    if (data.length >= 4 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
      ext = 'png';
      mediaType = 'image/png';
    } else if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
      ext = 'jpg';
      mediaType = 'image/jpeg';
    } else if (data.length >= 3 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) {
      ext = 'gif';
      mediaType = 'image/gif';
    } else if (data.length >= 12
      && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46
      && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) {
      ext = 'webp';
      mediaType = 'image/webp';
    } else {
      ext = 'jpg';
      mediaType = mimeLow || 'image/jpeg';
    }
  }

  return { data, ext, mediaType, href: `cover.${ext}` };
}

function escXml(s) {
  return String(s ?? '')
    .replace(BAD_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function makeUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : ((r & 0x3) | 0x8);
    return v.toString(16);
  });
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

function renderInlineXhtml(text) {
  let out = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    // Backslash escape
    if (text[i] === '\\' && i + 1 < n && /[\\`*_{}[\]()#+\-.!<>~|]/.test(text[i + 1])) {
      out += escXml(text[i + 1]);
      i += 2;
      continue;
    }

    // Line break tag
    const brMatch = /^<br\s*\/?>/i.exec(text.slice(i));
    if (brMatch) {
      out += '<br/>';
      i += brMatch[0].length;
      continue;
    }

    // Underline <u>...</u>
    const uMatch = /^<u>([\s\S]*?)<\/u>/i.exec(text.slice(i));
    if (uMatch) {
      out += `<u>${renderInlineXhtml(uMatch[1])}</u>`;
      i += uMatch[0].length;
      continue;
    }

    // Inline code `...`
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        out += `<code>${escXml(text.slice(i + 1, end))}</code>`;
        i = end + 1;
        continue;
      }
    }

    // Bold + Italic ***...***
    if (text.startsWith('***', i)) {
      const end = text.indexOf('***', i + 3);
      if (end > i + 3) {
        out += `<strong><em>${renderInlineXhtml(text.slice(i + 3, end))}</em></strong>`;
        i = end + 3;
        continue;
      }
    }

    // Bold **...** or __...__
    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const delim = text.slice(i, i + 2);
      const end = text.indexOf(delim, i + 2);
      if (end > i + 2) {
        out += `<strong>${renderInlineXhtml(text.slice(i + 2, end))}</strong>`;
        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (text.startsWith('~~', i)) {
      const end = text.indexOf('~~', i + 2);
      if (end > i + 2) {
        out += `<s>${renderInlineXhtml(text.slice(i + 2, end))}</s>`;
        i = end + 2;
        continue;
      }
    }

    // Italic *...*
    if (text[i] === '*' && text[i + 1] && text[i + 1] !== ' ' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1 && text[end - 1] !== ' ') {
        out += `<em>${renderInlineXhtml(text.slice(i + 1, end))}</em>`;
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
        out += `<em>${renderInlineXhtml(text.slice(i + 1, end))}</em>`;
        i = end + 1;
        continue;
      }
    }

    // Image ![alt](src)
    if (text[i] === '!' && text[i + 1] === '[') {
      const imgMatch = /^!\[([^\]]*)\]\([^)]*\)/.exec(text.slice(i));
      if (imgMatch) {
        const alt = imgMatch[1].trim();
        out += `<em>${escXml(alt ? `[Picture: ${alt}]` : '[Picture]')}</em>`;
        i += imgMatch[0].length;
        continue;
      }
    }

    // Link [label](url)
    if (text[i] === '[') {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)/.exec(text.slice(i));
      if (linkMatch) {
        const href = linkMatch[2].trim();
        const inner = renderInlineXhtml(linkMatch[1]);
        if (/^(https?:\/\/|mailto:)/i.test(href)) {
          out += `<a href="${escXml(href)}">${inner}</a>`;
        } else {
          out += inner;
        }
        i += linkMatch[0].length;
        continue;
      }
    }

    out += escXml(text[i]);
    i++;
  }

  return out;
}

function alignAttr(align) {
  return align && ['center', 'right', 'justify'].includes(align) ? ` style="text-align: ${align}"` : '';
}

function markdownToXhtml(md, inheritedAlign = '') {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Page break
    if (PAGEBREAK_RE.test(line)) {
      out.push('<div class="page-break"></div>');
      i++;
      continue;
    }

    // Single-line aligned block
    const singleAlign = DIV_ALIGN_SINGLE_RE.exec(line);
    if (singleAlign) {
      const al = singleAlign[1].toLowerCase();
      const inner = singleAlign[2].trim();
      if (inner) out.push(markdownToXhtml(inner, al));
      i++;
      continue;
    }

    // Multi-line aligned block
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
      out.push(markdownToXhtml(innerLines.join('\n'), al));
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
      out.push(`<pre><code>${escXml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Heading
    const hMatch = HEADING_RE.exec(line);
    if (hMatch) {
      const lvl = Math.max(1, Math.min(6, hMatch[1].length));
      out.push(`<h${lvl}${alignAttr(inheritedAlign)}>${renderInlineXhtml(hMatch[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (RULE_RE.test(line)) {
      out.push('<p class="scene">* * *</p>');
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
      const ncols = Math.max(headers.length, ...rows.map((r) => r.length), 1);
      const renderCells = (cells, tag) => Array.from({ length: ncols }, (_, c) => {
        const al = aligns[c];
        const st = al === 'center' || al === 'right' ? ` style="text-align: ${al}"` : '';
        return `<${tag}${st}>${renderInlineXhtml(cells[c] ?? '')}</${tag}>`;
      }).join('');
      const thead = `<thead>\n<tr>${renderCells(headers, 'th')}</tr>\n</thead>`;
      const tbody = rows.length
        ? `\n<tbody>\n${rows.map((r) => `<tr>${renderCells(r, 'td')}</tr>`).join('\n')}\n</tbody>`
        : '';
      out.push(`<table>\n${thead}${tbody}\n</table>`);
      continue;
    }

    // Blockquote
    if (QUOTE_RE.test(line)) {
      const qLines = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        qLines.push(QUOTE_RE.exec(lines[i])[1]);
        i++;
      }
      out.push(`<blockquote>\n${markdownToXhtml(qLines.join('\n'), inheritedAlign)}\n</blockquote>`);
      continue;
    }

    // Bullet or ordered list
    const bMatch = BULLET_RE.exec(line);
    const oMatch = !bMatch ? ORDERED_RE.exec(line) : null;
    if (bMatch || oMatch) {
      const ordered = Boolean(oMatch);
      const start = ordered ? (parseInt(oMatch[2], 10) || 1) : 1;
      const lis = [];
      while (i < lines.length) {
        const bm = BULLET_RE.exec(lines[i]);
        const om = !bm ? ORDERED_RE.exec(lines[i]) : null;
        if (ordered && om) {
          lis.push(`<li>${renderInlineXhtml(om[3].trim())}</li>`);
          i++;
        } else if (!ordered && bm) {
          lis.push(`<li>${renderInlineXhtml(bm[2].trim())}</li>`);
          i++;
        } else {
          break;
        }
      }
      const tag = ordered ? 'ol' : 'ul';
      const startAttr = ordered && start !== 1 ? ` start="${start}"` : '';
      out.push(`<${tag}${startAttr}>\n${lis.join('\n')}\n</${tag}>`);
      continue;
    }

    // Paragraph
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
      out.push(`<p${alignAttr(inheritedAlign)}>${renderInlineXhtml(text)}</p>`);
    }
  }

  return out.join('\n');
}

function wrapXhtml(title, bodyHtml, epubType = '') {
  const et = epubType ? ` epub:type="${epubType}"` : '';
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<!DOCTYPE html>\n'
    + '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">\n'
    + '<head>\n'
    + '<meta charset="UTF-8"/>\n'
    + `<title>${escXml(title)}</title>\n`
    + '<link rel="stylesheet" type="text/css" href="style.css"/>\n'
    + '</head>\n'
    + `<body${et}>\n${bodyHtml}\n</body>\n`
    + '</html>\n';
}

/**
 * Build a valid EPUB 3 (+ EPUB 2 NCX) e-book in pure JavaScript.
 * Accepts `{ title, markdown, ... }` or `{ title, docs: [{ title, markdown, folder }], ... }`.
 * Honors LDA E-book options: `{ title, author, docs, markdown, coverBytes, coverMime, style, titlePage, partPages, names }`.
 * @returns {Uint8Array}
 */
export function buildEpub({
  title = 'Untitled',
  author = '',
  docs = null,
  markdown = '',
  coverBytes = null,
  coverMime = '',
  style = 'book',
  titlePage = true,
  partPages = true,
  names = false,
} = {}) {
  const bookTitle = String(title || 'Untitled').trim() || 'Untitled';
  const bookAuthor = String(author ?? '').trim();
  const bookId = `urn:uuid:${makeUuid()}`;
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const useTitlePage = Boolean(titlePage);
  const usePartPages = Boolean(partPages);
  const useNames = Boolean(names);
  const cover = normalizeCover(coverBytes, coverMime);
  const styleCss = buildStyleCss(style);

  const rawDocs = Array.isArray(docs) && docs.length
    ? docs
    : [{ title: bookTitle, markdown: String(markdown || '') }];

  const bodyPages = [];
  const tocTree = [];
  let currentFolder = '';
  let currentPartNode = null;
  let partCount = 0;

  rawDocs.forEach((d, idx) => {
    const rawFolder = String(d?.folder || '').trim();
    const topFolder = rawFolder ? rawFolder.split('/')[0].trim() : '';

    if (usePartPages && topFolder) {
      if (topFolder !== currentFolder) {
        partCount++;
        const partId = `part-${partCount}`;
        const partHref = `${partId}.xhtml`;
        const partSection = `<section class="part" epub:type="part">\n<h1>${escXml(topFolder)}</h1>\n</section>`;
        bodyPages.push({
          id: partId,
          href: partHref,
          title: topFolder,
          xhtml: wrapXhtml(topFolder, partSection, 'bodymatter'),
        });
        currentPartNode = { title: topFolder, href: partHref, children: [] };
        tocTree.push(currentPartNode);
        currentFolder = topFolder;
      }
    } else {
      currentFolder = '';
      currentPartNode = null;
    }

    const num = String(idx + 1).padStart(3, '0');
    const id = `ch${num}`;
    const href = `${id}.xhtml`;
    const chTitle = String(d?.title || `Chapter ${idx + 1}`).trim() || `Chapter ${idx + 1}`;
    const md = String(d?.markdown || '');
    const bodyContent = markdownToXhtml(md);
    const firstH1Match = /^\s*<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/i.exec(bodyContent);
    const hasLeadingH1 = Boolean(firstH1Match);
    const sameLeadingH1 = hasLeadingH1
      && firstH1Match[1].replace(/<[^>]+>/g, '').trim().toLowerCase() === escXml(chTitle).toLowerCase();
    const includeHeading = chTitle && ((useNames && !sameLeadingH1) || !hasLeadingH1);
    const heading = includeHeading ? `<h1>${escXml(chTitle)}</h1>\n` : '';
    const section = `<section epub:type="chapter">\n${heading}${bodyContent || '<p></p>'}\n</section>`;

    bodyPages.push({
      id,
      href,
      title: chTitle,
      xhtml: wrapXhtml(chTitle, section, 'bodymatter'),
    });

    const chNode = { title: chTitle, href, children: [] };
    if (currentPartNode) {
      currentPartNode.children.push(chNode);
    } else {
      tocTree.push(chNode);
    }
  });

  const frontPages = [];
  if (cover) {
    const coverBody = `<div class="cover"><img src="${cover.href}" alt="${escXml(bookTitle)}"/></div>`;
    frontPages.push({
      id: 'cover',
      href: 'cover.xhtml',
      title: 'Cover',
      xhtml: wrapXhtml('Cover', coverBody, 'cover'),
    });
  }
  if (useTitlePage) {
    const authorLine = bookAuthor ? `<p>${escXml(bookAuthor)}</p>\n` : '';
    const tpBody = `<section class="titlepage" epub:type="titlepage">\n<h1>${escXml(bookTitle)}</h1>\n${authorLine}</section>`;
    frontPages.push({
      id: 'titlepage',
      href: 'titlepage.xhtml',
      title: bookTitle,
      xhtml: wrapXhtml(bookTitle, tpBody, 'frontmatter'),
    });
  }

  const allPages = [...frontPages, ...bodyPages];
  const firstBodyHref = bodyPages.length ? bodyPages[0].href : (allPages[0]?.href || 'nav.xhtml');

  const containerXml = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n'
    + '<rootfiles>\n'
    + '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>\n'
    + '</rootfiles>\n'
    + '</container>\n';

  const metadataItems = [
    `<dc:identifier id="bookid">${escXml(bookId)}</dc:identifier>`,
    `<dc:title>${escXml(bookTitle)}</dc:title>`,
    ...(bookAuthor ? [`<dc:creator id="creator">${escXml(bookAuthor)}</dc:creator>`] : []),
    '<dc:language>en</dc:language>',
    `<meta property="dcterms:modified">${modified}</meta>`,
    ...(cover ? ['<meta name="cover" content="cover-img"/>'] : []),
  ];

  const manifestItems = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
    ...(cover ? [`<item id="cover-img" href="${cover.href}" media-type="${escXml(cover.mediaType)}" properties="cover-image"/>`] : []),
    ...allPages.map((p) => `<item id="${p.id}" href="${p.href}" media-type="application/xhtml+xml"/>`),
  ];

  const spineItems = allPages.map((p) => `<itemref idref="${p.id}"/>`);

  const contentOpf = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="en">\n'
    + '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n'
    + metadataItems.join('\n') + '\n'
    + '</metadata>\n'
    + '<manifest>\n'
    + manifestItems.join('\n') + '\n'
    + '</manifest>\n'
    + '<spine toc="ncx">\n'
    + spineItems.join('\n') + '\n'
    + '</spine>\n'
    + '</package>\n';

  const renderNavList = (nodes) => '<ol>\n'
    + nodes.map((node) => {
      const sub = node.children && node.children.length ? `\n${renderNavList(node.children)}` : '';
      return `<li><a href="${node.href}">${escXml(node.title)}</a>${sub}</li>`;
    }).join('\n')
    + '\n</ol>';

  const landmarks = [
    ...(cover ? ['<li><a epub:type="cover" href="cover.xhtml">Cover</a></li>'] : []),
    ...(useTitlePage ? ['<li><a epub:type="titlepage" href="titlepage.xhtml">Title page</a></li>'] : []),
    '<li><a epub:type="toc" href="nav.xhtml#toc">Contents</a></li>',
    `<li><a epub:type="bodymatter" href="${firstBodyHref}">Start of the book</a></li>`,
  ];

  const navBody = '<nav epub:type="toc" id="toc">\n'
    + '<h1>Contents</h1>\n'
    + `${renderNavList(tocTree)}\n`
    + '</nav>\n'
    + '<nav epub:type="landmarks" id="landmarks" hidden="hidden">\n'
    + '<h2>Landmarks</h2>\n'
    + '<ol>\n'
    + landmarks.join('\n') + '\n'
    + '</ol>\n'
    + '</nav>';
  const navXhtml = wrapXhtml('Contents', navBody);

  let playOrder = 0;
  let maxDepth = 1;
  const renderNcxPoints = (nodes, depth = 1) => {
    if (nodes.length && depth > maxDepth) maxDepth = depth;
    return nodes.map((node) => {
      playOrder++;
      const npId = `np${playOrder}`;
      const order = playOrder;
      const childrenXml = node.children && node.children.length
        ? `\n${renderNcxPoints(node.children, depth + 1)}\n`
        : '';
      return `<navPoint id="${npId}" playOrder="${order}">`
        + `<navLabel><text>${escXml(node.title)}</text></navLabel>`
        + `<content src="${node.href}"/>${childrenXml}</navPoint>`;
    }).join('\n');
  };
  const navPoints = renderNcxPoints(tocTree, 1);

  const tocNcx = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="en">\n'
    + '<head>\n'
    + `<meta name="dtb:uid" content="${escXml(bookId)}"/>\n`
    + `<meta name="dtb:depth" content="${maxDepth}"/>\n`
    + '<meta name="dtb:totalPageCount" content="0"/>\n'
    + '<meta name="dtb:maxPageNumber" content="0"/>\n'
    + '</head>\n'
    + `<docTitle><text>${escXml(bookTitle)}</text></docTitle>\n`
    + (bookAuthor ? `<docAuthor><text>${escXml(bookAuthor)}</text></docAuthor>\n` : '')
    + '<navMap>\n'
    + navPoints + '\n'
    + '</navMap>\n'
    + '</ncx>\n';

  // Per EPUB specification, mimetype MUST be the very first entry and uncompressed (makeZip stores uncompressed).
  const entries = [
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: containerXml },
    { name: 'OEBPS/content.opf', data: contentOpf },
    { name: 'OEBPS/nav.xhtml', data: navXhtml },
    { name: 'OEBPS/toc.ncx', data: tocNcx },
    { name: 'OEBPS/style.css', data: styleCss },
    ...(cover ? [{ name: `OEBPS/${cover.href}`, data: cover.data }] : []),
    ...allPages.map((p) => ({ name: `OEBPS/${p.href}`, data: p.xhtml })),
  ];

  return makeZip(entries);
}
