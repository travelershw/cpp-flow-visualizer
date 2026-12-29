// SVG rendering, pan/zoom and export for flowchart graphs.

import { layoutAnnotations } from './annotations.js';

const EDGE_COLORS = {
  flow: '#94a3b8',
  true: '#16a34a',
  false: '#ef4444',
  loop: '#6366f1',
  case: '#4f46e5',
  jump: '#8b5cf6',
  exception: '#f59e0b',
  goto: '#f59e0b',
  fallthrough: '#f59e0b',
};

const EDGE_ORDER = ['flow', 'loop', 'true', 'false', 'case', 'fallthrough', 'jump', 'exception', 'goto'];

const TAG_THEME = {
  yes: { bg: '#ecfdf3', border: '#a6f4c5', text: '#067647' },
  no: { bg: '#fef3f2', border: '#fecdca', text: '#b42318' },
  case: { bg: '#eef2ff', border: '#c7d2fe', text: '#3538cd' },
  exception: { bg: '#fff7ed', border: '#fed7aa', text: '#b93815' },
  other: { bg: '#f8fafc', border: '#d0d5dd', text: '#475467' },
  fallthrough: { bg: '#fff7ed', border: '#fed7aa', text: '#b93815' },
};

const NODE_FONT = "'Cascadia Code', 'JetBrains Mono', Consolas, 'Microsoft YaHei', 'PingFang SC', monospace";
const NOTE_FONT = "'Inter', 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif";

function nodeTheme(node) {
  const variant = node.variant;
  if (node.kind === 'terminal') {
    if (variant === 'return') return { fill: '#fff1f2', stroke: '#fda4af', text: '#9f1239' };
    if (variant === 'throw') return { fill: '#fff7ed', stroke: '#fdba74', text: '#9a3412' };
    return { fill: '#ecfdf3', stroke: '#86efac', text: '#065f46' };
  }
  if (node.kind === 'decision') return { fill: '#fffbeb', stroke: '#f2c14e', text: '#78350f' };
  if (node.kind === 'loop') {
    if (variant === 'exception') return { fill: '#fff7ed', stroke: '#fdba74', text: '#9a3412' };
    return { fill: '#eef4ff', stroke: '#a9bbff', text: '#1e3a8a' };
  }
  if (node.kind === 'jump') {
    if (variant === 'goto') return { fill: '#fffbeb', stroke: '#fcd34d', text: '#92400e' };
    return { fill: '#f5f3ff', stroke: '#c4b5fd', text: '#5b21b6' };
  }
  if (node.kind === 'label') return { fill: '#ffffff', stroke: '#94a3b8', text: '#334155' };
  if (node.kind === 'empty') return { fill: '#f8fafc', stroke: '#cbd5e1', text: '#64748b' };
  if (node.kind === 'error') return { fill: '#fff1f2', stroke: '#fb7185', text: '#9f1239' };
  return { fill: '#ffffff', stroke: '#cbd5e1', text: '#1e293b' };
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmt(n) {
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(2)).toString();
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function dist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function simplifyPoints(points) {
  const pts = [];
  for (const p of points) {
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.01 && Math.abs(last.y - p.y) < 0.01) continue;
    pts.push(p);
  }
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 0.01) continue; // collinear middle point
    out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function roundedPolylinePath(points, radius = 9) {
  const pts = simplifyPoints(points);
  if (pts.length < 2) return '';
  if (pts.length === 2) {
    return `M ${fmt(pts[0].x)} ${fmt(pts[0].y)} L ${fmt(pts[1].x)} ${fmt(pts[1].y)}`;
  }
  let d = `M ${fmt(pts[0].x)} ${fmt(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    const l1 = dist(prev, cur);
    const l2 = dist(cur, next);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    if (r < 0.5) {
      d += ` L ${fmt(cur.x)} ${fmt(cur.y)}`;
      continue;
    }
    const u1x = (cur.x - prev.x) / l1;
    const u1y = (cur.y - prev.y) / l1;
    const u2x = (next.x - cur.x) / l2;
    const u2y = (next.y - cur.y) / l2;
    const bx = cur.x - u1x * r;
    const by = cur.y - u1y * r;
    const ax = cur.x + u2x * r;
    const ay = cur.y + u2y * r;
    d += ` L ${fmt(bx)} ${fmt(by)} Q ${fmt(cur.x)} ${fmt(cur.y)} ${fmt(ax)} ${fmt(ay)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${fmt(last.x)} ${fmt(last.y)}`;
  return d;
}

function edgePath(edge) {
  const pts = edge.points;
  if (edge.curve && pts.length >= 4) {
    const [a, c1, c2, b] = pts;
    return `M ${fmt(a.x)} ${fmt(a.y)} C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(b.x)} ${fmt(b.y)}`;
  }
  return roundedPolylinePath(pts, 9);
}

// ---------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------

function edgeKindClass(kind) {
  return EDGE_COLORS[kind] ? kind : 'flow';
}

function renderEdge(edge) {
  const kind = edgeKindClass(edge.kind);
  const d = edgePath(edge);
  if (!d) return '';
  const marker = edge.arrow ? ` marker-end="url(#arrow-${kind})"` : '';
  const cls = `flow-edge edge-${kind}${edge.dashed ? ' is-dashed' : ''}`;
  return `<path class="${cls}" d="${d}" fill="none"${marker}/>`;
}

function renderNodeShape(node, theme) {
  const { w, h, kind, shape } = node;
  const strokeDash = kind === 'empty' || kind === 'label' || kind === 'error' ? ' stroke-dasharray="4 3"' : '';
  if (shape === 'diamond') {
    return `<polygon class="node-shape" points="${fmt(w / 2)},0 ${w},${fmt(h / 2)} ${fmt(w / 2)},${h} 0,${fmt(h / 2)}" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.5" stroke-linejoin="round"/>`;
  }
  if (shape === 'terminal') {
    return `<rect class="node-shape" x="0" y="0" width="${w}" height="${h}" rx="${fmt(h / 2)}" ry="${fmt(h / 2)}" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.5"/>`;
  }
  if (shape === 'hexagon') {
    const c = Math.min(16, h / 2);
    return `<polygon class="node-shape" points="${c},0 ${w - c},0 ${w},${fmt(h / 2)} ${w - c},${h} ${c},${h} 0,${fmt(h / 2)}" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.5" stroke-linejoin="round"/>`;
  }
  const rx = kind === 'label' ? 8 : kind === 'jump' ? 10 : 9;
  return `<rect class="node-shape" x="0" y="0" width="${w}" height="${h}" rx="${rx}" ry="${rx}" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.5"${strokeDash}/>`;
}

