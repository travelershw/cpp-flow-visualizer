// Lightweight static checks that complement the compiler.
// These are heuristics, not a replacement for a real compiler.

import {
  codeLabel,
  getSwitchGroups,
  isEmptyStatement,
  isTerminatingStatement,
  namedCodeChildren,
} from './core/ast.js';
import { truncateChars } from './core/text.js';

function diag(node, message, { severity = 'warning', code = 'static', source = '静态检查', endNode = null } = {}) {
  return {
    severity,
    message,
    code,
    source,
    line: node.startPosition.row + 1,
    column: node.startPosition.column + 1,
    endLine: (endNode ?? node).endPosition.row + 1,
    endColumn: (endNode ?? node).endPosition.column + 1,
    from: node.startIndex,
    to: (endNode ?? node).endIndex,
  };
}

function conditionForAssignmentCheck(node) {
  const cond = node.childForFieldName('condition');
  if (!cond) return null;
  if (cond.type === 'condition_clause') {
    const value = cond.childForFieldName('value') ?? namedCodeChildren(cond)[0] ?? null;
    // if ((x = f())) is usually intentional; if (x = f()) is usually a typo.
    if (!value || value.type === 'parenthesized_expression') return null;
    return value;
  }
  if (cond.type === 'parenthesized_expression') {
    // do/while requires these parentheses; unwrap once and do not treat them
    // as an intentional extra pair.
    const inner = namedCodeChildren(cond)[0] ?? null;
    if (!inner || inner.type === 'parenthesized_expression') return null;
    return inner;
  }
  return cond;
}

function findAssignment(expr) {
  let value = expr;
  let guard = 0;
  while (value && value.type === 'parenthesized_expression' && guard++ < 10) {
    value = namedCodeChildren(value)[0] ?? null;
  }
  if (!value) return null;
  return value.type === 'assignment_expression' ? value : null;
}

function assignmentOperator(assignNode) {
  const child = assignNode.children.find((c) => c.text === '=' || /^[+\-*/%&|^]=$/.test(c.text) || c.text === '<<=' || c.text === '>>=');
  return child?.text ?? '=';
}

function statementAlwaysTerminates(node) {
  if (!node) return false;
  if (isTerminatingStatement(node)) return true;
  if (node.type === 'compound_statement') {
    const children = namedCodeChildren(node);
    return children.length > 0 && statementAlwaysTerminates(children[children.length - 1]);
  }
  if (node.type === 'if_statement') {
    const alt = node.childForFieldName('alternative');
    if (!alt) return false;
    const thenStmt = node.childForFieldName('consequence');
    const elseStmt = alt.type === 'else_clause' ? namedCodeChildren(alt)[0] : alt;
    return statementAlwaysTerminates(thenStmt) && statementAlwaysTerminates(elseStmt);
  }
  return false;
}

/**
 * @returns {Array<{line:number,column:number,endLine:number,endColumn:number,severity:string,message:string,source:string,code:string}>}
 */
export function analyzeStatic(tree) {
  const diagnostics = [];
  const seen = new Set();

  const add = (d) => {
    const key = `${d.line}:${d.column}:${d.code}:${d.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(d);
  };

  const checkAssignmentCondition = (node) => {
    const cond = conditionForAssignmentCheck(node);
    const assign = cond ? findAssignment(cond) : null;
    if (!assign) return;
    const op = assignmentOperator(assign);
    const snippet = truncateChars(codeLabel(assign.text, { stripSemicolon: false, maxChars: 80 }), 70);
    add(diag(cond, `条件中使用了赋值运算符 '${op}'：“${snippet}”，是否应为比较运算？`, {
      severity: 'warning',
      code: 'assign-in-condition',
      endNode: cond,
    }));
  };

  const checkEmptyIfBody = (node) => {
    const body = node.childForFieldName('consequence');
    if (!body) return;
    if (isEmptyStatement(body)) {
      add(diag(body, 'if 分支是空语句，可能多写了一个分号；下面的语句会无条件执行。', {
        severity: 'warning',
        code: 'empty-if-body',
      }));
    }
  };

  const checkUnreachable = (node) => {
    const children = namedCodeChildren(node);
    let terminated = false;
    let reported = false;
    for (const child of children) {
      if (child.type === 'labeled_statement' || child.type === 'case_statement') {
        terminated = false;
        reported = false;
        continue;
      }
      if (terminated) {
        if (!reported && child.type !== 'preproc_if' && child.type !== 'preproc_ifdef') {
          add(diag(child, '此语句不会执行：前面的语句已经返回、跳出或抛出。', {
            severity: 'warning',
            code: 'unreachable',
          }));
          reported = true;
        }
        continue;
      }
      if (isTerminatingStatement(child)) {
        terminated = true;
      }
    }
  };

  const checkFallthrough = (node) => {
    const groups = getSwitchGroups(node);
    for (let i = 0; i < groups.length - 1; i++) {
      const g = groups[i];
      if (g.isEmpty || !g.statements.length) continue;
      const last = g.statements[g.statements.length - 1];
      if (statementAlwaysTerminates(last)) continue;
      const labels = g.labels.join(' / ');
      add(diag(last, `${labels} 执行后可能继续进入下一个 case（缺少 break 或 return）。`, {
        severity: 'info',
        code: 'fallthrough',
        source: '静态检查',
      }));
    }
  };

  const walk = (node) => {
    switch (node.type) {
      case 'if_statement':
        checkAssignmentCondition(node);
        checkEmptyIfBody(node);
        break;
      case 'while_statement':
      case 'do_statement':
      case 'for_statement':
        checkAssignmentCondition(node);
        break;
      case 'switch_statement':
        checkFallthrough(node);
        break;
      case 'compound_statement':
        checkUnreachable(node);
        break;
      default:
        break;
    }
    for (const child of node.namedChildren) walk(child);
  };

  walk(tree.rootNode);
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  return diagnostics;
}
