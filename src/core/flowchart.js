// Structured flowchart layout engine.
// AST -> positioned nodes, edges and labels. Pure JS, no DOM dependencies.

import { wrapText, textWidth, maxLineWidth, truncateChars } from './text.js';
import {
  codeLabel,
  conditionInfo,
  getElseStatement,
  getSwitchGroups,
  namedCodeChildren,
  isEmptyStatement,
} from './ast.js';

const VGAP = 34;
const HGAP = 44;
const LANE = 30;
const PAD = 44;

const NODE_STYLE = {
  process: { fontSize: 12.5, lineHeight: 18, maxTextWidth: 264, padX: 16, padY: 9, minWidth: 124, minHeight: 36, maxLines: 4 },
  terminal: { fontSize: 13, lineHeight: 18, maxTextWidth: 250, padX: 26, padY: 9, minWidth: 100, minHeight: 36, maxLines: 3 },
  decision: { fontSize: 12.5, lineHeight: 18, maxTextWidth: 196, padX: 20, padY: 20, minWidth: 150, minHeight: 78, maxLines: 3 },
  loop: { fontSize: 12.5, lineHeight: 18, maxTextWidth: 220, padX: 28, padY: 9, minWidth: 156, minHeight: 40, maxLines: 3 },
  jump: { fontSize: 12.5, lineHeight: 18, maxTextWidth: 142, padX: 18, padY: 8, minWidth: 86, minHeight: 34, maxLines: 2 },
  label: { fontSize: 12, lineHeight: 17, maxTextWidth: 180, padX: 14, padY: 6, minWidth: 62, minHeight: 30, maxLines: 2 },
  empty: { fontSize: 11.5, lineHeight: 16, maxTextWidth: 160, padX: 14, padY: 6, minWidth: 62, minHeight: 30, maxLines: 2 },
  error: { fontSize: 12, lineHeight: 17, maxTextWidth: 220, padX: 16, padY: 9, minWidth: 124, minHeight: 36, maxLines: 4 },
};

// ---------------------------------------------------------------------------
// Basic geometry
// ---------------------------------------------------------------------------

function point(x, y) { return { x, y }; }
function nTop(n) { return point(n.x + n.w / 2, n.y); }
function nBottom(n) { return point(n.x + n.w / 2, n.y + n.h); }
function nLeft(n) { return point(n.x, n.y + n.h / 2); }
function nRight(n) { return point(n.x + n.w, n.y + n.h / 2); }
function nMidY(n) { return n.y + n.h / 2; }

function lineMeta(node) {
  if (!node || !node.startPosition) return { line: null, endLine: null };
  return { line: node.startPosition.row + 1, endLine: node.endPosition.row + 1 };
}

function placeCentered(node, cx, y) {
  node.x = Math.round(cx - node.w / 2);
  node.y = Math.round(y);
}

function makeNode(bc, kind, text, meta = {}) {
  const style = NODE_STYLE[kind] ?? NODE_STYLE.process;
  const raw = String(text ?? '').trim();
  const tooltip = meta.tooltip ?? (raw || undefined);
  const lines = wrapText(raw || ' ', style.maxTextWidth, style.fontSize, style.maxLines);
  const tw = maxLineWidth(lines, style.fontSize);
  const lineCount = lines.length;
  let width;
  let height;

  if (kind === 'decision') {
    const th = lineCount * style.lineHeight;
    height = Math.max(style.minHeight, th + style.padY * 2);
    const usable = Math.max(0.24, 1 - th / height);
    width = Math.max(style.minWidth, Math.ceil((tw + 10) / usable) + 10);
  } else {
    width = Math.max(style.minWidth, Math.ceil(tw + style.padX * 2));
    height = Math.max(style.minHeight, lineCount * style.lineHeight + style.padY * 2);
  }

  return {
    id: `n${bc.nextId++}`,
    kind,
    variant: meta.variant ?? null,
    shape: kind === 'decision' ? 'diamond' : kind === 'terminal' ? 'terminal' : kind === 'loop' ? 'hexagon' : 'rect',
    text: raw,
    lines,
    x: 0,
    y: 0,
    w: Math.ceil(width),
    h: Math.ceil(height),
    fontSize: style.fontSize,
    lineHeight: style.lineHeight,
    line: Number.isFinite(meta.line) ? meta.line : null,
    endLine: Number.isFinite(meta.endLine) ? meta.endLine : (Number.isFinite(meta.line) ? meta.line : null),
    tooltip,
    clickable: Number.isFinite(meta.line) && meta.line > 0,
  };
}

function makeStubNode(bc, text, meta = {}) {
  return makeNode(bc, 'empty', text, meta);
}

// ---------------------------------------------------------------------------
// Labels ("是 / 否 / case ...") rendered as small chips
// ---------------------------------------------------------------------------

function makeTag(lines, color) {
  const arr = (Array.isArray(lines) ? lines : [lines]).map((l) => String(l));
  const fontSize = 11;
  const lineHeight = 15;
  const padX = 8;
  const padY = 4;
  const w = Math.ceil(Math.max(...arr.map((l) => textWidth(l, fontSize))) + padX * 2);
  const h = arr.length * lineHeight + padY * 2;
  return { lines: arr, text: arr.join('\n'), w, h, color, x: 0, y: 0, fontSize, lineHeight };
}

function putTag(seg, tag, cx, cy) {
  tag.x = Math.round(cx);
  tag.y = Math.round(cy);
  seg.tags.push(tag);
  return tag;
}

function freeTag(seg, text, color, cx, cy) {
  return putTag(seg, makeTag([text], color), cx, cy);
}

/** Green "是" label to the right of a downward edge starting at a diamond bottom vertex. */
function addYesTag(seg, dec, centerY) {
  const tag = makeTag(['是'], 'yes');
  return putTag(seg, tag, dec.x + dec.w / 2 + 9 + tag.w / 2, centerY);
}

/** Red/neutral label to the right of a diamond's right vertex, above its outgoing line. */
function addRightTag(seg, dec, text = '否', color = 'no') {
  const tag = makeTag([text], color);
  return putTag(seg, tag, dec.x + dec.w + 9 + tag.w / 2, nMidY(dec) - 13);
}

