// Every id of a project: where it is defined and where it is pointed at. Read from the files each time; nothing is kept.
import type { RefId, RefPlace, Refs } from './doc-answers.js';
import { listDocs, readDoc, type DocFile } from './doc-files.js';
import { refsOfText, type DocPlace } from './doc-ref-readers.js';

export type { RefId, RefPlace, Refs };

const READ_MOST = 2_000; // not-policy: more documents than one project's set has; a bigger folder says so
/** The map points at documents, it does not speak about the project itself. */
export const MAP_PATH = 'docs/architecture.canvas';

export async function readDocPlaces(folder: string): Promise<{ files: readonly DocFile[]; places: ReadonlyMap<string, readonly DocPlace[]>; more: boolean }> {
  const seen = await listDocs(folder);
  const places = new Map<string, readonly DocPlace[]>();
  for (const file of seen.files.slice(0, READ_MOST)) {
    if (file.kind === 'pdf' || file.path === MAP_PATH) continue;
    const doc = await readDoc(folder, file.path);
    if (doc.ok && doc.text !== undefined) places.set(file.path, refsOfText(file.path, file.kind, doc.text));
  }
  return { files: seen.files, places, more: seen.more || seen.files.length > READ_MOST };
}

export function refsOf(places: ReadonlyMap<string, readonly DocPlace[]>): Refs {
  const all = new Map<string, (DocPlace & { path: string })[]>();
  for (const [path, list] of places) for (const one of list) {
    const found = all.get(one.id);
    if (found) found.push({ ...one, path }); else all.set(one.id, [{ ...one, path }]);
  }
  const ids = [...all].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })).map(([id, found]) => {
    // A node of a diagram says what a thing is only when nothing writes it down: diagrams of one set repeat the same names.
    const as = found.some((p) => p.as === 'written') ? 'written' : 'drawn';
    const bare = ({ path, line, text }: DocPlace & { path: string }): RefPlace => ({ path, line, text });
    const defined = found.filter((p) => p.as === as);
    return { id, defined: (as === 'written' ? defined : defined.filter((p, i) => defined.findIndex((q) => q.path === p.path) === i)).map(bare), used: found.filter((p) => p.as !== as).map(bare) };
  });
  return {
    ids,
    missing: ids.filter((one) => one.defined.length === 0).map((one) => one.id),
    // Several diagrams drawing the same node is not a double; two written definitions are.
    double: ids.filter((one) => one.defined.length > 1 && all.get(one.id)!.some((p) => p.as === 'written')).map((one) => one.id),
  };
}

export async function readRefs(folder: string): Promise<Refs> {
  const { places, more } = await readDocPlaces(folder);
  return { ...refsOf(places), ...(more ? { more } : {}) };
}
