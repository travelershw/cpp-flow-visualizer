// Small AST helper layer for tree-sitter C / C++ trees.

export function isComment(node) {
  return !node || node.type === 'comment';
}

export function namedCodeChildren(node) {
  if (!node) return [];
  return node.namedChildren.filter((c) => !isComment(c));
}

/** Remove C/C++ comments while keeping string and character literals intact. */
export function stripComments(source) {
  const src = String(source ?? '');
  let out = '';
  let i = 0;
  let state = 'code';
  let quote = '';
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block';
        out += ' ';
        i += 2;
        continue;
      }
      if (ch === '"' || ch === '\'') {
        state = 'string';
        quote = ch;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === 'R' && next === '"') {
        // Raw string literal: R"delim( ... )delim"
        state = 'raw';
        quote = 'R"';
        out += ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += ' ';
        i += 2;
      } else {
        if (ch === '\n') out += '\n';
        i += 1;
      }
      continue;
    }
    if (state === 'string') {
      out += ch;
      if (ch === '\\') {
        if (next !== undefined) {
          out += next;
          i += 2;
          continue;
        }
      } else if (ch === quote) {
        state = 'code';
      }
      i += 1;
      continue;
    }
    if (state === 'raw') {
      out += ch;
      if (ch === '(') {
        // Find closing )"
        const end = src.indexOf(')"', i);
        if (end === -1) {
          out += src.slice(i + 1);
          i = src.length;
        } else {
          out += src.slice(i + 1, end + 2);
          i = end + 2;
        }
        state = 'code';
        continue;
      }
      i += 1;
    }
  }
  return out;
}

