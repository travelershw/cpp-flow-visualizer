// Text measurement and label helpers shared by the layout engine and renderer.

/** Approximate advance width of a character in pixels (monospace + CJK fallback). */
export function charWidth(ch, fontSize) {
  const code = ch.codePointAt(0);
  if (ch === '\t') return fontSize * 2.4;
  if (code >= 0x1100 && (
    code <= 0x115f || code === 0x2329 || code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) || (code >= 0x20000 && code <= 0x3fffd)
  )) return fontSize;
  if (ch === ' ') return fontSize * 0.6;
  if ('ilI.,:;\'`|!'.includes(ch)) return fontSize * 0.42;
  if ('mwMW@'.includes(ch)) return fontSize * 0.82;
  return fontSize * 0.616;
}

export function textWidth(text, fontSize) {
  let w = 0;
  for (const ch of String(text)) w += charWidth(ch, fontSize);
  return w;
}

export function maxLineWidth(lines, fontSize) {
  let w = 0;
  for (const line of lines) w = Math.max(w, textWidth(line, fontSize));
  return w;
}

/**
 * Greedy wrap that understands both whitespace-separated code and long
 * unbroken identifiers. Returns at most `maxLines` lines.
 */
export function wrapText(text, maxWidth, fontSize, maxLines = 4) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const paragraphs = source.split('\n');
  const lines = [];

  const pushWrapped = (paragraph) => {
    const normalized = paragraph.replace(/\s+/g, ' ').trim();
    if (!normalized) return;
    const spaceWidth = charWidth(' ', fontSize);
    let current = '';
    let currentWidth = 0;

    const flush = () => {
      if (current) lines.push(current);
      current = '';
      currentWidth = 0;
    };

    for (const token of normalized.split(' ')) {
      if (!token) continue;
      const tokenWidth = textWidth(token, fontSize);
      if (current && currentWidth + spaceWidth + tokenWidth <= maxWidth) {
        current += ` ${token}`;
        currentWidth += spaceWidth + tokenWidth;
        continue;
      }
      if (current) flush();
      if (tokenWidth <= maxWidth) {
        current = token;
        currentWidth = tokenWidth;
        continue;
      }
      // A single very long token (common in code without spaces): split it
      // character by character, never dropping any characters.
      let chunk = '';
      let chunkWidth = 0;
      for (const ch of token) {
        const w = charWidth(ch, fontSize);
        if (chunk && chunkWidth + w > maxWidth) {
          lines.push(chunk);
          chunk = '';
          chunkWidth = 0;
        }
        chunk += ch;
        chunkWidth += w;
      }
      if (chunk) {
        current = chunk;
        currentWidth = chunkWidth;
      }
    }
    flush();
  };

  for (const paragraph of paragraphs) {
    pushWrapped(paragraph);
    if (lines.length > maxLines) break;
  }

  if (lines.length === 0) lines.push('');
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = truncateToWidth(kept[maxLines - 1] + '…', maxWidth, fontSize);
    return kept;
  }
  return lines;
}

/** Truncate a single line to a pixel width, appending an ellipsis if needed. */
export function truncateToWidth(text, maxWidth, fontSize) {
  const s = String(text ?? '');
  if (textWidth(s, fontSize) <= maxWidth) return s;
  let out = '';
  let w = 0;
  const budget = maxWidth - textWidth('…', fontSize);
  for (const ch of s) {
    const cw = charWidth(ch, fontSize);
    if (w + cw > budget) break;
    out += ch;
    w += cw;
  }
  return out.trimEnd() + '…';
}

export function truncateChars(text, maxChars) {
  const s = String(text ?? '');
  if (s.length <= maxChars) return s;
  return s.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
}
