// Search only the documents that the ordinary document door can read; never run their contents.
import { listDocs, readDoc } from './doc-files.js';
import type { DocSearchHit } from './doc-search-hit.js';
export type { DocSearchHit } from './doc-search-hit.js';
const matches = (text: string, words: string): boolean => text.normalize('NFC').toLocaleLowerCase().includes(words);
const entities = (text: string): string => text.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/giu, (entity) => {
  const named: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
  if (named[entity]) return named[entity];
  const n = entity[2]?.toLowerCase() === 'x' ? parseInt(entity.slice(3, -1), 16) : parseInt(entity.slice(2, -1), 10);
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : entity; // not-policy: Unicode scalar range
});

export async function searchDocs(folder: string, words: string): Promise<DocSearchHit[]> {
  const query = words.trim().normalize('NFC').toLocaleLowerCase();
  if (!query) return [];
  const hits: DocSearchHit[] = [];
  const { files } = await listDocs(folder);
  for (const file of files) {
    if (file.kind === 'pdf') continue;
    const doc = await readDoc(folder, file.path);
    if (!doc.ok || doc.text === undefined) continue;
    const add = (text: string, place: { line?: number; at?: string }) => {
      if (matches(text, query)) hits.push({ path: file.path, kind: file.kind, text, ...place });
    };
    if (file.kind === 'excalidraw' || file.kind === 'canvas') {
      try {
        const parsed = JSON.parse(doc.text) as { elements?: unknown; nodes?: unknown };
        const items = file.kind === 'canvas' ? parsed.nodes : parsed.elements;
        if (!Array.isArray(items)) continue;
        for (const item of items) {
          if (!item || typeof item !== 'object' || item.isDeleted === true || typeof item.text !== 'string') continue;
          add(item.text, typeof item.id === 'string' ? { at: item.id } : {});
        }
      } catch { /* malformed documents stay untouched */ }
    } else if (file.kind === 'drawio') {
      for (const cell of doc.text.matchAll(/<mxCell\b[^>]*>/giu)) {
        const value = /\bvalue\s*=\s*(["'])(.*?)\1/isu.exec(cell[0]);
        const id = /\bid\s*=\s*(["'])(.*?)\1/isu.exec(cell[0]);
        if (value) add(entities(entities(value[2]!)).replace(/<[^>]*>/gu, ''), id ? { at: entities(id[2]!) } : {});
      }
    } else {
      doc.text.split(/\r?\n/u).forEach((line, index) => add(line, { line: index + 1 }));
    }
  }
  return hits;
}
