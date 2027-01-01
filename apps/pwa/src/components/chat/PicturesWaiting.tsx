'use client';

// CHAT-DRAWING — the pictures of the message that is being written: small, in the order they go, each to draw on, to put earlier and to take away.
import { useEffect, useState } from 'react';
import { ChevronLeft, PenLine, Undo2, X } from 'lucide-react';
import { before } from '@/lib/draw-door';
import { readOwn } from '@/lib/own-picture';
import { useWords } from '@/lib/screen-words';
import type { AttachmentMeta } from '@/lib/upload-attachment';

const DOT = 'absolute flex size-11 items-center justify-center [&>span]:flex [&>span]:size-7 [&>span]:items-center [&>span]:justify-center [&>span]:rounded-full [&>span]:bg-black/65 [&>span]:text-white [&_svg]:size-4';

/** Nothing without `onDraw`: then a picture stands among the files, as before. */
export function PicturesWaiting({ files, src, onRemove, onDraw, onUndraw, onEarlier }: {
  files: readonly AttachmentMeta[];
  src: (file: AttachmentMeta) => string;
  onRemove?: (id: string) => void;
  onDraw?: (on: AttachmentMeta) => void;
  onUndraw?: (id: string) => void;
  onEarlier?: (id: string) => void;
}) {
  const t = useWords(), pictures = files.filter((file) => file.mediaType?.startsWith('image/'));
  if (!onDraw || !pictures.length) return null;
  return <ul data-elanous-pictures-waiting className="mb-2 flex gap-2 overflow-x-auto pb-1">
    {pictures.map((file, at) => <li key={file.id} className="relative h-28 w-24 shrink-0 overflow-hidden rounded-xl border border-border bg-white">
      <Picture src={src(file)} name={file.filename} />
      {onRemove && <button type="button" aria-label={t('Remove {name}', { name: file.filename })} onClick={() => onRemove(file.id)} className={`${DOT} -right-1.5 -top-1.5`}><span><X aria-hidden /></span></button>}
      <button type="button" data-elanous-draw-on aria-label={t('Draw on {name}', { name: file.filename })} onClick={() => onDraw(file)} className={`${DOT} -bottom-1.5 -right-1.5`}><span><PenLine aria-hidden /></span></button>
      {onUndraw && before(file) && <button type="button" aria-label={t('Take the marks off {name}', { name: file.filename })} onClick={() => onUndraw(file.id)} className={`${DOT} -left-1.5 -top-1.5`}><span><Undo2 aria-hidden /></span></button>}
      {onEarlier && at > 0 && <button type="button" aria-label={t('Move {name} forward', { name: file.filename })} onClick={() => onEarlier(file.id)} className={`${DOT} -bottom-1.5 -left-1.5`}><span><ChevronLeft aria-hidden /></span></button>}
    </li>)}
  </ul>;
}

function Picture({ src, name }: { src: string; name: string }) {
  const [read, setRead] = useState(''), [asked, setAsked] = useState(false);
  useEffect(() => () => { if (read) URL.revokeObjectURL(read); }, [read]);
  const again = (): void => {
    if (asked) return;
    setAsked(true);
    void readOwn(src).then(async (answer) => { if (answer.ok) setRead(URL.createObjectURL(await answer.blob())); }).catch(() => undefined);
  };
  // eslint-disable-next-line @next/next/no-img-element -- a picture of the person's own computer
  return <img data-el="chat.composer.image" src={read || src} alt={name} onError={again} className="h-full w-full object-cover" />;
}