/** Label to the right of a downward edge leaving a diamond bottom vertex. */
function addBelowTag(seg, dec, text = '否', color = 'no', gap = 15) {
  const tag = makeTag([text], color);
  return putTag(seg, tag, dec.x + dec.w / 2 + 10 + tag.w / 2, dec.y + dec.h + gap);
}

// ---------------------------------------------------------------------------
// Segment plumbing
// ---------------------------------------------------------------------------

function newSeg() {
  return {
    nodes: [],
    edges: [],
    tags: [],
    jumps: [],
    entry: point(0, 0),
    exit: point(0, 0),
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    height: 0,
    empty: true,
  };
}

function passSeg() { return newSeg(); }

function finish(seg) {
  let left = 0;
  let right = 0;
  let top = 0;
  let bottom = 0;
  const include = (x, y) => {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  };
  for (const n of seg.nodes) {
    include(n.x, n.y);
    include(n.x + n.w, n.y + n.h);
  }
  for (const e of seg.edges) for (const p of e.points) include(p.x, p.y);
  for (const t of seg.tags) {
    include(t.x - t.w / 2, t.y - t.h / 2);
    include(t.x + t.w / 2, t.y + t.h / 2);
  }
  if (seg.entry) include(seg.entry.x, seg.entry.y);
  if (seg.exit) include(seg.exit.x, seg.exit.y);
  seg.left = left;
  seg.right = right;
  seg.top = top;
  seg.bottom = bottom;
  seg.height = bottom - top;
  seg.empty = seg.nodes.length === 0 && seg.edges.length === 0 && seg.tags.length === 0;
  return seg;
}

function shiftSeg(seg, dx, dy) {
  if (dx === 0 && dy === 0) return seg;
  for (const n of seg.nodes) {
    n.x += dx;
    n.y += dy;
  }
  for (const e of seg.edges) {
    for (const p of e.points) {
      p.x += dx;
      p.y += dy;
    }
  }
  for (const t of seg.tags) {
    t.x += dx;
    t.y += dy;
  }
  if (seg.entry) {
    seg.entry.x += dx;
    seg.entry.y += dy;
  }
  if (seg.exit) {
    seg.exit.x += dx;
    seg.exit.y += dy;
  }
  return finish(seg);
}

function mergeSeg(target, source) {
  target.nodes.push(...source.nodes);
  target.edges.push(...source.edges);
  target.tags.push(...source.tags);
  target.jumps.push(...source.jumps);
  return target;
}

function singleNodeSeg(node, { terminal = false } = {}) {
  const seg = newSeg();
  seg.nodes.push(node);
  seg.entry = nTop(node);
  seg.exit = terminal ? null : nBottom(node);
  return finish(seg);
}

function addEdge(seg, points, kind, { arrow = true, dashed = false, curve = false } = {}) {
  const pts = [];
  for (const p of points) {
    const last = pts[pts.length - 1];
    if (!last || Math.abs(last.x - p.x) > 0.01 || Math.abs(last.y - p.y) > 0.01) {
      pts.push({ x: p.x, y: p.y });
    }
  }
  if (pts.length < 2) return null;
  const edge = { points: pts, kind, arrow, dashed, curve };
  seg.edges.push(edge);
  return edge;
}

function routeJumpEdge(seg, from, to, targetDir = 'down', kind = 'jump') {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const down = Math.max(32, Math.min(120, Math.abs(dy) * 0.42 + 20));
  const c1 = point(from.x, from.y + down);
  let c2;
  if (targetDir === 'right') {
    const d = Math.max(46, Math.min(180, Math.abs(dx) * 0.4 + 24));
    c2 = point(to.x - d, to.y);
  } else if (targetDir === 'left') {
    const d = Math.max(46, Math.min(180, Math.abs(dx) * 0.4 + 24));
    c2 = point(to.x + d, to.y);
  } else if (targetDir === 'up') {
    c2 = point(to.x, to.y + Math.max(30, Math.min(120, Math.abs(dy) * 0.4 + 20)));
  } else {
    c2 = point(to.x, to.y - Math.max(30, Math.min(120, Math.abs(dy) * 0.35 + 20)));
  }
  return addEdge(seg, [from, c1, c2, to], kind, { arrow: true, dashed: true, curve: true });
}

function consumeResolvedJumps(seg, targets) {
  if (!seg.jumps.length) return;
  const remaining = [];
  for (const j of seg.jumps) {
    const target = targets[j.kind];
    if (!target) {
      remaining.push(j);
      continue;
    }
    const node = seg.nodes.find((n) => n.id === j.nodeId);
    if (!node) continue;
    routeJumpEdge(seg, nBottom(node), target.point, target.dir, 'jump');
  }
  seg.jumps = remaining;
}

function ensureBody(seg, bc, text, line) {
  if (seg && !seg.empty) return seg;
  const n = makeStubNode(bc, text, { line, endLine: line });
  placeCentered(n, 0, 0);
  return singleNodeSeg(n);
}

