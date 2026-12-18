/**
 * Safe Markdown-to-DOM renderer.
 * Builds DOM nodes strictly with createElement + textContent (zero innerHTML).
 */

function isSafeUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function appendInline(parent, text) {
  // Tokenize inline code, bold, italic, and markdown links safely
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|\[[^\]]+\]\([^)\s]+\))/g;
  let lastIndex = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const em = document.createElement('em');
      em.textContent = token.slice(1, -1);
      parent.appendChild(em);
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      if (linkMatch && isSafeUrl(linkMatch[2])) {
        const a = document.createElement('a');
        a.href = linkMatch[2];
        a.textContent = linkMatch[1];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        parent.appendChild(a);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

export function extractMarkdownHeadings(markdown) {
  if (!markdown) return [];
  const lines = String(markdown).split('\n');
  const headings = [];
  let inFence = false;
  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^##\s+(.+)$/.exec(line.trim());
    if (m) {
      headings.push(m[1].trim());
    }
  }
  return headings;
}

export function renderMarkdownToElement(markdown, { onRegenerateSection = null } = {}) {
  const container = document.createElement('div');
  container.className = 'md-prose';

  if (!markdown || !String(markdown).trim()) {
    return container;
  }

  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const block = document.createElement('div');
      block.className = lang === 'mermaid' ? 'code-block code-block-diagram' : 'code-block';

      const header = document.createElement('div');
      header.className = 'code-block-header';
      const label = document.createElement('span');
      label.textContent = lang === 'mermaid' ? 'Architecture diagram (Mermaid)' : (lang || 'code');
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-text-sm';
      copyBtn.textContent = 'Copy';
      const codeText = codeLines.join('\n');
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(codeText);
          copyBtn.textContent = 'Copied';
          setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
        } catch {
          copyBtn.textContent = 'Select text';
        }
      });
      header.append(label, copyBtn);

      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = codeText;
      pre.appendChild(code);
      block.append(header, pre);
      container.appendChild(block);
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      container.appendChild(document.createElement('hr'));
      i++;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      const tag = `h${Math.min(level, 4)}`;
      const h = document.createElement(tag);
      if (level === 2 && onRegenerateSection) {
        h.className = 'md-h2-with-action';
        const span = document.createElement('span');
        appendInline(span, text);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-text-sm section-regen-btn';
        btn.textContent = 'Revise section';
        btn.addEventListener('click', () => onRegenerateSection(text));
        h.append(span, btn);
      } else {
        appendInline(h, text);
      }
      container.appendChild(h);
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const bq = document.createElement('blockquote');
      appendInline(bq, quoteLines.join(' '));
      container.appendChild(bq);
      continue;
    }

    // Markdown table
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const parseRow = (rowStr) =>
        rowStr
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(parseRow(lines[i]));
        i++;
      }
      const wrap = document.createElement('div');
      wrap.className = 'table-scroll';
      const table = document.createElement('table');
      const thead = document.createElement('thead');
      const htr = document.createElement('tr');
      for (const cell of headers) {
        const th = document.createElement('th');
        appendInline(th, cell);
        htr.appendChild(th);
      }
      thead.appendChild(htr);
      const tbody = document.createElement('tbody');
      for (const r of rows) {
        const tr = document.createElement('tr');
        for (let c = 0; c < headers.length; c++) {
          const td = document.createElement('td');
          appendInline(td, r[c] || '');
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.append(thead, tbody);
      wrap.appendChild(table);
      container.appendChild(wrap);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const ul = document.createElement('ul');
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].trim().replace(/^[-*+]\s+/, '');
        const li = document.createElement('li');
        const checkMatch = /^\[([ xX])\]\s+(.+)$/.exec(rawItem);
        if (checkMatch) {
          li.className = 'md-checkbox-item';
          const box = document.createElement('span');
          box.className = 'md-checkbox';
          box.textContent = checkMatch[1].toLowerCase() === 'x' ? '[x]' : '[ ]';
          const label = document.createElement('span');
          appendInline(label, checkMatch[2]);
          li.append(box, label);
        } else {
          appendInline(li, rawItem);
        }
        ul.appendChild(li);
        i++;
      }
      container.appendChild(ul);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const ol = document.createElement('ol');
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const rawItem = lines[i].trim().replace(/^\d+\.\s+/, '');
        const li = document.createElement('li');
        appendInline(li, rawItem);
        ol.appendChild(li);
        i++;
      }
      container.appendChild(ol);
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s+|```|>|[-*+]\s+|\d+\.\s+|-{3,}$)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    const p = document.createElement('p');
    appendInline(p, paraLines.join(' '));
    container.appendChild(p);
  }

  return container;
}
