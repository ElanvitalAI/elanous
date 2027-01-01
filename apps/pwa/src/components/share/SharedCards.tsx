'use client';

// SHARE-INTO-CHAT-AND-ROOM — a shared thing where it arrived: one picture, its name, one button. The same card in a chat and in a room.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { canDraw } from '@/lib/draw-door';
import { DRAW_ON_PICTURE } from '@/lib/use-chat-drawing';
import { useWords } from '@/lib/screen-words';
import type { SharedThing } from '../../../../../src/share/shared-thing';
import { namedByCamera } from '@/lib/shared-name';
import { SHARED_ICON, SHARED_WORD } from './shared-looks';
import { ChatMap } from '@/components/chat/blocks/ChatMap';

type Got = { readonly src: string } | { readonly gone: 'no-file' | 'not-yours' | 'no-answer' } | null;
const GONE = { 'no-file': 'The file is no longer on the computer.', 'not-yours': 'Only the person who shared it can open the file.', 'no-answer': 'The file could not be read just now.' } as const;

/** `onBeside`: a design opens beside the talk it stands in, instead of leaving it. */
type Beside = (href: string) => void;

/** `draws`: the card stands in a chat, whose message box takes a drawing. */
function SharedPlaceMap({ thing }: { thing: SharedThing }) {
  if (!thing.point) return null;
  const map = JSON.stringify({ title: thing.title, kind: 'places', places: [{ name: thing.title, address: thing.placeAddress ?? '', source: thing.url ?? 'shared place', lat: thing.point.lat, lng: thing.point.lng }] });
  return <div data-el="shared.place-map" className="w-full max-w-md overflow-hidden rounded-lg border border-border bg-card"><ChatMap text={map} /></div>;
}

function SharedCard({ thing, mine, draws, onBeside }: { thing: SharedThing; mine: boolean; draws?: boolean; onBeside?: Beside }) {
  const t = useWords();
  const { client, config } = useDaemon();
  const [got, setGot] = useState<Got>(null);
  const [large, setLarge] = useState(false);
  const name = namedByCamera(thing.title, t);
  const id = thing.file?.id, picture = thing.file?.type.startsWith('image/') ?? false;
  useEffect(() => {
    if (!id || !config.baseUrl) return;
    let url = '', alive = true;
    void client.fetchResponse(`/v1/attachments/${id}`).then(async (res) => {
      if (!alive) return;
      if (!res.ok) { setGot({ gone: res.status === 404 ? 'no-file' : res.status === 401 || res.status === 403 ? 'not-yours' : 'no-answer' }); return; }
      if (!picture) { void res.body?.cancel(); setGot({ src: '' }); return; } // it is there; the bytes come when the person asks for them
      const blob = await res.blob();
      if (!alive) return;
      url = URL.createObjectURL(blob); setGot({ src: url });
    }).catch(() => { if (alive) setGot({ gone: 'no-answer' }); });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [client, config.baseUrl, id, picture]);
  const save = async (): Promise<void> => {
    const res = await client.fetchResponse(`/v1/attachments/${id}`);
    if (!res.ok) { setGot({ gone: 'no-file' }); return; }
    const url = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: 'application/octet-stream' })), a = document.createElement('a');
    a.href = url; a.download = thing.file!.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); // wait: the browser reads the file after the click
  };
  const Icon = SHARED_ICON[thing.kind], src = got && 'src' in got ? got.src : '';
  const host = thing.url ? new URL(thing.url).hostname : '';
  const fieldLabels: Record<string, string> = { Phone: 'Shared phone', Email: 'Shared email', Company: 'Shared company', Start: 'Event starts', End: 'Event ends', Location: 'Event location', Events: 'Events in file' };
  const act = 'inline-flex min-h-11 items-center text-sm font-medium text-primary md:min-h-6';
  return (
    <div data-el="shared.card" data-kind={thing.kind} className="flex w-full max-w-md flex-wrap gap-3 overflow-hidden rounded-lg border border-border bg-card p-3 text-left text-foreground">
      {thing.kind === 'place' && thing.point ? <SharedPlaceMap thing={thing} /> : null}
      <span aria-hidden className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">{src ? <img alt="" src={src} className="max-h-full max-w-full object-contain" /> : <Icon className="size-6 text-muted-foreground" />}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="truncate text-sm font-semibold">{name}</p>
        {name !== t('Photo') && <p className="truncate text-xs text-muted-foreground">{t(SHARED_WORD[thing.kind])}{host ? ` · ${host}` : ''}</p>}
        {thing.placeAddress ? <p data-el="shared.place-address" className="break-words text-sm">{thing.placeAddress}</p> : null}
        {thing.text && (thing.kind === 'person' || thing.kind === 'date') ? <div className="break-words text-sm whitespace-pre-wrap">{thing.text.split('\n').map((row, i) => { const split = row.indexOf(': '), label = row.slice(0, split); return <p key={i}>{split >= 0 && fieldLabels[label] ? <>{t(fieldLabels[label]!)}: {row.slice(split + 2)}</> : row}</p>; })}</div> : thing.text ? <p className="line-clamp-3 break-words text-sm whitespace-pre-wrap">{thing.text}</p> : null}
        {got && 'gone' in got ? <p data-el="shared.gone" className="text-xs text-muted-foreground">{t(GONE[got.gone])}</p> : null}
        <div className="mt-auto flex flex-wrap justify-end gap-x-4">
          {draws && picture && src && canDraw() ? <button type="button" data-el="shared.draw" onClick={() => window.dispatchEvent(new CustomEvent(DRAW_ON_PICTURE, { detail: { src, name: thing.file!.name } }))} className={act}>{t('Answer by drawing on it')}</button> : null}
          {thing.kind === 'picture' && src ? <button type="button" data-el="shared.large" onClick={() => setLarge(true)} className={act}>{t('See it large')}</button> : null}
          {id && !picture && got && 'src' in got ? <button type="button" data-el="shared.save" onClick={() => void save().catch(() => setGot({ gone: 'no-answer' }))} className={act}>{t('Save the file')}</button> : null}
          {thing.url ? <a data-el="shared.open" href={thing.url} target="_blank" rel="noopener noreferrer" className={act}>{t(thing.kind === 'place' ? 'Open in maps' : 'Open')}</a> : null}
          {thing.href && mine && thing.kind === 'design' && onBeside ? <button type="button" data-el="shared.open" onClick={() => onBeside(thing.href!)} className={act}>{t('Open the canvas')}</button>
            : thing.href && mine ? <Link data-el="shared.open" href={thing.href as never} className={act}>{t(thing.kind === 'design' ? 'Open the canvas' : 'Open')}</Link> : null}
        </div>
      </div>
      {large ? <Dialog open onOpenChange={setLarge}><DialogContent className="max-h-[92dvh] overflow-auto sm:max-w-4xl"><DialogTitle className="truncate pr-8 text-sm font-semibold">{name}</DialogTitle><img alt={name} src={src} className="mx-auto max-w-full" /></DialogContent></Dialog> : null}
    </div>
  );
}

