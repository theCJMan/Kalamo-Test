// Convert draw.io (.drawio, .dio, .drawio.xml, .drawio.svg) diagrams into editable Kalamo Excalidraw SVGs
// (<name>.excalidraw.svg with <metadata id="excalidraw-scene">). Pure browser ES module, zero dependencies, 100% offline.

function genId(prefix = 'el') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) || 1;
}

function escXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripHtmlLabel(raw) {
  if (!raw) return '';
  let s = String(raw)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  const txt = new DOMParser().parseFromString(`<!doctype html><body>${s}`, 'text/html').body.textContent || '';
  return txt.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function parseStyle(styleStr) {
  const out = {};
  for (const part of String(styleStr || '').split(';')) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf('=');
    if (eq < 0) out[p] = true;
    else out[p.slice(0, eq).trim()] = p.slice(eq + 1).trim();
  }
  return out;
}

function normColor(val, fallback) {
  if (!val || val === 'none' || val === 'default') return fallback;
  if (/^#[0-9a-f]{3,8}$/i.test(val)) return val;
  if (/^[0-9a-f]{6}$/i.test(val)) return '#' + val;
  return val;
}

/** Decompress draw.io's standard base64 + raw-deflate + URI-encoded <diagram> body. */
async function decodeDiagramContent(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<')) return trimmed;
  // Base64 -> Uint8Array -> inflate-raw -> decodeURIComponent
  const bin = atob(trimmed.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress compressed draw.io diagrams. Re-save in draw.io with "Compressed" unchecked.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buf);
  try {
    return decodeURIComponent(utf8);
  } catch (e) {
    return utf8;
  }
}

/** Extract one or more { name, modelDoc } pages from a .drawio / .dio / .drawio.svg file text. */
async function extractPages(fileText, fallbackName) {
  const parser = new DOMParser();
  let xmlText = String(fileText || '').trim();
  // Support .drawio.svg (SVG with embedded mxfile in root content="...")
  if (/^<(?:!doctype\s+svg|\?xml[^>]*>\s*<svg|svg)/i.test(xmlText)) {
    const svgDoc = parser.parseFromString(xmlText, 'image/svg+xml');
    const embedded = svgDoc.documentElement?.getAttribute('content');
    if (embedded) xmlText = embedded;
  }
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Could not parse this draw.io file (invalid XML).');
  }

  const diagrams = [...doc.querySelectorAll('diagram')];
  if (!diagrams.length) {
    if (doc.querySelector('mxGraphModel')) {
      return [{ name: fallbackName || 'Diagram', modelDoc: doc }];
    }
    throw new Error('No draw.io diagram found in this file.');
  }

  const pages = [];
  for (let i = 0; i < diagrams.length; i++) {
    const d = diagrams[i];
    const pageName = d.getAttribute('name') || `${fallbackName || 'Diagram'}${diagrams.length > 1 ? ` ${i + 1}` : ''}`;
    const inlineModel = d.querySelector('mxGraphModel');
    if (inlineModel) {
      const subDoc = parser.parseFromString(new XMLSerializer().serializeToString(inlineModel), 'application/xml');
      pages.push({ name: pageName, modelDoc: subDoc });
    } else {
      const decoded = await decodeDiagramContent(d.textContent || '');
      if (decoded && decoded.trim().startsWith('<')) {
        const subDoc = parser.parseFromString(decoded, 'application/xml');
        if (!subDoc.querySelector('parsererror')) pages.push({ name: pageName, modelDoc: subDoc });
      }
    }
  }
  if (!pages.length) throw new Error('Could not decode any diagram pages from this draw.io file.');
  return pages;
}

function baseExcalElement(overrides) {
  const id = overrides.id || genId(overrides.type || 'el');
  return {
    id,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: hashSeed(id),
    version: 1,
    versionNonce: hashSeed(id + '_v1'),
    isDeleted: false,
    boundElements: [],
    updated: Date.now(),
    link: null,
    locked: false,
    ...overrides,
  };
}

