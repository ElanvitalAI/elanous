import type { DocsClient, DocList, DocRead } from './design-docs-client';
import type { OpenPack } from '../../../../../src/design/docs/pack/pack-open';
import type { DocSearchHit } from '../../../../../src/design/docs/doc-search-hit';
import { docKind } from '../../../../../src/design/docs/doc-kinds';

const HITS = 50, HIT_CHARACTERS = 200; // not-policy: what one look at a list can hold
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** Adapts an opened archive to the existing document viewers without a filesystem or network request. */
export function packAsProject(pack: OpenPack): DocsClient {
  const rows = pack.files.filter((file) => docKind(file.path) !== null).map((file) => ({
    path: file.path,
    kind: docKind(file.path)!,
    bytes: file.bytes,
    changedAt: pack.manifest.project.madeAt,
    editable: false,
    ...(file.changed ? { changed: true } : {}),
  }));
  const byPath = new Map(pack.files.map((file) => [file.path, file]));
  return {
    lookOnly: true,
    alone: true,
    visiting: true,
    async fetchResponse(url, init) {
      if (init?.method && init.method !== 'GET') return json({ ok: false, reason: 'not-editable' }, 405);
      const address = new URL(url, 'https://elanous.invalid');
      if (address.searchParams.get('action') === 'search') {
        const word = (address.searchParams.get('words') ?? '').trim().toLowerCase();
        const hits: DocSearchHit[] = !word ? [] : rows.flatMap((row) => (byPath.get(row.path)?.text ?? '').split('\n').flatMap((text, at) =>
          text.toLowerCase().includes(word) ? [{ path: row.path, kind: row.kind, line: at + 1, text: text.trim().slice(0, HIT_CHARACTERS) }] : [])).slice(0, HITS);
        return json({ ok: true, hits });
      }
      if (address.searchParams.has('find')) {
        const word = address.searchParams.get('find')!.toLowerCase();
        return json({ ok: true, folder: null, files: rows.filter((row) => row.path.toLowerCase().includes(word)), edit: false } satisfies DocList & { ok: true });
      }
      const path = address.searchParams.get('path');
      if (!path) return json({ ok: true, folder: null, files: rows, edit: false } satisfies DocList & { ok: true });
      const file = byPath.get(path);
      if (!file || docKind(path) === null) return json({ ok: false, reason: 'gone' } satisfies DocRead, 404);
      return json({ ok: true, path, kind: docKind(path)!, ...(file.text === undefined ? { blob: file.blob } : { text: file.text }), version: file.sha256 } satisfies DocRead);
    },
  };
}
