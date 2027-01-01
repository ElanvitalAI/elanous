import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { RootContent, PhrasingContent } from 'mdast';

/** Turn the same Markdown the reader sees into text another app can use. */
export function plainText(markdown: string): string {
  const root = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  function render(node: RootContent | PhrasingContent): string {
    if (node.type === 'link') return `${node.children.map(render).join('')} (${node.url})`;
    if (node.type === 'image') return node.alt ?? '';
    if (node.type === 'break') return '\n';
    if ('value' in node) return node.value;
    if ('children' in node) {
      const parts = node.children.map((child) => render(child as RootContent | PhrasingContent));
      if (node.type === 'list') return parts.map((part) => `- ${part}`).join('\n');
      if (node.type === 'listItem') return parts.join('\n');
      if (node.type === 'blockquote') return parts.join('\n');
      if (node.type === 'table') return parts.join('\n');
      if (node.type === 'tableRow') return parts.join(' | ');
      return parts.join('');
    }
    return '';
  }
  return root.children.map(render).join('\n\n');
}

/** Call directly from the press: Web Share requires transient user activation. */
export async function handOut(markdown: string): Promise<'shared' | 'copied' | 'cancelled'> {
  const text = plainText(markdown);
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ text });
      return 'shared';
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return 'cancelled';
      throw error;
    }
  }
  await navigator.clipboard.writeText(text);
  return 'copied';
}