function makeTextElement({ id, text, x, y, width, height, fontSize = 16, strokeColor = '#1e1e1e', containerId = null, textAlign = 'center', verticalAlign = 'middle' }) {
  const lines = String(text || '').split('\n');
  const lineH = Math.round(fontSize * 1.25);
  const estW = Math.max(20, Math.min(width || 800, Math.max(...lines.map((l) => l.length)) * fontSize * 0.62 + 8));
  const estH = Math.max(lineH, lines.length * lineH);
  return baseExcalElement({
    id: id || genId('txt'),
    type: 'text',
    x: containerId ? x + Math.max(0, (width - estW) / 2) : x,
    y: containerId ? y + Math.max(0, (height - estH) / 2) : y,
    width: containerId ? estW : Math.max(width || 0, estW),
    height: containerId ? estH : Math.max(height || 0, estH),
    strokeColor,
    backgroundColor: 'transparent',
    strokeWidth: 1,
    text,
    originalText: text,
    fontSize,
    fontFamily: 1,
    textAlign,
    verticalAlign,
    containerId,
    lineHeight: 1.25,
    autoResize: true,
  });
}

/** Convert one mxGraphModel XML document into { elements, svg }. */
function convertModelToExcalidraw(modelDoc) {
  const cellMap = new Map();
  const cells = [];

  // Normalize both <mxCell> and <object>/<UserObject> wrapping <mxCell>
  for (const el of modelDoc.querySelectorAll('mxCell')) {
    const parentTag = el.parentElement;
    const isWrapper = parentTag && /^(object|UserObject)$/i.test(parentTag.tagName);
    const id = (isWrapper && parentTag.getAttribute('id')) || el.getAttribute('id') || genId('c');
    const value = (isWrapper && parentTag.getAttribute('label')) || el.getAttribute('value') || '';
    const style = parseStyle(el.getAttribute('style') || '');
    const parent = el.getAttribute('parent') || '';
    const vertex = el.getAttribute('vertex') === '1';
    const edge = el.getAttribute('edge') === '1';
    const source = el.getAttribute('source') || '';
    const target = el.getAttribute('target') || '';
    const geom = el.querySelector(':scope > mxGeometry');
    const cell = { id, value, style, parent, vertex, edge, source, target, geom };
    cellMap.set(id, cell);
    cells.push(cell);
  }

  // Compute absolute bounding boxes for vertices (resolving parent container offsets)
  const absBoxCache = new Map();
  function getAbsBox(cellId) {
    if (absBoxCache.has(cellId)) return absBoxCache.get(cellId);
    const c = cellMap.get(cellId);
    if (!c || !c.geom) return null;
    const x = parseFloat(c.geom.getAttribute('x') || '0') || 0;
    const y = parseFloat(c.geom.getAttribute('y') || '0') || 0;
    const w = parseFloat(c.geom.getAttribute('width') || '120') || 120;
    const h = parseFloat(c.geom.getAttribute('height') || '60') || 60;
    let ox = 0, oy = 0;
    if (c.parent && c.parent !== '0' && c.parent !== '1') {
      const pBox = getAbsBox(c.parent);
      if (pBox) { ox = pBox.x; oy = pBox.y; }
    }
    const box = { x: ox + x, y: oy + y, w, h };
    absBoxCache.set(cellId, box);
    return box;
  }

  const elements = [];
  const excalIdByCell = new Map();
  const shapeByExcalId = new Map();
  const svgShapes = [];
  const svgEdges = [];

  // 1. Vertices (shapes + text labels)
  for (const c of cells) {
    if (!c.vertex || c.id === '0' || c.id === '1') continue;
    const box = getAbsBox(c.id);
    if (!box) continue;
    const st = c.style;
    const label = stripHtmlLabel(c.value);
    const isPureText = st.text === true || (st.fillColor === 'none' && st.strokeColor === 'none');
    const fontSize = Math.max(10, Math.min(48, parseFloat(st.fontSize) || 16));
    const fontColor = normColor(st.fontColor, '#1e1e1e');
    const strokeColor = st.strokeColor === 'none' ? 'transparent' : normColor(st.strokeColor, '#1e1e1e');
    const bgColor = st.fillColor === 'none' ? 'transparent' : normColor(st.fillColor, '#ffffff');
    const strokeWidth = Math.max(1, Math.min(8, parseFloat(st.strokeWidth) || 2));
    const strokeStyle = st.dashed === '1' ? 'dashed' : 'solid';
    const opacity = Math.max(10, Math.min(100, parseFloat(st.opacity) || 100));

    if (isPureText) {
      if (!label) continue;
      const tEl = makeTextElement({
        text: label,
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h,
        fontSize,
        strokeColor: fontColor,
        textAlign: st.align === 'left' ? 'left' : st.align === 'right' ? 'right' : 'center',
      });
      elements.push(tEl);
      excalIdByCell.set(c.id, tEl.id);
      svgShapes.push({ kind: 'text', x: box.x, y: box.y, w: box.w, h: box.h, label, fontSize, fontColor });
      continue;
    }

    let shapeType = 'rectangle';
    if (st.ellipse === true || st.shape === 'ellipse' || st.shape === 'doubleEllipse') shapeType = 'ellipse';
    else if (st.rhombus === true || st.shape === 'rhombus') shapeType = 'diamond';

    const shapeId = genId('shp');
    const bound = [];
    let textEl = null;
    if (label) {
      const txtId = genId('txt');
      bound.push({ id: txtId, type: 'text' });
      textEl = makeTextElement({
        id: txtId,
        text: label,
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h,
        fontSize,
        strokeColor: fontColor,
        containerId: shapeId,
      });
    }

    const shapeEl = baseExcalElement({
      id: shapeId,
      type: shapeType,
      x: box.x,
      y: box.y,
      width: box.w,
      height: box.h,
      strokeColor,
      backgroundColor: bgColor,
      strokeWidth,
      strokeStyle,
      opacity,
      roundness: shapeType === 'rectangle' && (st.rounded === '1' || st.arcSize) ? { type: 3 } : null,
      boundElements: bound,
    });

    elements.push(shapeEl);
    if (textEl) elements.push(textEl);
    excalIdByCell.set(c.id, shapeId);
    shapeByExcalId.set(shapeId, shapeEl);
    svgShapes.push({
      kind: shapeType,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      rounded: st.rounded === '1',
      strokeColor,
      bgColor,
      strokeWidth,
      dashed: st.dashed === '1',
      opacity: opacity / 100,
      label,
      fontSize,
      fontColor,
    });
  }

  // Helper: find connection point on border of box A towards point B
  function borderPoint(box, tx, ty) {
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    const dx = tx - cx, dy = ty - cy;
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return { x: cx, y: cy };
    const sx = Math.abs(dx) > 0.01 ? (box.w / 2) / Math.abs(dx) : Infinity;
    const sy = Math.abs(dy) > 0.01 ? (box.h / 2) / Math.abs(dy) : Infinity;
    const t = Math.min(sx, sy);
    return { x: cx + dx * t, y: cy + dy * t };
  }

  // 2. Edges (arrows / lines)
  for (const c of cells) {
    if (!c.edge) continue;
    const st = c.style;
    const srcBox = c.source ? getAbsBox(c.source) : null;
    const tgtBox = c.target ? getAbsBox(c.target) : null;

    let startPt = null, endPt = null;
    const waypoints = [];
    if (c.geom) {
      for (const pt of c.geom.querySelectorAll(':scope > mxPoint')) {
        const as = pt.getAttribute('as');
        const px = parseFloat(pt.getAttribute('x') || '0') || 0;
        const py = parseFloat(pt.getAttribute('y') || '0') || 0;
        if (as === 'sourcePoint') startPt = { x: px, y: py };
        else if (as === 'targetPoint') endPt = { x: px, y: py };
      }
      const arr = c.geom.querySelector(':scope > Array[as="points"]');
      if (arr) {
        for (const pt of arr.querySelectorAll('mxPoint')) {
          waypoints.push({ x: parseFloat(pt.getAttribute('x') || '0') || 0, y: parseFloat(pt.getAttribute('y') || '0') || 0 });
        }
      }
    }

    if (!startPt && srcBox) {
      const aim = waypoints[0] || endPt || (tgtBox ? { x: tgtBox.x + tgtBox.w / 2, y: tgtBox.y + tgtBox.h / 2 } : { x: srcBox.x + srcBox.w, y: srcBox.y + srcBox.h / 2 });
      startPt = borderPoint(srcBox, aim.x, aim.y);
    }
    if (!endPt && tgtBox) {
      const aim = waypoints[waypoints.length - 1] || startPt || (srcBox ? { x: srcBox.x + srcBox.w / 2, y: srcBox.y + srcBox.h / 2 } : { x: tgtBox.x, y: tgtBox.y + tgtBox.h / 2 });
      endPt = borderPoint(tgtBox, aim.x, aim.y);
    }
    if (!startPt || !endPt) continue;

    const absPts = [startPt, ...waypoints, endPt];
    const ox = absPts[0].x, oy = absPts[0].y;
    const relPts = absPts.map((p) => [Math.round((p.x - ox) * 10) / 10, Math.round((p.y - oy) * 10) / 10]);
    const xs = absPts.map((p) => p.x), ys = absPts.map((p) => p.y);
    const w = Math.max(1, Math.max(...xs) - Math.min(...xs));
    const h = Math.max(1, Math.max(...ys) - Math.min(...ys));

    const hasEndArrow = st.endArrow !== 'none';
    const hasStartArrow = st.startArrow && st.startArrow !== 'none';
    const strokeColor = normColor(st.strokeColor, '#1e1e1e');
    const strokeWidth = Math.max(1, Math.min(8, parseFloat(st.strokeWidth) || 2));
    const strokeStyle = st.dashed === '1' ? 'dashed' : 'solid';
    const arrowId = genId('arr');
    const label = stripHtmlLabel(c.value);

    const srcExcal = c.source ? excalIdByCell.get(c.source) : null;
    const tgtExcal = c.target ? excalIdByCell.get(c.target) : null;

    const arrowEl = baseExcalElement({
      id: arrowId,
      type: hasEndArrow || hasStartArrow ? 'arrow' : 'line',
      x: ox,
      y: oy,
      width: w,
      height: h,
      strokeColor,
      backgroundColor: 'transparent',
      strokeWidth,
      strokeStyle,
      points: relPts,
      lastCommittedPoint: null,
      startBinding: srcExcal ? { elementId: srcExcal, focus: 0, gap: 4 } : null,
      endBinding: tgtExcal ? { elementId: tgtExcal, focus: 0, gap: 4 } : null,
      startArrowhead: hasStartArrow ? 'arrow' : null,
      endArrowhead: hasEndArrow ? 'arrow' : null,
    });
    if (srcExcal && shapeByExcalId.has(srcExcal)) shapeByExcalId.get(srcExcal).boundElements.push({ id: arrowId, type: 'arrow' });
    if (tgtExcal && shapeByExcalId.has(tgtExcal)) shapeByExcalId.get(tgtExcal).boundElements.push({ id: arrowId, type: 'arrow' });
    elements.push(arrowEl);

    if (label) {
      const mid = absPts[Math.floor(absPts.length / 2)];
      const prev = absPts[Math.max(0, Math.floor(absPts.length / 2) - 1)];
      const lx = (mid.x + prev.x) / 2;
      const ly = (mid.y + prev.y) / 2;
      const lblEl = makeTextElement({
        text: label,
        x: lx - 40,
        y: ly - 12,
        width: 80,
        height: 24,
        fontSize: Math.max(10, Math.min(32, parseFloat(st.fontSize) || 14)),
        strokeColor: normColor(st.fontColor, '#1e1e1e'),
      });
      elements.push(lblEl);
    }

    svgEdges.push({ pts: absPts, strokeColor, strokeWidth, dashed: st.dashed === '1', hasEndArrow, hasStartArrow, label });
  }

  // Compute viewBox with padding
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x, y) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const s of svgShapes) { grow(s.x, s.y); grow(s.x + s.w, s.y + s.h); }
  for (const e of svgEdges) { for (const p of e.pts) grow(p.x, p.y); }
  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 400; maxY = 240; }
  const pad = 28;
  const vx = Math.floor(minX - pad), vy = Math.floor(minY - pad);
  const vw = Math.max(120, Math.ceil(maxX - minX + pad * 2));
  const vh = Math.max(80, Math.ceil(maxY - minY + pad * 2));

  // Build crisp SVG preview + embedded Excalidraw scene JSON
  const sceneJson = JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'kalamo-bhala-drawio-import',
    elements,
    appState: { viewBackgroundColor: '#ffffff', gridSize: null },
    files: {},
  });

  const renderLines = (label, cx, cy, fontSize, color) => {
    const lines = String(label || '').split('\n');
    const lh = fontSize * 1.25;
    const startY = cy - ((lines.length - 1) * lh) / 2;
    return lines
      .map((ln, idx) => `<text x="${cx}" y="${(startY + idx * lh).toFixed(1)}" fill="${escXml(color)}" font-family="system-ui, -apple-system, sans-serif" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central">${escXml(ln)}</text>`)
      .join('');
  };

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}">`);
  parts.push(`<metadata id="excalidraw-scene">${escXml(sceneJson)}</metadata>`);
  parts.push(`<defs><marker id="kb-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="context-stroke"/></marker></defs>`);
  parts.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#ffffff"/>`);

  for (const s of svgShapes) {
    if (s.kind === 'text') {
      parts.push(renderLines(s.label, s.x + s.w / 2, s.y + s.h / 2, s.fontSize, s.fontColor));
      continue;
    }
    const dash = s.dashed ? ' stroke-dasharray="6 4"' : '';
    const op = s.opacity < 1 ? ` opacity="${s.opacity.toFixed(2)}"` : '';
    const stroke = s.strokeColor === 'transparent' ? 'none' : escXml(s.strokeColor);
    const fill = s.bgColor === 'transparent' ? 'none' : escXml(s.bgColor);
    if (s.kind === 'ellipse') {
      parts.push(`<ellipse cx="${s.x + s.w / 2}" cy="${s.y + s.h / 2}" rx="${s.w / 2}" ry="${s.h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${s.strokeWidth}"${dash}${op}/>`);
    } else if (s.kind === 'diamond') {
      const mx = s.x + s.w / 2, my = s.y + s.h / 2;
      parts.push(`<polygon points="${mx},${s.y} ${s.x + s.w},${my} ${mx},${s.y + s.h} ${s.x},${my}" fill="${fill}" stroke="${stroke}" stroke-width="${s.strokeWidth}"${dash}${op}/>`);
    } else {
      const rx = s.rounded ? ' rx="8" ry="8"' : '';
      parts.push(`<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}"${rx} fill="${fill}" stroke="${stroke}" stroke-width="${s.strokeWidth}"${dash}${op}/>`);
    }
    if (s.label) parts.push(renderLines(s.label, s.x + s.w / 2, s.y + s.h / 2, s.fontSize, s.fontColor));
  }

  for (const e of svgEdges) {
    const ptsStr = e.pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const dash = e.dashed ? ' stroke-dasharray="6 4"' : '';
    const mEnd = e.hasEndArrow ? ' marker-end="url(#kb-arrow)"' : '';
    const mStart = e.hasStartArrow ? ' marker-start="url(#kb-arrow)"' : '';
    parts.push(`<polyline points="${ptsStr}" fill="none" stroke="${escXml(e.strokeColor)}" stroke-width="${e.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dash}${mStart}${mEnd}/>`);
    if (e.label) {
      const mid = e.pts[Math.floor(e.pts.length / 2)];
      const prev = e.pts[Math.max(0, Math.floor(e.pts.length / 2) - 1)];
      parts.push(renderLines(e.label, (mid.x + prev.x) / 2, (mid.y + prev.y) / 2 - 10, 13, '#1e1e1e'));
    }
  }

  parts.push('</svg>');
  return { elements, svg: parts.join('') };
}

/**
 * Convert a draw.io file's text into an array of editable Excalidraw pages:
 * [{ name: string, svg: string, elementCount: number }]
 */
export async function convertDrawioToExcalidraw(fileText, fallbackName = 'Diagram') {
  const pages = await extractPages(fileText, fallbackName);
  return pages.map((p) => {
    const { elements, svg } = convertModelToExcalidraw(p.modelDoc);
    return { name: p.name, svg, elementCount: elements.length };
  });
}

export const isDrawioFile = (name) => /\.(?:drawio|dio|drawio\.xml|drawio\.svg)$/i.test(String(name || ''));