export function collapseSpace(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/** Compact, human-readable label derived from a code fragment. */
export function codeLabel(source, { stripSemicolon = true, maxChars = 600 } = {}) {
  let text = collapseSpace(stripComments(source));
  if (stripSemicolon) text = text.replace(/[;\s]+$/, '');
  if (text.length > maxChars) text = text.slice(0, maxChars - 1).trimEnd() + '…';
  return text;
}

export function unwrapParens(node) {
  let current = node;
  let depth = 0;
  while (current && current.type === 'parenthesized_expression' && depth < 20) {
    const inner = namedCodeChildren(current)[0];
    if (!inner) break;
    current = inner;
    depth += 1;
  }
  return current;
}

/** Returns raw/clean condition info for if / while / do / for / switch nodes. */
export function conditionInfo(node) {
  if (!node) return { raw: null, value: null, text: '' };
  const clause = node.childForFieldName('condition');
  let raw = clause;
  if (!raw) {
    // do-while stores its condition as a plain parenthesized expression.
    raw = namedCodeChildren(node).find((c) => c.type === 'parenthesized_expression') ?? null;
  }
  let value = raw;
  if (raw && raw.type === 'condition_clause') {
    value = raw.childForFieldName('value') ?? namedCodeChildren(raw).find((c) => c.type !== 'comment') ?? raw;
  }
  const unwrapped = value ? unwrapParens(value) : null;
  return {
    raw,
    value: unwrapped,
    text: unwrapped ? codeLabel(unwrapped.text, { stripSemicolon: false, maxChars: 500 }) : '',
  };
}

/** Fallback direct condition expression (for C grammar variants). */
export function directConditionInfo(node) {
  const cond = node.childForFieldName('condition');
  if (!cond) return { raw: null, value: null, text: '' };
  const value = unwrapParens(cond);
  return { raw: cond, value, text: value ? codeLabel(value.text, { stripSemicolon: false, maxChars: 500 }) : '' };
}

export function getElseStatement(ifNode) {
  const alt = ifNode.childForFieldName('alternative');
  if (!alt) return null;
  if (alt.type === 'else_clause') {
    return namedCodeChildren(alt).find((c) => c.type !== 'comment') ?? null;
  }
  return alt;
}

export function isTerminatingStatement(node) {
  if (!node) return false;
  return [
    'return_statement',
    'break_statement',
    'continue_statement',
    'goto_statement',
    'throw_statement',
    'co_return_statement',
  ].includes(node.type);
}

export function isEmptyStatement(node) {
  return !!node && node.type === 'expression_statement' && codeLabel(node.text, { stripSemicolon: false }) === ';';
}

export function findFunctionDeclarator(node) {
  if (!node) return null;
  if (node.type === 'function_declarator') return node;
  const declarator = node.childForFieldName?.('declarator');
  if (declarator) {
    const found = findFunctionDeclarator(declarator);
    if (found) return found;
  }
  for (const child of node.namedChildren ?? []) {
    if (['function_declarator', 'pointer_declarator', 'reference_declarator', 'parenthesized_declarator', 'attributed_declarator'].includes(child.type)) {
      const found = findFunctionDeclarator(child);
      if (found) return found;
    }
  }
  return null;
}

export function extractFunctionName(declaratorNode) {
  const fn = findFunctionDeclarator(declaratorNode);
  let target = fn?.childForFieldName('declarator') ?? fn?.namedChildren?.[0] ?? declaratorNode;
  let guard = 0;
  while (target && guard++ < 12) {
    if (['identifier', 'field_identifier', 'type_identifier', 'qualified_identifier', 'destructor_name', 'operator_name', 'template_function', 'literal_operator_name'].includes(target.type)) {
      return target.text;
    }
    if (['pointer_declarator', 'reference_declarator', 'parenthesized_declarator', 'attributed_declarator', 'array_declarator'].includes(target.type)) {
      target = target.childForFieldName('declarator') ?? target.namedChildren?.[0];
      continue;
    }
    if (target.type === 'function_declarator') {
      target = target.childForFieldName('declarator') ?? target.namedChildren?.[0];
      continue;
    }
    break;
  }
  const text = fn?.text ?? declaratorNode?.text ?? 'anonymous';
  const paren = text.indexOf('(');
  return (paren > 0 ? text.slice(0, paren) : text).trim() || 'anonymous';
}

/**
 * Flatten a switch body into effective case groups.
 * A label with no statements ("case 1:") is merged into the following group.
 * Each group: { labels: string[], statements: Node[], line: number, isEmpty: boolean }
 */
export function getSwitchGroups(switchNode) {
  const body = switchNode.childForFieldName('body');
  if (!body) return [];
  const groups = [];
  let pending = [];
  const pushEmptyTail = () => {
    if (pending.length) {
      groups.push({ labels: pending, statements: [], line: pendingLine ?? 1, isEmpty: true });
      pending = [];
    }
  };
  let pendingLine = null;

  for (const child of namedCodeChildren(body)) {
    if (child.type !== 'case_statement') continue;
    const valueNode = child.childForFieldName('value');
    const label = valueNode ? `case ${codeLabel(valueNode.text, { stripSemicolon: false, maxChars: 120 })}` : 'default';
    // Tree-sitter returns fresh wrappers on each access, so object identity
    // cannot be used here. Compare the label node by range instead.
    const isValueNode = (c) => !!valueNode
      && c.type === valueNode.type
      && c.startIndex === valueNode.startIndex
      && c.endIndex === valueNode.endIndex;
    const statements = namedCodeChildren(child).filter((c) => !isValueNode(c) && c.type !== 'case_statement');
    pending.push(label);
    if (pendingLine === null) pendingLine = child.startPosition.row + 1;
    if (statements.length === 0) continue;
    groups.push({ labels: pending, statements, line: child.startPosition.row + 1, isEmpty: false });
    pending = [];
    pendingLine = null;
  }
  // A trailing label with no statements does not execute anything; keep it
  // visible only when it is the whole switch (so an empty switch still renders).
  if (pending.length && groups.length === 0) {
    groups.push({ labels: pending, statements: [], line: pendingLine ?? 1, isEmpty: true });
  }
  return groups;
}

/** Returns the direct body of a loop-ish construct as an array of statements. */
export function bodyStatements(node) {
  const body = node.childForFieldName('body');
  if (!body) return null;
  return { body, statements: body.type === 'compound_statement' ? namedCodeChildren(body) : [body] };
}
