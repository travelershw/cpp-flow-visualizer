import { initParser, parseCode, disposeTree, collectFunctions, collectSyntaxDiagnostics } from './parser.js';
import { analyzeStatic } from './analyzer.js';
import { buildFlowchart } from './core/flowchart.js';
import { FlowView } from './render.js';
import { createEditor } from './editor.js';
import { createAiAssistant } from './ai.js';
import { SAMPLES, DEFAULT_SAMPLE_ID } from './samples.js';

const DRAFT_KEY = 'flowc.draft.v2';
const DEEP_PREF_KEY = 'flowc.deep.v2';
const LAYOUT_KEY = 'flowc.layout.v1';
const DEFAULT_LAYOUT = { sourceRatio: 0.45, sidebarWidth: null, bottomHeights: { issues: null, ai: null } };
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Icons & tiny helpers
// ---------------------------------------------------------------------------

const ICON_PATHS = {
  filePlus: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M12 18v-6"/><path d="m9 15 3 3 3-3"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  fit: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  error: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  warning: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  check: '<path d="M21.8 10A10 10 0 1 1 17 3.34"/><path d="m9 11 3 3L22 4"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  function: '<path d="M9 17H7A2 2 0 0 1 5 15V7a2 2 0 0 1 2-2h2"/><path d="M15 7h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2"/><path d="M8 12h8"/>',
  arrow: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  spark: '<path d="m12 3-1.9 5.8L4 10l6.1 1.2L12 17l1.9-5.8L20 10l-6.1-1.2z"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54z"/>',
};

function icon(name, size = 16, cls = '') {
  return `<svg class="icon ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ''}</svg>`;
}

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

const EMPTY_ART = `<svg class="empty-art" viewBox="0 0 220 150" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <rect x="8" y="10" width="204" height="130" rx="20" fill="#f8fafc" stroke="#e2e8f0"/>
  <rect x="44" y="22" width="132" height="22" rx="11" fill="#ecfdf3" stroke="#86efac"/>
  <rect x="76" y="29" width="68" height="8" rx="4" fill="#34d399" opacity=".65"/>
  <path d="M110 44v16" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round"/>
  <path d="M110 60 82 78l28 18 28-18z" fill="#fffbeb" stroke="#f2c14e" stroke-width="1.8" stroke-linejoin="round"/>
  <path d="M110 78v16" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round"/>
  <path d="M86 94h24m24 0h-24m0 0v10" stroke="#94a3b8" stroke-width="1.8" stroke-linecap="round"/>
  <rect x="62" y="104" width="48" height="18" rx="7" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.6"/>
  <rect x="126" y="104" width="42" height="18" rx="7" fill="#eef4ff" stroke="#a9bbff" stroke-width="1.6"/>
  <path d="M120 78l22 14" stroke="#94a3b8" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="4 4"/>
  <circle cx="188" cy="36" r="12" fill="#eef2ff"/>
  <path d="m183 36 3.5 3.5L191 33" stroke="#4f46e5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="30" cy="112" r="10" fill="#fff7ed"/>
  <path d="M30 107v6m0 3v.5" stroke="#f59e0b" stroke-width="2" stroke-linecap="round"/>
</svg>`;

function filenameForLang(base, lang) {
  const stem = base.replace(/\.[^.]+$/, '') || 'untitled';
  return `${stem}${lang === 'c' ? '.c' : '.cpp'}`;
}

function languageFromFilename(name) {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  if (ext === 'c') return 'c';
  if (['cpp', 'cc', 'cxx', 'c++', 'hpp', 'hh', 'hxx', 'inl'].includes(ext)) return 'cpp';
  return null;
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw);
    if (typeof draft.code !== 'string') return null;
    const lang = draft.lang === 'c' ? 'c' : 'cpp';
    return {
      code: draft.code,
      lang,
      filename: typeof draft.filename === 'string' && draft.filename ? draft.filename : (lang === 'c' ? 'main.c' : 'main.cpp'),
      customFile: !!draft.customFile,
    };
  } catch {
    return null;
  }
}

function loadLayout() {
  const layout = {
    sourceRatio: DEFAULT_LAYOUT.sourceRatio,
    sidebarWidth: null,
    bottomHeights: { issues: null, ai: null },
  };
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (!raw) return layout;
    const data = JSON.parse(raw);
    const ratio = Number(data?.sourceRatio);
    if (Number.isFinite(ratio)) layout.sourceRatio = clamp(ratio, 0.25, 0.75);
    const sidebar = Number(data?.sidebarWidth);
    if (Number.isFinite(sidebar) && sidebar > 0) layout.sidebarWidth = Math.round(clamp(sidebar, 140, 420));
    for (const tab of ['issues', 'ai']) {
      const height = Number(data?.bottomHeights?.[tab]);
      if (Number.isFinite(height) && height > 0) layout.bottomHeights[tab] = Math.round(clamp(height, 140, 1200));
    }
  } catch { /* ignore */ }
  return layout;
}

const layout = loadLayout();

