'use client';

import { Loader2, X } from 'lucide-react';
import type { ChatUpload } from '@/lib/chat-uploads';
import { useWords } from '@/lib/screen-words';

const picture = (upload: ChatUpload): boolean => upload.file.type.startsWith('image/');

/** WORDS-WAIT-FOR-THE-PHOTO — the files on their way, under the message that waits for them or above the box. */
export function UploadsWaiting({ uploads, words, onAgain, onWithout, onRemove }: {
  uploads: readonly ChatUpload[];
  /** The message that waits; null: nothing was sent yet. */
  words: string | null;
  onAgain: () => void;
  onWithout: () => void;
  onRemove: (id: number) => void;
}) {
  const t = useWords();
  if (!uploads.length) return null;
  const failed = uploads.some((upload) => upload.state === 'failed'), photos = uploads.every(picture);
  const button = 'h-8 shrink-0 rounded-lg border border-border bg-background px-3 text-xs font-medium hover:bg-muted max-sm:min-h-11';
  return <div data-elanous-uploads={failed ? 'failed' : 'going'} role="status" className="flex shrink-0 flex-col items-end gap-1.5 px-4 pb-2 text-xs text-muted-foreground">
    {words && <p data-elanous-waiting-message className="max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 text-sm text-foreground">{words}</p>}
    <ul className="flex max-w-full flex-wrap justify-end gap-1.5">
      {uploads.map((upload) => <li key={upload.id} className="flex max-w-full items-center gap-1.5 rounded-md border border-border bg-card px-1.5 py-0.5">
        {upload.state === 'going' && <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
        <span className="max-w-40 truncate">{upload.filename}</span>
        <button type="button" onClick={() => onRemove(upload.id)} aria-label={t('Remove {name}', { name: upload.filename })} className="rounded p-1 hover:text-foreground"><X className="h-3 w-3" aria-hidden="true" /></button>
      </li>)}
    </ul>
    {failed
      ? <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="text-destructive">{t(photos ? 'The photo could not be sent up.' : 'The file could not be sent up.')}</span>
        <button type="button" onClick={onAgain} className={button}>{t('Once more')}</button>
        {words && <button type="button" onClick={onWithout} className={button}>{t(photos ? 'Send without the photo' : 'Send without the file')}</button>}
      </div>
      : <span>{t(photos ? 'Sending the photo up' : 'Sending the file up')}</span>}
  </div>;
}
