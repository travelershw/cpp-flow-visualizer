// Tree-sitter parsing, function extraction and syntax diagnostics.

import { Parser, Language } from 'web-tree-sitter';
import {
  collapseSpace,
  extractFunctionName,
  findFunctionDeclarator,
  isTerminatingStatement,
  namedCodeChildren,
} from './core/ast.js';
import { truncateChars } from './core/text.js';

let ready = false;
let cParser = null;
let cppParser = null;

/**
 * Load the tree-sitter runtime and both C / C++ grammars.
 * @param {{base?: string, locateFile?: (name: string) => string, c?: string|Uint8Array, cpp?: string|Uint8Array}} options
 */
export async function initParser(options = {}) {
  if (ready) return;
  const base = (options.base ?? '/vendor').replace(/\/+$/, '');
  if (options.locateFile) {
    await Parser.init({ locateFile: options.locateFile });
  } else {
    await Parser.init({ locateFile: (file) => `${base}/${file}` });
  }
  const [cLang, cppLang] = await Promise.all([
    Language.load(options.c ?? `${base}/tree-sitter-c.wasm`),
    Language.load(options.cpp ?? `${base}/tree-sitter-cpp.wasm`),
  ]);
  cParser = new Parser();
  cParser.setLanguage(cLang);
  cppParser = new Parser();
  cppParser.setLanguage(cppLang);
  ready = true;
}

export function isParserReady() { return ready; }

export function parseCode(code, lang = 'cpp') {
  if (!ready) throw new Error('Parser is not initialized');
  const parser = lang === 'c' ? cParser : cppParser;
  return parser.parse(code);
}

