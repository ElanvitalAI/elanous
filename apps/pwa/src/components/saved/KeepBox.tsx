'use client';

// SAVED-THINGS — the box things go into: a thought, an address or a picture, pasted, typed or dropped. One press, no question.
import { useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { Mic, PenLine, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CAPTURE_EVENT, isSound, problemWords, saveThing, type CaptureWay, sayKept, type SavedConfig } from '@/lib/saved-client';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

export function KeepBox({ config, door, tall = false, onKept }: { config: SavedConfig; door: string; tall?: boolean; onKept?: () => void }) {
  const words = useWords(), router = useRouter();
  const [text, setText] = useState(''), [busy, setBusy] = useState(false), [over, setOver] = useState(false);
  const pick = useRef<HTMLInputElement>(null), area = useRef<HTMLTextAreaElement>(null);
  const keep = async (files: readonly File[] = []): Promise<void> => {
    if (busy || (!files.length && !text.trim())) return;
    setBusy(true);
    try {
      let done;
      if (files.length) for (const file of files) done = await saveThing(config, { file, door, ...(files.length === 1 && text.trim() ? { text: text.trim() } : {}) });
      else done = await saveThing(config, { text, door });
      setText(''); if (done) sayKept(done, words, (href) => router.push(href)); onKept?.();
    } catch (error) { toast.error(words(problemWords(error))); } finally { setBusy(false); area.current?.focus(); }
  };
  const given = (list: FileList | undefined): File[] => [...(list ?? [])].filter((file) => /^image\//.test(file.type) || isSound(file) || /\.(?:md|txt|markdown)$/i.test(file.name));
  const paste = (event: ClipboardEvent): void => {
    const files = given(event.clipboardData?.files);
    if (files.length && !event.clipboardData.getData('text/plain')) { event.preventDefault(); void keep(files); }
  };
  const drop = (event: DragEvent): void => {
    event.preventDefault(); setOver(false);
    const files = given(event.dataTransfer?.files), address = event.dataTransfer?.getData('text/uri-list') || event.dataTransfer?.getData('text/plain') || '';
    if (files.length) void keep(files); else if (address) setText(address);
  };
  // Enter keeps, Shift+Enter is a new line. An Enter that ends a Korean syllable is not a press.
  const key = (event: KeyboardEvent): void => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void keep(); } };
  const input = <input ref={pick} type="file" accept="image/png,image/jpeg,image/webp,image/gif,audio/*" multiple hidden onChange={(event) => { void keep(given(event.target.files ?? undefined)); event.target.value = ''; }} />;
  const box = <textarea ref={area} data-el="saved.box" aria-label={words('Paste a thought, an address or a picture here')} value={text} rows={tall ? 4 : Math.min(6, Math.max(1, text.split('\n').length))} autoFocus={tall}
    onChange={(event) => setText(event.target.value)} onPaste={paste} onKeyDown={key} placeholder={words('Paste a thought, an address or a picture here')}
    className={cn('min-w-0 flex-1 resize-none bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm', tall ? 'w-full rounded-lg border border-border p-3 focus-visible:border-ring' : 'py-1.5 max-sm:order-first max-sm:min-h-14 max-sm:basis-full max-sm:px-1.5')} />;
  const button = <Button data-el="saved.keep" disabled={busy || !text.trim()} onClick={() => void keep()} className={cn(tall && 'max-sm:h-11 max-sm:flex-1')}>{words('Keep in Saved')}</Button>;
  if (tall) return <div className="space-y-3" onDragOver={(event) => event.preventDefault()} onDrop={drop}>{box}<div className="flex justify-end">{button}</div></div>;
  const way = (detail: CaptureWay): void => { window.dispatchEvent(new CustomEvent(CAPTURE_EVENT, { detail })); };
  return <div data-el="saved.keep-box" onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}
    className={cn('flex items-end gap-2 rounded-lg border bg-card p-1.5 pl-2 max-sm:flex-wrap focus-within:border-ring', over ? 'border-ring' : 'border-border')}>
    <Button variant="ghost" size="icon" className="max-sm:size-11" aria-label={words('Put in a picture')} title={words('Put in a picture')} onClick={() => pick.current?.click()}><Plus strokeWidth={1.75} /></Button>{input}
    {([['sketch', PenLine, 'Draw by hand'], ['voice', Mic, 'Voice memo']] as const).map(([id, Icon, said]) => <Button key={id} variant="ghost" size="icon" data-el={`saved.${id}-open`} className="max-sm:size-11" aria-label={words(said)} title={words(said)} onClick={() => way(id)}><Icon strokeWidth={1.75} /></Button>)}
    {box}<span className="max-sm:ml-auto max-sm:[&_button]:h-11">{button}</span>
  </div>;
}
