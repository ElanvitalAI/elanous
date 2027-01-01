'use client';

import { useEffect, useState } from 'react';
import type { DocsClient } from '@/lib/design/design-docs-client';
import { withProject } from '@/lib/design/design-project';
import { useWords } from '@/lib/screen-words';
import type { DocSearchHit } from '../../../../../../src/design/docs/doc-search-hit';

/** A project-wide search; the caller opens the selected place in its tab. */
export function SearchAll({ client, onOpen }: { readonly client: DocsClient; readonly onOpen: (path: string, at?: string) => void }) {
  const t = useWords();
  const [words, setWords] = useState('');
  const [hits, setHits] = useState<readonly DocSearchHit[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setHits([]); setFailed(false);
    if (words.trim()) {
      void client.fetchResponse(withProject(`/v1/design/docs?action=search&words=${encodeURIComponent(words)}`))
        .then(async (response) => {
          if (!response.ok) throw new Error('search failed');
          return response.json() as Promise<{ hits: DocSearchHit[] }>;
        }).then((result) => { if (live) setHits(result.hits); }, () => { if (live) setFailed(true); });
    }
    return () => { live = false; };
  }, [client, words]);
  return <section className="p-2">
    <div className="grid min-w-0 grid-cols-1"><input type="search" value={words} onChange={(event) => setWords(event.target.value)} aria-label={t('Search all documents')} placeholder={t('Search all documents')} /></div>
    {failed && <p role="alert">{t('Document search failed.')}</p>}
    <ul>{hits.map((hit, index) => <li key={`${hit.path}:${hit.at ?? hit.line ?? index}:${index}`}>
      <button type="button" className="w-full rounded-md p-2 text-left hover:bg-muted" onClick={() => onOpen(hit.path, hit.at ?? (hit.line === undefined ? undefined : String(hit.line)))}>
        <span className="block font-medium">{hit.path}{hit.line !== undefined ? `:${hit.line}` : ''}</span><span className="block text-sm text-muted-foreground">{hit.text}</span>
      </button>
    </li>)}</ul>
  </section>;
}
