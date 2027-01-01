'use client';

// ANSWER-ON-A-NEAR-SCREEN — under a picture: «화면에 띄우기», and while it stands there «내리기». Without a joined, waking screen there is no button.
import { MonitorUp } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { asJpeg, nearScreens, pictureName, showOn, takeDown, type NearScreen } from '@/lib/to-screen';

const WHY = { asleep: 'That screen is off now.', resting: 'The screens are resting now.', failed: 'This picture could not be shown there.' } as const;
type Why = keyof typeof WHY;

export function ToScreen({ src, ground, className = '' }: { readonly src: string; /** Behind what is see-through. */ readonly ground?: string; readonly className?: string }) {
  const t = useWords(), client = useOptionalDaemon()?.client, id = useMemo(() => pictureName(src), [src]);
  const [screens, setScreens] = useState<readonly NearScreen[]>([]), [choosing, setChoosing] = useState(false), [ask, setAsk] = useState<NearScreen | null>(null), [busy, setBusy] = useState(false), [why, setWhy] = useState<Why | null>(null);
  const look = useCallback(async () => { const now = client ? await nearScreens(client, true) : []; setScreens(now); return now; }, [client]);
  useEffect(() => { let here = true; if (client) void nearScreens(client).then((now) => { if (here) setScreens(now); }); return () => { here = false; }; }, [client]);
  if (!client || (!screens.length && !why)) return null;

  const run = async (step: () => Promise<Why | null>): Promise<void> => {
    setBusy(true); setWhy(null); setChoosing(false); setAsk(null);
    try { setWhy(await step()); } catch { setWhy('failed'); }
    await look(); setBusy(false);
  };
  const show = (screen: NearScreen) => void run(async () => {
    const state = await showOn(client, screen.id, id, await asJpeg(src, ground), true);
    return state === 'shown' ? null : state === 'asleep' || state === 'resting' ? state : 'failed';
  });
  const pick = (screen: NearScreen) => { setChoosing(false); if (screen.shared) setAsk(screen); else show(screen); };
  const start = async () => {
    setWhy(null); const now = (await look()).filter((s) => s.shows !== id); // a television may have gone to sleep since the page was opened
    if (!now.length) setWhy('asleep'); else if (now.length === 1) pick(now[0]!); else setChoosing(true);
  };
  const on = screens.filter((s) => s.shows === id), others = screens.filter((s) => s.shows !== id);
  return (
    <div data-el="chat.to-screen" className={`not-prose flex flex-wrap items-center gap-2 text-sm ${className}`}>
      {on.map((s) => <Button key={s.id} type="button" size="sm" variant="outline" className="max-sm:h-11" disabled={busy} data-el="chat.to-screen.down"
        onClick={() => void run(async () => { await takeDown(client, s.id, id); return null; })}><MonitorUp aria-hidden className="size-4" />{t('Take down from {screen}', { screen: s.name })}</Button>)}
      {!ask && !choosing && others.length > 0 && <Button type="button" size="sm" variant="outline" className="max-sm:h-11" disabled={busy} data-el="chat.to-screen.show" onClick={() => void start()}>
        <MonitorUp aria-hidden className="size-4" />{t(busy ? 'One moment…' : 'Show on a screen')}</Button>}
      {choosing && others.map((s) => <Button key={s.id} type="button" size="sm" variant="outline" className="max-sm:h-11" onClick={() => pick(s)}>{s.name}</Button>)}
      {ask && <><p role="status" className="basis-full text-muted-foreground">{t('Guests can see it on {screen}.', { screen: ask.name })}</p>
        <Button type="button" size="sm" className="max-sm:h-11" data-el="chat.to-screen.yes" onClick={() => show(ask)}>{t('Show it')}</Button></>}
      {(ask || choosing) && <Button type="button" size="sm" variant="ghost" className="max-sm:h-11" onClick={() => { setAsk(null); setChoosing(false); }}>{t('Cancel')}</Button>}
      {why && <p role="alert" className="text-destructive">{t(WHY[why])}</p>}
    </div>
  );
}
