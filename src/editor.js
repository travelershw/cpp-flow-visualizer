// CodeMirror 6 editor setup with a dark theme, lint markers and line highlights.

import { basicSetup } from 'codemirror';
import { EditorView } from '@codemirror/view';
import { EditorState, StateEffect, StateField, Prec } from '@codemirror/state';
import { indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { setDiagnostics, lintGutter } from '@codemirror/lint';
import { indentUnit } from '@codemirror/language';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { keymap, placeholder, Decoration } from '@codemirror/view';

const MONO_FONT = "'Cascadia Code', 'JetBrains Mono', Consolas, 'Microsoft YaHei', monospace";

const darkHighlight = HighlightStyle.define([
  { tag: tags.comment, color: '#64748b', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.modifier], color: '#c4b5fd' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: '#7dd3fc' },
  { tag: [tags.function(tags.variableName), tags.definition(tags.function(tags.variableName))], color: '#fbbf24' },
  { tag: [tags.variableName, tags.definition(tags.variableName)], color: '#e2e8f0' },
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: '#93c5fd' },
  { tag: [tags.string, tags.special(tags.string)], color: '#86efac' },
  { tag: [tags.number, tags.integer, tags.float], color: '#fca5a5' },
  { tag: [tags.bool, tags.null, tags.atom], color: '#fdba74' },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: '#94a3b8' },
  { tag: [tags.meta, tags.processingInstruction], color: '#f472b6' },
  { tag: tags.escape, color: '#fdba74' },
]);

const editorTheme = EditorView.theme({
  '&': {
    color: '#dbe5f5',
    backgroundColor: '#0b1220',
    height: '100%',
    fontSize: '13.5px',
  },
  '.cm-scroller': {
    fontFamily: MONO_FONT,
    lineHeight: '1.65',
    overflow: 'auto',
  },
  '.cm-content': {
    caretColor: '#93c5fd',
    padding: '14px 0 36px',
  },
  '.cm-line': {
    padding: '0 20px 0 10px',
  },
  '.cm-gutters': {
    backgroundColor: '#0b1220',
    color: '#475569',
    border: 'none',
    paddingLeft: '6px',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 10px 0 8px',
    minWidth: '38px',
  },
  '.cm-activeLine': {
    backgroundColor: 'rgba(148, 163, 184, 0.055)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: '#cbd5e1',
  },
  '&.cm-focused .cm-cursor': { borderLeftColor: '#93c5fd' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: '#1e3a5f',
  },
  '.cm-matchingBracket': {
    backgroundColor: 'rgba(96, 165, 250, 0.22)',
    outline: '1px solid rgba(147, 197, 253, 0.45)',
  },
  '.cm-foldGutter .cm-gutterElement': { color: '#64748b' },
  '.cm-tooltip': {
    backgroundColor: '#111c33',
    border: '1px solid #26344f',
    color: '#dbe5f5',
    borderRadius: '8px',
    boxShadow: '0 12px 30px rgba(2, 6, 23, 0.45)',
  },
  '.cm-tooltip.cm-tooltip-lint': {
    backgroundColor: '#111c33',
    border: '1px solid #26344f',
    color: '#dbe5f5',
  },
  '.cm-panels': {
    backgroundColor: '#0f1a31',
    color: '#dbe5f5',
    borderColor: '#22304a',
  },
  '.cm-panel.cm-search': {
    padding: '8px 10px',
    fontFamily: 'inherit',
  },
  '.cm-textfield': {
    backgroundColor: '#0b1220',
    color: '#e2e8f0',
    border: '1px solid #2c3e5c',
    borderRadius: '6px',
  },
  '.cm-button': {
    backgroundColor: '#1b2a44',
    backgroundImage: 'none',
    color: '#e2e8f0',
    border: '1px solid #2c3e5c',
    borderRadius: '6px',
  },
  '.cm-searchMatch': { backgroundColor: 'rgba(250, 204, 21, 0.25)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgba(250, 204, 21, 0.45)' },
}, { dark: true });

const setFlowHighlight = StateEffect.define();

