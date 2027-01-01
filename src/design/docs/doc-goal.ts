// Build a goal from the selected requirements and the document passages that refer to them.
import { listDocs, readDoc } from './doc-files.js';
import { refsOfText } from './doc-ref-readers.js';

export async function goalFromSet(folder: string, selected: readonly string[]): Promise<string> {
  if (!selected.length) throw new Error('Choose at least one requirement');
  const ids = [...new Set(selected)];
  const listing = await listDocs(folder);
  if (listing.more) throw new Error('Too many documents to build a complete goal');
  const documents: { path: string; version: string; text: string; kind: 'markdown' }[] = [];
  for (const file of listing.files) {
    if (!file.path.startsWith('docs/') || file.kind !== 'markdown') continue;
    const doc = await readDoc(folder, file.path);
    if (!doc.ok || doc.text === undefined) throw new Error(`Cannot read document: ${file.path}`);
    documents.push({ path: file.path, version: doc.version, text: doc.text, kind: 'markdown' });
  }
  const defined = new Set(documents.flatMap(doc => refsOfText(doc.path, doc.kind, doc.text).filter(p => p.as === 'written' && p.id.startsWith('REQ-')).map(p => p.id)));
  const missing = ids.filter(id => !defined.has(id));
  if (missing.length) throw new Error(`Unknown requirement: ${missing.join(', ')}`);

  const out: string[] = [];
  for (const doc of documents) {
    // Headings delimit narrative sections; table rows stand alone so unrelated rows do not leak in.
    const blocks: string[] = [];
    let section: string[] = [];
    const flush = () => { if (section.length) blocks.push(section.join('\n')); section = []; };
    for (const line of doc.text.split(/\r?\n/u)) {
      if (/^\s*#{1,6}\s/u.test(line)) flush();
      if (/^\s*\|/u.test(line)) { flush(); blocks.push(line); } else section.push(line);
    }
    flush();
    const matches = blocks.filter(block => {
      const mentions = refsOfText(doc.path, doc.kind, block).map(p => p.id);
      return ids.some(id => mentions.includes(id));
    });
    if (matches.length) out.push(`## ${doc.path}\nVersion: ${doc.version}\n\n${matches.join('\n\n').trim()}`);
  }
  return `# Goal\n\n${out.join('\n\n')}\n`;
}
