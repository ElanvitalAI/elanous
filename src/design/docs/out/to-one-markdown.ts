import type { DocNode, DocTree } from './doc-tree.js';

/** A document and its project-relative source path, already arranged in lane order. */
export interface MarkdownDocument { path: string; tree: DocTree }

// Do not silently discard a tree feature that this writer cannot yet represent.
function unsupported(node: DocNode): never {
  throw new Error(`Markdown export does not yet support ${node.type}`);
}
const str = (value: unknown): string => typeof value === 'string' ? value : '';
const escapeText = (value: string): string => value.replace(/[\\`*_[\]<>]/gu, '\\$&');
const fence = (value: string): string => '`'.repeat(Math.max(3, ...Array.from(value.matchAll(/`+/gu), m => m[0].length + 1))); // not-policy: Markdown fences require at least three backticks

function inline(node: DocNode): string {
  const children = () => (node.children ?? []).map(inline).join('');
  switch (node.type) {
    case 'text': case 'id': return escapeText(str(node.value));
    case 'strong': return `**${children()}**`;
    case 'emphasis': return `*${children()}*`;
    case 'delete': return `~~${children()}~~`;
    case 'inlineCode': {
      const value = str(node.value), marker = '`'.repeat(Math.max(1, ...Array.from(value.matchAll(/`+/gu), m => m[0].length + 1))); // not-policy: an inline code delimiter is longer than its content
      return `${marker} ${value} ${marker}`;
    }
    case 'break': return '  \n';
    case 'link': return `[${children()}](${str(node.url).replace(/[()\\ ]/gu, '\\$&')})`;
    case 'picture': return `![${escapeText(str(node.alt))}](${str(node.url).replace(/[()\\ ]/gu, '\\$&')})`;
    default: return unsupported(node);
  }
}

function block(node: DocNode): string {
  switch (node.type) {
    case 'heading': {
      const level = Number(node.level) + 1; // not-policy: the set adds one heading level
      if (!Number.isInteger(level) || level < 2 || level > 6) throw new Error('Heading cannot be shifted one level in Markdown'); // not-policy: Markdown supports six heading levels
      return `${'#'.repeat(level)} ${(node.children ?? []).map(inline).join('')}`;
    }
    case 'paragraph': return (node.children ?? []).map(inline).join('');
    case 'diagram': {
      const source = str(node.source), marker = fence(source);
      return `${marker}${str(node.sourceKind)}\n${source}\n${marker}`;
    }
    case 'code': {
      const value = str(node.value), marker = fence(value);
      return `${marker}${str(node.language)}\n${value}\n${marker}`;
    }
    case 'thematicBreak': return '---';
    case 'blockquote': return (node.children ?? []).map(block).join('\n\n').split('\n').map(line => `> ${line}`).join('\n');
    case 'list': return (node.children ?? []).map((item, index) => {
      const marker = node.ordered ? `${(typeof node.start === 'number' ? node.start : 1) + index}. ` : '- '; // not-policy: Markdown ordered lists default to one
      const checked = typeof item.checked === 'boolean' ? (item.checked ? '[x] ' : '[ ] ') : '';
      return marker + checked + (item.children ?? []).map(block).join('\n\n').replace(/\n/gu, `\n${' '.repeat(marker.length)}`);
    }).join('\n');
    case 'table': {
      const rows = node.children ?? [];
      if (rows.some(row => (row.children ?? []).some(cell => cell.covered || Number(cell.colspan) > 1 || Number(cell.rowspan) > 1))) throw new Error('Markdown export cannot preserve merged cells'); // not-policy: a normal cell spans one column and one row
      const cells = (row: DocNode) => (row.children ?? []).map(cell => (cell.children ?? []).map(inline).join('').replace(/\|/gu, '\\|').replace(/\n/gu, '<br>'));
      if (!rows.length) return '';
      return [ `| ${cells(rows[0]!).join(' | ')} |`, `| ${cells(rows[0]!).map(() => '---').join(' | ')} |`, ...rows.slice(1).map(row => `| ${cells(row).join(' | ')} |`) ].join('\n');
    }
    default: return unsupported(node);
  }
}

/** Render a set without modifying any source. Unsupported nodes fail rather than disappear. */
export function toOneMarkdown(title: string, documents: readonly MarkdownDocument[]): string {
  if (/[\r\n]/u.test(title)) throw new Error('Set title must be one line');
  return [`# ${escapeText(title)}`, ...documents.flatMap(({ tree }) => {
    if (Object.keys(tree.head).length || tree.notes.length) throw new Error('Markdown export does not yet support front matter or notes');
    return tree.children.map(block);
  })].join('\n\n') + '\n';
}