function saveLayout() {
  try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------

const refs = {
  workspace: $('workspace'),
  sourcePanel: $('source-panel'),
  diagramBody: $('diagram-body'),
  functionSidebar: $('function-sidebar'),
  splitterWorkspace: $('splitter-workspace'),
  splitterEditor: $('splitter-editor'),
  splitterSidebar: $('splitter-sidebar'),
  langSwitch: $('lang-switch'),
  compilerChip: $('compiler-chip'),
  compilerText: $('compiler-text'),
  filePill: $('file-pill'),
  sampleSelect: $('sample-select'),
  openBtn: $('open-btn'),
  fileInput: $('file-input'),
  clearBtn: $('clear-btn'),
  editorWrap: $('editor-wrap'),
  deepToggle: $('deep-toggle'),
  deepLabel: $('deep-label'),
  recheckBtn: $('recheck-btn'),
  checkStatus: $('check-status'),
  diagFilters: $('diag-filters'),
  diagList: $('diag-list'),
  bottomPanel: $('bottom-panel'),
  issueTab: $('tab-issues'),
  aiTab: $('tab-ai'),
  issuesView: $('issues-view'),
  aiView: $('ai-view'),
  issueTools: $('issue-tools'),
  aiTools: $('ai-tools'),
  issueTotal: $('issue-total'),
  aiOpenBtn: $('ai-open-btn'),
  fnHeading: $('fn-heading'),
  functionCount: $('function-count'),
  functionList: $('function-list'),
  canvasViewport: $('canvas-viewport'),
  flowchart: $('flowchart'),
  canvasEmpty: $('canvas-empty'),
  canvasNotice: $('canvas-notice'),
  annotationBar: $('ai-annotation-bar'),
  annotationToggle: $('ai-annotation-toggle'),
  annotationCount: $('ai-annotation-count'),
  annotationClear: $('ai-annotation-clear'),
  zoomOut: $('zoom-out'),
  zoomFit: $('zoom-fit'),
  zoomIn: $('zoom-in'),
  fitBtn: $('fit-btn'),
  exportSvg: $('export-svg'),
  exportPng: $('export-png'),
  graphMeta: $('graph-meta'),
  legend: $('legend'),
  toast: $('toast'),
};

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

const draft = loadDraft();
const defaultSample = SAMPLES.find((s) => s.id === DEFAULT_SAMPLE_ID) ?? SAMPLES[0];
const initial = draft
  ? { ...draft }
  : { code: defaultSample.code, lang: defaultSample.lang, filename: defaultSample.filename, customFile: false };

let deepPref = true;
try { deepPref = localStorage.getItem(DEEP_PREF_KEY) !== '0'; } catch { /* ignore */ }

const state = {
  lang: initial.lang === 'c' ? 'c' : 'cpp',
  filename: initial.filename,
  customFile: !!initial.customFile,
  code: initial.code,
  tree: null,
  functions: [],
  selectedKey: null,
  syntaxDiagnostics: [],
  staticDiagnostics: [],
  compilerDiagnostics: null,
  compileStatus: 'idle', // idle | pending | done | error
  compileError: null,
  compiler: null,
  compilerChecked: false,
  deepCheck: deepPref,
  parserReady: false,
  parserError: null,
  diagFilter: 'all',
  graph: null,
  graphError: null,
  analyzeTimer: null,
  compileTimer: null,
  compileAbort: null,
  analyzeSeq: 0,
  compileSeq: 0,
  draftTimer: null,
  lastClampToastKey: null,
  lastAnalyzedCode: null,
  compiledCode: null,
  compiledLang: null,
  bottomTab: 'issues',
  aiAnnotationSets: new Map(),
  aiAnnotationsVisible: true,
};

// ---------------------------------------------------------------------------
// Editor and flowchart view
// ---------------------------------------------------------------------------

const editor = createEditor({
  parent: refs.editorWrap,
  initialValue: state.code,
  onChange: (code) => {
    state.code = code;
    scheduleDraftSave();
    if (state.parserReady) scheduleAnalyze();
  },
});

const flowView = new FlowView({
  svg: refs.flowchart,
  viewport: refs.canvasViewport,
  onNodeSelect: handleNodeSelect,
  onAnnotationSelect: handleAnnotationSelect,
  onBackgroundClick: () => editor.clearHighlight(),
  onViewChange: (scale) => {
    refs.zoomFit.textContent = `${Math.round(scale * 100)}%`;
  },
});

const ai = createAiAssistant({
  getSnapshot: getAiSnapshot,
  prepareSnapshot: prepareAiSnapshot,
  onToast: showToast,
  onAnnotations: handleAiAnnotations,
  onAnnotationsCleared: clearAllAiAnnotations,
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

setupStaticUi();
bindEvents();
renderFunctionList();
renderDiagnostics();
renderSelectedFlow();

(async function boot() {
  const parserTask = initParser({ base: '/vendor' })
    .then(() => { state.parserReady = true; })
    .catch((err) => {
      state.parserError = err;
      console.error('Parser init failed', err);
    });
  const compileInfoTask = initCompilerInfo();
  const aiTask = ai.init();
  await Promise.allSettled([parserTask, compileInfoTask, aiTask]);
  updateCompilerUi();
  if (state.parserReady) {
    analyze({ compileNow: true });
  } else {
    renderDiagnostics();
    renderSelectedFlow();
  }
})();

async function initCompilerInfo() {
  try {
    const res = await fetch('/api/info', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.compiler = data.compiler ?? null;
  } catch (err) {
    state.compiler = null;
    console.warn('Compiler info unavailable', err);
  } finally {
    state.compilerChecked = true;
  }
}

function setupStaticUi() {
  for (const btn of refs.langSwitch.querySelectorAll('button[data-lang]')) {
    btn.classList.toggle('is-active', btn.dataset.lang === state.lang);
    btn.setAttribute('aria-selected', btn.dataset.lang === state.lang ? 'true' : 'false');
  }
  setFilenameUi();
  refs.deepToggle.checked = state.deepCheck;
  refs.deepToggle.disabled = true;

  refs.sampleSelect.innerHTML = `<option value="" disabled selected>载入示例…</option>${SAMPLES.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.label)}</option>`).join('')}`;
  refs.sampleSelect.value = '';
  applyBottomTabUi();
  initResizableLayout();
}

function setFilenameUi() {
  refs.filePill.textContent = state.filename || 'untitled';
  refs.filePill.title = state.filename || '';
}

function updateCompilerUi() {
  if (!state.compilerChecked) {
    refs.compilerChip.classList.remove('is-ok', 'is-off');
    refs.compilerChip.classList.add('is-loading');
    refs.compilerText.textContent = '检测编译器…';
    return;
  }
  refs.compilerChip.classList.remove('is-loading');
  if (state.compiler) {
    refs.compilerChip.classList.add('is-ok');
    refs.compilerChip.classList.remove('is-off');
    refs.compilerText.textContent = `${state.compiler.label} 可用`;
    refs.compilerChip.title = `${state.compiler.detail ?? state.compiler.label}\nC++ 标准：C++20 · C 标准：C17\n仅做语法与类型检查，不链接、不运行代码。`;
    refs.deepToggle.disabled = false;
    refs.deepToggle.checked = state.deepCheck;
    if (refs.deepLabel) refs.deepLabel.title = `使用 ${state.compiler.shortLabel ?? state.compiler.label} 做完整语义检查（C++20 / C17）`;
  } else {
    refs.compilerChip.classList.add('is-off');
    refs.compilerChip.classList.remove('is-ok');
    refs.compilerText.textContent = '仅语法检查';
    refs.compilerChip.title = '未检测到本机 C/C++ 编译器（MSVC / clang++ / g++）。\n仍可使用 Tree-sitter 语法解析与内置静态检查；安装编译器并重启本程序即可启用完整检查。';
    refs.deepToggle.checked = false;
    refs.deepToggle.disabled = true;
    if (refs.deepLabel) refs.deepLabel.title = '未检测到本机编译器';
  }
}

function applyBottomTabUi() {
  const isAi = state.bottomTab === 'ai';
  refs.bottomPanel.classList.toggle('tab-ai', isAi);
  refs.issueTab.classList.toggle('is-active', !isAi);
  refs.issueTab.setAttribute('aria-selected', isAi ? 'false' : 'true');
  refs.aiTab.classList.toggle('is-active', isAi);
  refs.aiTab.setAttribute('aria-selected', isAi ? 'true' : 'false');
  refs.issuesView.hidden = isAi;
  refs.aiView.hidden = !isAi;
  refs.issueTools.hidden = isAi;
  refs.aiTools.hidden = !isAi;
  refs.aiOpenBtn.classList.toggle('is-active', isAi);
  refs.aiOpenBtn.setAttribute('aria-pressed', isAi ? 'true' : 'false');
  applyBottomPanelHeight();
}

function setBottomTab(tab, { focus = false } = {}) {
  const next = tab === 'ai' ? 'ai' : 'issues';
  state.bottomTab = next;
  applyBottomTabUi();
  if (next === 'ai') ai.onActivate({ focus });
}

// ---------------------------------------------------------------------------
// Resizable panes
// ---------------------------------------------------------------------------

function workspaceContentWidth() {
  if (!refs.workspace) return 1;
  const style = getComputedStyle(refs.workspace);
  const paddingX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return Math.max(1, refs.workspace.clientWidth - paddingX);
}

function bottomHeightLimits() {
  const headerHeight = refs.sourcePanel?.querySelector('.pane-header')?.getBoundingClientRect().height ?? 54;
  const splitterHeight = refs.splitterEditor?.getBoundingClientRect().height ?? 10;
  const panelHeight = refs.sourcePanel?.clientHeight ?? 0;
  const min = 140;
  return {
    min,
    max: Math.max(min, Math.floor(panelHeight - headerHeight - splitterHeight - 150 - 2)),
    start: refs.bottomPanel?.getBoundingClientRect().height ?? min,
  };
}

function sourceWidthLimits() {
  const contentWidth = workspaceContentWidth();
  const splitterWidth = refs.splitterWorkspace?.getBoundingClientRect().width ?? 16;
  const min = 320;
  const max = Math.max(min, Math.floor(contentWidth - splitterWidth - 320));
  return {
    contentWidth,
    min,
    max,
    start: refs.sourcePanel?.getBoundingClientRect().width ?? min,
  };
}

function sidebarWidthLimits() {
  const bodyWidth = refs.diagramBody?.getBoundingClientRect().width ?? 0;
  const splitterWidth = refs.splitterSidebar?.getBoundingClientRect().width ?? 10;
  const min = 140;
  const max = Math.max(min, Math.floor(bodyWidth - splitterWidth - 240));
  return {
    min,
    max,
    start: refs.functionSidebar?.getBoundingClientRect().width ?? min,
  };
}

function applyBottomPanelHeight() {
  if (!refs.bottomPanel) return;
  const tab = state.bottomTab === 'ai' ? 'ai' : 'issues';
  const height = layout.bottomHeights[tab];
  if (Number.isFinite(height) && height > 0) {
    refs.bottomPanel.style.height = `${Math.round(height)}px`;
  } else {
    refs.bottomPanel.style.removeProperty('height');
  }
  updateSplitterAria();
}

function applyLayout() {
  refs.workspace?.style.setProperty('--source-width', `${(layout.sourceRatio * 100).toFixed(3)}%`);
  if (refs.diagramBody) {
    if (Number.isFinite(layout.sidebarWidth)) {
      refs.diagramBody.style.setProperty('--sidebar-width', `${Math.round(layout.sidebarWidth)}px`);
    } else {
      refs.diagramBody.style.removeProperty('--sidebar-width');
    }
  }
  applyBottomPanelHeight();
}

function updateSplitterAria() {
  if (refs.splitterWorkspace) {
    const contentWidth = workspaceContentWidth();
    const actual = refs.sourcePanel?.getBoundingClientRect().width ?? 0;
    const percent = contentWidth > 0 ? clamp(Math.round((actual / contentWidth) * 100), 0, 100) : Math.round(layout.sourceRatio * 100);
    refs.splitterWorkspace.setAttribute('aria-valuenow', String(percent));
    refs.splitterWorkspace.setAttribute('aria-valuetext', `源代码 ${percent}%`);
  }
  if (refs.splitterSidebar) {
    const actual = Math.round(refs.functionSidebar?.getBoundingClientRect().width ?? 0);
    const bodyWidth = refs.diagramBody?.clientWidth ?? 0;
    refs.functionSidebar?.classList.toggle('is-narrow', actual > 0 && actual < 178);
    refs.splitterSidebar.setAttribute('aria-valuemin', '140');
    refs.splitterSidebar.setAttribute('aria-valuemax', String(Math.max(140, Math.floor(bodyWidth - 250))));
    refs.splitterSidebar.setAttribute('aria-valuenow', String(actual));
    refs.splitterSidebar.setAttribute('aria-valuetext', `函数列表 ${actual} 像素`);
  }
  if (refs.splitterEditor) {
    const limits = bottomHeightLimits();
    const actual = Math.round(refs.bottomPanel?.getBoundingClientRect().height ?? 0);
    refs.splitterEditor.setAttribute('aria-valuemin', String(limits.min));
    refs.splitterEditor.setAttribute('aria-valuemax', String(limits.max));
    refs.splitterEditor.setAttribute('aria-valuenow', String(actual));
    refs.splitterEditor.setAttribute('aria-valuetext', `底部面板 ${actual} 像素`);
  }
}

function bindSplitterPointer(handle, { axis, onStart, onMove, onEnd, onReset }) {
  if (!handle) return;
  let lastDownTime = 0;
  let lastDownX = 0;
  let lastDownY = 0;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const now = performance.now();
    const isDouble = now - lastDownTime < 450
      && Math.hypot(event.clientX - lastDownX, event.clientY - lastDownY) < 12;
    if (isDouble) {
      lastDownTime = 0;
      event.preventDefault();
      onReset?.();
      return;
    }
    lastDownTime = now;
    lastDownX = event.clientX;
    lastDownY = event.clientY;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    const start = onStart?.();
    const origin = { x: event.clientX, y: event.clientY };
    let moved = false;
    handle.classList.add('is-active');
    document.body.classList.add(axis === 'col' ? 'is-resizing-col' : 'is-resizing-row');

    const onPointerMove = (ev) => {
      const dx = ev.clientX - origin.x;
      const dy = ev.clientY - origin.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 2) {
        moved = true;
        lastDownTime = 0;
      }
      ev.preventDefault();
      onMove?.(dx, dy, start);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
      handle.classList.remove('is-active');
      document.body.classList.remove('is-resizing-col', 'is-resizing-row');
      onEnd?.();
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  });
}

function bindSplitterKeys(handle, axis, onKey) {
  if (!handle) return;
  handle.addEventListener('keydown', (event) => {
    const allowed = axis === 'col' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (!allowed.includes(event.key)) return;
    event.preventDefault();
    onKey(event.key, event.shiftKey);
  });
}

function initResizableLayout() {
  applyLayout();
  if (refs.splitterWorkspace) {
    bindSplitterPointer(refs.splitterWorkspace, {
      axis: 'col',
      onStart: sourceWidthLimits,
      onMove: (dx, _dy, start) => {
        const ratio = clamp((start.start + dx) / start.contentWidth, start.min / start.contentWidth, start.max / start.contentWidth);
        layout.sourceRatio = ratio;
        refs.workspace.style.setProperty('--source-width', `${(ratio * 100).toFixed(3)}%`);
      },
      onEnd: () => {
        applyLayout();
        saveLayout();
      },
      onReset: () => {
        layout.sourceRatio = DEFAULT_LAYOUT.sourceRatio;
        applyLayout();
        saveLayout();
        showToast('左右窗口宽度已恢复默认');
      },
    });
    bindSplitterKeys(refs.splitterWorkspace, 'col', (key, shift) => {
      const step = shift ? 0.05 : 0.02;
      const direction = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
      if (!direction) return;
      layout.sourceRatio = clamp(layout.sourceRatio + direction * step, 0.25, 0.75);
      applyLayout();
      saveLayout();
    });
  }

  if (refs.splitterSidebar) {
    bindSplitterPointer(refs.splitterSidebar, {
      axis: 'col',
      onStart: sidebarWidthLimits,
      onMove: (dx, _dy, start) => {
        layout.sidebarWidth = Math.round(clamp(start.start + dx, start.min, start.max));
        refs.diagramBody.style.setProperty('--sidebar-width', `${layout.sidebarWidth}px`);
      },
      onEnd: () => {
        applyLayout();
        saveLayout();
      },
      onReset: () => {
        layout.sidebarWidth = null;
        applyLayout();
        saveLayout();
        showToast('函数列表宽度已恢复默认');
      },
    });
    bindSplitterKeys(refs.splitterSidebar, 'col', (key, shift) => {
      const limits = sidebarWidthLimits();
      const current = Number.isFinite(layout.sidebarWidth) ? layout.sidebarWidth : limits.start;
      const step = shift ? 24 : 12;
      const direction = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
      if (!direction) return;
      layout.sidebarWidth = Math.round(clamp(current + direction * step, limits.min, limits.max));
      applyLayout();
      saveLayout();
    });
  }

  if (refs.splitterEditor) {
    bindSplitterPointer(refs.splitterEditor, {
      axis: 'row',
      onStart: bottomHeightLimits,
      onMove: (_dx, dy, start) => {
        const height = Math.round(clamp(start.start - dy, start.min, start.max));
        layout.bottomHeights[state.bottomTab] = height;
        refs.bottomPanel.style.height = `${height}px`;
      },
      onEnd: () => {
        applyBottomPanelHeight();
        saveLayout();
      },
      onReset: () => {
        layout.bottomHeights[state.bottomTab] = null;
        applyBottomPanelHeight();
        saveLayout();
        showToast('底部面板高度已恢复默认');
      },
    });
    bindSplitterKeys(refs.splitterEditor, 'row', (key, shift) => {
      const limits = bottomHeightLimits();
      const current = Number.isFinite(layout.bottomHeights[state.bottomTab])
        ? layout.bottomHeights[state.bottomTab]
        : limits.start;
      const step = shift ? 40 : 18;
      const direction = key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0;
      if (!direction) return;
      const height = Math.round(clamp(current + direction * step, limits.min, limits.max));
      layout.bottomHeights[state.bottomTab] = height;
      applyBottomPanelHeight();
      saveLayout();
    });
  }

  window.addEventListener('resize', updateSplitterAria);
  if (typeof ResizeObserver !== 'undefined' && refs.editorWrap) {
    const ro = new ResizeObserver(() => editor.view?.requestMeasure?.());
    ro.observe(refs.editorWrap);
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function bindEvents() {
  refs.langSwitch.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-lang]');
    if (!btn) return;
    setLanguage(btn.dataset.lang);
  });

  refs.sampleSelect.addEventListener('change', () => {
    const id = refs.sampleSelect.value;
    refs.sampleSelect.value = '';
    if (id) loadSample(id);
  });

  refs.openBtn.addEventListener('click', () => {
    refs.fileInput.value = '';
    refs.fileInput.click();
  });

  refs.fileInput.addEventListener('change', () => {
    const file = refs.fileInput.files?.[0];
    if (file) loadFile(file);
  });

  refs.clearBtn.addEventListener('click', clearEditor);

  refs.issueTab.addEventListener('click', () => setBottomTab('issues'));
  refs.aiTab.addEventListener('click', () => setBottomTab('ai'));
  refs.aiOpenBtn.addEventListener('click', () => {
    if (state.bottomTab === 'ai') ai.focusInput();
    else setBottomTab('ai', { focus: true });
  });
  refs.annotationToggle?.addEventListener('click', toggleAiAnnotations);
  refs.annotationClear?.addEventListener('click', clearCurrentAiAnnotations);

  refs.recheckBtn.addEventListener('click', () => {
    if (!state.parserReady) return;
    analyze({ compileNow: true });
  });

  refs.deepToggle.addEventListener('change', () => {
    state.deepCheck = refs.deepToggle.checked;
    try { localStorage.setItem(DEEP_PREF_KEY, state.deepCheck ? '1' : '0'); } catch { /* ignore */ }
    if (state.deepCheck && state.compiler) {
      scheduleCompile(0);
    } else {
      clearTimeout(state.compileTimer);
      state.compileTimer = null;
      state.compileSeq += 1;
      if (state.compileAbort) {
        try { state.compileAbort.abort(); } catch { /* ignore */ }
        state.compileAbort = null;
      }
      state.compileStatus = 'idle';
      state.compilerDiagnostics = null;
      state.compileError = null;
      state.compiledCode = null;
      state.compiledLang = null;
      renderDiagnostics();
      updateEditorLint();
      refs.checkStatus.innerHTML = '';
    }
  });

  refs.diagFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-filter]');
    if (!btn) return;
    state.diagFilter = btn.dataset.filter;
    renderDiagnostics();
  });

  refs.diagList.addEventListener('click', (e) => {
    const item = e.target.closest('button.diag-item');
    if (!item) return;
    const line = Number(item.dataset.line);
    const column = Number(item.dataset.column);
    const endLine = Number(item.dataset.endLine) || line;
    if (!Number.isFinite(line) || line <= 0) return;
    editor.gotoLine(line, Number.isFinite(column) && column > 0 ? column : 1);
    editor.highlightLines(line, endLine);
  });

  refs.functionList.addEventListener('click', (e) => {
    const btn = e.target.closest('button.fn-item');
    if (!btn) return;
    selectFunction(btn.dataset.key, { reveal: true });
  });

  refs.zoomOut.addEventListener('click', () => flowView.zoomBy(0.84));
  refs.zoomIn.addEventListener('click', () => flowView.zoomBy(1.19));
  refs.fitBtn.addEventListener('click', () => flowView.fit());
  refs.zoomFit.addEventListener('click', () => flowView.fit());

  refs.exportSvg.addEventListener('click', exportSvg);
  refs.exportPng.addEventListener('click', exportPng);

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (state.parserReady) analyze({ compileNow: true });
    }
  });

  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    e.preventDefault();
    loadFile(file);
  });

  window.addEventListener('beforeunload', saveDraftNow);
  window.addEventListener('pagehide', saveDraftNow);
}

function setLanguage(lang) {
  const next = lang === 'c' ? 'c' : 'cpp';
  if (next === state.lang) return;
  state.lang = next;
  if (!state.customFile) {
    state.filename = filenameForLang(state.filename, next);
  }
  for (const btn of refs.langSwitch.querySelectorAll('button[data-lang]')) {
    btn.classList.toggle('is-active', btn.dataset.lang === next);
    btn.setAttribute('aria-selected', btn.dataset.lang === next ? 'true' : 'false');
  }
  setFilenameUi();
  saveDraftNow();
  if (state.parserReady) analyze({ compileNow: true });
}

function loadSample(id) {
  const sample = SAMPLES.find((s) => s.id === id);
  if (!sample) return;
  state.lang = sample.lang;
  state.filename = sample.filename;
  state.customFile = false;
  state.code = sample.code;
  state.selectedKey = null;
  editor.setCode(sample.code);
  for (const btn of refs.langSwitch.querySelectorAll('button[data-lang]')) {
    btn.classList.toggle('is-active', btn.dataset.lang === state.lang);
    btn.setAttribute('aria-selected', btn.dataset.lang === state.lang ? 'true' : 'false');
  }
  setFilenameUi();
  saveDraftNow();
  if (state.parserReady) analyze({ compileNow: true });
  else renderSelectedFlow();
}

async function loadFile(file) {
  try {
    const text = await file.text();
    const code = text.replace(/\r\n?/g, '\n');
    if (code.length > 600000) {
      showToast('文件超过 600 KB，已加载但编译检查可能失败。');
    }
    state.filename = file.name;
    state.customFile = true;
    const detected = languageFromFilename(file.name);
    if (detected) state.lang = detected;
    state.code = code;
    state.selectedKey = null;
    editor.setCode(code);
    for (const btn of refs.langSwitch.querySelectorAll('button[data-lang]')) {
      btn.classList.toggle('is-active', btn.dataset.lang === state.lang);
      btn.setAttribute('aria-selected', btn.dataset.lang === state.lang ? 'true' : 'false');
    }
    setFilenameUi();
    saveDraftNow();
    if (state.parserReady) analyze({ compileNow: true });
    else renderSelectedFlow();
    showToast(`已打开 ${file.name}`);
  } catch (err) {
    showToast(`无法读取文件：${err.message}`);
  }
}

function clearEditor() {
  state.code = '';
  state.filename = state.lang === 'c' ? 'untitled.c' : 'untitled.cpp';
  state.customFile = false;
  state.selectedKey = null;
  editor.setCode('');
  setFilenameUi();
  saveDraftNow();
  if (state.parserReady) analyze({ compileNow: true });
  else renderSelectedFlow();
  editor.focus();
  showToast('已清空编辑器');
}

// ---------------------------------------------------------------------------
// Draft persistence
// ---------------------------------------------------------------------------

function saveDraftNow() {
  clearTimeout(state.draftTimer);
  state.draftTimer = null;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      code: editor.getValue(),
      lang: state.lang,
      filename: state.filename,
      customFile: state.customFile,
    }));
  } catch { /* storage unavailable */ }
}

function scheduleDraftSave() {
  clearTimeout(state.draftTimer);
  state.draftTimer = setTimeout(saveDraftNow, 280);
}

// ---------------------------------------------------------------------------
// Analysis pipeline
// ---------------------------------------------------------------------------

function scheduleAnalyze(delay = 160) {
  clearTimeout(state.analyzeTimer);
  state.analyzeTimer = setTimeout(() => analyze(), delay);
}

function analyze({ compileNow = false } = {}) {
  if (!state.parserReady) return;
  clearTimeout(state.analyzeTimer);
  state.analyzeTimer = null;
  state.code = editor.getValue();
  // Annotations refer to exact source lines. Any edit invalidates them.
  for (const [key, set] of state.aiAnnotationSets) {
    if (set.code !== state.code || set.lang !== state.lang) state.aiAnnotationSets.delete(key);
  }

  // Abort any in-flight compile; this analysis supersedes it.
  state.compileSeq += 1;
  clearTimeout(state.compileTimer);
  state.compileTimer = null;
  if (state.compileAbort) {
    try { state.compileAbort.abort(); } catch { /* ignore */ }
    state.compileAbort = null;
  }

  let tree = null;
  try {
    tree = parseCode(state.code, state.lang);
  } catch (err) {
    console.error('Parse failed', err);
    state.parserError = err;
    state.syntaxDiagnostics = [];
    state.functions = [];
    renderSelectedFlow();
    renderDiagnostics();
    return;
  }

  const oldTree = state.tree;
  state.tree = tree;
  if (oldTree) disposeTree(oldTree);

  state.syntaxDiagnostics = collectSyntaxDiagnostics(tree);
  state.functions = collectFunctions(tree);
  state.staticDiagnostics = analyzeStatic(tree);
  state.selectedKey = pickSelectedFunction();
  state.compilerDiagnostics = null;
  state.compileError = null;
  state.lastAnalyzedCode = state.code;
  state.compileStatus = state.compiler && state.deepCheck && state.code.trim() ? 'pending' : 'idle';
  if (!state.compiler || !state.deepCheck) {
    state.compileStatus = 'idle';
  }

  renderFunctionList();
  renderSelectedFlow();
  renderDiagnostics();
  updateEditorLint();
  scheduleCompile(compileNow ? 0 : 520);
}

function pickSelectedFunction() {
  if (!state.functions.length) return null;
  if (state.selectedKey && state.functions.some((f) => f.key === state.selectedKey)) return state.selectedKey;
  return state.functions[0].key;
}

function scheduleCompile(delay) {
  clearTimeout(state.compileTimer);
  state.compileTimer = null;
  if (state.compileAbort) {
    try { state.compileAbort.abort(); } catch { /* ignore */ }
    state.compileAbort = null;
  }
  state.compileSeq += 1;
  const seq = state.compileSeq;
  state.compiledCode = null;
  state.compiledLang = null;

  if (!state.compiler || !state.deepCheck || !state.code.trim()) {
    state.compileStatus = 'idle';
    state.compilerDiagnostics = null;
    state.compileError = null;
    renderDiagnostics();
    updateEditorLint();
    return;
  }

  state.compileStatus = 'pending';
  state.compilerDiagnostics = null;
  state.compileError = null;
  renderDiagnostics();

  const codeSnapshot = state.code;
  const langSnapshot = state.lang;
  state.compileTimer = setTimeout(async () => {
    state.compileTimer = null;
    if (seq !== state.compileSeq) return;
    const controller = new AbortController();
    state.compileAbort = controller;
    try {
      const res = await fetch('/api/diagnostics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: codeSnapshot, language: langSnapshot }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== state.compileSeq) return;
      if (state.code !== codeSnapshot || state.lang !== langSnapshot) return;
      if (!data.ok) throw new Error(data.error || '编译器检查失败');
      state.compilerDiagnostics = Array.isArray(data.diagnostics) ? data.diagnostics : [];
      state.compileStatus = 'done';
      state.compileError = null;
      state.compiledCode = codeSnapshot;
      state.compiledLang = langSnapshot;
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (seq !== state.compileSeq) return;
      console.warn('Compile check failed', err);
      state.compilerDiagnostics = null;
      state.compileStatus = 'error';
      state.compileError = err?.message || '未知错误';
    } finally {
      if (state.compileAbort === controller) state.compileAbort = null;
    }
    if (seq !== state.compileSeq) return;
    renderDiagnostics();
    updateEditorLint();
  }, delay);
}

// ---------------------------------------------------------------------------
// AI assistant context
// ---------------------------------------------------------------------------

function getAiSnapshot() {
  const fn = state.functions.find((f) => f.key === state.selectedKey) ?? null;
  let selected = null;
  if (fn) {
    const lines = state.code.split('\n');
    const start = Math.max(1, fn.startLine ?? 1);
    const end = Math.max(start, Math.min(lines.length, fn.endLine ?? start));
    selected = {
      name: fn.name,
      signature: fn.signature,
      startLine: fn.startLine,
      endLine: fn.endLine,
      complexity: fn.complexity,
      source: lines.slice(start - 1, end).join('\n'),
    };
  }
  return {
    code: state.code,
    lang: state.lang,
    filename: state.filename,
    selected,
    selectedKey: fn?.key ?? null,
    nodes: (state.graph?.nodes ?? [])
      .filter((n) => Number.isFinite(n.line) && n.line > 0)
      .map((n) => ({
        id: n.id,
        kind: n.kind,
        line: n.line,
        endLine: n.endLine ?? n.line,
        text: n.text ?? '',
      })),
    diagnostics: getAllDiagnostics().map((d) => ({
      line: d.line,
      column: d.column,
      severity: d.severity,
      message: d.message,
      code: d.code,
      source: d.source,
    })),
    compileStatus: state.compileStatus,
    compileError: state.compileError,
    compilerEnabled: !!(state.compiler && state.deepCheck),
    compilerLabel: state.compiler?.shortLabel ?? state.compiler?.label ?? null,
    hasCompiler: !!state.compiler,
    parserReady: state.parserReady,
    parserError: state.parserError ? (state.parserError.message || String(state.parserError)) : null,
    graphStats: state.graph?.stats
      ? { nodes: state.graph.stats.nodes, decisions: state.graph.stats.decisions, edges: state.graph.stats.edges }
      : null,
  };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function prepareAiSnapshot() {
  if (!state.parserReady) return getAiSnapshot();
  const codeNow = editor.getValue();
  if (state.analyzeTimer || state.lastAnalyzedCode !== codeNow) {
    analyze({ compileNow: true });
  } else if (state.compiler && state.deepCheck && state.code.trim()
    && state.compiledCode !== codeNow && state.compileStatus !== 'pending') {
    scheduleCompile(0);
  }
  if (state.compiler && state.deepCheck && state.code.trim()) {
    const deadline = Date.now() + 15000;
    while (state.compileStatus === 'pending' && Date.now() < deadline) {
      await wait(80);
    }
  }
  return getAiSnapshot();
}

// ---------------------------------------------------------------------------
// Rendering: functions
// ---------------------------------------------------------------------------

function renderFunctionList() {
  const list = refs.functionList;
  const prevScroll = list.scrollTop;
  list.innerHTML = '';
  refs.functionCount.textContent = String(state.functions.length);

  if (!state.functions.length) {
    const empty = document.createElement('div');
    empty.className = 'fn-empty';
    empty.innerHTML = `<span class="fn-empty-icon">${icon('function', 18)}</span><span>暂无函数</span>`;
    list.appendChild(empty);
    return;
  }

  for (const fn of state.functions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `fn-item${fn.key === state.selectedKey ? ' is-active' : ''}`;
    btn.dataset.key = fn.key;
    btn.title = `${fn.signature}\n第 ${fn.startLine}–${fn.endLine} 行 · 圈复杂度 ${fn.complexity}`;
    if (fn.key === state.selectedKey) btn.setAttribute('aria-current', 'true');
    btn.innerHTML = `
      <span class="fn-name">${escapeHtml(fn.name)}</span>
      <span class="fn-sig">${escapeHtml(fn.signature || '')}</span>
      <span class="fn-meta">
        <span class="fn-line">第 ${fn.startLine} 行</span>
        <span class="fn-chip">复杂度 ${fn.complexity}</span>
      </span>`;
    list.appendChild(btn);
  }
  list.scrollTop = prevScroll;
}

function selectFunction(key, { reveal = false } = {}) {
  const fn = state.functions.find((f) => f.key === key);
  if (!fn) return;
  state.selectedKey = key;
  renderFunctionList();
  renderSelectedFlow();
  if (reveal) {
    editor.gotoLine(fn.startLine, 1);
    editor.highlightLines(fn.startLine, fn.endLine);
  }
}

function handleNodeSelect(nodeId) {
  const node = state.graph?.nodes.find((n) => n.id === nodeId);
  if (!node || !node.line) return;
  editor.gotoLine(node.line, 1);
  editor.highlightLines(node.line, node.endLine ?? node.line);
}

function handleAnnotationSelect({ line, endLine }) {
  if (!Number.isFinite(line) || line <= 0) return;
  editor.gotoLine(line, 1);
  editor.highlightLines(line, Number.isFinite(endLine) && endLine >= line ? endLine : line);
}

function annotationsForCurrentFunction() {
  const set = state.selectedKey ? state.aiAnnotationSets.get(state.selectedKey) : null;
  if (!set || set.code !== state.code || set.lang !== state.lang) return [];
  return Array.isArray(set.annotations) ? set.annotations : [];
}

function applyAnnotationsToFlow({ refit = true } = {}) {
  if (!state.graph) {
    updateAnnotationBar();
    return;
  }
  flowView.setAnnotations(annotationsForCurrentFunction(), {
    show: state.aiAnnotationsVisible,
    refit,
  });
  updateAnnotationBar();
}

function updateAnnotationBar() {
  if (!refs.annotationBar) return;
  const annotations = annotationsForCurrentFunction();
  const hasAnnotations = !!state.graph && annotations.length > 0;
  refs.annotationBar.hidden = !hasAnnotations;
  if (!hasAnnotations) return;
  const count = flowView.getAttachedAnnotationCount() || annotations.length;
  refs.annotationCount.textContent = String(count);
  refs.annotationToggle.classList.toggle('is-off', !state.aiAnnotationsVisible);
  refs.annotationToggle.setAttribute('aria-pressed', state.aiAnnotationsVisible ? 'true' : 'false');
  refs.annotationToggle.title = state.aiAnnotationsVisible
    ? '隐藏流程图上的 AI 批注'
    : '显示流程图上的 AI 批注';
}

function handleAiAnnotations({ annotations, functionKey, code, lang }) {
  if (!functionKey || !Array.isArray(annotations) || !annotations.length) return false;
  if (code !== state.code || lang !== state.lang) {
    showToast('源码已更新，本轮 AI 批注未附加到流程图');
    return false;
  }
  if (!state.functions.some((f) => f.key === functionKey)) return false;
  state.aiAnnotationSets.set(functionKey, {
    code,
    lang,
    annotations: annotations.map((a) => ({ ...a })),
  });
  if (functionKey === state.selectedKey) {
    applyAnnotationsToFlow({ refit: true });
  } else {
    const fn = state.functions.find((f) => f.key === functionKey);
    showToast(`AI 批注已附加到函数 ${fn?.name || functionKey}`);
  }
  return true;
}

function clearAllAiAnnotations() {
  const had = state.aiAnnotationSets.size > 0;
  state.aiAnnotationSets.clear();
  if (had && state.graph) {
    flowView.setAnnotations([], { show: state.aiAnnotationsVisible, refit: true });
  }
  updateAnnotationBar();
}

function toggleAiAnnotations() {
  if (!annotationsForCurrentFunction().length) return;
  state.aiAnnotationsVisible = !state.aiAnnotationsVisible;
  applyAnnotationsToFlow({ refit: true });
}

function clearCurrentAiAnnotations() {
  if (!state.selectedKey || !state.aiAnnotationSets.delete(state.selectedKey)) return;
  applyAnnotationsToFlow({ refit: true });
  showToast('已清除当前函数的 AI 批注');
}

// ---------------------------------------------------------------------------
// Rendering: flowchart panel
// ---------------------------------------------------------------------------

function renderSelectedFlow() {
  const fn = state.functions.find((f) => f.key === state.selectedKey) ?? null;
  state.graph = null;
  state.graphError = null;

  if (!fn) {
    flowView.clear();
    updateGraphControls();
    refs.fnHeading.textContent = '未选择函数';
    refs.fnHeading.hidden = !state.functions.length;
    refs.graphMeta.textContent = '选择左侧函数查看流程图';
    refs.canvasNotice.hidden = true;
    showEmptyState();
    updateAnnotationBar();
    ai.refresh();
    return;
  }

  try {
    const graph = buildFlowchart(fn);
    state.graph = graph;
    const startedZoomed = flowView.setGraph(graph, {
      annotations: annotationsForCurrentFunction(),
      showAnnotations: state.aiAnnotationsVisible,
    });
    updateAnnotationBar();
    if (startedZoomed && state.lastClampToastKey !== fn.key) {
      state.lastClampToastKey = fn.key;
      showToast('图表较大，已按可读比例显示；拖拽或点击“适应”查看全图');
    }
    updateGraphControls();
    refs.fnHeading.textContent = fn.name;
    refs.fnHeading.title = `第 ${fn.startLine}–${fn.endLine} 行 · 圈复杂度 ${fn.complexity}`;
    refs.fnHeading.hidden = false;
    refs.graphMeta.textContent = `第 ${fn.startLine}–${fn.endLine} 行 · ${graph.stats.nodes} 个节点 · 圈复杂度 ${fn.complexity}`;
    const hasSyntaxError = state.syntaxDiagnostics.length > 0;
    refs.canvasNotice.hidden = !hasSyntaxError;
    if (hasSyntaxError) {
      refs.canvasNotice.innerHTML = `${icon('warning', 13)} 源码存在语法错误，流程图按可解析部分生成，仅供参考`;
    }
    refs.canvasEmpty.hidden = true;
    ai.refresh();
  } catch (err) {
    console.error('Flowchart build failed', err);
    state.graphError = err;
    flowView.clear();
    updateGraphControls();
    refs.fnHeading.textContent = fn.name;
    refs.fnHeading.hidden = false;
    refs.graphMeta.textContent = '流程图生成失败';
    refs.canvasNotice.hidden = true;
    showEmptyState();
    updateAnnotationBar();
    ai.refresh();
  }
}

function updateGraphControls() {
  const hasGraph = !!state.graph;
  for (const el of [refs.zoomOut, refs.zoomIn, refs.zoomFit, refs.fitBtn, refs.exportSvg, refs.exportPng]) {
    el.disabled = !hasGraph;
  }
  if (!hasGraph) refs.zoomFit.textContent = '100%';
  refs.legend.hidden = !hasGraph;
}

function showEmptyState() {
  refs.canvasEmpty.hidden = false;
  if (state.parserError) {
    refs.canvasEmpty.innerHTML = `
      <div class="empty-icon error-icon">${icon('error', 30)}</div>
      <div class="empty-title">解析器加载失败</div>
      <p class="empty-desc">无法加载 Tree-sitter 运行时。请确认通过 <code>start.bat</code> / <code>npm start</code> 启动，并刷新页面。</p>`;
    return;
  }
  if (!state.parserReady) {
    refs.canvasEmpty.innerHTML = `
      <div class="empty-icon loading-icon">${icon('loader', 28, 'spin')}</div>
      <div class="empty-title">正在准备语法解析器…</div>
      <p class="empty-desc">首次加载需要读取 C / C++ 语法定义文件。</p>`;
    return;
  }
  if (state.graphError) {
    refs.canvasEmpty.innerHTML = `
      <div class="empty-icon error-icon">${icon('error', 30)}</div>
      <div class="empty-title">生成流程图时出错</div>
      <p class="empty-desc">${escapeHtml(state.graphError.message || '未知错误')}</p>`;
    return;
  }
  if (!state.code.trim()) {
    refs.canvasEmpty.innerHTML = `${EMPTY_ART}<div class="empty-title">把代码读成流程图</div><p class="empty-desc">在左侧粘贴或打开 C / C++ 文件，函数级控制流会即时呈现在这里。点击图中节点可跳回对应源码。</p>`;
    return;
  }
  refs.canvasEmpty.innerHTML = `${EMPTY_ART}<div class="empty-title">没有找到函数定义</div><p class="empty-desc">流程图按函数体生成。请确认代码中包含带函数体的函数、类方法或命名空间内函数。</p>`;
}

// ---------------------------------------------------------------------------
// Rendering: diagnostics
// ---------------------------------------------------------------------------

function compilerBaseDiagnostics() {
  if (state.compiler && state.deepCheck && state.compileStatus === 'done' && state.compilerDiagnostics) {
    return state.compilerDiagnostics;
  }
  return state.syntaxDiagnostics;
}

function getAllDiagnostics() {
  const all = [...compilerBaseDiagnostics(), ...state.staticDiagnostics];
  all.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0));
  return all;
}

function updateEditorLint() {
  editor.setLintDiagnostics(getAllDiagnostics());
}

function diagCounts(all) {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const d of all) {
    if (d.severity === 'error') counts.error += 1;
    else if (d.severity === 'warning') counts.warning += 1;
    else counts.info += 1;
  }
  return counts;
}

function severityKey(severity) {
  if (severity === 'error') return 'error';
  if (severity === 'warning') return 'warning';
  return 'info';
}

function renderFilters(counts) {
  const defs = [
    ['all', '全部', counts.error + counts.warning + counts.info],
    ['error', '错误', counts.error],
    ['warning', '警告', counts.warning],
    ['info', '提示', counts.info],
  ];
  refs.issueTotal.textContent = String(counts.error + counts.warning + counts.info);
  refs.diagFilters.innerHTML = defs.map(([key, label, count]) => {
    const active = state.diagFilter === key;
    return `<button type="button" class="diag-tab${active ? ' is-active' : ''}" data-filter="${key}" aria-pressed="${active}">${label}<span class="diag-tab-count">${count}</span></button>`;
  }).join('');
}

function renderDiagnostics() {
  renderDiagnosticsContent();
  ai.refresh();
}

function renderDiagnosticsContent() {
  const all = getAllDiagnostics();
  const counts = diagCounts(all);
  renderFilters(counts);

  const compiling = !!state.compiler && state.deepCheck && state.compileStatus === 'pending';
  refs.checkStatus.innerHTML = compiling
    ? `<span class="status-inline is-pending">${icon('loader', 12, 'spin')} 编译检查中</span>`
    : state.compileStatus === 'error'
      ? `<span class="status-inline is-error">${icon('alert', 12)} 编译检查失败</span>`
      : '';

  // Status area only (keep filter row interactive). Rebuild list contents.
  const list = refs.diagList;
  list.innerHTML = '';

  if (!state.parserReady) {
    list.appendChild(makeDiagState({
      iconName: state.parserError ? 'error' : 'loader',
      tone: state.parserError ? 'error' : 'loading',
      spin: !state.parserError,
      title: state.parserError ? '解析器加载失败' : '正在加载语法解析器…',
      desc: state.parserError ? '请通过 start.bat 或 npm start 启动本程序，然后刷新页面。' : '加载完成后会自动开始语法与编译检查。',
    }));
    return;
  }

  if (!state.code.trim()) {
    list.appendChild(makeDiagState({
      iconName: 'search',
      tone: 'neutral',
      title: '等待输入',
      desc: '粘贴或打开 C / C++ 代码后，语法解析、静态检查与编译器诊断会显示在这里。',
    }));
    return;
  }

  const banner = document.createElement('div');
  banner.className = 'diag-banner';
  if (state.parserError) {
    banner.innerHTML = `${icon('warning', 14)} 语法解析器发生错误：${escapeHtml(state.parserError.message || '')}`;
    list.appendChild(banner);
  } else if (state.compileStatus === 'error') {
    banner.innerHTML = `${icon('warning', 14)} 本地编译器检查失败：${escapeHtml(state.compileError || '未知错误')}。已回退到语法解析结果。`;
    list.appendChild(banner);
  }

  const filtered = all.filter((d) => state.diagFilter === 'all' || severityKey(d.severity) === state.diagFilter);

  if (!filtered.length) {
    if (all.length > 0) {
      list.appendChild(makeDiagState({
        iconName: 'filter',
        tone: 'neutral',
        title: '当前筛选下没有问题',
        desc: '切换到“全部”查看其它级别的诊断。',
      }));
      return;
    }
    if (compiling) {
      list.appendChild(makeDiagState({
        iconName: 'loader',
        tone: 'loading',
        spin: true,
        title: '正在编译检查…',
        desc: '语法解析已通过，正在调用本机编译器做类型与语义检查。',
      }));
      return;
    }
    if (state.compileStatus === 'error') {
      return;
    }
    let desc = '语法解析与静态检查通过。';
    if (state.compiler && state.deepCheck && state.compileStatus === 'done') {
      desc = '语法解析、静态检查与编译器检查均已通过。';
    } else if (state.compiler && !state.deepCheck) {
      desc = '语法解析与静态检查通过；编译检查当前已关闭。';
    } else if (!state.compiler) {
      desc = '语法解析与静态检查通过；未检测到本机编译器，语义错误可能未被发现。';
    }
    list.appendChild(makeDiagState({
      iconName: 'check',
      tone: 'success',
      title: '未发现问题',
      desc,
    }));
    return;
  }

  for (const d of filtered) {
    list.appendChild(makeDiagItem(d));
  }
}

function makeDiagState({ iconName, tone = 'neutral', title, desc, spin = false }) {
  const div = document.createElement('div');
  div.className = `diag-state tone-${tone}`;
  div.innerHTML = `
    <span class="diag-state-icon">${icon(iconName, 22, spin ? 'spin' : '')}</span>
    <div class="diag-state-text">
      <div class="diag-state-title">${escapeHtml(title)}</div>
      <div class="diag-state-desc">${escapeHtml(desc)}</div>
    </div>`;
  return div;
}

function sourceLabel(d) {
  if (d.source === '编译器' && state.compiler) {
    return `编译器 · ${state.compiler.shortLabel ?? state.compiler.label}`;
  }
  return d.source || '诊断';
}

function makeDiagItem(d) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `diag-item sev-${severityKey(d.severity)}`;
  btn.dataset.line = String(d.line ?? 1);
  btn.dataset.column = String(d.column ?? 1);
  btn.dataset.endLine = String(d.endLine ?? d.line ?? 1);
  btn.dataset.endColumn = String(d.endColumn ?? d.column ?? 1);

  const sevIcon = severityKey(d.severity) === 'error' ? 'error' : severityKey(d.severity) === 'warning' ? 'warning' : 'info';
  const codeText = d.code && /^[A-Za-z]+\d+$/.test(String(d.code)) ? String(d.code) : '';
  const col = Number.isFinite(Number(d.column)) ? Number(d.column) : 1;
  btn.innerHTML = `
    <span class="diag-icon">${icon(sevIcon, 15)}</span>
    <span class="diag-main">
      <span class="diag-msg">${codeText ? `<span class="diag-code">${escapeHtml(codeText)}</span>` : ''}${escapeHtml(d.message || '')}</span>
      <span class="diag-meta"><span>第 ${d.line} 行</span><span class="diag-dot">·</span><span>${escapeHtml(sourceLabel(d))}</span></span>
    </span>
    <span class="diag-loc">${d.line}:${col}</span>`;
  btn.title = `${d.message || ''}\n点击定位到第 ${d.line} 行`;
  return btn;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function safeName(value) {
  return String(value || 'flowchart').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'flowchart';
}

function currentExportBase() {
  const fn = state.functions.find((f) => f.key === state.selectedKey);
  const fileStem = (state.filename || 'flowchart').replace(/\.[^.]+$/, '');
  return `${safeName(fileStem)}-${safeName(fn?.rawName || fn?.name || 'flow')}`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function exportSvg() {
  if (!state.graph) {
    showToast('当前没有可导出的流程图');
    return;
  }
  const svg = flowView.svgStringForExport();
  const filename = `${currentExportBase()}.svg`;
  downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), filename);
  showToast(`已导出 ${filename}`);
}

let pngExporting = false;
async function exportPng() {
  if (!state.graph) {
    showToast('当前没有可导出的流程图');
    return;
  }
  if (pngExporting) return;
  pngExporting = true;
  const original = refs.exportPng.innerHTML;
  refs.exportPng.disabled = true;
  refs.exportPng.innerHTML = `${icon('loader', 14, 'spin')} 导出中`;
  try {
    const blob = await flowView.pngBlob(2);
    const filename = `${currentExportBase()}.png`;
    downloadBlob(blob, filename);
    showToast(`已导出 ${filename}`);
  } catch (err) {
    console.error('PNG export failed', err);
    showToast(`PNG 导出失败：${err.message || '未知错误'}`);
  } finally {
    pngExporting = false;
    refs.exportPng.disabled = !state.graph;
    refs.exportPng.innerHTML = original;
  }
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------

let toastTimer = null;
function showToast(message) {
  refs.toast.textContent = message;
  refs.toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => refs.toast.classList.remove('is-visible'), 2400);
}

// Expose a small debugging surface for automated checks and advanced users.
window.__FLOWC__ = {
  state,
  editor,
  flowView,
  ai,
  analyze,
  loadSample,
  selectFunction,
  setBottomTab,
};
