// Where an id (REQ-3, SCR-login, API-book, TBL-booking, SVC-api) stands in one document: pure, one reader per kind.
import type { DocKind } from './doc-kinds.js';

/** `written` = a heading, a table row or a tagged shape says what the thing is; `drawn` = only a diagram or a map has a node of that name. */
export type DocMention = 'written' | 'drawn' | 'used';
export interface DocPlace { readonly id: string; readonly line: number; readonly text: string; readonly as: DocMention }

const ID = /(?<![A-Za-z0-9_-])(?:REQ|NFR|SCR|API|TBL|SVC|DEC)-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/gu;
const WHOLE_ID = /^(?:REQ|NFR|SCR|API|TBL|SVC|DEC)-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/u;
const SENTENCE_MOST = 200; // not-policy: enough to know which sentence was meant

const place = (id: string, line: number, text: string, as: DocMention): DocPlace => ({ id, line, text: text.trim().slice(0, SENTENCE_MOST), as });

/** Every id of a line once; `defined` ids are those this line defines. */
function ofLine(text: string, line: number, defined: ReadonlyMap<string, DocMention>): DocPlace[] {
  return [...new Set(text.match(ID) ?? [])].map((id) => place(id, line, text, defined.get(id) ?? 'used'));
}

function mermaidLine(text: string, line: number): DocPlace[] {
  const defined = new Map<string, DocMention>();
  const named = /^\s*(?:create\s+)?(?:participant|actor|class|state)\s+([A-Za-z0-9-]+)/u.exec(text) ?? /^\s*([A-Za-z0-9-]+)\s*\{\s*$/u.exec(text);
  if (named && WHOLE_ID.test(named[1]!)) defined.set(named[1]!, 'drawn');
  // A node of a flow chart: the id with its shape right after it, at the start or after an arrow.
  for (const node of text.matchAll(/(?:^|[>&|;]|--|==)\s*([A-Za-z0-9-]+)(?=[[({])/gu)) if (WHOLE_ID.test(node[1]!)) defined.set(node[1]!, 'drawn');
  return ofLine(text, line, defined);
}

function markdown(source: string): DocPlace[] {
  const found: DocPlace[] = [];
  let fence: { mark: string; mermaid: boolean } | null = null;
  source.split(/\r?\n/u).forEach((text, index) => {
    const edge = /^\s*(`{3,}|~{3,})\s*(\S*)/u.exec(text);
    if (fence) {
      if (edge && edge[2] === '' && edge[1]!.startsWith(fence.mark)) fence = null;
      else if (fence.mermaid) found.push(...mermaidLine(text, index + 1));
      return;
    }
    if (edge) { fence = { mark: edge[1]!, mermaid: edge[2] === 'mermaid' }; return; }
    const first = /^(?:\s*#{1,6}\s+|\s*\|\s*)(?:\*\*|`)?([A-Za-z0-9-]+)/u.exec(text)?.[1];
    found.push(...ofLine(text, index + 1, new Map(first && WHOLE_ID.test(first) ? [[first, 'written']] : [])));
  });
  return found;
}

interface Shape { readonly type?: unknown; readonly text?: unknown; readonly isDeleted?: unknown; readonly customData?: { readonly ref?: unknown } | null }
function json<T>(source: string): T | null { try { return JSON.parse(source) as T; } catch { return null; } }

/** `line` of a drawing is the number of the shape. */
function excalidraw(source: string): DocPlace[] {
  const elements = json<{ elements?: unknown }>(source)?.elements;
  if (!Array.isArray(elements)) return [];
  return (elements as (Shape | null)[]).flatMap((shape, index) => {
    if (!shape || shape.isDeleted === true) return [];
    const text = typeof shape.text === 'string' ? shape.text : '';
    const ref = typeof shape.customData?.ref === 'string' && WHOLE_ID.test(shape.customData.ref) ? shape.customData.ref : null;
    return [...(ref ? [place(ref, index + 1, text || ref, 'written')] : []), ...ofLine(text, index + 1, new Map()).filter((p) => p.id !== ref)];
  });
}

/** `line` of a map is the number of the node. */
function canvas(source: string): DocPlace[] {
  const nodes = json<{ nodes?: unknown }>(source)?.nodes;
  if (!Array.isArray(nodes)) return [];
  return (nodes as ({ id?: unknown; text?: unknown; type?: unknown } | null)[]).flatMap((node, index) => {
    const own = typeof node?.id === 'string' && WHOLE_ID.test(node.id) ? node.id : null;
    const text = typeof node?.text === 'string' ? node.text : '';
    return [...(own ? [place(own, index + 1, text || own, 'drawn')] : []), ...ofLine(text, index + 1, new Map()).filter((p) => p.id !== own)];
  });
}

export function refsOfText(path: string, kind: DocKind, text: string): DocPlace[] {
  if (kind === 'markdown') return markdown(text);
  if (kind === 'excalidraw') return path.toLowerCase().endsWith('.md') ? markdown(text) : excalidraw(text);
  if (kind === 'board') return excalidraw(text);
  if (kind === 'canvas') return canvas(text);
  if (kind === 'mermaid') return text.split(/\r?\n/u).flatMap((line, index) => mermaidLine(line, index + 1));
  if (kind === 'pdf') return [];
  return text.split(/\r?\n/u).flatMap((line, index) => ofLine(line, index + 1, new Map()));
}
