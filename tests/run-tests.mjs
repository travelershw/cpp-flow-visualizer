// Unit tests for the parser, static checks, flowchart layout, Markdown renderer and AI annotations.
// Run with: npm test

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { initParser, parseCode, collectFunctions, collectSyntaxDiagnostics } from '../src/parser.js';
import { analyzeStatic } from '../src/analyzer.js';
import { buildFlowchart } from '../src/core/flowchart.js';
import { wrapText } from '../src/core/text.js';
import { renderMarkdown } from '../src/markdown.js';
import { extractFlowAnnotations, layoutAnnotations } from '../src/annotations.js';
import { renderFlowSVG } from '../src/render.js';
import { SAMPLES } from '../src/samples.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(root, 'node_modules');

await initParser({
  locateFile: (file) => path.join(nm, 'web-tree-sitter', file),
  c: readFileSync(path.join(nm, 'tree-sitter-wasms', 'out', 'tree-sitter-c.wasm')),
  cpp: readFileSync(path.join(nm, 'tree-sitter-wasms', 'out', 'tree-sitter-cpp.wasm')),
});

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

function withTree(code, lang, fn) {
  const tree = parseCode(code, lang);
  try {
    return fn(tree);
  } finally {
    tree.delete();
  }
}

function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function assertGeometry(graph) {
  assert.ok(Number.isFinite(graph.width) && graph.width > 0, 'graph width');
  assert.ok(Number.isFinite(graph.height) && graph.height > 0, 'graph height');
  for (const n of graph.nodes) {
    assert.ok(n.x >= 0 && n.y >= 0, `node ${n.id} outside top-left bounds`);
    assert.ok(n.x + n.w <= graph.width + 1, `node ${n.id} outside right bounds`);
    assert.ok(n.y + n.h <= graph.height + 1, `node ${n.id} outside bottom bounds`);
    assert.ok(n.w > 0 && n.h > 0, `node ${n.id} has invalid size`);
  }
  for (let i = 0; i < graph.nodes.length; i++) {
    for (let j = i + 1; j < graph.nodes.length; j++) {
      assert.equal(overlaps(graph.nodes[i], graph.nodes[j]), false,
        `nodes overlap: ${graph.nodes[i].id} / ${graph.nodes[j].id}`);
    }
  }
  const maxBottom = Math.max(...graph.nodes.map((n) => n.y + n.h));
  assert.ok(graph.height - maxBottom <= 48, 'canvas should not have a large empty tail');
}

console.log('\nParser & function extraction');

