'use client';

// ROOMS-BOT-TOOLS — a drawing a bot or the chat just changed: its picture as it is now, and one press that takes the change back. The same card in a chat and in a room.
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { getDesignBoard, undoDesignBoard } from '@/lib/design/design-boards-client';
import { useWords } from '@/lib/screen-words';
import type { DrawingChange } from '../../../../../src/design/drawing-change';

type Now = { readonly picture: string | null; readonly revision?: string } | 'lost' | null;

export function DrawingChanged({ change, onBeside }: { change: DrawingChange; onBeside?: (href: string) => void }) {
  const t = useWords();
  const { client } = useDaemon();
  const [now, setNow] = useState<Now>(null);
  const [back, setBack] = useState<'busy' | 'done' | 'failed' | null>(null);
  // Where both hands changed one thing, this change stands in a document of its own.
  const id = change.kept?.id ?? change.board, { project, frame } = change;
  const look = useCallback(async (): Promise<Now> => {
    const [answer, { frameSvg }] = await Promise.all([getDesignBoard(client, id, project), import('../../../../../src/design/free-canvas')]);
    if (!answer.ok) return 'lost';
    const board = answer.board as typeof answer.board & { revision?: string }, shown = board.frames.find((f) => f.id === frame) ?? board.frames[0];
    return { picture: shown ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(frameSvg(board, shown))}` : null, ...(board.revision ? { revision: board.revision } : {}) };
  }, [client, id, project, frame]);
  useEffect(() => {
    let live = true;
    void look().then((got) => { if (live) setNow(got); }, () => { if (live) setNow('lost'); });
    return () => { live = false; };
  }, [look]);
  const undo = async () => {
    setBack('busy');
    try { await undoDesignBoard(client, id, change.revision, project); setBack('done'); } catch { setBack('failed'); }
    setNow(await look().catch(() => 'lost' as const));
  };
  const there = now && now !== 'lost' ? now : null;
  const mine = !change.kept && there?.revision === change.revision;
  const href = `/design/studio?${new URLSearchParams({ board: id, ...(project ? { project } : {}) })}`;
  const note = now === 'lost' ? 'This board could not be opened.'
    : back === 'done' ? 'Taken back. The drawing is as it was before.'
      : change.kept ? 'Somebody else changed it at the same time, so both versions are kept.'
        : back === 'failed' && mine ? 'The change could not be taken back just now.'
          : there && !mine ? 'The drawing was changed again after this.' : '';
  return (
    <div data-el="drawing-changed" className="my-1 flex w-full max-w-md gap-3 overflow-hidden rounded-lg border border-border bg-card p-3 text-left text-foreground">
      <span className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">{there?.picture ? <img data-el="drawing-changed.picture" alt={change.title} src={there.picture} className="max-h-full max-w-full object-contain" /> : null}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="truncate text-sm font-semibold">{change.kept?.title ?? change.title}</p>
        <p aria-live="polite" className="text-xs text-muted-foreground">{t(note || (change.made ? 'Drawn just now' : 'Changed just now'))}</p>
        <div className="mt-auto flex flex-wrap items-center justify-end gap-2 pt-1">
          {now === 'lost' ? null : onBeside ? <Button type="button" variant="ghost" size="sm" data-el="drawing-changed.open" onClick={() => onBeside(href)}>{t('Open the canvas')}</Button>
            : <Link data-el="drawing-changed.open" href={href as never} className="inline-flex h-8 items-center px-2 text-sm font-medium">{t('Open the canvas')}</Link>}
          {mine && !change.made && back !== 'done' ? <Button type="button" variant="outline" size="sm" data-el="drawing-changed.undo" disabled={back === 'busy'} onClick={() => void undo()}>{t('Undo')}</Button> : null}
        </div>
      </div>
    </div>
  );
}
