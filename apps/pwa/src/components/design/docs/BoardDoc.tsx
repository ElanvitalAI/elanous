'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { designStudioHref, getDesignBoard } from '@/lib/design/design-boards-client';
import type { DocsClient } from '@/lib/design/design-docs-client';
import { useWords } from '@/lib/screen-words';
import { boardFramePicture } from '../../../../../../src/design/board-frame-picture';
import type { DesignBoard } from '../../../../../../src/design/design-model';

export default function BoardDoc({ client, path }: { readonly client: DocsClient; readonly path: string }) {
  const t = useWords();
  const id = path.slice('board:'.length);
  const [state, setState] = useState<{ board: DesignBoard } | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    setState(null);
    void getDesignBoard(client, id).then((result) => {
      if (live) setState(result.ok ? { board: result.board } : { error: result.reason });
    }, () => { if (live) setState({ error: 'offline' }); });
    return () => { live = false; };
  }, [client, id]);
  if (!state) return <p className="p-4 text-sm">{t('Opening the file…')}</p>;
  if ('error' in state) return <p role="alert" className="p-4 text-sm">{t('Could not open the board ({reason}).', { reason: state.error })}</p>;
  return <div className="space-y-4 p-4">
    <h1 className="text-lg font-semibold">{state.board.title}</h1>
    {!client.lookOnly && <Link data-el="design.docs.board.draw" href={designStudioHref(id) as never}>{t('Draw it')}</Link>}
    {state.board.frames.map((frame) => <figure key={frame.id} data-el="design.docs.board.frame">
      <figcaption>{frame.title}</figcaption>
      <img alt={frame.title} className="h-auto max-w-full" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(boardFramePicture(state.board, frame))}`} />
    </figure>)}
  </div>;
}
