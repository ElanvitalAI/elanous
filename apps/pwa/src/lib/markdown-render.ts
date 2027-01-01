/**
 * Markdown render config — react-markdown + remark-gfm.
 * Re-export so chat / future surfaces share the same plugin set.
 */

import remarkGfm from 'remark-gfm';
import type { PluggableList } from 'unified';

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

/** One «~» is a range («1~10명, 3~5일»), never a line through the words: only «~~» strikes out. */
export const MARKDOWN_REMARK_PLUGINS: PluggableList = [[remarkGfm, { singleTilde: false }], remarkCjkStrong];

const plain = (node: MdNode): string => node.type === 'break' ? '\n' : node.value ?? (node.children ?? []).map(plain).join('');
const wide = (line: string): number => [...line].reduce((sum, letter) => sum + (letter > '\u10ff' ? 2 : 1), 0);
/** Long text broken at a page width (an e-mail, a README): every line but the last is nearly full, and one stops inside a sentence. */
function wrappedText(text: string): boolean {
  const lines = text.split('\n').slice(0, -1).map((line) => line.trimEnd());
  return lines.every((line) => wide(line) >= 60 && wide(line) <= 100) && lines.some((line) => !/[.!?:;。…)]$/.test(line)); // not-policy: the usual page widths of wrapped text
}
function breakLines(node: MdNode, inside: boolean): void {
  if (!node.children) return;
  const here = inside || (node.type === 'paragraph' && !wrappedText(plain(node)));
  node.children = node.children.flatMap((child): MdNode[] => {
    if (here && child.type === 'text' && child.value?.includes('\n')) {
      return child.value.split('\n').flatMap((line, at): MdNode[] => [...at ? [{ type: 'break' }] : [], ...line ? [{ type: 'text', value: line }] : []]);
    }
    breakLines(child, here);
    return [child];
  });
}
/** CHAT-LINES-STAY-LINES — one letter, address line or verse per line stays so in a chat; Markdown alone runs them together.
 *  Lists, tables and code have their own lines and are not touched. */
export function remarkLineBreaks() {
  return (tree: MdNode) => { breakLines(tree, false); };
}
export const CHAT_REMARK_PLUGINS: PluggableList = [...MARKDOWN_REMARK_PLUGINS, remarkLineBreaks];