function renderNode(node) {
  const theme = nodeTheme(node);
  const cls = [
    'flow-node',
    `node-${node.kind}`,
    node.variant ? `variant-${node.variant}` : '',
    node.clickable ? 'is-clickable' : '',
  ].filter(Boolean).join(' ');
  const title = escapeXml(node.tooltip || node.text || '');
  const dataLine = node.clickable ? ` data-line="${node.line}" data-end-line="${node.endLine ?? node.line}"` : '';
  const interactive = node.clickable
    ? ` tabindex="0" role="button" aria-label="${escapeXml(`第 ${node.line} 行：${node.tooltip || node.text || '代码节点'}。按回车定位到源码。`.slice(0, 320))}"`
    : '';
  const transform = `translate(${fmt(node.x)} ${fmt(node.y)})`;

  let shape = renderNodeShape(node, theme);
  if (node.kind === 'jump') {
    shape = `<rect class="node-shape" x="0" y="0" width="${node.w}" height="${node.h}" rx="10" ry="10" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.5" stroke-dasharray="4 3"/>`;
  }
  if (node.kind === 'label') {
    shape = `<rect class="node-shape" x="0" y="0" width="${node.w}" height="${node.h}" rx="8" ry="8" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.4" stroke-dasharray="4 3"/>`;
  }

  const lineHeight = node.lineHeight || 18;
  const startY = node.h / 2 - ((node.lines.length - 1) * lineHeight) / 2;
  const weight = node.kind === 'terminal' ? 600 : node.kind === 'empty' ? 500 : 500;
  const tspans = node.lines.map((line, i) => (
    `<text class="node-text" x="${fmt(node.w / 2)}" y="${fmt(startY + i * lineHeight)}" text-anchor="middle" dominant-baseline="central" font-size="${node.fontSize || 13}" font-weight="${weight}" fill="${theme.text}">${escapeXml(line)}</text>`
  )).join('');

  const badge = node.line
    ? `<text class="node-line" x="${fmt(node.w - 1)}" y="-6" text-anchor="end" font-size="10" fill="#94a3b8">L${node.line}</text>`
    : '';

  return `<g class="${cls}" data-node-id="${escapeXml(node.id)}"${dataLine}${interactive} transform="${transform}"><title>${title}</title>${shape}${tspans}${badge}</g>`;
}

