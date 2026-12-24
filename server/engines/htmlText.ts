import { convert, type HtmlToTextOptions } from 'html-to-text';
import TurndownService from 'turndown';

const TEXT_OPTIONS: HtmlToTextOptions = {
  wordwrap: false,
  selectors: [
    // Keep what the author wrote: no upper-casing of headings, no picture data in the text
    ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({ selector, options: { uppercase: false } })),
    { selector: 'img', format: 'skip' },
    { selector: 'a', options: { hideLinkHrefIfSameAsText: true, noAnchorUrl: true } },
    { selector: 'table', format: 'dataTable', options: { uppercaseHeaderCells: false, maxColumnWidth: 60 } },
  ],
};

export function htmlToPlainText(html: string, wordwrap: number | false = false): string {
  return convert(html, { ...TEXT_OPTIONS, wordwrap });
}

type TableCellNode = HTMLElement & { colSpan?: number; rowSpan?: number };

function closest(node: HTMLElement, name: string): HTMLElement | null {
  let current = node.parentNode as HTMLElement | null;
  while (current && current.nodeName !== name) current = current.parentNode as HTMLElement | null;
  return current;
}

function span(cell: TableCellNode, attribute: 'colspan' | 'rowspan'): number {
  return Math.max(1, Math.min(200, Number.parseInt(cell.getAttribute(attribute) ?? '1', 10) || 1));
}

function createTurndown(): TurndownService {
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', hr: '---' });
  service.remove(['style', 'script', 'title']);
  service.addRule('strikethrough', {
    filter: ['del', 's', 'strike' as keyof HTMLElementTagNameMap],
    replacement: (content) => (content.trim() ? `~~${content}~~` : content),
  });
  service.addRule('taskCheckbox', {
    filter: (node) => node.nodeName === 'INPUT' && node.getAttribute('type') === 'checkbox',
    replacement: (_content, node) => ((node as HTMLElement).hasAttribute('checked') ? '[x] ' : '[ ] '),
  });

  // Tables: children are converted before their parents, so by the time a table is reached its cells are known
  const cellText = new WeakMap<object, string>();
  service.addRule('tableCell', {
    filter: ['td', 'th'],
    replacement: (content, node) => {
      const oneLine = content.trim().replace(/\s*\n+\s*/g, '<br>').replace(/(?<!\\)\|/g, '\\|');
      cellText.set(node, oneLine);
      return `${content} `;
    },
  });
  service.addRule('table', {
    filter: 'table',
    replacement: (content, node) => {
      const table = node as HTMLElement;
      const rowNodes = Array.from(table.getElementsByTagName('tr')).filter((row) => closest(row, 'TABLE') === table);
      const grid: string[][] = rowNodes.map(() => []);
      rowNodes.forEach((row, y) => {
        let x = 0;
        for (const cell of Array.from(row.childNodes) as TableCellNode[]) {
          if (cell.nodeName !== 'TD' && cell.nodeName !== 'TH') continue;
          while (grid[y][x] !== undefined) x++; // taken by a cell that reaches down from above
          const width = span(cell, 'colspan');
          for (let dy = 0; dy < span(cell, 'rowspan') && y + dy < grid.length; dy++) {
            for (let dx = 0; dx < width; dx++) grid[y + dy][x + dx] = dy === 0 && dx === 0 ? (cellText.get(cell) ?? '') : '';
          }
          x += width;
        }
      });
      const rows = grid.filter((row) => row.length > 0);
      if (rows.length === 0) return content;
      // A single cell is page layout, not data
      if (rows.length === 1 && rows[0].length === 1) return `\n\n${content.trim()}\n\n`;
      const columns = Math.max(...rows.map((row) => row.length));
      const line = (row: string[]) => `| ${Array.from({ length: columns }, (_, i) => row[i] ?? '').join(' | ')} |`;
      const caption = Array.from(table.getElementsByTagName('caption'))[0]?.textContent?.trim();
      return `\n\n${caption ? `${caption}\n\n` : ''}${[line(rows[0]), line(Array(columns).fill('---')), ...rows.slice(1).map(line)].join('\n')}\n\n`;
    },
  });
  return service;
}

export function htmlToMarkdown(html: string): string {
  return createTurndown().turndown(html);
}
