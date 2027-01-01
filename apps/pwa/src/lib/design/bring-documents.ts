// DESIGN-EMBEDS — a file or a text that a person drops, chooses or pastes, as a document the board can show. The service keeps it as a file of the project.
import type { EmbedKind } from '../../../../../src/design/embeds/embed-ref';

export const DOCUMENT_CHOICE = '.md,.markdown,.pdf,text/markdown,application/pdf';
const MOST: Readonly<Record<EmbedKind, number>> = { markdown: 1024 * 1024, pdf: 50 * 1024 * 1024 }; // not-policy: as in doc-files.ts, said before the file is sent
export interface BroughtDocument { readonly kind: EmbedKind; readonly name: string; readonly text?: string; /** A PDF: sent as it is. */ readonly file?: File }

export const documentKind = (file: Pick<File, 'name' | 'type'>): EmbedKind | null => {
  if (/\.pdf$/iu.test(file.name) || file.type === 'application/pdf') return 'pdf';
  return /\.(?:md|markdown)$/iu.test(file.name) || file.type === 'text/markdown' ? 'markdown' : null;
};

/** Older Korean files are not UTF-8. */
export function wordsOf(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('euc-kr').decode(bytes); }
}

export async function readDocuments(files: readonly File[]): Promise<{ readonly kept: readonly BroughtDocument[]; readonly left: readonly { readonly name: string; readonly why: string }[] }> {
  const kept: BroughtDocument[] = [], left: { name: string; why: string }[] = [];
  for (const file of files) {
    const kind = documentKind(file);
    if (!kind) { left.push({ name: file.name, why: 'This kind of file cannot stand on a board.' }); continue; }
    if (file.size > MOST[kind]) { left.push({ name: file.name, why: 'This document is too large for a board.' }); continue; }
    try {
      kept.push({ kind, name: file.name.replace(/\.\w+$/u, ''), ...(kind === 'pdf' ? { file } : { text: wordsOf(new Uint8Array(await file.arrayBuffer())) }) });
    } catch { left.push({ name: file.name, why: 'The file could not be read. Try again.' }); }
  }
  return { kept, left };
}

/** Pasted words with a shape of their own (several lines, a heading, a list) are a document; one plain line is a text. */
export function pastedDocument(text: string): BroughtDocument | null {
  const words = text.replace(/\r\n?/gu, '\n').trim();
  if (!/\n|^#{1,6} |^[-*] |^\d+\. /u.test(words)) return null;
  const first = words.split('\n', 1)[0]!.replace(/^[#>*\-\d.\s[\]]+/u, '').replace(/[*_`]/gu, '').trim();
  return { kind: 'markdown', name: first.slice(0, 40).trim(), text: `${words}\n` };
}
