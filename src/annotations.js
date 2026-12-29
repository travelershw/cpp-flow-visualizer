// AI flowchart annotations: parse the machine-readable block from an AI answer,
// map annotations to flowchart nodes and compute the SVG note rail geometry.

import { wrapText, truncateChars } from './core/text.js';

const ANNOTATION_FENCE_RE = /```[ \t]*flowc-annotations[^\n\r]*\r?\n?([\s\S]*?)```/gi;
const ANNOTATION_OPEN_RE = /```[ \t]*flowc-annotations[^\n\r]*\r?\n?[\s\S]*$/i;

export const ANNOTATION_THEMES = {
  error: {
    label: '错误',
    fill: '#fff7f7',
    border: '#fda4af',
    accent: '#e11d48',
    badge: '#e5484d',
    title: '#9f1239',
    note: '#7f1d1d',
  },
  warning: {
    label: '警告',
    fill: '#fffbeb',
    border: '#fcd34d',
    accent: '#d97706',
    badge: '#f59e0b',
    title: '#92400e',
    note: '#78350f',
  },
  info: {
    label: '提示',
    fill: '#eff6ff',
    border: '#93c5fd',
    accent: '#2563eb',
    badge: '#3b82f6',
    title: '#1e40af',
    note: '#1e3a8a',
  },
  suggestion: {
    label: '建议',
    fill: '#f5f3ff',
    border: '#c4b5fd',
    accent: '#7c3aed',
    badge: '#8b5cf6',
    title: '#5b21b6',
    note: '#4c1d95',
  },
};

const SEVERITY_ALIASES = {
  error: 'error',
  fatal: 'error',
  critical: 'error',
  bug: 'error',
  warning: 'warning',
  warn: 'warning',
  caution: 'warning',
  info: 'info',
  information: 'info',
  note: 'info',
  hint: 'info',
  suggestion: 'suggestion',
  suggest: 'suggestion',
  improvement: 'suggestion',
  tip: 'suggestion',
};

const MAX_ANNOTATIONS = 24;
const CARD_WIDTH = 212;
const CARD_PADDING_X = 10;
const CARD_PADDING_Y = 9;
const TITLE_LINE_HEIGHT = 15;
const NOTE_LINE_HEIGHT = 15;
const CARD_GAP = 12;
const RAIL_TOP = 48;
const RAIL_RIGHT_PADDING = 44;
const TITLE_FONT_SIZE = 11.5;
const NOTE_FONT_SIZE = 11;

function normalizeSeverity(value) {
  const key = String(value ?? '').trim().toLowerCase();
  return SEVERITY_ALIASES[key] ?? 'info';
}

function normalizeLine(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeAnnotation(item) {
  if (!item || typeof item !== 'object') return null;
  const line = normalizeLine(item.line ?? item.lineNumber ?? item.startLine);
  if (!line) return null;
  let endLine = normalizeLine(item.endLine ?? item.end_line ?? item.endLineNumber) ?? line;
  if (endLine < line) endLine = line;

  const severity = normalizeSeverity(item.severity ?? item.level ?? item.type);
  const rawTitle = String(item.title ?? item.label ?? '').replace(/\s+/g, ' ').trim();
  const rawNote = String(item.note ?? item.message ?? item.comment ?? item.text ?? item.detail ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!rawTitle && !rawNote) return null;
  const title = truncateChars(rawTitle || 'AI 批注', 30);
  const note = truncateChars(rawNote, 180);
  const rawNode = item.node ?? item.nodeId ?? item.node_id ?? null;
  const node = rawNode === null || rawNode === undefined || rawNode === ''
    ? null
    : String(rawNode).trim().slice(0, 32) || null;
  return { line, endLine, severity, title, note, node };
}

function parseAnnotationBody(body) {
  let text = String(body ?? '').trim();
  if (!text) return [];
  text = text.replace(/^```[a-zA-Z0-9_-]*\s*/, '').trim();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    const fixed = text.replace(/,\s*([\]}])/g, '$1');
    try {
      data = JSON.parse(fixed);
    } catch {
      const start = text.indexOf('[');
      const end = text.lastIndexOf(']');
      if (start !== -1 && end > start) {
        try { data = JSON.parse(text.slice(start, end + 1).replace(/,\s*([\]}])/g, '$1')); } catch { /* ignore */ }
      }
    }
  }
  if (!data) return [];
  const items = Array.isArray(data)
    ? data
    : Array.isArray(data.annotations)
      ? data.annotations
      : [];
  if (!items.length) return [];
  const result = [];
  const seen = new Set();
  for (const item of items) {
    const annotation = normalizeAnnotation(item);
    if (!annotation) continue;
    const key = `${annotation.line}:${annotation.endLine}:${annotation.severity}:${annotation.title}:${annotation.note}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(annotation);
    if (result.length >= MAX_ANNOTATIONS) break;
  }
  return result;
}

/**
 * Pull `flowc-annotations` fenced JSON blocks out of an AI answer.
 * The returned cleanText is safe to render as Markdown. Incomplete blocks
 * (for example while the answer is still streaming) are hidden too.
 */
export function extractFlowAnnotations(text) {
  const source = String(text ?? '');
  let annotations = [];
  let hadBlock = false;

  let cleanText = source.replace(ANNOTATION_FENCE_RE, (_match, body) => {
    hadBlock = true;
    annotations = annotations.concat(parseAnnotationBody(body));
    return '';
  });

  // A trailing, not-yet-closed block while streaming. It is stripped from the
  // visible answer; valid JSON inside would already have been parsed above.
  cleanText = cleanText.replace(ANNOTATION_OPEN_RE, () => {
    hadBlock = true;
    return '';
  });

  cleanText = cleanText.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  const unique = [];
  const seen = new Set();
  for (const a of annotations) {
    const key = `${a.line}:${a.endLine}:${a.severity}:${a.title}:${a.note}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(a);
    if (unique.length >= MAX_ANNOTATIONS) break;
  }
  return { cleanText, annotations: unique, hadBlock };
}

