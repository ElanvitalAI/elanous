import { createHash } from 'node:crypto';
import { readDoc } from '../design/docs/doc-files.js';

// The canonical set is defined by planDocuments in src/app-build-docs/write-set.ts.
const names = ['00-overview.md', '01-requirements.md', '02-ux.md', '03-frontend.md', '04-backend.md', '05-data.md', '06-cloud.md', '07-deploy.md'];

/** Read the canonical set without writing it. A partial or unreadable set is not a fallback. */
export async function planningSnapshot(folder: string): Promise<{ documents: Record<string, string>; version: string } | undefined> {
  const documents: Record<string, string> = {};
  let missing = 0;
  for (const name of names) {
    const path = `docs/${name}`;
    const doc = await readDoc(folder, path);
    if (!doc.ok) {
      if (doc.reason === 'gone') { missing++; continue; }
      throw new Error(`Document ${path} refused: ${doc.reason}`);
    }
    if (doc.text === undefined) throw new Error(`Document ${path} has no text`);
    documents[path] = doc.text;
  }
  if (missing === names.length) return undefined;
  if (missing) throw new Error('Document set is incomplete');
  return { documents, version: createHash('sha256').update(JSON.stringify(documents)).digest('hex') };
}
