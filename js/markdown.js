/**
 * markdown.js - 轻量级安全 Markdown 渲染器（用于 AI 分析报告与对话）
 * 先做完整 HTML 转义，再将常见 Markdown 语法转为安全 DOM HTML。
 */
const MarkdownLite = {
  escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  _renderInline(raw) {
    let text = this.escapeHtml(raw);
    // Inline code first so formatting inside backticks is preserved
    const codes = [];
    text = text.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codes.push(`<code>${code}</code>`) - 1;
      return `\u0000CODE${idx}\u0000`;
    });
    // Bold + italic
    text = text.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^\*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    // Restore inline code
    text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codes[Number(i)] || '');
    return text;
  },

  _isTableSeparator(line) {
    return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
  },

  _splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map(cell => cell.trim());
  },

  render(markdown) {
    const source = String(markdown == null ? '' : markdown).replace(/\r\n?/g, '\n');
    if (!source.trim()) return '';

    const lines = source.split('\n');
    const html = [];
    const fenceStart = /^ {0,3}(`{3,})[ \t]*([^`\s]*)[^`]*$/;
    const fenceEnd = /^ {0,3}(`{3,})[ \t]*$/;
    const heading = /^(#{1,4})[ \t]+(\S.*)$/;
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fenceMatch = line.match(fenceStart);
      if (fenceMatch) {
        const lang = this.escapeHtml(fenceMatch[2]);
        const codeLines = [];
        i++;
        while (i < lines.length && (lines[i].match(fenceEnd)?.[1].length || 0) < fenceMatch[1].length) {
          codeLines.push(this.escapeHtml(lines[i]));
          i++;
        }
        if (i < lines.length) i++;
        html.push(`<pre class="md-pre"><code${lang ? ` class="lang-${lang}"` : ''}>${codeLines.join('\n')}</code></pre>`);
        continue;
      }

      // Blank line
      if (!line.trim()) {
        i++;
        continue;
      }

      // Horizontal rule
      if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
        html.push('<hr class="md-hr">');
        i++;
        continue;
      }

      // Headings
      const headingMatch = line.match(heading);
      if (headingMatch) {
        const level = headingMatch[1].length;
        html.push(`<h${level} class="md-h${level}">${this._renderInline(headingMatch[2].trim())}</h${level}>`);
        i++;
        continue;
      }

      // Table
      if (line.includes('|') && i + 1 < lines.length && this._isTableSeparator(lines[i + 1])) {
        const headers = this._splitTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(this._splitTableRow(lines[i]));
          i++;
        }
        const ths = headers.map(h => `<th>${this._renderInline(h)}</th>`).join('');
        const trs = rows.map(r => `<tr>${headers.map((_, idx) => `<td>${this._renderInline(r[idx] || '')}</td>`).join('')}</tr>`).join('');
        html.push(`<div class="md-table-wrap"><table class="md-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
        continue;
      }

      // Blockquote
      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        html.push(`<blockquote class="md-quote">${quoteLines.map(l => this._renderInline(l)).join('<br>')}</blockquote>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(`<li>${this._renderInline(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`);
          i++;
        }
        html.push(`<ul class="md-list">${items.join('')}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${this._renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
          i++;
        }
        html.push(`<ol class="md-list">${items.join('')}</ol>`);
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !fenceStart.test(lines[i]) &&
        !heading.test(lines[i]) &&
        !/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(lines[i]) &&
        !/^\s*>\s?/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !(lines[i].includes('|') && i + 1 < lines.length && this._isTableSeparator(lines[i + 1]))
      ) {
        paraLines.push(this._renderInline(lines[i]));
        i++;
      }
      if (paraLines.length) {
        html.push(`<p class="md-p">${paraLines.join('<br>')}</p>`);
      }
    }

    return html.join('\n');
  }
};
