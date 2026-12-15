/**
 * Markdown render config — react-markdown + remark-gfm.
 * Re-export so chat / future surfaces share the same plugin set.
 */

import remarkGfm from 'remark-gfm';

interface MdNode { type: string; value?: string; children?: MdNode[] }

// `**…**` the parser left as literal text — CommonMark's flanking rule refuses a closing `**` that follows a bracket or
// other punctuation and runs straight into a letter, which is how Korean particles attach (`**4개(RB-A·RB-D)**입니다`).
const LITERAL_STRONG = /\*\*(?=[^\s*])([^*\n]*?[^\s*])\*\*/g;

function strongPieces(value: string): MdNode[] | null {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of value.matchAll(LITERAL_STRONG)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ type: 'text', value: value.slice(last, at) });
    out.push({ type: 'strong', children: [{ type: 'text', value: m[1]! }] });
    last = at + m[0].length;
  }
  if (out.length === 0) return null;
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out;
}

function strongInText(node: MdNode): void {
  if (!node.children) return;
  let next: MdNode[] | null = null;
  node.children.forEach((child, i) => {
    const pieces = child.type === 'text' && child.value?.includes('**') ? strongPieces(child.value) : null;
    if (pieces) { next ??= node.children!.slice(0, i); next.push(...pieces); return; }
    strongInText(child);
    next?.push(child);
  });
  if (next) node.children = next;
}

/** CUSTOMER-A-REHEARSAL-1208 — Korean bold the parser left literal becomes bold. Code (inline or block) is never touched: its
 *  nodes carry `value`, not text children. */
export function remarkCjkStrong() {
  return (tree: MdNode) => { strongInText(tree); };
}

export const MARKDOWN_REMARK_PLUGINS = [remarkGfm, remarkCjkStrong];