// A simple vertical flow (no label-island lookahead). Used for label + statement.
function concatFlow(parts, gap = VGAP) {
  const list = parts.filter((p) => p && !p.empty);
  if (!list.length) return passSeg();
  let acc = list[0];
  for (let i = 1; i < list.length; i++) {
    if (!acc.exit) break;
    const part = list[i];
    shiftSeg(part, 0, acc.exit.y + gap);
    addEdge(acc, [acc.exit, part.entry], 'flow', { arrow: true });
    const exit = part.exit;
    mergeSeg(acc, part);
    acc.exit = exit;
    finish(acc);
  }
  return finish(acc);
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

function isLabelStatement(node) {
  return node && (node.type === 'labeled_statement' || node.type === 'statement_identifier');
}

function layoutCompound(node, bc, opts = {}) {
  const statements = namedCodeChildren(node).filter((c) => !(c.type === 'expression_statement' && isEmptyStatement(c) && !opts.keepEmptyStatements));
  return layoutSequence(statements, bc, opts);
}

function layoutSequence(statements, bc, opts = {}) {
  let acc = null;
  let i = 0;
  while (i < statements.length) {
    let stmt = statements[i];
    if (!stmt) {
      i++;
      continue;
    }
    if (stmt.type === 'expression_statement' && isEmptyStatement(stmt) && !opts.keepEmptyStatements) {
      i++;
      continue;
    }

    // After a terminating statement, skip plain unreachable code but keep
    // labeled blocks because they may be entered by goto.
    if (acc && !acc.exit && !isLabelStatement(stmt)) {
      let k = i;
      while (k < statements.length && !isLabelStatement(statements[k])) k++;
      if (k >= statements.length) break;
      i = k;
      stmt = statements[i];
    }

    const part = layoutStatement(stmt, bc, opts);
    i++;
    if (!part || part.empty) continue;

    if (!acc) {
      acc = part;
      continue;
    }

    const labelIsland = !acc.exit;
    if (labelIsland) {
      shiftSeg(part, 0, acc.bottom + VGAP);
    } else {
      shiftSeg(part, 0, acc.exit.y + VGAP);
      addEdge(acc, [acc.exit, part.entry], 'flow', { arrow: true });
    }
    const exit = part.exit;
    mergeSeg(acc, part);
    acc.exit = exit;
    finish(acc);
  }
  return acc ? finish(acc) : passSeg();
}

function layoutBranchBody(node, bc) {
  if (!node) return passSeg();
  if (node.type === 'compound_statement') return layoutCompound(node, bc);
  if (node.type === 'else_clause') {
    const inner = namedCodeChildren(node)[0];
    return inner ? layoutBranchBody(inner, bc) : passSeg();
  }
  return layoutStatement(node, bc);
}

function layoutSimple(node, bc) {
  const text0 = codeLabel(node.text, { stripSemicolon: true, maxChars: 500 });
  const isEmpty = node.type === 'expression_statement' && isEmptyStatement(node);
  const kind = node.type === 'ERROR' ? 'error' : isEmpty ? 'empty' : 'process';
  const text = isEmpty ? '（空语句）' : node.type === 'ERROR' ? (text0 || '无法解析的语法') : (text0 || '（空）');
  const n = makeNode(bc, kind, text, {
    ...lineMeta(node),
    tooltip: codeLabel(node.text, { stripSemicolon: false, maxChars: 2000 }),
  });
  placeCentered(n, 0, 0);
  return singleNodeSeg(n);
}

function layoutPreproc(node, bc) {
  const firstLine = (node.text.split(/\r?\n/)[0] ?? '').trim();
  const text = truncateChars(codeLabel(firstLine, { stripSemicolon: false, maxChars: 160 }), 90);
  const line = node.startPosition.row + 1;
  const n = makeNode(bc, 'empty', `预处理 ${text}`, { line, endLine: line, tooltip: '预处理分支不参与运行时流程图的展开' });
  placeCentered(n, 0, 0);
  return singleNodeSeg(n);
}

function layoutStatement(node, bc, opts = {}) {
  if (!node) return passSeg();
  switch (node.type) {
    case 'compound_statement':
      return layoutCompound(node, bc, opts);
    case 'if_statement':
      return layoutIf(node, bc);
    case 'while_statement':
      return layoutWhile(node, bc);
    case 'do_statement':
      return layoutDoWhile(node, bc);
    case 'for_statement':
      return layoutFor(node, bc);
    case 'for_range_loop':
      return layoutRangeFor(node, bc);
    case 'switch_statement':
      return layoutSwitch(node, bc);
    case 'return_statement':
    case 'co_return_statement':
      return layoutTerminal(node, bc, 'return');
    case 'throw_statement':
      return layoutThrow(node, bc);
    case 'break_statement':
      return layoutBreakContinue(node, bc, 'break');
    case 'continue_statement':
      return layoutBreakContinue(node, bc, 'continue');
    case 'goto_statement':
      return layoutGoto(node, bc);
    case 'labeled_statement':
      return layoutLabeled(node, bc);
    case 'try_statement':
      return layoutTry(node, bc);
    case 'declaration':
    case 'expression_statement':
    case 'using_declaration':
    case 'alias_declaration':
    case 'type_definition':
    case 'ERROR':
      return layoutSimple(node, bc);
    default:
      break;
  }
  if (node.type.startsWith('preproc_')) return layoutPreproc(node, bc);
  // Some grammar wrappers carry exactly one statement (e.g. attributed statements).
  const named = namedCodeChildren(node);
  if (named.length === 1 && ['statement', 'attributed_statement', 'compound_statement'].includes(node.type)) {
    return layoutStatement(named[0], bc, opts);
  }
  return layoutSimple(node, bc);
}

function layoutTerminal(node, bc, variant) {
  const text = codeLabel(node.text, { stripSemicolon: true, maxChars: 500 }) || (variant === 'return' ? 'return' : 'throw');
  const n = makeNode(bc, 'terminal', text, {
    variant,
    ...lineMeta(node),
    tooltip: codeLabel(node.text, { stripSemicolon: false, maxChars: 2000 }),
  });
  placeCentered(n, 0, 0);
  return singleNodeSeg(n, { terminal: true });
}

function layoutThrow(node, bc) {
  const text = codeLabel(node.text, { stripSemicolon: true, maxChars: 300 }) || 'throw';
  const n = makeNode(bc, 'terminal', text, {
    variant: 'throw',
    ...lineMeta(node),
    tooltip: codeLabel(node.text, { stripSemicolon: false, maxChars: 2000 }),
  });
  placeCentered(n, 0, 0);
  return singleNodeSeg(n, { terminal: true });
}

function layoutBreakContinue(node, bc, variant) {
  const n = makeNode(bc, 'jump', variant, {
    variant,
    ...lineMeta(node),
    tooltip: codeLabel(node.text, { stripSemicolon: false }),
  });
  placeCentered(n, 0, 0);
  const seg = singleNodeSeg(n, { terminal: true });
  seg.jumps.push({ kind: variant, nodeId: n.id });
  return seg;
}

function layoutGoto(node, bc) {
  const text = codeLabel(node.text, { stripSemicolon: true, maxChars: 200 }) || 'goto';
  const n = makeNode(bc, 'jump', text, {
    variant: 'goto',
    ...lineMeta(node),
    tooltip: codeLabel(node.text, { stripSemicolon: false }),
  });
  placeCentered(n, 0, 0);
  const seg = singleNodeSeg(n, { terminal: true });
  const target = node.children.find((c) => c.type === 'statement_identifier')?.text
    ?? node.namedChildren.find((c) => c.type === 'statement_identifier')?.text;
  if (target) bc.gotos.push({ label: target, nodeId: n.id });
  return seg;
}

function layoutLabeled(node, bc) {
  const labelNode = node.children.find((c) => c.type === 'statement_identifier')
    ?? node.namedChildren.find((c) => c.type === 'statement_identifier');
  const label = labelNode?.text ?? 'label';
  const inner = namedCodeChildren(node).find((c) => c.type !== 'statement_identifier') ?? null;
  const n = makeNode(bc, 'label', `${label}:`, {
    ...lineMeta(labelNode ?? node),
    tooltip: `标签 ${label}`,
  });
  placeCentered(n, 0, 0);
  const labelSeg = singleNodeSeg(n);
  bc.labels.set(label, n.id);
  if (!inner) return labelSeg;
  const innerSeg = layoutStatement(inner, bc);
  return concatFlow([labelSeg, innerSeg]);
}

// ---------------------------------------------------------------------------
// if
// ---------------------------------------------------------------------------

function layoutIf(node, bc) {
  const cond = conditionInfo(node);
  const condNode = cond.value ?? cond.raw ?? node;
  const dec = makeNode(bc, 'decision', cond.text || '?', {
    ...lineMeta(condNode),
    tooltip: cond.text ? `${codeLabel(node.text.split('{')[0], { stripSemicolon: false, maxChars: 500 })}` : '条件',
  });
  placeCentered(dec, 0, 0);

  const seg = newSeg();
  seg.nodes.push(dec);
  seg.entry = nTop(dec);

  const thenSeg = layoutBranchBody(node.childForFieldName('consequence'), bc);
  if (thenSeg.empty) {
    // discard an empty then block
  }
  const realThen = thenSeg.empty ? null : thenSeg;
  const altAst = getElseStatement(node);
  let elseSeg = altAst ? layoutBranchBody(altAst, bc) : null;
  if (elseSeg && elseSeg.empty) elseSeg = null;

  const branchTop = dec.h + VGAP;
  if (realThen) shiftSeg(realThen, 0, branchTop);

  if (elseSeg) {
    const baseRight = Math.max(dec.x + dec.w, realThen ? realThen.right : dec.x + dec.w);
    const targetLeft = baseRight + HGAP;
    shiftSeg(elseSeg, targetLeft - elseSeg.left, branchTop);
  }

  const thenBottom = realThen ? realThen.bottom : branchTop;
  const elseBottom = elseSeg ? elseSeg.bottom : branchTop;
  const joinY = Math.max(thenBottom, elseBottom) + VGAP;

  // True branch
  if (realThen) {
    addEdge(seg, [nBottom(dec), realThen.entry], 'true', { arrow: true });
  } else {
    addEdge(seg, [nBottom(dec), point(0, joinY)], 'true', { arrow: false });
  }
  addYesTag(seg, dec, branchTop - VGAP / 2);

  // False branch
  if (elseSeg) {
    const xE = elseSeg.entry.x;
    addEdge(seg, [nRight(dec), point(xE, nMidY(dec)), point(xE, branchTop)], 'false', { arrow: true });
  } else {
    const channelX = Math.max(dec.x + dec.w, realThen ? realThen.right : dec.x + dec.w) + LANE;
    addEdge(seg, [nRight(dec), point(channelX, nMidY(dec)), point(channelX, joinY), point(0, joinY)], 'false', { arrow: false });
  }
  addRightTag(seg, dec, '否', 'no');

  // Merge paths into the implicit join below the branches.
  if (realThen && realThen.exit) {
    addEdge(seg, [realThen.exit, point(realThen.exit.x, joinY), point(0, joinY)], 'flow', { arrow: false });
  }
  if (elseSeg && elseSeg.exit) {
    addEdge(seg, [elseSeg.exit, point(elseSeg.exit.x, joinY), point(0, joinY)], 'flow', { arrow: false });
  }

  const hasExit = elseSeg
    ? ((!realThen || !!realThen.exit) || !!elseSeg.exit)
    : true;

  if (realThen) mergeSeg(seg, realThen);
  if (elseSeg) mergeSeg(seg, elseSeg);

  seg.exit = hasExit ? point(0, joinY) : null;
  return finish(seg);
}

// ---------------------------------------------------------------------------
// while
// ---------------------------------------------------------------------------

function layoutWhile(node, bc) {
  const cond = conditionInfo(node);
  const condNode = cond.value ?? cond.raw ?? node;
  const dec = makeNode(bc, 'decision', cond.text || '?', {
    ...lineMeta(condNode),
    tooltip: codeLabel(node.text.split('{')[0], { stripSemicolon: false, maxChars: 500 }),
  });
  placeCentered(dec, 0, 0);

  const seg = newSeg();
  seg.nodes.push(dec);
  seg.entry = nTop(dec);

  const bodyAst = node.childForFieldName('body');
  let body = layoutBranchBody(bodyAst, bc);
  body = ensureBody(body, bc, '（空循环体）', node.startPosition.row + 1);
  shiftSeg(body, 0, dec.h + VGAP);
  const bodyTop = dec.h + VGAP;

  addEdge(seg, [nBottom(dec), body.entry], 'true', { arrow: true });
  addYesTag(seg, dec, bodyTop - VGAP / 2);

  const exitY = body.bottom + VGAP;
  const bodyLeft = body.left;
  const bodyRight = body.right;

  // Loop-back path on the left side.
  if (body.exit) {
    const leftLane = Math.min(dec.x, bodyLeft) - LANE;
    const backY = body.exit.y + 22;
    addEdge(seg, [
      body.exit,
      point(body.exit.x, backY),
      point(leftLane, backY),
      point(leftLane, nMidY(dec)),
      nLeft(dec),
    ], 'loop', { arrow: true });
  }

  // False path on the right side, descending past the body.
  const rightLane = Math.max(dec.x + dec.w, bodyRight) + LANE;
  addEdge(seg, [
    nRight(dec),
    point(rightLane, nMidY(dec)),
    point(rightLane, exitY),
    point(0, exitY),
  ], 'false', { arrow: false });
  addRightTag(seg, dec, '否', 'no');

  mergeSeg(seg, body);
  seg.exit = point(0, exitY);

  consumeResolvedJumps(seg, {
    break: { point: seg.exit, dir: 'down' },
    continue: { point: nLeft(dec), dir: 'right' },
  });

  return finish(seg);
}

// ---------------------------------------------------------------------------
// do ... while
// ---------------------------------------------------------------------------

function layoutDoWhile(node, bc) {
  const bodyAst = node.childForFieldName('body');
  const body = ensureBody(layoutBranchBody(bodyAst, bc), bc, '（空循环体）', node.startPosition.row + 1);

  const cond = conditionInfo(node);
  const condNode = cond.value ?? cond.raw ?? node;
  const condY = body.bottom + VGAP;
  const dec = makeNode(bc, 'decision', cond.text || '?', {
    ...lineMeta(condNode),
    tooltip: codeLabel(node.text.split('{')[0], { stripSemicolon: false, maxChars: 500 }),
  });
  placeCentered(dec, 0, condY);

  const seg = newSeg();
  seg.entry = body.entry;
  mergeSeg(seg, body);

  if (body.exit) addEdge(seg, [body.exit, nTop(dec)], 'flow', { arrow: true });

  const exitY = condY + dec.h + VGAP;
  addEdge(seg, [nBottom(dec), point(0, exitY)], 'false', { arrow: false });
  addBelowTag(seg, dec, '否', 'no', 15);

  // True path loops back to the top of the body. It merges into the incoming
  // entry line a little above the first node so that two arrowheads do not
  // collide at the node border.
  const mergeY = -12;
  const leftLane = Math.min(body.left, dec.x) - 46;
  addEdge(seg, [
    nLeft(dec),
    point(leftLane, nMidY(dec)),
    point(leftLane, mergeY),
    point(0, mergeY),
  ], 'loop', { arrow: true });
  const yesTag = makeTag(['是'], 'yes');
  putTag(seg, yesTag, dec.x - 9 - yesTag.w / 2, nMidY(dec) - 13);

  seg.nodes.push(dec);
  seg.exit = point(0, exitY);

  consumeResolvedJumps(seg, {
    break: { point: seg.exit, dir: 'down' },
    continue: { point: nLeft(dec), dir: 'right' },
  });

  // `seg.entry` (body.entry) is at y=0; loop-back merges at y=-12.
  return finish(seg);
}

// ---------------------------------------------------------------------------
// for (init; cond; update)
// ---------------------------------------------------------------------------

function layoutFor(node, bc) {
  const init = node.childForFieldName('initializer');
  const update = node.childForFieldName('update');
  const cond = conditionInfo(node);
  const condNode = cond.value ?? node.childForFieldName('condition') ?? node;
  const bodyAst = node.childForFieldName('body');

  const seg = newSeg();
  let cursorY = 0;
  let initNode = null;

  const initText = init ? codeLabel(init.text, { stripSemicolon: true, maxChars: 300 }) : '';
  if (initText) {
    initNode = makeNode(bc, 'process', initText, {
      ...lineMeta(init),
      tooltip: codeLabel(init.text, { stripSemicolon: false, maxChars: 1500 }),
    });
    placeCentered(initNode, 0, 0);
    seg.nodes.push(initNode);
    cursorY = initNode.h + VGAP;
  }

  const dec = makeNode(bc, 'decision', cond.text || 'true', {
    ...lineMeta(condNode),
    tooltip: codeLabel(node.text.split('{')[0], { stripSemicolon: false, maxChars: 500 }),
  });
  placeCentered(dec, 0, cursorY);
  seg.nodes.push(dec);
  seg.entry = initNode ? nTop(initNode) : nTop(dec);

  if (initNode) addEdge(seg, [nBottom(initNode), nTop(dec)], 'flow', { arrow: true });

  let body = ensureBody(layoutBranchBody(bodyAst, bc), bc, '（空循环体）', node.startPosition.row + 1);
  const bodyTop = cursorY + dec.h + VGAP;
  shiftSeg(body, 0, bodyTop);
  addEdge(seg, [nBottom(dec), body.entry], 'true', { arrow: true });
  addYesTag(seg, dec, bodyTop - VGAP / 2);

  // Update expression sits below the body, on the back edge.
  let updateNode = null;
  const updateText = update ? codeLabel(update.text, { stripSemicolon: true, maxChars: 300 }) : '';
  if (updateText) {
    updateNode = makeNode(bc, 'process', updateText, {
      ...lineMeta(update),
      tooltip: codeLabel(update.text, { stripSemicolon: false, maxChars: 1500 }),
    });
    placeCentered(updateNode, 0, body.bottom + VGAP);
    seg.nodes.push(updateNode);
    if (body.exit) addEdge(seg, [body.exit, nTop(updateNode)], 'flow', { arrow: true });
  }

  const exitY = Math.max(body.bottom, updateNode ? updateNode.y + updateNode.h : body.bottom) + VGAP;
  const rightLane = Math.max(dec.x + dec.w, body.right, updateNode ? updateNode.x + updateNode.w : -Infinity) + LANE;

  const backStart = updateNode ? nBottom(updateNode) : body.exit;
  if (backStart) {
    const leftLane = Math.min(dec.x, body.left, updateNode ? updateNode.x : Infinity) - LANE;
    const backY = backStart.y + 22;
    addEdge(seg, [
      backStart,
      point(backStart.x, backY),
      point(leftLane, backY),
      point(leftLane, nMidY(dec)),
      nLeft(dec),
    ], 'loop', { arrow: true });
  }

  addEdge(seg, [
    nRight(dec),
    point(rightLane, nMidY(dec)),
    point(rightLane, exitY),
    point(0, exitY),
  ], 'false', { arrow: false });
  addRightTag(seg, dec, '否', 'no');

  mergeSeg(seg, body);
  seg.exit = point(0, exitY);

  consumeResolvedJumps(seg, {
    break: { point: seg.exit, dir: 'down' },
    continue: updateNode ? { point: nTop(updateNode), dir: 'down' } : { point: nLeft(dec), dir: 'right' },
  });

  return finish(seg);
}

// ---------------------------------------------------------------------------
// range-based for
// ---------------------------------------------------------------------------

function layoutRangeFor(node, bc) {
  const bodyAst = node.childForFieldName('body');
  const headerEnd = bodyAst?.startIndex ?? node.endIndex;
  const headerText = codeLabel(node.text.slice(0, Math.max(0, headerEnd - node.startIndex)), { stripSemicolon: false, maxChars: 360 }) || 'for (...)';
  const head = makeNode(bc, 'loop', headerText, {
    ...lineMeta(node),
    tooltip: codeLabel(node.text.split('{')[0], { stripSemicolon: false, maxChars: 1200 }),
  });
  placeCentered(head, 0, 0);

  const seg = newSeg();
  seg.nodes.push(head);
  seg.entry = nTop(head);

  let body = ensureBody(layoutBranchBody(bodyAst, bc), bc, '（空循环体）', node.startPosition.row + 1);
  const bodyTop = head.h + VGAP;
  shiftSeg(body, 0, bodyTop);

  addEdge(seg, [nBottom(head), body.entry], 'flow', { arrow: true });

  const exitY = body.bottom + VGAP;
  const bodyLeft = body.left;
  const bodyRight = body.right;

  if (body.exit) {
    const leftLane = Math.min(head.x, bodyLeft) - LANE;
    const backY = body.exit.y + 22;
    addEdge(seg, [
      body.exit,
      point(body.exit.x, backY),
      point(leftLane, backY),
      point(leftLane, nMidY(head)),
      nLeft(head),
    ], 'loop', { arrow: true });
  }

  const rightLane = Math.max(head.x + head.w, bodyRight) + LANE;
  addEdge(seg, [
    nRight(head),
    point(rightLane, nMidY(head)),
    point(rightLane, exitY),
    point(0, exitY),
  ], 'false', { arrow: false });
  addRightTag(seg, head, '遍历结束', 'no');

  mergeSeg(seg, body);
  seg.exit = point(0, exitY);

  consumeResolvedJumps(seg, {
    break: { point: seg.exit, dir: 'down' },
    continue: { point: nLeft(head), dir: 'right' },
  });

  return finish(seg);
}

// ---------------------------------------------------------------------------
// switch
// ---------------------------------------------------------------------------

function stubSegment(bc, text, line) {
  const n = makeNode(bc, 'empty', text, { line, endLine: line });
  placeCentered(n, 0, 0);
  return singleNodeSeg(n);
}

const DIRECT_TERMINATORS = new Set([
  'break_statement',
  'return_statement',
  'continue_statement',
  'throw_statement',
  'goto_statement',
  'co_return_statement',
]);

// Use a compact vertical "case ladder" when every conditional case leaves the
// switch itself (break/return/...), and default (if present) is the last group.
// Fall-through-heavy switches keep the column layout, which shows them more
// faithfully.
function switchLadderPlan(groups) {
  const defaultIndex = groups.findIndex((g) => g.labels.includes('default'));
  if (defaultIndex !== -1) {
    if (defaultIndex !== groups.length - 1) return null;
    if (groups[defaultIndex].labels.length !== 1) return null;
  }
  const checks = groups.filter((_, i) => i !== defaultIndex);
  if (checks.length < 2) return null;
  for (const g of checks) {
    if (!g.statements.length) return null;
    const last = g.statements[g.statements.length - 1];
    if (!DIRECT_TERMINATORS.has(last.type)) return null;
  }
  return {
    checks,
    defaultGroup: defaultIndex === -1 ? null : groups[defaultIndex],
  };
}

function layoutSwitchLadder(node, bc, plan) {
  const { checks, defaultGroup } = plan;
  const cond = conditionInfo(node);
  const condNode = cond.value ?? cond.raw ?? node;
  const seg = newSeg();
  const header = makeNode(bc, 'process', `switch (${cond.text || '?'})`, {
    ...lineMeta(condNode),
    tooltip: codeLabel(node.text.split('{')[0], { stripSemicolon: false, maxChars: 500 }),
  });
  placeCentered(header, 0, 0);
  seg.nodes.push(header);
  seg.entry = nTop(header);

  const prepared = checks.map((g) => {
    const labelText = `${g.labels.join(' / ')} ?`;
    const dec = makeNode(bc, 'decision', labelText, {
      line: g.line,
      endLine: g.line,
      tooltip: `匹配 ${g.labels.join(' 或 ')}`,
    });
    const body = layoutSequence(g.statements, bc, {});
    return { group: g, dec, body };
  });

  const maxDecRight = Math.max(...prepared.map((p) => p.dec.w / 2));
  const columnLeft = maxDecRight + HGAP;
  let cursorY = header.h + VGAP;

  for (const p of prepared) {
    const dec = p.dec;
    placeCentered(dec, 0, cursorY);
    shiftSeg(p.body, columnLeft - p.body.left, cursorY + dec.h + VGAP);
    addEdge(seg, [
      nRight(dec),
      point(p.body.entry.x, nMidY(dec)),
      point(p.body.entry.x, p.body.entry.y),
    ], 'true', { arrow: true });
    addRightTag(seg, dec, '是', 'yes');
    seg.nodes.push(dec);
    mergeSeg(seg, p.body);
    p.falseFrom = nBottom(dec);
    cursorY = Math.max(dec.y + dec.h, p.body.bottom) + VGAP;
  }

  addEdge(seg, [nBottom(header), nTop(prepared[0].dec)], 'flow', { arrow: true });

  let defaultBody = null;
  if (defaultGroup) {
    defaultBody = layoutSequence(defaultGroup.statements, bc, {});
    shiftSeg(defaultBody, 0, cursorY);
    mergeSeg(seg, defaultBody);
  }

  // "否" chain: each case check falls through to the next check; the last one
  // reaches default (when present) or the merge point below everything.
  let maxBottom = 0;
  for (const n of seg.nodes) maxBottom = Math.max(maxBottom, n.y + n.h);
  const joinY = maxBottom + VGAP;

  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i];
    addBelowTag(seg, p.dec, '否', 'no', 15);
    if (i < prepared.length - 1) {
      addEdge(seg, [p.falseFrom, nTop(prepared[i + 1].dec)], 'false', { arrow: true });
    } else if (defaultBody) {
      addEdge(seg, [p.falseFrom, defaultBody.entry], 'false', { arrow: true });
    } else {
      addEdge(seg, [p.falseFrom, point(0, joinY)], 'false', { arrow: false });
    }
  }

  let hasExit = !defaultGroup;
  if (defaultBody && defaultBody.exit) {
    addEdge(seg, [defaultBody.exit, point(0, joinY)], 'flow', { arrow: false });
    hasExit = true;
  }

  const breaks = seg.jumps.filter((j) => j.kind === 'break');
  seg.jumps = seg.jumps.filter((j) => j.kind !== 'break');
  for (const j of breaks) {
    const n = seg.nodes.find((node) => node.id === j.nodeId);
    if (!n) continue;
    routeJumpEdge(seg, nBottom(n), point(0, joinY), 'down', 'jump');
    hasExit = true;
  }

  seg.exit = hasExit ? point(0, joinY) : null;
  return finish(seg);
}