/** What the phone app knew about the screen of the picture: for the AI, and for the person one small line that opens. */
const isScreenFacts = (thing: SharedThing): boolean => thing.kind === 'file' && thing.file?.name === 'phone-screen.json';
function ScreenFacts({ thing }: { thing: SharedThing }) {
  const t = useWords();
  const { client } = useDaemon();
  const [rows, setRows] = useState<string | null>(null);
  const read = async (): Promise<void> => {
    if (rows !== null) return;
    const res = await client.fetchResponse(`/v1/attachments/${thing.file!.id}`);
    setRows(res.ok ? JSON.stringify(await res.json(), null, 2) : t(res.status === 404 ? GONE['no-file'] : GONE['no-answer']));
  };
  return (
    <details data-el="shared.facts" onToggle={(event) => { if (event.currentTarget.open) void read().catch(() => setRows(t(GONE['no-answer']))); }} className="w-full max-w-md text-xs text-muted-foreground">
      <summary className="flex min-h-11 cursor-pointer items-center md:min-h-6">{t('What the phone knew about this screen')}</summary>
      {rows !== null ? <pre className="max-h-64 overflow-auto rounded-lg bg-muted p-2 whitespace-pre-wrap break-words">{rows}</pre> : null}
    </details>
  );
}

export function SharedCards({ things, mine, draws, onBeside }: { things: readonly SharedThing[]; mine: boolean; draws?: boolean; onBeside?: Beside }) {
  return <div className="my-1 flex flex-wrap gap-2">{things.map((thing, i) => isScreenFacts(thing) ? <ScreenFacts key={`${i}:facts`} thing={thing} /> : <SharedCard key={`${i}:${thing.file?.id ?? thing.title}`} thing={thing} mine={mine} draws={draws} onBeside={onBeside} />)}</div>;
}
