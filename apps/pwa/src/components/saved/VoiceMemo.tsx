'use client';

// SAVED-THINGS — a voice memo: nothing is heard before the press, and the window says where the sound goes.
import { useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { problemWords, savedCall, saveThing, sayKept, type SavedConfig, type SavedList } from '@/lib/saved-client';
import { recordMemo, wordsProblem, writeDown, type Recording } from '@/lib/voice-memo';
import { useKorean, useWords } from '@/lib/screen-words';

const BARS = 30;
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function VoiceMemo({ config, door, onBusy, onKept }: { config: SavedConfig; door: string; /** The window stays open while a voice is recorded. */ onBusy: (busy: boolean) => void; onKept: () => void }) {
  const words = useWords(), korean = useKorean(), router = useRouter();
  const [state, setState] = useState<'ready' | 'asking' | 'on' | 'keeping'>('ready'), [seconds, setSeconds] = useState(0), [bars, setBars] = useState<number[]>([]), [toWords, setToWords] = useState<boolean | null>(null);
  const recording = useRef<Recording | null>(null), left = useRef(false), kept = useRef<{ file: File; seconds: number } | null>(null), keepNow = useRef<() => void>(() => undefined);
  useEffect(() => { void savedCall<SavedList>(config, '?limit=1').then((list) => setToWords(list.choices.words)).catch(() => setToWords(false)); }, [config]);
  useEffect(() => { left.current = false; return () => { left.current = true; void recording.current?.forget(); recording.current = null; }; }, []);
  const stay = (busy: boolean): void => onBusy(busy);
  const start = async (): Promise<void> => {
    setState('asking'); setSeconds(0); setBars([]); kept.current = null;
    try {
      const now = await recordMemo((at, loud) => { setSeconds(at); setBars((old) => [...old, loud].slice(-BARS)); }, () => keepNow.current());
      if (left.current) { await now.forget(); return; }
      recording.current = now; setState('on'); stay(true);
    } catch (error) { setState('ready'); toast.error(words((error as { name?: string }).name === 'NotAllowedError' ? 'Microphone access was denied.' : 'Could not start the microphone.')); }
  };
  const keep = async (): Promise<void> => {
    if (state === 'keeping') return; setState('keeping');
    try {
      // A failed save keeps the sound in hand: the same button tries again.
      if (recording.current) { kept.current = await recording.current.done(); recording.current = null; }
      const sound = kept.current; if (!sound?.seconds) { setState('ready'); stay(false); return; }
      const done = await saveThing(config, { file: sound.file, seconds: sound.seconds, title: '', door });
      kept.current = null; stay(false); sayKept(done, words, (href) => router.push(href)); onKept();
      if (toWords) void writeDown(config, done.thing.id, korean ? 'ko' : 'en').catch((error: unknown) => toast.error(words(wordsProblem(error)), { id: 'saved-words' }));
    } catch (error) { setState('on'); toast.error(words(problemWords(error))); }
  };
  keepNow.current = () => void keep();
  const drop = async (): Promise<void> => { await recording.current?.forget(); recording.current = null; kept.current = null; setSeconds(0); setBars([]); setState('ready'); stay(false); };
  const going = state === 'on' || state === 'keeping';
  return <div className="min-w-0 space-y-3" data-el="saved.voice">
    <div className="flex flex-col items-center gap-4 rounded-lg border border-border px-4 py-6">
      <p className="text-3xl font-semibold tabular-nums" role="timer">{clock(seconds)}</p>
      <div className="flex h-14 w-full items-center overflow-hidden justify-center gap-1" aria-hidden>{Array.from({ length: BARS }, (_, n) => bars[n - (BARS - bars.length)] ?? 0).map((loud, n) => <span key={n} className={going ? 'w-1 rounded-full bg-destructive' : 'w-1 rounded-full bg-border'} style={{ height: `${Math.max(7, Math.round(loud * 100))}%` }} />)}</div>
      <p className="w-full break-keep rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground max-sm:text-sm">{words(toWords ? 'The sound stays on this computer. When you stop, it is sent once to your speech service to become words.' : 'The sound stays on this computer. It is sent to your speech service only when you ask for words.')}</p>
    </div>
    <div className="flex justify-end gap-2 max-sm:[&_button]:h-11 max-sm:[&_button]:flex-1">
      {going ? <><Button variant="ghost" disabled={state === 'keeping'} onClick={() => void drop()}>{words('Throw it away')}</Button><Button data-el="saved.voice-keep" disabled={state === 'keeping'} onClick={() => void keep()}>{words('Stop and save')}</Button></>
        : <Button data-el="saved.voice-start" disabled={state === 'asking'} onClick={() => void start()}><Mic strokeWidth={1.75} />{words('Start recording')}</Button>}
    </div>
  </div>;
}
