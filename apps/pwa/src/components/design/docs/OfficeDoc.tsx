'use client';

import { useEffect, useState } from 'react';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { create, read } from '@/lib/design/design-docs-client';
import type { DocViewProps } from './viewers';

/** Read-only source; creating a separate document never writes to the source. */
export default function OfficeDoc({ client, path, onOpen }: DocViewProps) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setText(null); setError('');
    void read(client, path).then(result => {
      if (!live) return;
      if (result.ok && result.text !== undefined) setText(result.text);
      else setError('This document could not be read.');
    }).catch(() => { if (live) setError('This document could not be read.'); });
    return () => { live = false; };
  }, [client, path]);
  const convert = async () => {
    if (text === null) return;
    const target = path.replace(/\.[^.]+$/u, '.md');
    try {
      const result = await create(client, target, text);
      if (result.ok) onOpen(target);
      else setError('The Markdown file could not be created; it may already exist.');
    } catch { setError('The Markdown file could not be created.'); }
  };
  return <section>
    <p>Read only — make a Markdown document to edit.</p>
    {!client.lookOnly && <button type="button" onClick={() => void convert()} disabled={text === null}>Make a Markdown document</button>}
    {error && <p role="alert">{error}</p>}
    {text !== null && <MarkdownView markdown={text} imageSrc={async () => undefined} />}
  </section>;
}