function layoutSwitch(node, bc) {
  const groups = getSwitchGroups(node);
  if (!groups.length) {
    const cond = conditionInfo(node);
    const swText = `switch (${cond.text || '?'})`;
    const n = makeNode(bc, 'process', `${swText} { }`, {
      ...lineMeta(node),
      tooltip: codeLabel(node.text, { stripSemicolon: false, maxChars: 2000 }),
    });
    placeCentered(n, 0, 0);
    return singleNodeSeg(n);
  }
  const plan = switchLadderPlan(groups);
  if (plan) return layoutSwitchLadder(node, bc, plan);
  return layoutSwitchColumns(node, bc, groups);
}

function layoutSwitchColumns(node, bc, groups) {
  const cond = conditionInfo(node);
  const condNode = cond.value ?? cond.raw ?? node;
  const swText = `switch (${cond.text || '?'})`;

  const dec = makeNode(bc, 'decision', swText, {
    ...lineMeta(condNode),
    tooltip: codeLabel(node.text.split('{')[0], { stripSemicolon: false, maxChars: 500 }),
  });
  placeCentered(dec, 0, 0);

  const seg = newSeg();
  seg.nodes.push(dec);
  seg.entry = nTop(dec);

  // Build one vertical column per effective case group.
  const plans = groups.map((g) => {
    let groupSeg;
    if (g.isEmpty) {
      groupSeg = stubSegment(bc, '（空）', g.line);
    } else {
      groupSeg = layoutSequence(g.statements, bc, {});
      if (groupSeg.empty) groupSeg = stubSegment(bc, '（空）', g.line);
    }
    const tag = makeTag(g.labels.length ? g.labels : ['case'], 'case');
    const contentW = groupSeg.right - groupSeg.left;
    const width = Math.max(contentW, tag.w + 10, 92);
    return { group: g, seg: groupSeg, tag, width };
  });

  const colGap = 36;
  const totalW = plans.reduce((sum, p) => sum + p.width, 0) + colGap * Math.max(0, plans.length - 1);
  let cursorX = -totalW / 2;
  for (const plan of plans) {
    plan.center = cursorX + plan.width / 2;
    cursorX += plan.width + colGap;
  }

  const busY = dec.h + 22;
  const labelAreaH = Math.max(...plans.map((p) => p.tag.h));
  const labelCenterY = busY + 12 + labelAreaH / 2;
  const colTop = busY + 12 + labelAreaH + 16;

  for (const plan of plans) {
    shiftSeg(plan.seg, plan.center, colTop);
    putTag(seg, plan.tag, plan.center, labelCenterY);
    addEdge(seg, [
      nBottom(dec),
      point(0, busY),
      point(plan.center, busY),
      point(plan.center, colTop),
    ], 'case', { arrow: true });
  }

  const maxBottom = Math.max(...plans.map((p) => p.seg.bottom));
  const joinY = maxBottom + VGAP;
  const hasDefault = groups.some((g) => g.labels.includes('default'));

  // Fallthrough from one case into the next column.
  for (let i = 0; i < plans.length - 1; i++) {
    const fromSeg = plans[i].seg;
    const toSeg = plans[i + 1].seg;
    if (!fromSeg.exit || !toSeg.entry) continue;
    const from = { ...fromSeg.exit };
    const to = { ...toSeg.entry };
    const c1 = point(from.x, from.y + 44);
    const c2 = point(to.x, to.y - 52);
    addEdge(seg, [from, c1, c2, to], 'fallthrough', { arrow: true, dashed: true, curve: true });
    const tag = makeTag(['贯穿'], 'fallthrough');
    putTag(seg, tag, from.x + 10 + tag.w / 2, from.y + 13);
  }

  // Normal exit from the last case.
  const lastPlan = plans[plans.length - 1];
  if (lastPlan.seg.exit) {
    addEdge(seg, [
      lastPlan.seg.exit,
      point(lastPlan.seg.exit.x, joinY),
      point(0, joinY),
    ], 'flow', { arrow: false });
  }

  // No matching case (no default) bypasses all columns.
  let hasNoMatch = false;
  if (!hasDefault) {
    hasNoMatch = true;
    const rightmost = Math.max(dec.x + dec.w, ...plans.map((p) => p.center + p.width / 2));
    const laneX = rightmost + LANE;
    addEdge(seg, [
      nRight(dec),
      point(laneX, nMidY(dec)),
      point(laneX, joinY),
      point(0, joinY),
    ], 'false', { arrow: false });
    addRightTag(seg, dec, '其他', 'other');
  }

  for (const plan of plans) mergeSeg(seg, plan.seg);

  // Break statements inside the switch exit at the join point.
  const incomingJumps = seg.jumps;
  const breaks = incomingJumps.filter((j) => j.kind === 'break');
  seg.jumps = incomingJumps.filter((j) => j.kind !== 'break');
  for (const j of breaks) {
    const n = seg.nodes.find((node) => node.id === j.nodeId);
    if (!n) continue;
    routeJumpEdge(seg, nBottom(n), point(0, joinY), 'down', 'jump');
  }

  const hasExit = hasNoMatch || !!lastPlan.seg.exit || breaks.length > 0;
  seg.exit = hasExit ? point(0, joinY) : null;

  return finish(seg);
}