export function disposeTree(tree) {
  try { tree?.delete(); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

function countComplexity(body) {
  let decisions = 0;
  const walk = (n) => {
    if (!n) return;
    if (n.type === 'lambda_expression' || n.type === 'function_definition') return;
    if ([
      'if_statement',
      'while_statement',
      'do_statement',
      'for_statement',
      'for_range_loop',
      'switch_statement',
      'case_statement',
      'catch_clause',
      'conditional_expression',
    ].includes(n.type)) decisions += 1;
    for (const c of n.namedChildren) walk(c);
  };
  walk(body);
  return decisions + 1;
}

function makeFunctionInfo(node, scope, templatePrefix, occurrenceRef) {
  const body = node.childForFieldName('body')
    ?? namedCodeChildren(node).find((c) => c.type === 'compound_statement' || c.type === 'try_statement')
    ?? null;
  const declNode = node.childForFieldName('declarator') ?? namedCodeChildren(node).find((c) => c.type === 'function_declarator') ?? null;
  const rawName = extractFunctionName(declNode) || '(anonymous)';
  const scoped = rawName.includes('::') || scope.length === 0 ? rawName : `${scope.join('::')}::${rawName}`;
  const fnDecl = findFunctionDeclarator(declNode) ?? (declNode?.type === 'function_declarator' ? declNode : null);

  const bodyOffset = body ? body.startIndex - node.startIndex : node.text.length;
  let signature = collapseSpace(`${templatePrefix ?? ''}${node.text.slice(0, Math.max(0, bodyOffset))}`);
  if (signature.length > 200) signature = `${signature.slice(0, 199).trimEnd()}…`;

  const occurrence = (occurrenceRef.get(scoped) ?? 0) + 1;
  occurrenceRef.set(scoped, occurrence);
  const prefixParent = node.parent?.type === 'template_declaration' ? node.parent : null;
  const startLine = (prefixParent ?? node).startPosition.row + 1;
  const bodyLine = (body?.startPosition.row ?? node.startPosition.row) + 1;
  const endLine = (body?.endPosition.row ?? node.endPosition.row) + 1;

  return {
    key: `${scoped}#${occurrence}`,
    name: scoped,
    rawName,
    scope: scope.join('::'),
    signature,
    params: fnDecl?.childForFieldName('parameters')?.text ?? '',
    returnType: node.childForFieldName('type')?.text ?? '',
    line: node.startPosition.row + 1,
    startLine,
    bodyLine,
    endLine,
    isTemplate: !!prefixParent,
    complexity: body ? countComplexity(body) : 1,
    node,
    bodyNode: body,
  };
}

/**
 * Collect all function definitions (including methods in classes/namespaces)
 * in source order.
 */
export function collectFunctions(tree) {
  const functions = [];
  const occurrenceRef = new Map();

  const visit = (node, scope) => {
    if (!node) return;
    switch (node.type) {
      case 'function_definition':
        functions.push(makeFunctionInfo(node, scope, '', occurrenceRef));
        return;
      case 'template_declaration': {
        const fnChild = node.namedChildren.find((c) => c.type === 'function_definition');
        if (fnChild) {
          const prefix = node.text.slice(0, fnChild.startIndex - node.startIndex);
          functions.push(makeFunctionInfo(fnChild, scope, prefix, occurrenceRef));
        }
        for (const child of node.namedChildren) {
          if (child === fnChild) continue;
          if (['class_specifier', 'struct_specifier', 'union_specifier'].includes(child.type)) {
            visit(child, scope);
          }
        }
        return;
      }
      case 'namespace_definition': {
        const name = node.childForFieldName('name')?.text ?? '';
        const body = node.childForFieldName('body');
        visit(body, name ? [...scope, name] : scope);
        return;
      }
      case 'class_specifier':
      case 'struct_specifier':
      case 'union_specifier': {
        const name = node.childForFieldName('name')?.text ?? '(anonymous)';
        const body = node.childForFieldName('body');
        visit(body, [...scope, name]);
        return;
      }
      case 'linkage_specification': {
        const body = node.childForFieldName('body') ?? node.namedChildren.find((c) => c.type === 'declaration_list');
        visit(body, scope);
        return;
      }
      case 'translation_unit':
      case 'declaration_list':
      case 'field_declaration_list':
        for (const child of node.namedChildren) visit(child, scope);
        return;
      case 'preproc_if':
      case 'preproc_ifdef':
      case 'preproc_else':
      case 'preproc_elif':
        for (const child of node.namedChildren) visit(child, scope);
        return;
      default:
        return;
    }
  };

  visit(tree.rootNode, []);
  return functions;
}

// ---------------------------------------------------------------------------
// Syntax diagnostics
// ---------------------------------------------------------------------------

function tokenLabel(type) {
  if (type === ';') return "';'";
  if (type === '}' || type === ')') return `'${type}'`;
  if (type === 'identifier') return '标识符';
  if (type === 'number_literal') return '数字';
  return `'${type}'`;
}

/**
 * Convert tree-sitter ERROR / MISSING nodes into user-facing diagnostics.
 */
export function collectSyntaxDiagnostics(tree) {
  const diagnostics = [];
  const seen = new Set();

  const add = (node, message, code) => {
    const line = node.startPosition.row + 1;
    const column = node.startPosition.column + 1;
    const endLine = node.endPosition.row + 1;
    const endColumn = node.endPosition.column + 1;
    const key = `${line}:${column}:${endLine}:${endColumn}:${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push({
      severity: 'error',
      message,
      code,
      source: '语法解析',
      line,
      column,
      endLine,
      endColumn,
      from: node.startIndex,
      to: node.endIndex,
    });
  };

  const walk = (node) => {
    if (node.isMissing) {
      add(node, `缺少 ${tokenLabel(node.type)}`, 'missing-token');
    }
    if (node.isError) {
      const snippet = truncateChars(collapseSpace(node.text), 28);
      add(node, snippet ? `无法解析的语法：${snippet}` : '无法解析的语法', 'syntax');
    }
    for (const child of node.children) walk(child);
  };

  walk(tree.rootNode);
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  return diagnostics;
}