test('label wrapping preserves every character', () => {
  const samples = [
    ['vector<int> scores = {88, 92, 79, 95, 67};', 264, 12.5],
    ['return static_cast<double>(sum) / scores.size()', 250, 13],
    ['这是一段没有空格的中文说明文字需要换行显示但不能丢失任何字符', 120, 12],
  ];
  for (const [text, width, fontSize] of samples) {
    const lines = wrapText(text, width, fontSize, 4);
    assert.equal(lines.join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
    assert.ok(lines.length >= 1);
  }
});

test('collects functions, methods and namespaces', () => {
  const code = `#include <iostream>
class Calc {
public:
  int inc(int x) { return x + 1; }
};
Calc::Calc(int v) { value = v; }
int operator_help() { return 0; }
namespace ns { struct Box { int twice(int x) { return 2 * x; } }; }
template <typename T> T maxOf(T a, T b) { return a > b ? a : b; }
`;
  withTree(code, 'cpp', (tree) => {
    const names = collectFunctions(tree).map((f) => f.name);
    assert.deepEqual(names, ['Calc::inc', 'Calc::Calc', 'operator_help', 'ns::Box::twice', 'maxOf']);
  });
});

test('collects C functions', () => {
  const sample = SAMPLES.find((s) => s.id === 'binary_search');
  withTree(sample.code, 'c', (tree) => {
    const fns = collectFunctions(tree);
    assert.deepEqual(fns.map((f) => f.name), ['binary_search', 'main']);
    assert.equal(fns[0].complexity, 4);
    assert.equal(collectSyntaxDiagnostics(tree).length, 0);
  });
});

test('reports tree-sitter syntax errors', () => {
  const sample = SAMPLES.find((s) => s.id === 'syntax_error');
  withTree(sample.code, 'cpp', (tree) => {
    const diagnostics = collectSyntaxDiagnostics(tree);
    assert.ok(diagnostics.length >= 1);
    assert.ok(diagnostics.some((d) => d.code === 'missing-token' && d.message.includes(';')));
  });
});

console.log('\nStatic checks');

test('flags assignment in condition and unreachable code', () => {
  const sample = SAMPLES.find((s) => s.id === 'errors');
  withTree(sample.code, 'cpp', (tree) => {
    const codes = analyzeStatic(tree).map((d) => d.code);
    assert.ok(codes.includes('assign-in-condition'));
    assert.ok(codes.includes('unreachable'));
  });
});

test('flags switch fallthrough, but not when groups terminate', () => {
  const fallthroughCode = `int f(int x) {
    switch (x) {
      case 1: x++; 
      case 2: break;
      default: break;
    }
    return x;
  }`;
  withTree(fallthroughCode, 'cpp', (tree) => {
    assert.ok(analyzeStatic(tree).some((d) => d.code === 'fallthrough'));
  });

  const sample = SAMPLES.find((s) => s.id === 'switch_grade');
  withTree(sample.code, 'cpp', (tree) => {
    assert.deepEqual(analyzeStatic(tree), []);
  });

  const grouped = `int f(int x) {
    switch (x) {
      case 1:
      case 2:
        return 1;
      case 3:
        return 3;
      default:
        return 0;
    }
  }`;
  withTree(grouped, 'cpp', (tree) => {
    assert.deepEqual(analyzeStatic(tree), []);
    const g = buildFlowchart(collectFunctions(tree)[0]);
    assert.equal(g.nodes.filter((n) => n.kind === 'decision').length, 2);
  });
});

test('does not treat a required do-while condition as intentional parentheses', () => {
  const code = `int f(int x) { do { x--; } while (x = 0); return x; }`;
  withTree(code, 'cpp', (tree) => {
    assert.ok(analyzeStatic(tree).some((d) => d.code === 'assign-in-condition'));
  });
});

console.log('\nFlowchart layout');

for (const sample of SAMPLES) {
  test(`builds geometry for ${sample.label}`, () => {
    withTree(sample.code, sample.lang, (tree) => {
      const functions = collectFunctions(tree);
      assert.ok(functions.length >= 1);
      for (const fn of functions) {
        const graph = buildFlowchart(fn);
        assertGeometry(graph);
        assert.ok(graph.nodes.some((n) => n.kind === 'terminal' && n.variant === 'start'));
      }
    });
  });
}

test('switch ladder keeps a compact aspect for terminating cases', () => {
  withTree(SAMPLES.find((s) => s.id === 'switch_grade').code, 'cpp', (tree) => {
    const fn = collectFunctions(tree).find((f) => f.name === 'grade');
    const graph = buildFlowchart(fn);
    assert.equal(graph.nodes.filter((n) => n.kind === 'decision').length, 3);
    assert.ok(graph.nodes.some((n) => n.text.startsWith('switch (')));
    assert.ok(graph.width < graph.height, 'ladder should be taller than it is wide');
    assert.ok(graph.width < 560, 'ladder should stay reasonably narrow');
    assertGeometry(graph);
  });
});

test('appends an end terminal for functions that fall off the end', () => {
  withTree('void f() { int x = 1; x++; }', 'cpp', (tree) => {
    const graph = buildFlowchart(collectFunctions(tree)[0]);
    assert.ok(graph.nodes.some((n) => n.kind === 'terminal' && n.variant === 'end'));
    assertGeometry(graph);
  });
});

test('models goto, break/continue, do-while, try/catch and range-for', () => {
  const code = `#include <stdexcept>
using namespace std;
int f(int n) {
  int s = 0;
  for (int x : {1, 2, 3}) {
    if (x == n) continue;
    s += x;
  }
  do { s--; } while (s > 10);
  for (;;) { if (s < 0) break; s--; }
  while (true) { break; }
  try { if (n) throw runtime_error("x"); } catch (const exception& e) { s = 0; } catch (...) { s = 1; }
  goto done;
done:
  return s;
}`;
  withTree(code, 'cpp', (tree) => {
    assert.equal(tree.rootNode.hasError, false);
    const graph = buildFlowchart(collectFunctions(tree)[0]);
    assertGeometry(graph);
    const kinds = new Set(graph.edges.map((e) => e.kind));
    assert.ok(kinds.has('jump'), 'break / continue edges');
    assert.ok(kinds.has('exception'), 'try/catch edges');
    assert.ok(kinds.has('goto'), 'goto -> label edge');
    assert.ok(graph.nodes.some((n) => n.kind === 'jump'));
  });
});

test('C++ template and class methods can be flowcharted', () => {
  const code = `template <typename T> T twice(T x) { return x + x; }
struct P { int x; int get() const { return x; } };`;
  withTree(code, 'cpp', (tree) => {
    const fns = collectFunctions(tree);
    assert.equal(fns.length, 2);
    for (const fn of fns) assertGeometry(buildFlowchart(fn));
  });
});

test('labels with trailing unreachable statements still render the labeled block', () => {
  const code = `int f() { return 1; cleanup: return 2; }`;
  withTree(code, 'cpp', (tree) => {
    const graph = buildFlowchart(collectFunctions(tree)[0]);
    assert.ok(graph.nodes.some((n) => n.kind === 'label'));
    assertGeometry(graph);
  });
});

console.log('\nAI answer Markdown');

test('renders markdown blocks while escaping raw HTML', () => {
  const html = renderMarkdown(`# 标题

**结论** 与 \`x < y\` 和 [链接](https://example.com/?a=1&b=2)

- 项一
- 项二

\`\`\`cpp
int main() { return 0; }
\`\`\`

| 位置 | 问题 |
| --- | --- |
| 第 8 行 | 未声明 |

> 提示

<script>alert(1)</script> [bad](javascript:alert(1))`);
  assert.ok(html.includes('<h4 class="md-h">标题</h4>'));
  assert.ok(html.includes('<strong>结论</strong>'));
  assert.ok(html.includes('<code>x &lt; y</code>'));
  assert.ok(html.includes('href="https://example.com/?a=1&amp;b=2"'));
  assert.ok(html.includes('class="md-code"'));
  assert.ok(html.includes('class="md-table"'));
  assert.ok(html.includes('<blockquote class="md-quote">提示</blockquote>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('href="javascript:'), false);
});

test('keeps an unfinished streaming code fence as a code block', () => {
  const html = renderMarkdown('正在分析：\n```cpp\nint x = 1;');
  assert.ok(html.includes('class="md-code"'));
  assert.ok(html.includes('int x = 1;'));
});

console.log('\nAI flowchart annotations');

test('parses flowc-annotations JSON and strips it from the answer', () => {
  const raw = `**结论**：这里有问题。

\`\`\`flowc-annotations
[
  {"line": 8, "node": "n4", "severity": "error", "title": "未声明变量", "note": "use_me 没有声明", "message": "重复字段会被忽略"},
  {"line": 7, "severity": "warn", "title": "赋值误用", "note": "应该使用 =="},
  {"line": "bad", "title": "无效条目"},
  {"line": 9, "severity": "unknown", "title": "", "note": ""}
]
\`\`\`

结尾说明。`;
  const result = extractFlowAnnotations(raw);
  assert.equal(result.annotations.length, 2);
  assert.equal(result.annotations[0].line, 8);
  assert.equal(result.annotations[0].node, 'n4');
  assert.equal(result.annotations[0].note, 'use_me 没有声明');
  assert.equal(result.annotations[1].severity, 'warning');
  assert.equal(result.cleanText.includes('flowc-annotations'), false);
  assert.ok(result.cleanText.includes('**结论**：这里有问题。'));
  assert.ok(result.cleanText.includes('结尾说明。'));
});

test('hides an unfinished annotation block while streaming', () => {
  const partial = extractFlowAnnotations('分析中…\n```flowc-annotations\n[{"line": 8, "severity": "error"');
  assert.equal(partial.annotations.length, 0);
  assert.equal(partial.cleanText, '分析中…');
  assert.ok(partial.hadBlock);
});

test('maps annotations to flowchart nodes and lays them out in a right rail', () => {
  const code = 'int f(int n) {\n  int s = 0;\n  for (int i = 0; i < n; i++) {\n    if (i == 2) continue;\n    s += i;\n  }\n  return s;\n}\n';
  withTree(code, 'c', (tree) => {
    const graph = buildFlowchart(collectFunctions(tree)[0]);
    const decision = graph.nodes.find((n) => n.line === 4 && n.kind === 'decision');
    assert.ok(decision, 'expected a decision node on line 4');
    const annotations = [
      { line: 4, node: decision.id, severity: 'error', title: '赋值误用', note: '这里应该使用 ==。' },
      { line: 2, severity: 'warning', title: '初始化', note: '' },
      { line: 99, severity: 'info', title: '不在当前函数', note: '' },
    ];
    const layout = layoutAnnotations(graph, annotations);
    assert.equal(layout.attachedCount, 2);
    assert.equal(layout.cards.length, 2);
    assert.equal(layout.badges.length, 2);
    assert.equal(layout.leaders.length, 2);
    assert.ok(layout.width > graph.width, 'annotation rail should widen the canvas');
    assert.ok(layout.height >= graph.height);
    for (const card of layout.cards) {
      assert.ok(card.x + card.w <= layout.width);
      assert.ok(card.y >= 0 && card.y + card.h <= layout.height);
      assert.ok(card.titleLines.length >= 1);
    }
    assert.equal(overlaps(layout.cards[0], layout.cards[1]), false);
    assert.ok(layout.cards.every((card) => card.x >= graph.width - 20));
    const empty = layoutAnnotations(graph, []);
    assert.equal(empty.width, graph.width);
    assert.equal(empty.attachedCount, 0);
  });
});

test('renders annotation cards, badges and leaders into the exported SVG', () => {
  const code = 'int f(int n) {\n  int s = 0;\n  for (int i = 0; i < n; i++) {\n    if (i == 2) continue;\n    s += i;\n  }\n  return s;\n}\n';
  withTree(code, 'c', (tree) => {
    const graph = buildFlowchart(collectFunctions(tree)[0]);
    const layout = layoutAnnotations(graph, [
      { line: 4, severity: 'warning', title: '赋值误用', note: '<script>alert(1)</script> 应使用 ==' },
    ]);
    const svg = renderFlowSVG(graph, { background: true, annotationLayout: layout });
    assert.ok(svg.includes(`width="${layout.width}"`));
    assert.ok(svg.includes('class="annotation-card annotation-link"'));
    assert.ok(svg.includes('class="annotation-badge annotation-link"'));
    assert.ok(svg.includes('class="annotation-leader"'));
    assert.ok(svg.includes('警告 · 赋值误用'));
    assert.equal(svg.includes('<script>'), false);
    assert.ok(svg.includes('&lt;script&gt;'));
  });
});

console.log(`\nAll ${passed} tests passed.`);