function nodeRange(node) {
  const start = Number.isFinite(node.line) && node.line > 0 ? node.line : null;
  if (!start) return null;
  const end = Number.isFinite(node.endLine) && node.endLine >= start ? node.endLine : start;
  return [start, end];
}

/**
 * Resolve normalized annotations to current flowchart nodes.
 * Preference: explicit node id (when consistent with the line), containing
 * node range, then a node within two lines. Annotations with no reasonable
 * target are dropped.
 */
export function resolveAnnotations(graph, annotations) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const lineNodes = nodes.filter((n) => nodeRange(n));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const resolved = [];

  for (let index = 0; index < (annotations ?? []).length; index++) {
    const annotation = annotations[index];
    let target = null;

    if (annotation.node) {
      const candidate = byId.get(annotation.node);
      const range = candidate ? nodeRange(candidate) : null;
      if (candidate && range && annotation.line >= range[0] - 1 && annotation.line <= range[1] + 1) {
        target = candidate;
      }
    }

    if (!target) {
      const containing = lineNodes.filter((n) => {
        const [start, end] = nodeRange(n);
        return annotation.line >= start && annotation.line <= end;
      });
      if (containing.length) {
        containing.sort((a, b) => {
          const ra = nodeRange(a);
          const rb = nodeRange(b);
          return (ra[1] - ra[0]) - (rb[1] - rb[0]);
        });
        target = containing[0];
      }
    }

    if (!target) {
      let best = null;
      let bestDistance = Infinity;
      for (const n of lineNodes) {
        const [start, end] = nodeRange(n);
        let distance = 0;
        if (annotation.line < start) distance = start - annotation.line;
        else if (annotation.line > end) distance = annotation.line - end;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = n;
        }
      }
      if (best && bestDistance <= 2) target = best;
    }

    if (target) resolved.push({ ...annotation, node: target, nodeId: target.id, index });
  }
  return resolved;
}

