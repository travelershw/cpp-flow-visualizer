// Small, dependency-free Markdown renderer for AI answers.
// Raw HTML in the source is always escaped; only a safe subset is produced.

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line) {
  const s = line.trim();
  if (!s.includes('-') || !s.includes('|')) return false;
  const cells = splitTableRow(s);
  return cells.length >= 1 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function listMatch(line) {
  const unordered = line.match(/^\s*[-*+]\s+(.*)$/);
  if (unordered) return { type: 'ul', text: unordered[1] };
  const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
  if (ordered) return { type: 'ol', text: ordered[1] };
  return null;
}

/**
 * Convert an AI answer to safe HTML.
 * Supports headings, paragraphs, lists, blockquotes, tables, fenced/inline
 * code, links, bold, italic and strikethrough.
 */
export function renderMarkdown(input) {
  const source = String(input ?? '').replace(/\r\n?/g, '\n');
  const codeBlocks = [];
  const inlineCodes = [];
  const prefix = `FLOWC${Math.random().toString(36).slice(2, 9).toUpperCase()}`;
  const codeToken = (i) => `[[${prefix}CODE${i}]]`;
  const inlineToken = (i) => `[[${prefix}INLINE${i}]]`;
  const codeTokenRe = new RegExp(`^\\[\\[${prefix}CODE(\\d+)\\]\\]$`);

  // 1. Pull out fenced code blocks. The final fence is optional so streaming
  //    answers with an unfinished code block still render as code.
  let working = source.replace(/```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g, (_m, langRaw, code) => {
    const lang = String(langRaw).trim().split(/\s+/)[0].replace(/[^\w+#.-]/g, '').slice(0, 24);
    codeBlocks.push({ lang: lang || 'text', code: String(code).replace(/\n$/, '') });
    const i = codeBlocks.length - 1;
    return `\n\n${codeToken(i)}\n\n`;
  });

  // 2. Escape everything before applying any inline markup.
  working = escapeHtml(working);

  // 3. Inline code spans.
  working = working.replace(/`([^`\n]+)`/g, (_m, code) => {
    inlineCodes.push(`<code>${code}</code>`);
    return inlineToken(inlineCodes.length - 1);
  });

  function inlineFormat(text, { lineBreaks = false } = {}) {
    let out = String(text);
    // Links (http/https only; everything is already HTML-escaped).
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => (
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
    ));
    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    if (lineBreaks) out = out.replace(/\n/g, '<br>');
    out = out.replace(new RegExp(`\\[\\[${prefix}INLINE(\\d+)\\]\\]`, 'g'), (_m, idx) => inlineCodes[Number(idx)] ?? '');
    return out;
  }

  function renderCode(index) {
    const block = codeBlocks[index];
    if (!block) return '';
    return `<div class="md-code"><div class="md-code-head"><span class="md-code-lang">${escapeHtml(block.lang)}</span><button type="button" class="md-copy" data-copy-code>复制</button></div><pre><code>${escapeHtml(block.code)}</code></pre></div>`;
  }

  const lines = working.split('\n');
  const html = [];
  let i = 0;

  const startsBlock = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (codeTokenRe.test(trimmed)) return true;
    if (/^#{1,6}\s+/.test(trimmed)) return true;
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return true;
    if (/^&gt;\s?/.test(trimmed)) return true;
    if (listMatch(line)) return true;
    return false;
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const tokenMatch = trimmed.match(codeTokenRe);
    if (tokenMatch) {
      html.push(renderCode(Number(tokenMatch[1])));
      i += 1;
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = Math.min(6, heading[1].length + 3);
      html.push(`<h${level} class="md-h">${inlineFormat(heading[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push('<hr class="md-hr">');
      i += 1;
      continue;
    }

    if (/^&gt;\s?/.test(trimmed)) {
      const quote = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i].trim())) {
        quote.push(lines[i].trim().replace(/^&gt;\s?/, ''));
        i += 1;
      }
      html.push(`<blockquote class="md-quote">${inlineFormat(quote.join('\n'), { lineBreaks: true })}</blockquote>`);
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const headHtml = headers.map((cell) => `<th>${inlineFormat(cell)}</th>`).join('');
      const bodyHtml = rows.map((cells) => {
        const tds = headers.map((_, idx) => `<td>${inlineFormat(cells[idx] ?? '')}</td>`).join('');
        return `<tr>${tds}</tr>`;
      }).join('');
      html.push(`<div class="md-table-wrap"><table class="md-table"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
      continue;
    }

    const item = listMatch(line);
    if (item) {
      const listType = item.type;
      const items = [];
      while (i < lines.length) {
        const next = listMatch(lines[i]);
        if (!next || next.type !== listType) break;
        items.push(`<li>${inlineFormat(next.text)}</li>`);
        i += 1;
      }
      html.push(`<${listType} class="md-list">${items.join('')}</${listType}>`);
      continue;
    }

    // Paragraph: gather until a blank line or the start of another block.
    const para = [line.trim()];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim() || startsBlock(next)) break;
      para.push(next.trim());
      i += 1;
    }
    html.push(`<p>${inlineFormat(para.join('\n'), { lineBreaks: true })}</p>`);
  }

  return html.join('');
}