// ---------------------------------------------------------------------------
// try / catch (approximate exceptional paths)
// ---------------------------------------------------------------------------

function catchHeaderText(catchNode) {
  const body = catchNode.childForFieldName('body');
  const end = body?.startIndex ?? catchNode.endIndex;
  const text = catchNode.text.slice(0, Math.max(0, end - catchNode.startIndex));
  return codeLabel(text, { stripSemicolon: false, maxChars: 300 }) || 'catch (...)';
}

function makeCatchColumn(catchNode, bc) {
  const head = makeNode(bc, 'loop', catchHeaderText(catchNode), {
    ...lineMeta(catchNode),
    variant: 'exception',
    tooltip: codeLabel(catchNode.text.split('{')[0], { stripSemicolon: false, maxChars: 700 }),
  });
  placeCentered(head, 0, 0);
  const col = newSeg();
  col.nodes.push(head);
  col.entry = nTop(head);

  let body = layoutBranchBody(catchNode.childForFieldName('body'), bc);
  body = ensureBody(body, bc, '（空 catch 块）', catchNode.startPosition.row + 1);
  shiftSeg(body, 0, head.h + VGAP);
  addEdge(col, [nBottom(head), body.entry], 'flow', { arrow: true });
  mergeSeg(col, body);
  col.exit = body.exit;
  return finish(col);
}

