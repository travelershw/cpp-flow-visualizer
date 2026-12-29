#!/usr/bin/env node
// FlowC local server: static files + real compiler diagnostics.
// No external server dependencies; Node.js 18+ is required.

import http from 'node:http';
import path from 'node:path';
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const CACHE_DIR = path.join(__dirname, '.cache');
const START_PORT = Number((process.argv.find((a) => a.startsWith('--port=')) ?? '').split('=')[1] ?? process.env.PORT ?? 5178) || 5178;
const NO_OPEN = process.argv.includes('--no-open') || process.env.NO_OPEN === '1';
const MAX_BODY = 2 * 1024 * 1024;
const MAX_CODE_CHARS = 600000;
const MAX_AI_MESSAGES = 40;
const AI_UPSTREAM_TIMEOUT_MS = 180000;
const AI_ENV = {
  apiKey: String(process.env.FLOWC_AI_API_KEY ?? '').trim(),
  baseUrl: String(process.env.FLOWC_AI_BASE_URL ?? 'https://api.deepseek.com').trim().replace(/\/+$/, ''),
  model: String(process.env.FLOWC_AI_MODEL ?? 'deepseek-chat').trim(),
};

mkdirSync(CACHE_DIR, { recursive: true });
cleanupStaleCache();

let tempCounter = 0;
function nextTempBase(prefix = 'run') {
  tempCounter += 1;
  return path.join(CACHE_DIR, `${prefix}-${process.pid}-${Date.now()}-${tempCounter}`);
}

function cleanupStaleCache() {
  try {
    const old = Date.now() - 24 * 60 * 60 * 1000;
    for (const name of readdirSync(CACHE_DIR)) {
      const file = path.join(CACHE_DIR, name);
      try {
        const st = statSync(file);
        if (st.isFile() && st.mtimeMs < old) unlinkSync(file);
      } catch { /* best effort */ }
    }
  } catch { /* best effort */ }
}

function decodeOutput(buffer) {
  if (!buffer || !buffer.length) return '';
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    if (!utf8.includes('\uFFFD')) return utf8;
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {
      return utf8;
    }
  } catch {
    return buf.toString('utf8');
  }
}

function readAndRemove(file) {
  try {
    const buf = readFileSync(file);
    try { unlinkSync(file); } catch { /* ignore */ }
    return buf;
  } catch {
    return Buffer.alloc(0);
  }
}

function removeQuietly(file) {
  try { unlinkSync(file); } catch { /* ignore */ }
}

/** Synchronous process runner using files instead of pipes (sandbox friendly). */
function runCaptureSync(command, args, { cwd = CACHE_DIR, env = process.env, timeout = 20000, windowsVerbatimArguments = false } = {}) {
  const base = nextTempBase('sync');
  const outFile = `${base}.out`;
  const errFile = `${base}.err`;
  let outFd = -1;
  let errFd = -1;
  try {
    outFd = openSync(outFile, 'w');
    errFd = openSync(errFile, 'w');
    const result = spawnSync(command, args, {
      cwd,
      env,
      stdio: ['ignore', outFd, errFd],
      windowsHide: true,
      timeout,
      windowsVerbatimArguments,
    });
    closeSync(outFd); outFd = -1;
    closeSync(errFd); errFd = -1;
    return {
      status: result.status,
      signal: result.signal,
      error: result.error ?? null,
      stdout: decodeOutput(readFileSync(outFile)),
      stderr: decodeOutput(readFileSync(errFile)),
    };
  } finally {
    if (outFd >= 0) { try { closeSync(outFd); } catch { /* ignore */ } }
    if (errFd >= 0) { try { closeSync(errFd); } catch { /* ignore */ } }
    removeQuietly(outFile);
    removeQuietly(errFile);
  }
}

