'use client';

// SAVED-THINGS — on every screen: the key ⌘⇧K opens the small window, and a screen (or the desktop's browser) can hand a thing over with SAVE_EVENT.
import { useEffect, useRef, useState } from 'react';
import { FileText, ImageIcon, Mic, PenLine } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { CAPTURE_EVENT, problemWords, SAVE_EVENT, saveThing, sayKept, type CaptureWay, type SaveDetail } from '@/lib/saved-client';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { KeepBox } from './KeepBox';
import { SketchPad } from './SketchPad';
import { VoiceMemo } from './VoiceMemo';

const WAYS = [['write', FileText, 'In words'], ['photo', ImageIcon, 'Photo'], ['sketch', PenLine, 'Sketch'], ['voice', Mic, 'Voice']] as const;

export const isCaptureKey = (event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>, mac: boolean): boolean =>
  event.shiftKey && !event.altKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && (event.code === 'KeyK' || event.key.toLowerCase() === 'k');

export function CaptureWindow() {
  const { config } = useDaemon(), words = useWords(), router = useRouter();
  const [open, setOpen] = useState(false), [way, setWay] = useState<CaptureWay>('write'), [busy, setBusy] = useState(false), held = useRef(false), photo = useRef<HTMLInputElement>(null);
  held.current = busy;
  // A voice being recorded is not lost by a stray key or a press beside the window.
  const turn = (to: boolean): void => { if (!held.current) setOpen(to); };
  const keepPhotos = async (files: readonly File[]): Promise<void> => {
    try { let done; for (const file of files) done = await saveThing(config, { file, door: 'key' }); if (done) { sayKept(done, words, (href) => router.push(href)); setOpen(false); } } catch (error) { toast.error(words(problemWords(error))); }
  };
  useEffect(() => {
    const mac = /mac|iphone|ipad/iu.test(navigator.platform || navigator.userAgent);
    const key = (event: KeyboardEvent): void => { if (isCaptureKey(event, mac)) { event.preventDefault(); event.stopImmediatePropagation(); if (!event.repeat && !held.current) { setWay('write'); setOpen((now) => !now); } } };
    const show = (event: Event): void => { if (held.current) return; const how = (event as CustomEvent<CaptureWay | null>).detail; setWay(how === 'sketch' || how === 'voice' ? how : 'write'); setOpen(true); };
    const save = (event: Event): void => {
      const detail = (event as CustomEvent<SaveDetail>).detail; if (!detail || event.defaultPrevented) return;
      event.preventDefault();
      const { reply, door = 'screen', ...thing } = detail;
      void saveThing(config, { ...thing, door }).then((done) => { reply?.(done.again ? 'again' : 'saved'); if (!reply) sayKept(done, words, (href) => router.push(href)); }, (error: unknown) => { reply?.('not-saved'); toast.error(words(problemWords(error))); });
    };
    window.addEventListener('keydown', key, true); window.addEventListener(CAPTURE_EVENT, show); window.addEventListener(SAVE_EVENT, save);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener(CAPTURE_EVENT, show); window.removeEventListener(SAVE_EVENT, save); };
  }, [config, words, router]);
  return <Dialog open={open} onOpenChange={turn}>
    <DialogContent data-el="saved.capture" showCloseButton={false} className={way === 'sketch' ? 'sm:max-w-2xl' : 'sm:max-w-md'}>
      <div className="flex items-baseline justify-between gap-2"><DialogTitle className="text-sm font-semibold">{words('Saved things')}</DialogTitle><span className="text-xs text-muted-foreground max-sm:hidden">{words('From any screen {key}', { key: '⌘⇧K' })}</span></div>
      {way === 'write' ? <KeepBox config={config} door="key" tall onKept={() => setOpen(false)} /> : way === 'sketch' ? <SketchPad config={config} door="key" onKept={() => setOpen(false)} />
        : <VoiceMemo config={config} door="key" onBusy={setBusy} onKept={() => { held.current = false; setOpen(false); }} />}
      <div className="grid grid-cols-4 gap-2" role="group" data-el="saved.ways">{WAYS.map(([id, Icon, said]) => <button key={id} type="button" disabled={busy} aria-pressed={way === id} data-way={id} onClick={() => (id === 'photo' ? photo.current?.click() : setWay(id))}
        className={cn('flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-lg border text-xs disabled:opacity-50 max-sm:min-h-14 max-sm:text-[13px]', way === id ? 'border-transparent bg-accent font-medium text-link' : 'border-border text-muted-foreground hover:bg-muted')}><Icon className="size-4" strokeWidth={1.75} aria-hidden />{words(said)}</button>)}</div>
      <input ref={photo} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden data-el="saved.photo" onChange={(event) => { void keepPhotos([...(event.target.files ?? [])]); event.target.value = ''; }} />
    </DialogContent>
  </Dialog>;
}