function renderTag(tag) {
  const theme = TAG_THEME[tag.color] ?? TAG_THEME.other;
  const x = tag.x - tag.w / 2;
  const y = tag.y - tag.h / 2;
  const lh = tag.lineHeight || 15;
  const startY = tag.h / 2 - ((tag.lines.length - 1) * lh) / 2;
  const text = tag.lines.map((line, i) => (
    `<text x="${fmt(tag.w / 2)}" y="${fmt(startY + i * lh)}" text-anchor="middle" dominant-baseline="central" font-size="${tag.fontSize || 11}" font-weight="600" fill="${theme.text}">${escapeXml(line)}</text>`
  )).join('');
  return `<g class="flow-tag tag-${tag.color}" transform="translate(${fmt(x)} ${fmt(y)})"><rect x="0" y="0" width="${tag.w}" height="${tag.h}" rx="${fmt(tag.h / 2)}" ry="${fmt(tag.h / 2)}" fill="${theme.bg}" stroke="${theme.border}" stroke-width="1"/>${text}</g>`;
}

function annotationAria(annotation, theme, number) {
  const note = annotation.note ? `，${annotation.note}` : '';
  return `AI 批注 ${number}，${theme.label}，${annotation.title}${note} 点击定位到第 ${annotation.line} 行。`;
}

function renderAnnotationLeader(leader) {
  const { from, to, color } = leader;
  const bend = Math.max(40, Math.min(96, (to.x - from.x) * 0.45));
  const d = `M ${fmt(from.x)} ${fmt(from.y)} C ${fmt(from.x + bend)} ${fmt(from.y)} ${fmt(to.x - bend)} ${fmt(to.y)} ${fmt(to.x)} ${fmt(to.y)}`;
  return `<g class="annotation-leader"><circle cx="${fmt(from.x)}" cy="${fmt(from.y)}" r="2.6" fill="${color}"/><path d="${d}" fill="none" stroke="${color}"/></g>`;
}

function renderAnnotationBadge(badge) {
  const a = badge.theme;
  const ann = badge.annotation;
  const line = ann.line;
  const endLine = ann.endLine ?? line;
  const note = ann.note;
  const title = `${a.label}：${ann.title}${note ? `\n${note}` : ''}`;
  const aria = escapeXml(annotationAria(ann, a, badge.number));
  return `<g class="annotation-badge annotation-link" data-annotation-link="1" data-line="${line}" data-end-line="${endLine}" tabindex="0" role="button" aria-label="${aria}"><title>${escapeXml(title)}</title><circle class="annotation-badge-ring" cx="${fmt(badge.x)}" cy="${fmt(badge.y)}" r="${fmt(badge.r)}" fill="${badge.theme.badge}" stroke="#ffffff" stroke-width="1.6"/><text class="annotation-number" x="${fmt(badge.x)}" y="${fmt(badge.y)}" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="750" fill="#ffffff">${badge.number}</text></g>`;
}