/** Asynchronous process runner with abort support, also file-backed. */
function runCaptureAsync(command, args, { cwd = CACHE_DIR, env = process.env, timeout = 20000, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    const base = nextTempBase('async');
    const outFile = `${base}.out`;
    const errFile = `${base}.err`;
    let outFd = -1;
    let errFd = -1;
    let child = null;
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timer = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (outFd >= 0) { try { closeSync(outFd); } catch { /* ignore */ } outFd = -1; }
      if (errFd >= 0) { try { closeSync(errFd); } catch { /* ignore */ } errFd = -1; }
      const stdout = outFile ? (() => { try { return decodeOutput(readFileSync(outFile)); } catch { return ''; } })() : '';
      const stderr = errFile ? (() => { try { return decodeOutput(readFileSync(errFile)); } catch { return ''; } })() : '';
      removeQuietly(outFile);
      removeQuietly(errFile);
      fn({ stdout, stderr, ...value });
    };

    const onAbort = () => {
      aborted = true;
      try { child?.kill(); } catch { /* ignore */ }
      finish(reject, Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };

    try {
      outFd = openSync(outFile, 'w');
      errFd = openSync(errFile, 'w');
      child = spawn(command, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', outFd, errFd],
      });
    } catch (err) {
      finish(reject, err);
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignore */ }
    }, timeout);

    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      if (aborted) return;
      finish(reject, err);
    });

    child.on('close', (code, sig) => {
      if (aborted) return;
      if (timedOut) {
        finish(reject, new Error('编译检查超时'));
        return;
      }
      finish(resolve, { status: code, signal: sig, error: null });
    });
  });
}

// ---------------------------------------------------------------------------
// Compiler detection
// ---------------------------------------------------------------------------

function findOnPath(tool, pathValue = process.env.PATH ?? process.env.Path ?? '') {
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, process.platform === 'win32' ? `${tool}${ext.toLowerCase()}` : tool);
      if (existsSync(candidate)) {
        try { if (statSync(candidate).isFile()) return candidate; } catch { /* ignore */ }
      }
      if (process.platform === 'win32') {
        const upper = path.join(dir, `${tool}${ext.toUpperCase()}`);
        if (existsSync(upper)) {
          try { if (statSync(upper).isFile()) return upper; } catch { /* ignore */ }
        }
      }
    }
  }
  return null;
}

function captureVsEnvironment(vcvarsPath) {
  const cmdLine = `chcp 65001 >nul & call "${vcvarsPath}" >nul 2>nul & set`;
  const res = runCaptureSync('cmd.exe', ['/d', '/s', '/c', cmdLine], {
    timeout: 30000,
    windowsVerbatimArguments: true,
  });
  if (res.error || !res.stdout) return null;
  const env = {};
  for (const line of res.stdout.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) env[line.slice(0, idx)] = line.slice(idx + 1);
  }
  if (!env.VCToolsInstallDir) return null;
  return env;
}