function layoutTry(node, bc) {
  const header = makeNode(bc, 'loop', 'try', {
    ...lineMeta(node),
    tooltip: 'try 块；异常路径为近似示意',
  });
  placeCentered(header, 0, 0);

  const seg = newSeg();
  seg.nodes.push(header);
  seg.entry = nTop(header);

  let trySeg = ensureBody(layoutBranchBody(node.childForFieldName('body'), bc), bc, '（空 try 块）', node.startPosition.row + 1);
  const topY = header.h + VGAP;
  shiftSeg(trySeg, 0, topY);
  addEdge(seg, [nBottom(header), trySeg.entry], 'flow', { arrow: true });

  const catchNodes = namedCodeChildren(node).filter((c) => c.type === 'catch_clause');
  const columns = [];
  let baseRight = Math.max(header.x + header.w, trySeg.right);

  for (const c of catchNodes) {
    const col = makeCatchColumn(c, bc);
    const targetLeft = baseRight + HGAP;
    shiftSeg(col, targetLeft - col.left, topY);
    baseRight = col.right;
    columns.push(col);
  }

  const allBottoms = [trySeg.bottom, ...columns.map((c) => c.bottom)];
  const joinY = Math.max(...allBottoms) + VGAP;

  if (columns.length) {
    const laneX = header.x + header.w + 18;
    const busY = topY - 18;
    const lastCenter = columns[columns.length - 1].entry.x;
    addEdge(seg, [
      nRight(header),
      point(laneX, nMidY(header)),
      point(laneX, busY),
      point(lastCenter, busY),
    ], 'exception', { arrow: false, dashed: true });
    for (const col of columns) {
      addEdge(seg, [point(col.entry.x, busY), col.entry], 'exception', { arrow: true, dashed: true });
    }
    const tag = makeTag(['异常'], 'exception');
    putTag(seg, tag, laneX + 9 + tag.w / 2, nMidY(header) - 13);
    // join lines from each catch
    for (const col of columns) {
      if (!col.exit) continue;
      addEdge(seg, [col.exit, point(col.exit.x, joinY), point(0, joinY)], 'flow', { arrow: false });
    }
  }

  if (trySeg.exit) {
    addEdge(seg, [trySeg.exit, point(trySeg.exit.x, joinY), point(0, joinY)], 'flow', { arrow: false });
  }

  const hasExit = !!trySeg.exit || columns.some((c) => !!c.exit);
  mergeSeg(seg, trySeg);
  for (const col of columns) mergeSeg(seg, col);
  seg.exit = hasExit ? point(0, joinY) : null;

  return finish(seg);
}