function renderAnnotationCard(card, layout) {
  const a = card.theme;
  const ann = card.annotation;
  const aria = escapeXml(annotationAria(ann, a, card.number));
  const titleLineHeight = layout.titleLineHeight ?? 15;
  const noteLineHeight = layout.noteLineHeight ?? 15;
  const titleFontSize = layout.titleFontSize ?? 11.5;
  const noteFontSize = layout.noteFontSize ?? 11;
  const titleX = layout.titleXOffset ?? 28;
  const titleStartY = (layout.cardPaddingY ?? 9) + titleLineHeight / 2;
  const titles = card.titleLines.map((line, i) => (
    `<text class="annotation-card-title" x="${titleX}" y="${fmt(titleStartY + i * titleLineHeight)}" dominant-baseline="central" font-size="${titleFontSize}" font-weight="700" fill="${a.title}">${escapeXml(line)}</text>`
  )).join('');
  const noteStartY = titleStartY + card.titleLines.length * titleLineHeight + 3;
  const notes = card.noteLines.map((line, i) => (
    `<text class="annotation-card-note" x="${titleX}" y="${fmt(noteStartY + i * noteLineHeight)}" dominant-baseline="central" font-size="${noteFontSize}" fill="${a.note}">${escapeXml(line)}</text>`
  )).join('');
  const fullTitle = `${a.label}：${ann.title}${ann.note ? `\n${ann.note}` : ''}`;
  return `<g class="annotation-card annotation-link" data-annotation-link="1" data-line="${ann.line}" data-end-line="${ann.endLine ?? ann.line}" tabindex="0" role="button" aria-label="${aria}" transform="translate(${fmt(card.x)} ${fmt(card.y)})"><title>${escapeXml(fullTitle)}</title><rect class="annotation-card-bg" x="0" y="0" width="${card.w}" height="${card.h}" rx="10" ry="10" fill="${a.fill}" stroke="${a.border}" stroke-width="1.3"/><circle cx="16" cy="17" r="8.5" fill="${a.badge}"/><text class="annotation-number" x="16" y="17" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="750" fill="#ffffff">${card.number}</text>${titles}${notes}</g>`;
}

function defsMarkup() {
  const markers = Object.entries(EDGE_COLORS).map(([kind, color]) => (
    `<marker id="arrow-${kind}" viewBox="0 0 9 9" refX="7.4" refY="4.5" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M 0.5 0.8 L 8.2 4.5 L 0.5 8.2 Z" fill="${color}"/></marker>`
  )).join('');
  return `<defs>${markers}<filter id="node-shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#0f172a" flood-opacity="0.10"/></filter></defs>`;
}

function styleMarkup() {
  return `<style>
    .flow-edge { stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
    .flow-edge.is-dashed { stroke-dasharray: 5 5; stroke-width: 1.6; }
    .edge-flow { stroke: ${EDGE_COLORS.flow}; }
    .edge-true { stroke: ${EDGE_COLORS.true}; }
    .edge-false { stroke: ${EDGE_COLORS.false}; }
    .edge-loop { stroke: ${EDGE_COLORS.loop}; }
    .edge-case { stroke: ${EDGE_COLORS.case}; }
    .edge-jump { stroke: ${EDGE_COLORS.jump}; }
    .edge-exception { stroke: ${EDGE_COLORS.exception}; }
    .edge-goto { stroke: ${EDGE_COLORS.goto}; }
    .edge-fallthrough { stroke: ${EDGE_COLORS.fallthrough}; }
    .flow-node .node-shape { filter: url(#node-shadow); transition: stroke-width .15s ease; }
    .flow-node.is-clickable { cursor: pointer; }
    .flow-node.is-clickable:hover .node-shape { stroke-width: 2.2; }
    .flow-node.is-active .node-shape { stroke: #4f46e5 !important; stroke-width: 2.4 !important; }
    .node-text { font-family: ${NODE_FONT}; letter-spacing: -0.1px; }
    .node-line { font-family: ${NODE_FONT}; font-weight: 500; letter-spacing: 0.2px; }
    .flow-tag text { font-family: ${NODE_FONT}; letter-spacing: 0.1px; }
    .flow-tag rect { filter: url(#node-shadow); }
    .annotation-leader path { stroke-width: 1.35; stroke-dasharray: 4 4; stroke-linecap: round; opacity: .82; }
    .annotation-link { cursor: pointer; }
    .annotation-link:focus { outline: none; }
    .annotation-number { font-family: ${NOTE_FONT}; }
    .annotation-card-title, .annotation-card-note { font-family: ${NOTE_FONT}; letter-spacing: 0; }
    .annotation-card-bg { filter: drop-shadow(0 2px 4px rgba(15, 23, 42, 0.10)); transition: stroke-width .15s ease; }
    .annotation-card:hover .annotation-card-bg,
    .annotation-link:focus-visible .annotation-card-bg { stroke-width: 2.2; }
    .annotation-badge-ring { filter: drop-shadow(0 1px 2px rgba(15, 23, 42, 0.22)); transition: stroke-width .15s ease; }
    .annotation-badge:hover .annotation-badge-ring,
    .annotation-link:focus-visible .annotation-badge-ring { stroke-width: 2.4; }
  </style>`;
}

/**
 * Render a complete, standalone SVG document string.
 * @param {object} graph
 * @param {{background?: boolean, annotationLayout?: object|null}} options
 */