function cardSize(annotation) {
  const theme = ANNOTATION_THEMES[annotation.severity] ?? ANNOTATION_THEMES.info;
  const titleText = `${theme.label} · ${annotation.title || 'AI 批注'}`;
  const textWidth = CARD_WIDTH - 28 - CARD_PADDING_X;
  const titleLines = wrapText(titleText, textWidth, TITLE_FONT_SIZE, 2);
  const noteLines = annotation.note ? wrapText(annotation.note, textWidth, NOTE_FONT_SIZE, 5) : [];
  const height = Math.ceil(
    CARD_PADDING_Y + titleLines.length * TITLE_LINE_HEIGHT
    + (noteLines.length ? 3 + noteLines.length * NOTE_LINE_HEIGHT : 0)
    + CARD_PADDING_Y,
  );
  return { theme, titleLines, noteLines, height };
}

/**
 * Compute the right-hand note rail. The original graph coordinates are kept;
 * cards live to the right of the graph and the canvas is widened.
 */
export function layoutAnnotations(graph, annotations) {
  const width0 = graph?.width ?? 0;
  const height0 = graph?.height ?? 0;
  const empty = {
    width: width0,
    height: height0,
    cards: [],
    badges: [],
    leaders: [],
    attachedCount: 0,
    railX: null,
  };
  if (!graph || !annotations?.length) return empty;

  const resolved = resolveAnnotations(graph, annotations);
  if (!resolved.length) return empty;

  const sorted = [...resolved].sort((a, b) => {
    if (a.node.y !== b.node.y) return a.node.y - b.node.y;
    if (a.node.x !== b.node.x) return a.node.x - b.node.x;
    if (a.line !== b.line) return a.line - b.line;
    return a.index - b.index;
  });

  const railX = width0 - 10;
  const cards = [];
  const badges = [];
  const leaders = [];
  const badgeCounts = new Map();
  let cursorY = RAIL_TOP;

  for (const item of sorted) {
    const { theme, titleLines, noteLines, height } = cardSize(item);
    const node = item.node;
    const desiredTop = Math.max(RAIL_TOP, node.y + node.h / 2 - height / 2);
    const y = Math.max(cursorY, desiredTop);
    cursorY = y + height + CARD_GAP;
    const number = cards.length + 1;

    const card = {
      number,
      x: railX,
      y,
      w: CARD_WIDTH,
      h: height,
      theme,
      titleLines,
      noteLines,
      annotation: item,
      line: item.line,
      endLine: item.endLine,
      severity: item.severity,
    };
    cards.push(card);

    const offset = badgeCounts.get(node.id) ?? 0;
    badgeCounts.set(node.id, offset + 1);
    badges.push({
      number,
      x: node.x + node.w - 2 - offset * 17,
      y: node.y + 2,
      r: 8.5,
      theme,
      line: item.line,
      endLine: item.endLine,
      annotation: item,
    });

    leaders.push({
      from: { x: node.x + node.w, y: node.y + node.h / 2 },
      to: { x: railX, y: y + 17 },
      color: theme.accent,
    });
  }

  const lastBottom = cursorY - CARD_GAP;
  return {
    width: Math.ceil(railX + CARD_WIDTH + RAIL_RIGHT_PADDING),
    height: Math.ceil(Math.max(height0, lastBottom + 44)),
    cards,
    badges,
    leaders,
    attachedCount: cards.length,
    railX,
    cardWidth: CARD_WIDTH,
    titleLineHeight: TITLE_LINE_HEIGHT,
    noteLineHeight: NOTE_LINE_HEIGHT,
    titleFontSize: TITLE_FONT_SIZE,
    noteFontSize: NOTE_FONT_SIZE,
    titleXOffset: 28,
    cardPaddingY: CARD_PADDING_Y,
  };
}