// ---------------------------------------------------------------------------
// Function-level entry point
// ---------------------------------------------------------------------------

/**
 * @param {{name?: string, signature?: string, bodyNode: any, startLine?: number, endLine?: number}} fn
 * @returns SVG-friendly graph { nodes, edges, tags, width, height, entry, exit, ... }
 */
export function buildFlowchart(fn) {
  const bc = { nextId: 0, labels: new Map(), gotos: [] };
  const bodyNode = fn.bodyNode;

  let bodySeg;
  if (!bodyNode) bodySeg = passSeg();
  else if (bodyNode.type === 'compound_statement') bodySeg = layoutCompound(bodyNode, bc);
  else bodySeg = layoutStatement(bodyNode, bc);

  const start = makeNode(bc, 'terminal', '开始', { variant: 'start' });
  placeCentered(start, 0, 0);
  const root = singleNodeSeg(start);

  if (bodySeg && !bodySeg.empty) {
    shiftSeg(bodySeg, 0, root.exit.y + VGAP);
    addEdge(root, [root.exit, bodySeg.entry], 'flow', { arrow: true });
    const exit = bodySeg.exit;
    mergeSeg(root, bodySeg);
    root.exit = exit;
    finish(root);
  }

  if (root.exit) {
    const end = makeNode(bc, 'terminal', '结束', { variant: 'end' });
    const endY = root.exit.y + VGAP;
    placeCentered(end, 0, endY);
    const endSeg = singleNodeSeg(end);
    addEdge(root, [root.exit, point(0, endY)], 'flow', { arrow: true });
    const exit = endSeg.exit;
    mergeSeg(root, endSeg);
    root.exit = exit;
    finish(root);
  }

  // goto -> label edges are resolved after the whole function has been laid out.
  for (const g of bc.gotos) {
    const source = root.nodes.find((n) => n.id === g.nodeId);
    const labelId = bc.labels.get(g.label);
    const target = labelId ? root.nodes.find((n) => n.id === labelId) : null;
    if (!source || !target) continue;
    routeJumpEdge(root, nBottom(source), nTop(target), 'down', 'goto');
  }

  finish(root);

  // Normalize to a canvas with a comfortable padding.
  const width = Math.round(root.right - root.left + PAD * 2);
  const height = Math.round(root.bottom - root.top + PAD * 2);
  const dx = PAD - root.left;
  const dy = PAD - root.top;
  shiftSeg(root, dx, dy);

  return {
    name: fn.name ?? '',
    signature: fn.signature ?? '',
    startLine: fn.startLine ?? null,
    endLine: fn.endLine ?? null,
    width,
    height,
    entry: root.entry,
    exit: root.exit,
    nodes: root.nodes,
    edges: root.edges,
    tags: root.tags,
    stats: {
      nodes: root.nodes.length,
      decisions: root.nodes.filter((n) => n.kind === 'decision').length,
      edges: root.edges.length,
    },
  };
}