export function renderFlowSVG(graph, { background = false, annotationLayout = null } = {}) {
  const layout = annotationLayout ?? layoutAnnotations(graph, []);
  const edges = graph.edges
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const ka = EDGE_ORDER.indexOf(a.e.kind);
      const kb = EDGE_ORDER.indexOf(b.e.kind);
      return (ka === -1 ? 99 : ka) - (kb === -1 ? 99 : kb) || a.i - b.i;
    })
    .map(({ e }) => renderEdge(e))
    .join('');
  const nodes = graph.nodes.map((n) => renderNode(n)).join('');
  const tags = graph.tags.map((t) => renderTag(t)).join('');
  const leaderMarkup = (layout.leaders ?? []).map((leader) => renderAnnotationLeader(leader)).join('');
  const badgeMarkup = (layout.badges ?? []).map((badge) => renderAnnotationBadge(badge)).join('');
  const cardMarkup = (layout.cards ?? []).map((card) => renderAnnotationCard(card, layout)).join('');
  const width = layout.width ?? graph.width;
  const height = layout.height ?? graph.height;
  const bg = background
    ? `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Flowchart">
${styleMarkup()}
${defsMarkup()}
${bg}
<g class="flow-root">
<g class="flow-edges">${edges}</g>
${leaderMarkup ? `<g class="flow-annotation-leaders">${leaderMarkup}</g>` : ''}
<g class="flow-nodes">${nodes}</g>
<g class="flow-tags">${tags}</g>
${(badgeMarkup || cardMarkup) ? `<g class="flow-annotations">${badgeMarkup}${cardMarkup}</g>` : ''}
</g>
</svg>`;
}

// ---------------------------------------------------------------------------
// Interactive viewport controller
// ---------------------------------------------------------------------------

