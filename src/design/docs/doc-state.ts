// Markdown state is part of the document, not an Elanous-only sidecar.
import { isMap, isScalar, parseDocument } from 'yaml';

export type DocStatus = 'draft' | 'review' | 'approved';
export const isDocStatus = (value: unknown): value is DocStatus => value === 'draft' || value === 'review' || value === 'approved';

function frontMatter(text: string) {
  const match = /^---\r?\n([\s\S]*?)^---(?:\r?\n|$)/mu.exec(text);
  if (!match) return text.startsWith('---\n') || text.startsWith('---\r\n') ? null : { body: null, start: 0 };
  const body = match[1]!;
  const parsed = parseDocument(body, { uniqueKeys: true });
  if (parsed.errors.length || (parsed.contents !== null && !isMap(parsed.contents))) return null;
  // Merges can supply an inherited status and anchors can change unrelated values.
  if (isMap(parsed.contents) && parsed.contents.items.some((pair) => isScalar(pair.key) && pair.key.value === '<<')) return null;
  return { body, start: text.indexOf('\n') + 1, parsed };
}

/** Unknown or malformed metadata is not silently called draft. */
export function markdownStatus(text: string): DocStatus | null {
  const front = frontMatter(text);
  if (!front) return null;
  if (front.body === null) return 'draft';
  const node = front.parsed?.get('status', true);
  if (node === undefined) return 'draft';
  return isScalar(node) && isDocStatus(node.value) ? node.value : null;
}

/** Preserve all other bytes and refuse metadata that cannot be safely edited. */
export function setMarkdownStatus(text: string, status: DocStatus): string | null {
  const front = frontMatter(text);
  if (!front) return null;
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  if (front.body === null) return `---${newline}status: ${status}${newline}---${newline}${text}`;
  const node = front.parsed?.get('status', true);
  if (node === undefined) return `${text.slice(0, front.start)}status: ${status}${newline}${text.slice(front.start)}`;
  if (!isScalar(node) || node.anchor || !isDocStatus(node.value) || !node.range) return null;
  const start = front.start + node.range[0], end = front.start + node.range[1];
  return `${text.slice(0, start)}${status}${text.slice(end)}`;
}