function findVcvarsBatch() {
  const bases = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    'C:\\Program Files',
    'C:\\Program Files (x86)',
  ].filter(Boolean);
  const checked = new Set();
  for (const base of bases) {
    const root = path.join(base, 'Microsoft Visual Studio');
    if (checked.has(root) || !existsSync(root)) continue;
    checked.add(root);
    let years = [];
    try { years = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
    for (const year of years) {
      const yearDir = path.join(root, year.name);
      let editions = [];
      try { editions = readdirSync(yearDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
      for (const edition of editions) {
        const candidate = path.join(yearDir, edition.name, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function detectMsvc() {
  if (process.platform !== 'win32') return null;
  const vcvars = findVcvarsBatch();
  if (!vcvars) return null;
  const env = captureVsEnvironment(vcvars);
  if (!env) return null;
  const installDir = env.VCToolsInstallDir;
  let clPath = installDir ? path.join(installDir, 'bin', 'Hostx64', 'x64', 'cl.exe') : null;
  if (!clPath || !existsSync(clPath)) {
    const altDirs = ['Hostx86\\x64', 'Hostx64\\x86', 'Hostx86\\x86'];
    clPath = null;
    for (const sub of altDirs) {
      const candidate = installDir ? path.join(installDir, 'bin', ...sub.split('\\'), 'cl.exe') : null;
      if (candidate && existsSync(candidate)) { clPath = candidate; break; }
    }
  }
  if (!clPath || !existsSync(clPath)) return null;
  const version = env.VCToolsVersion || '';
  const parts = version.split('.').filter(Boolean);
  const shortVersion = parts.length >= 2 ? parts.slice(0, 2).join('.') : version;
  return {
    id: 'msvc',
    kind: 'msvc',
    label: shortVersion ? `MSVC ${shortVersion}` : 'MSVC',
    shortLabel: 'MSVC',
    detail: version ? `MSVC ${version} (x64)` : 'MSVC (x64)',
    exe: clPath,
    env,
    cStandard: 'C17',
    cppStandard: 'C++20',
  };
}

function detectGccLike() {
  for (const [tool, kind, labelBase] of [['clang++', 'clang', 'Clang'], ['g++', 'gcc', 'GCC']]) {
    const exe = findOnPath(tool);
    if (!exe) continue;
    const version = runCaptureSync(exe, ['--version'], { timeout: 10000 });
    const text = `${version.stdout}\n${version.stderr}`.trim();
    const first = text.split(/\r?\n/)[0] ?? '';
    let ver = '';
    if (kind === 'clang') {
      const m = first.match(/clang version\s+([0-9]+(?:\.[0-9]+)+)/i);
      if (m) ver = m[1].split('.').slice(0, 2).join('.');
    } else {
      const m = text.match(/([0-9]+\.[0-9]+(?:\.[0-9]+)?)/);
      if (m) ver = m[1].split('.').slice(0, 2).join('.');
    }
    return {
      id: kind,
      kind,
      label: ver ? `${labelBase} ${ver}` : labelBase,
      shortLabel: labelBase,
      detail: first || exe,
      exe,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      cStandard: 'C17',
      cppStandard: 'C++20',
    };
  }
  return null;
}

let compiler = detectMsvc() ?? detectGccLike();

function publicCompilerInfo() {
  if (!compiler) return null;
  return {
    id: compiler.id,
    kind: compiler.kind,
    label: compiler.label,
    shortLabel: compiler.shortLabel,
    detail: compiler.detail,
    cStandard: compiler.cStandard,
    cppStandard: compiler.cppStandard,
  };
}

// ---------------------------------------------------------------------------
// Compile & parse diagnostics
// ---------------------------------------------------------------------------

function stripPathToBase(file) {
  return String(file ?? '').split(/[\\/]/).pop() ?? '';
}

function makeDiag({ line, column, severity, message, code, source = '编译器' }) {
  const ln = Number.isFinite(Number(line)) && Number(line) > 0 ? Number(line) : 1;
  const col = Number.isFinite(Number(column)) && Number(column) > 0 ? Number(column) : 1;
  return {
    line: ln,
    column: col,
    endLine: ln,
    endColumn: col + 1,
    severity,
    message: String(message ?? '').trim(),
    code: code || '',
    source,
  };
}

function normalizeMsvc(text, basename, { allowExternal = false } = {}) {
  const out = [];
  let current = null;
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const diagRe = /^(.*?)\((\d+)(?:,(\d+))?\)\s*:\s*(fatal error|error|warning|note|info)\s+([A-Za-z]+\d+)?\s*:\s*(.*)$/i;
  const cmdRe = /^cl(?:\.exe)?\s*:\s*(Command line (?:error|warning))\s+(D\d+)\s*:\s*(.*)$/i;

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const m = line.match(diagRe);
    if (m) {
      const [, file, ln, col, sevRaw, code, message] = m;
      current = null;
      const base = stripPathToBase(file);
      const isUserFile = base.toLowerCase() === basename.toLowerCase();
      if (!isUserFile && !allowExternal) continue;
      const sev = /error/i.test(sevRaw) ? 'error' : /warning/i.test(sevRaw) ? 'warning' : 'info';
      const d = makeDiag({
        line: isUserFile ? ln : 1,
        column: isUserFile ? col : 1,
        severity: sev,
        message: isUserFile ? message : `${base}(${ln}): ${message}`,
        code,
      });
      out.push(d);
      current = d;
      continue;
    }
    const cm = line.match(cmdRe);
    if (cm) {
      const sev = /error/i.test(cm[1]) ? 'error' : 'warning';
      const d = makeDiag({ line: 1, column: 1, severity: sev, message: cm[3], code: cm[2] });
      out.push(d);
      current = d;
      continue;
    }
    if (current && /^\s+\S/.test(raw)) {
      const trimmed = line.trim();
      if (trimmed && !/^\^+$/.test(trimmed) && !trimmed.startsWith(basename)) {
        current.message = `${current.message} ${trimmed}`.slice(0, 1200);
      }
    }
  }
  return dedupeDiagnostics(out);
}

function normalizeGccLike(text, basename, { allowExternal = false } = {}) {
  const out = [];
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const re = /^(.*?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning|note):\s*(.*)$/;
  for (const raw of lines) {
    const m = raw.match(re);
    if (!m) continue;
    const [, file, ln, col, sevRaw, rest] = m;
    const base = stripPathToBase(file);
    const isUserFile = base.toLowerCase() === basename.toLowerCase();
    if (!isUserFile && !allowExternal) continue;
    let message = rest.trim();
    let code = '';
    const opt = message.match(/\s*\[(-W[^\]]+)\]\s*$/);
    if (opt) {
      code = opt[1];
      message = message.slice(0, opt.index).trim();
    }
    const sev = /error/.test(sevRaw) ? 'error' : /warning/.test(sevRaw) ? 'warning' : 'info';
    out.push(makeDiag({
      line: isUserFile ? ln : 1,
      column: isUserFile ? col : 1,
      severity: sev,
      message: isUserFile ? message : `${base}(${ln}): ${message}`,
      code,
    }));
  }
  return dedupeDiagnostics(out);
}

function dedupeDiagnostics(list) {
  const seen = new Set();
  const result = [];
  for (const d of list) {
    const key = `${d.line}:${d.column}:${d.severity}:${d.code}:${d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(d);
  }
  result.sort((a, b) => a.line - b.line || a.column - b.column || (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1));
  return result;
}

async function compileCheck(code, language, signal) {
  if (!compiler) {
    return { ok: false, error: '未检测到本机 C/C++ 编译器（支持 MSVC、clang++、g++）。' };
  }
  const lang = language === 'c' ? 'c' : 'cpp';
  const ext = lang === 'c' ? 'c' : 'cpp';
  const base = nextTempBase('check');
  const basename = path.basename(`${base}.${ext}`);
  const sourcePath = path.join(CACHE_DIR, basename);
  writeFileSync(sourcePath, code, 'utf8');

  let args;
  let command;
  let env = compiler.env;
  if (compiler.kind === 'msvc') {
    command = compiler.exe;
    args = lang === 'c'
      ? ['/nologo', '/Zs', '/TC', '/W3', '/utf-8', '/std:c17', '/D_CRT_SECURE_NO_WARNINGS', '/diagnostics:classic', basename]
      : ['/nologo', '/Zs', '/EHsc', '/TP', '/W3', '/utf-8', '/std:c++20', '/D_CRT_SECURE_NO_WARNINGS', '/diagnostics:classic', basename];
  } else {
    command = compiler.exe;
    args = [
      '-fsyntax-only',
      '-x', lang === 'c' ? 'c' : 'c++',
      `-std=${lang === 'c' ? 'c17' : 'c++20'}`,
      '-Wall', '-Wextra',
      '-fno-diagnostics-color',
      '-finput-charset=UTF-8',
      '-fdiagnostics-show-option',
      basename,
    ];
    env = { ...compiler.env, LC_ALL: 'C', LANG: 'C' };
  }

  let res;
  try {
    res = await runCaptureAsync(command, args, { cwd: CACHE_DIR, env, timeout: 20000, signal });
  } catch (err) {
    removeQuietly(sourcePath);
    if (err?.name === 'AbortError') throw err;
    return { ok: false, error: `无法启动编译器：${err.message || err}` };
  } finally {
    removeQuietly(sourcePath);
  }

  const combined = `${res.stdout}\n${res.stderr}`;
  let diagnostics = compiler.kind === 'msvc'
    ? normalizeMsvc(combined, basename)
    : normalizeGccLike(combined, basename);

  // If compilation failed and the only reported problems are located in an
  // included header (for example <iostream> included from a C file), surface
  // those errors at line 1 so the user still sees why compilation failed.
  if (!diagnostics.length && res.status !== 0) {
    diagnostics = compiler.kind === 'msvc'
      ? normalizeMsvc(combined, basename, { allowExternal: true }).slice(0, 8)
      : normalizeGccLike(combined, basename, { allowExternal: true }).slice(0, 8);
  }

  // Some compiler messages are not matched by the classic patterns. If the
  // compiler failed and we produced nothing, surface the raw tail as an error.
  if (!diagnostics.length && res.status !== 0) {
    const raw = combined.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l !== basename).slice(0, 8).join('\n');
    return { ok: false, error: raw ? `编译器返回错误（退出码 ${res.status}）：\n${raw}` : `编译器返回错误（退出码 ${res.status}）` };
  }

  if (diagnostics.length > 120) diagnostics = diagnostics.slice(0, 120);
  return { ok: true, compiler: compiler.shortLabel, diagnostics };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('无效的 JSON 请求'), { status: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

// ---------------------------------------------------------------------------
// AI assistant proxy (OpenAI-compatible Chat Completions)
// ---------------------------------------------------------------------------

function resolveChatEndpoint(baseUrl) {
  const raw = String(baseUrl ?? '').trim();
  if (!raw) throw new Error('请填写 API Base URL');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('API Base URL 格式无效');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('API Base URL 只支持 http 或 https');
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (!/\/chat\/completions$/i.test(pathname)) {
    pathname = `${pathname}/chat/completions`;
  }
  url.pathname = pathname.replace(/\/{2,}/g, '/');
  url.hash = '';
  return url.toString();
}

function sameAiEndpoint(a, b) {
  try {
    return resolveChatEndpoint(a) === resolveChatEndpoint(b);
  } catch {
    return false;
  }
}

function publicAiConfig() {
  return {
    ok: true,
    defaults: {
      baseUrl: AI_ENV.baseUrl,
      model: AI_ENV.model,
    },
    hasEnvKey: !!AI_ENV.apiKey,
  };
}

function normalizeAiPayload(payload) {
  const rawSettings = payload && typeof payload.settings === 'object' && payload.settings ? payload.settings : {};
  const baseUrl = String(rawSettings.baseUrl ?? AI_ENV.baseUrl).trim();
  const model = String(rawSettings.model ?? AI_ENV.model).trim();
  const requestKey = String(rawSettings.apiKey ?? '').trim();
  let apiKey = requestKey;
  // Use the environment key only for the exact endpoint configured in the
  // environment. This prevents accidentally sending this machine's key to a
  // different provider if the user only edits the Base URL in the UI.
  if (!apiKey && AI_ENV.apiKey && sameAiEndpoint(baseUrl, AI_ENV.baseUrl)) {
    apiKey = AI_ENV.apiKey;
  }
  if (!baseUrl) throw Object.assign(new Error('请先在 AI 设置中填写 API Base URL'), { status: 400 });
  if (!model) throw Object.assign(new Error('请先在 AI 设置中填写模型名称'), { status: 400 });
  resolveChatEndpoint(baseUrl); // validates protocol and URL format

  const rawMessages = Array.isArray(payload?.messages) ? payload.messages : [];
  const messages = [];
  for (const m of rawMessages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'system')) continue;
    const content = typeof m.content === 'string' ? m.content : '';
    if (!content.trim()) continue;
    messages.push({ role: m.role, content });
    if (messages.length >= MAX_AI_MESSAGES) break;
  }
  if (!messages.length) throw Object.assign(new Error('问题内容不能为空'), { status: 400 });
  return { baseUrl, model, apiKey, messages };
}

function describeFetchError(err) {
  const code = err?.cause?.code ?? err?.code ?? '';
  if (code === 'ECONNREFUSED') return '连接被拒绝，请检查 Base URL 与网络。';
  if (code === 'ENOTFOUND') return '域名无法解析，请检查 Base URL。';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return '连接超时，请检查网络。';
  if (code === 'ECONNRESET') return '连接被重置。';
  if (/CERT|SSL|TLS/i.test(String(code))) return `TLS 证书错误（${code}）。`;
  return err?.message || String(err);
}

function aiErrorFromResponse(status, bodyText) {
  let detail = '';
  const text = String(bodyText ?? '').trim();
  if (text) {
    try {
      const data = JSON.parse(text);
      if (data?.error) {
        detail = typeof data.error === 'string' ? data.error : (data.error.message || '');
      }
      if (!detail && data?.message) detail = String(data.message);
    } catch {
      detail = text;
    }
  }
  detail = String(detail).replace(/\s+/g, ' ').trim().slice(0, 500);
  const hints = {
    400: '请求参数有误',
    401: 'API Key 无效或未授权',
    403: 'API 拒绝访问，请检查 Key 与权限',
    404: '接口地址不存在，请检查 Base URL 或模型名称',
    408: '请求超时',
    429: '请求过于频繁或账户额度不足',
    500: 'AI 服务内部错误',
    502: 'AI 网关错误',
    503: 'AI 服务暂时不可用',
    504: 'AI 网关超时',
  };
  let message = hints[status] ? `${hints[status]}（HTTP ${status}）` : `AI 接口返回错误（HTTP ${status}）`;
  if (detail) message += `：${detail}`;
  return message;
}

function extractAiParts(data) {
  const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
  const source = choice?.delta ?? choice?.message ?? {};
  let content = source?.content ?? choice?.text ?? '';
  if (Array.isArray(content)) {
    content = content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('');
  }
  if (typeof content !== 'string') content = '';
  let reasoning = source?.reasoning_content ?? source?.reasoning ?? '';
  if (Array.isArray(reasoning)) reasoning = reasoning.join('');
  if (typeof reasoning !== 'string') reasoning = '';
  return {
    content,
    reasoning,
    finish: choice?.finish_reason ?? null,
    usage: data?.usage ?? null,
  };
}

function createSseConsumer(writeEvent, state) {
  let buffer = '';

  const consumeLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, '');
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data) return;
    if (data === '[DONE]') {
      state.sawDone = true;
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (parsed?.error) {
      const message = typeof parsed.error === 'string' ? parsed.error : (parsed.error.message || 'AI 接口返回错误');
      throw new Error(message);
    }
    const parts = extractAiParts(parsed);
    if (parts.reasoning) {
      state.hasReasoning = true;
      writeEvent({ type: 'reasoning', content: parts.reasoning });
    }
    if (parts.content) {
      state.hasContent = true;
      writeEvent({ type: 'delta', content: parts.content });
    }
    if (parts.finish) state.finish = parts.finish;
    if (parts.usage) state.usage = parts.usage;
  };

  return {
    push(text) {
      buffer += text;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        consumeLine(line);
      }
    },
    finish() {
      if (buffer.trim()) consumeLine(buffer);
      buffer = '';
    },
  };
}

async function handleAiChat(payload, res) {
  let cfg;
  try {
    cfg = normalizeAiPayload(payload);
  } catch (err) {
    sendJson(res, err.status ?? 400, { ok: false, error: err.message || '请求无效' });
    return;
  }

  let endpoint;
  try {
    endpoint = resolveChatEndpoint(cfg.baseUrl);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
    return;
  }

  const controller = new AbortController();
  let timedOut = false;
  let clientClosed = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, AI_UPSTREAM_TIMEOUT_MS);
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      controller.abort();
    }
  });

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  let upstream;
  try {
    upstream = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: cfg.model, messages: cfg.messages, stream: true }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timeout);
    if (clientClosed || res.writableEnded) return;
    if (timedOut) {
      sendJson(res, 504, { ok: false, error: 'AI 接口响应超时，请稍后重试。' });
    } else if (err?.name === 'AbortError') {
      sendJson(res, 499, { ok: false, error: '请求已取消。' });
    } else {
      sendJson(res, 502, { ok: false, error: `无法连接 AI 接口：${describeFetchError(err)}` });
    }
    return;
  }

  if (!upstream.ok) {
    let bodyText = '';
    try { bodyText = await upstream.text(); } catch { /* ignore */ }
    clearTimeout(timeout);
    if (res.writableEnded) return;
    sendJson(res, 502, { ok: false, error: aiErrorFromResponse(upstream.status, bodyText), status: upstream.status });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });
  res.flushHeaders?.();

  const writeEvent = (event) => {
    if (res.writableEnded) return;
    try {
      res.write(`${JSON.stringify(event)}\n`);
    } catch { /* client went away */ }
  };

  const state = {
    finish: null,
    usage: null,
    hasContent: false,
    hasReasoning: false,
    sawDone: false,
  };

  try {
    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      const reader = upstream.body?.getReader?.();
      if (!reader) throw new Error('AI 接口没有返回可读取的响应体');
      const decoder = new TextDecoder();
      const consumer = createSseConsumer(writeEvent, state);
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          consumer.push(decoder.decode(value, { stream: true }));
          if (state.sawDone) break;
        }
        consumer.push(decoder.decode());
        consumer.finish();
      } finally {
        try { await reader.cancel(); } catch { /* ignore */ }
      }
    } else {
      const text = await upstream.text();
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { /* maybe SSE with wrong content type */ }
      if (parsed) {
        if (parsed?.error) {
          throw new Error(typeof parsed.error === 'string' ? parsed.error : (parsed.error.message || 'AI 接口返回错误'));
        }
        const parts = extractAiParts(parsed);
        if (parts.reasoning) {
          state.hasReasoning = true;
          writeEvent({ type: 'reasoning', content: parts.reasoning });
        }
        if (parts.content) {
          state.hasContent = true;
          writeEvent({ type: 'delta', content: parts.content });
        }
        state.finish = parts.finish;
        state.usage = parts.usage;
      } else {
        const consumer = createSseConsumer(writeEvent, state);
        consumer.push(text);
        consumer.finish();
      }
    }

    if (!state.hasContent && !state.hasReasoning) {
      writeEvent({ type: 'error', message: 'AI 接口返回了空内容，请检查模型名称与 Base URL。' });
    } else {
      writeEvent({ type: 'done', finish_reason: state.finish, usage: state.usage });
    }
  } catch (err) {
    if (clientClosed || res.writableEnded) {
      // The client stopped the generation; nothing to report.
    } else if (timedOut) {
      writeEvent({ type: 'error', message: 'AI 接口响应超时，请稍后重试。' });
    } else if (controller.signal.aborted) {
      // cancelled by the browser
    } else {
      writeEvent({ type: 'error', message: `读取 AI 响应失败：${err?.message || err}` });
    }
  } finally {
    clearTimeout(timeout);
    if (!res.writableEnded) {
      try { res.end(); } catch { /* ignore */ }
    }
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }
  if (!existsSync(PUBLIC_DIR)) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('public/ 目录不存在，请先运行 npm run build。');
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  if (decoded === '/') decoded = '/index.html';
  const relative = decoded.replace(/^[/\\]+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  let stat;
  try {
    stat = statSync(filePath);
    if (stat.isDirectory()) {
      const indexPath = path.join(filePath, 'index.html');
      stat = statSync(indexPath);
      const ext = '.html';
      res.writeHead(200, {
        'Content-Type': MIME[ext],
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      createReadStream(indexPath).pipe(res);
      return;
    }
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(filePath).pipe(res);
}

async function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  const pathname = url.pathname;

  if (pathname === '/api/info') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      return;
    }
    sendJson(res, 200, { ok: true, compiler: publicCompilerInfo() });
    return;
  }

  if (pathname === '/api/ai/config') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      return;
    }
    sendJson(res, 200, publicAiConfig());
    return;
  }

  if (pathname === '/api/ai/chat') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      return;
    }
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (err) {
      sendJson(res, err.status ?? 400, { ok: false, error: err.message || '请求无效' });
      return;
    }
    await handleAiChat(payload, res);
    return;
  }

  if (pathname === '/api/diagnostics') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      return;
    }
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (err) {
      sendJson(res, err.status ?? 400, { ok: false, error: err.message || '请求无效' });
      return;
    }
    const code = typeof payload.code === 'string' ? payload.code : '';
    const language = payload.language === 'c' ? 'c' : 'cpp';
    if (!code.trim()) {
      sendJson(res, 200, { ok: true, compiler: compiler?.shortLabel ?? '', diagnostics: [] });
      return;
    }
    if (code.length > MAX_CODE_CHARS) {
      sendJson(res, 413, { ok: false, error: `代码过长（超过 ${Math.round(MAX_CODE_CHARS / 1000)} 千字符），无法进行编译检查。` });
      return;
    }
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const result = await compileCheck(code, language, controller.signal);
      if (controller.signal.aborted || res.writableEnded) return;
      sendJson(res, 200, result);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted || res.writableEnded) return;
      console.error('compile check error:', err);
      sendJson(res, 200, { ok: false, error: `编译检查失败：${err.message || err}` });
    }
    return;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { ok: false, error: 'API not found' });
    return;
  }

  serveStatic(req, res, pathname);
}

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('request error:', err);
    try {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      if (!res.writableEnded) res.end('Internal Server Error');
    } catch { /* ignore */ }
  });
});

function listen(port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch { /* opening the browser is best-effort */ }
}

async function main() {
  let port = START_PORT;
  let actualPort = null;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      actualPort = await listen(port);
      break;
    } catch (err) {
      if (err.code === 'EADDRINUSE') {
        port += 1;
        continue;
      }
      throw err;
    }
  }
  if (actualPort === null) {
    console.error(`无法找到可用端口（从 ${START_PORT} 开始尝试了 20 个端口）。`);
    process.exit(1);
  }
  const url = `http://127.0.0.1:${port}`;
  console.log('');
  console.log('  FlowC · C/C++ 流程图分析器');
  console.log('  ─────────────────────────────────────────');
  console.log(`  本地地址   ${url}`);
  console.log(`  编译器     ${compiler ? compiler.detail : '未检测到（仅使用 Tree-sitter 语法解析与静态检查）'}`);
  if (compiler) console.log(`  检查标准   ${compiler.cppStandard} / ${compiler.cStandard}（仅语法与类型检查，不链接、不运行）`);
  console.log(`  AI 助手    ${AI_ENV.apiKey ? `环境变量已配置密钥（默认模型 ${AI_ENV.model}）` : '在页面内配置（或设置 FLOWC_AI_API_KEY）'}`);
  console.log('  停止服务   按 Ctrl+C');
  console.log('');
  if (!NO_OPEN) openBrowser(url);
}

process.on('SIGINT', () => {
  console.log('\n正在停止 FlowC…');
  try { rmSync(CACHE_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 600).unref();
});

main().catch((err) => {
  console.error('启动失败：', err);
  process.exit(1);
});