const flowHighlightField = StateField.define({
  create() { return Decoration.none; },
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setFlowHighlight)) continue;
      if (!effect.value) {
        next = Decoration.none;
      } else {
        const doc = tr.state.doc;
        const fromLine = Math.max(1, Math.min(doc.lines, effect.value.fromLine));
        const toLine = Math.max(fromLine, Math.min(doc.lines, effect.value.toLine ?? fromLine));
        const items = [];
        for (let lineNo = fromLine; lineNo <= toLine; lineNo++) {
          items.push(Decoration.line({ class: 'cm-flow-line' }).range(doc.line(lineNo).from));
        }
        next = Decoration.set(items);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const SEVERITY_MAP = {
  error: 'error',
  warning: 'warning',
  info: 'info',
  note: 'info',
  hint: 'hint',
};

function toLintDiagnostic(doc, d) {
  const lineNo = clamp(Math.round(Number(d.line) || 1), 1, doc.lines);
  const line = doc.line(lineNo);
  const col = clamp((Number(d.column) || 1) - 1, 0, line.length);
  let from = line.from + col;

  const endLineNo = clamp(Math.round(Number(d.endLine) || lineNo), lineNo, doc.lines);
  const endLine = doc.line(endLineNo);
  const endColRaw = Number.isFinite(Number(d.endColumn)) && Number(d.endColumn) > 0
    ? Number(d.endColumn) - 1
    : endLine.length;
  const endCol = clamp(endColRaw, 0, endLine.length);
  let to = endLine.from + endCol;

  if (to <= from) to = Math.min(doc.length, from + 1);
  if (from >= doc.length && doc.length > 0) {
    from = Math.max(0, doc.length - 1);
    to = doc.length;
  }
  if (to > doc.length) to = doc.length;
  if (from > to) from = to;

  return {
    from,
    to,
    severity: SEVERITY_MAP[d.severity] ?? 'warning',
    message: d.message,
    source: d.code ? `${d.source ?? ''}${d.source ? ' · ' : ''}${d.code}` : (d.source ?? ''),
  };
}

/**
 * Create the code editor.
 * @param {{parent: HTMLElement, initialValue?: string, onChange?: (code: string) => void}} options
 */
export function createEditor({ parent, initialValue = '', onChange = () => {} }) {
  let suppressChange = false;

  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && !suppressChange) onChange(update.state.doc.toString());
  });

  const state = EditorState.create({
    doc: initialValue,
    extensions: [
      basicSetup,
      cpp(),
      indentUnit.of('    '),
      EditorState.tabSize.of(4),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        spellcheck: 'false',
        autocapitalize: 'off',
        autocorrect: 'off',
        'aria-label': 'C / C++ 源代码编辑器',
      }),
      editorTheme,
      syntaxHighlighting(darkHighlight),
      lintGutter(),
      flowHighlightField,
      placeholder('在此粘贴或输入 C / C++ 代码……'),
      Prec.high(keymap.of([indentWithTab])),
      updateListener,
    ],
  });

  const view = new EditorView({ state, parent });

  function setCode(code) {
    suppressChange = true;
    try {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: code },
        selection: { anchor: 0 },
        scrollIntoView: true,
      });
    } finally {
      suppressChange = false;
    }
  }

  function setLintDiagnostics(list) {
    const doc = view.state.doc;
    const diags = (list ?? []).map((d) => toLintDiagnostic(doc, d));
    view.dispatch(setDiagnostics(view.state, diags));
  }

  function highlightLines(fromLine, toLine = null) {
    view.dispatch({
      effects: setFlowHighlight.of({ fromLine, toLine: toLine ?? fromLine }),
    });
  }

  function clearHighlight() {
    view.dispatch({ effects: setFlowHighlight.of(null) });
  }

  function gotoLine(line, column = 1) {
    const doc = view.state.doc;
    const lineNo = clamp(Math.round(Number(line) || 1), 1, doc.lines);
    const info = doc.line(lineNo);
    const pos = info.from + clamp((Number(column) || 1) - 1, 0, info.length);
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
  }

  return {
    view,
    getValue: () => view.state.doc.toString(),
    setCode,
    setLintDiagnostics,
    highlightLines,
    clearHighlight,
    gotoLine,
    focus: () => view.focus(),
  };
}