export class FlowView {
  constructor({ svg, viewport, onNodeSelect, onAnnotationSelect, onBackgroundClick, onViewChange }) {
    this.svg = svg;
    this.viewport = viewport;
    this.onNodeSelect = onNodeSelect ?? (() => {});
    this.onAnnotationSelect = onAnnotationSelect ?? (() => {});
    this.onBackgroundClick = onBackgroundClick ?? (() => {});
    this.onViewChange = onViewChange ?? (() => {});
    this.graph = null;
    this.annotations = [];
    this.showAnnotations = true;
    this.annotationLayout = null;
    this.canvasWidth = 0;
    this.canvasHeight = 1;
    this.view = { x: 0, y: 0, w: 1, h: 1 };
    this.fitMode = true;
    this.activeNodeId = null;
    this.drag = null;
    this.suppressClick = false;

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onWheel = this._onWheel.bind(this);
    this._onResize = this._onResize.bind(this);
    this.svg.addEventListener('pointerdown', this._onPointerDown);
    this.svg.addEventListener('pointermove', this._onPointerMove);
    this.svg.addEventListener('pointerup', this._onPointerUp);
    this.svg.addEventListener('pointercancel', this._onPointerUp);
    this.svg.addEventListener('wheel', this._onWheel, { passive: false });
    this.svg.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const annotationEl = e.target.closest?.('.annotation-link');
      if (annotationEl) {
        e.preventDefault();
        this._selectAnnotation(annotationEl);
        return;
      }
      const nodeEl = e.target.closest?.('.flow-node.is-clickable');
      if (!nodeEl) return;
      const id = nodeEl.getAttribute('data-node-id');
      if (!id) return;
      e.preventDefault();
      this.setActiveNode(id);
      this.onNodeSelect(id);
    });
    this.svg.addEventListener('dblclick', (e) => {
      if (!e.target.closest('.flow-node.is-clickable') && !e.target.closest('.annotation-link')) this.fit();
    });
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(this._onResize);
      this._ro.observe(this.viewport);
    }
  }

  size() {
    return {
      w: Math.max(1, this.viewport.clientWidth),
      h: Math.max(1, this.viewport.clientHeight),
    };
  }

  _renderCurrent() {
    if (!this.graph) return;
    const layout = layoutAnnotations(this.graph, this.showAnnotations ? this.annotations : []);
    this.annotationLayout = layout;
    this.canvasWidth = layout.width || this.graph.width;
    this.canvasHeight = layout.height || this.graph.height;
    this.svg.innerHTML = renderFlowSVG(this.graph, { background: false, annotationLayout: layout });
  }

  setGraph(graph, { annotations = [], showAnnotations = this.showAnnotations } = {}) {
    this.graph = graph;
    this.annotations = Array.isArray(annotations) ? annotations : [];
    this.showAnnotations = showAnnotations !== false;
    this.activeNodeId = null;
    this._renderCurrent();
    const { w: W, h: H } = this.size();
    const margin = 34;
    const cw = Math.max(1, this.canvasWidth);
    const ch = Math.max(1, this.canvasHeight);
    const fitScale = Math.min((W - margin * 2) / cw, (H - margin * 2) / ch);
    const hasNotes = (this.annotationLayout?.attachedCount ?? 0) > 0;
    if (!hasNotes && fitScale < 0.6) {
      // Very tall / wide charts become unreadably small when squeezed into
      // the viewport. Start at a readable zoom, anchored to the top-left
      // corner; the Fit button still gives the complete overview.
      const scale = 0.6;
      const vw = W / scale;
      const vh = H / scale;
      const m = 18 / scale;
      const x = cw <= vw - m * 2 ? cw / 2 - vw / 2 : -m;
      const y = -m;
      this.view = { x, y, w: vw, h: vh };
      this.fitMode = false;
      this._applyView();
      return true;
    }
    this.fit();
    return false;
  }

  /** Replace the AI annotation overlay without rebuilding the graph. */
  setAnnotations(annotations, { show = this.showAnnotations, refit = true } = {}) {
    if (!this.graph) return;
    this.annotations = Array.isArray(annotations) ? annotations : [];
    this.showAnnotations = show !== false;
    this._renderCurrent();
    if (refit) this.fit();
  }

  getAttachedAnnotationCount() {
    return this.annotationLayout?.attachedCount ?? 0;
  }

  _selectAnnotation(el) {
    const line = Number(el.getAttribute('data-line'));
    if (!Number.isFinite(line) || line <= 0) return;
    const endLine = Number(el.getAttribute('data-end-line')) || line;
    this.onAnnotationSelect({ line, endLine });
  }

  clear() {
    this.graph = null;
    this.annotations = [];
    this.annotationLayout = null;
    this.activeNodeId = null;
    this.canvasWidth = 0;
    this.canvasHeight = 1;
    this.svg.innerHTML = '';
    this.svg.removeAttribute('viewBox');
  }

  fit() {
    if (!this.graph) return;
    const { w: W, h: H } = this.size();
    const margin = 34;
    const gw = Math.max(1, this.canvasWidth || this.graph.width);
    const gh = Math.max(1, this.canvasHeight || this.graph.height);
    let scale = Math.min((W - margin * 2) / gw, (H - margin * 2) / gh);
    if (!Number.isFinite(scale) || scale <= 0) scale = 0.5;
    scale = Math.max(0.08, Math.min(1.12, scale));
    const vw = W / scale;
    const vh = H / scale;
    this.view = {
      x: gw / 2 - vw / 2,
      y: gh / 2 - vh / 2,
      w: vw,
      h: vh,
    };
    this.fitMode = true;
    this._applyView();
  }

  _applyView() {
    const { x, y, w, h } = this.view;
    this.svg.setAttribute('viewBox', `${fmt(x)} ${fmt(y)} ${fmt(w)} ${fmt(h)}`);
    const { w: W } = this.size();
    const scale = W / w;
    this.onViewChange(scale);
  }

  _onResize() {
    if (!this.graph) return;
    if (this.fitMode) {
      this.fit();
      return;
    }
    const { w: W, h: H } = this.size();
    const cx = this.view.x + this.view.w / 2;
    const cy = this.view.y + this.view.h / 2;
    const scale = W / this.view.w;
    const vw = W / scale;
    const vh = H / scale;
    this.view = { x: cx - vw / 2, y: cy - vh / 2, w: vw, h: vh };
    this._applyView();
  }

  zoomBy(factor, center = null) {
    if (!this.graph) return;
    const { w: W, h: H } = this.size();
    const px = center ? (center.clientX - this.svg.getBoundingClientRect().left) / W : 0.5;
    const py = center ? (center.clientY - this.svg.getBoundingClientRect().top) / H : 0.5;
    const clampedPx = Math.max(0, Math.min(1, px));
    const clampedPy = Math.max(0, Math.min(1, py));
    const currentScale = W / this.view.w;
    const nextScale = Math.max(0.08, Math.min(3.2, currentScale * factor));
    const vw = W / nextScale;
    const vh = H / nextScale;
    const anchorX = this.view.x + clampedPx * this.view.w;
    const anchorY = this.view.y + clampedPy * this.view.h;
    this.view = {
      x: anchorX - clampedPx * vw,
      y: anchorY - clampedPy * vh,
      w: vw,
      h: vh,
    };
    this.fitMode = false;
    this._applyView();
  }

  _onWheel(e) {
    if (!this.graph) return;
    e.preventDefault();
    let delta = e.deltaY;
    if (e.deltaMode === 1) delta *= 16;
    else if (e.deltaMode === 2) delta *= 120;
    const factor = Math.exp(-delta * 0.0014);
    this.zoomBy(factor, { clientX: e.clientX, clientY: e.clientY });
  }

  _onPointerDown(e) {
    if (!this.graph) return;
    if (e.button !== undefined && e.button !== 0) return;
    this.drag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
      target: e.target,
    };
    try { this.svg.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    this.svg.classList.add('is-grabbing');
  }

  _onPointerMove(e) {
    if (!this.drag || this.drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - this.drag.lastX;
    const dy = e.clientY - this.drag.lastY;
    this.drag.lastX = e.clientX;
    this.drag.lastY = e.clientY;
    if (!this.drag.moved && Math.hypot(e.clientX - this.drag.startX, e.clientY - this.drag.startY) > 4) {
      this.drag.moved = true;
    }
    if (!this.drag.moved) return;
    const { w: W, h: H } = this.size();
    this.view.x -= dx * (this.view.w / W);
    this.view.y -= dy * (this.view.h / H);
    this.fitMode = false;
    this._applyView();
  }

  _onPointerUp(e) {
    if (!this.drag || this.drag.pointerId !== e.pointerId) return;
    const drag = this.drag;
    this.drag = null;
    this.svg.classList.remove('is-grabbing');
    try { this.svg.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (drag.moved) return;
    const annotationEl = drag.target.closest?.('.annotation-link');
    if (annotationEl) {
      this._selectAnnotation(annotationEl);
      return;
    }
    const nodeEl = drag.target.closest?.('.flow-node');
    if (nodeEl) {
      const id = nodeEl.getAttribute('data-node-id');
      if (nodeEl.classList.contains('is-clickable') && id) {
        this.setActiveNode(id);
        this.onNodeSelect(id);
      }
      return;
    }
    this.setActiveNode(null);
    this.onBackgroundClick();
  }

  setActiveNode(id) {
    this.activeNodeId = id;
    if (!this.svg) return;
    for (const el of this.svg.querySelectorAll('.flow-node.is-active')) el.classList.remove('is-active');
    if (id) {
      const el = this.svg.querySelector(`.flow-node[data-node-id="${cssEscape(id)}"]`);
      el?.classList.add('is-active');
    }
  }

  svgStringForExport() {
    if (!this.graph) return '';
    const layout = this.annotationLayout ?? layoutAnnotations(this.graph, this.showAnnotations ? this.annotations : []);
    return renderFlowSVG(this.graph, { background: true, annotationLayout: layout });
  }

  async pngBlob(scale = 2) {
    if (!this.graph) throw new Error('No flowchart to export');
    const svgText = this.svgStringForExport();
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('无法生成 PNG'));
        img.src = url;
      });
      const maxDim = 8192;
      const canvasWidth = this.canvasWidth || this.graph.width;
      const canvasHeight = this.canvasHeight || this.graph.height;
      let effectiveScale = scale;
      const longest = Math.max(canvasWidth, canvasHeight);
      if (longest * effectiveScale > maxDim) effectiveScale = maxDim / longest;
      effectiveScale = Math.max(0.25, effectiveScale);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(canvasWidth * effectiveScale));
      canvas.height = Math.max(1, Math.round(canvasHeight * effectiveScale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(effectiveScale, effectiveScale);
      ctx.drawImage(img, 0, 0);
      return await new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('无法生成 PNG'))), 'image/png');
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

function cssEscape(value) {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
  return String(value).replace(/["\\]/g, '\\$&');
}
