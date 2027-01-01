'use client';

import { useEffect, useState } from 'react';
import type { DocsClient } from '@/lib/design/design-docs-client';
import { withProject } from '@/lib/design/design-project';
import { diffLines } from '@/lib/design/doc-repair';
import { useWords } from '@/lib/screen-words';

export function AsBuiltDifference({ client, path, close }: { readonly client: DocsClient; readonly path: string; readonly close: () => void }) {
  const t = useWords();
  const [result, setResult] = useState<{ text: string; current: string } | 'error' | null>(null);
  useEffect(() => {
    let live = true;
    setResult(null);
    void client.fetchResponse(withProject(`/v1/design/docs?path=${encodeURIComponent(path)}&action=built-version`)).then(async (response) => {
      const body = await response.json() as { ok?: boolean; text?: unknown; current?: unknown };
      if (live) setResult(response.ok && body.ok && typeof body.text === 'string' && typeof body.current === 'string' ? { text: body.text, current: body.current } : 'error');
    }).catch(() => { if (live) setResult('error'); });
    return () => { live = false; };
  }, [client, path]);
  return <section data-el="design.docs.built-difference" className="shrink-0 space-y-2 border-b border-border bg-muted p-3 text-sm" aria-label={t('Difference from built version')}>
    <div className="flex items-center justify-between gap-2"><strong>{t('Difference from built version')}</strong><button type="button" onClick={close}>{t('Close difference')}</button></div>
    {result === null ? <p>{t('Loading built version')}</p> : result === 'error' ? <p role="alert">{t('Built version is unavailable')}</p> :
      <pre className="max-h-60 overflow-auto whitespace-pre-wrap">{diffLines(result.text, result.current).map((line, index) => <span key={index} className="block">{line.kind === 'remove' ? '- ' : line.kind === 'add' ? '+ ' : '  '}{line.text}</span>)}</pre>}
  </section>;
}
