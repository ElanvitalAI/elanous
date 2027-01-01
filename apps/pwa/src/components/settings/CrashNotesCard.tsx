'use client';
// APP-ENDED-NOTES — what the desktop app kept when it ended suddenly: how many, «Open» and «Delete». Nothing is sent from here.
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useKorean, useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

interface Kept { readonly count: number; readonly last: number | null }
interface Door { state(): Promise<Kept | null>; open(): Promise<boolean>; clear(): Promise<Kept | null> }
/** Only the desktop app has it: a browser and an older app show no card. */
const door = (): Door | undefined => (typeof window === 'undefined' ? undefined : (window as { elanousCrashNotes?: Door }).elanousCrashNotes);

export function CrashNotesCard() {
  const t = useWords(), korean = useKorean();
  const [kept, setKept] = useState<Kept | null>(null), [failed, setFailed] = useState(false);
  useEffect(() => { void door()?.state().then(setKept, () => undefined); }, []);
  if (!kept) return null;
  const when = kept.last === null ? '' : new Date(kept.last).toLocaleString(korean ? 'ko-KR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <SettingsCard title={t('When the app ended suddenly')} data-elanous-crash-notes
      lead={t('The app’s last steps, in a few plain words. They stay on this computer and are sent nowhere. No addresses, names or page titles. At most 10, each for 14 days.')}>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <span>{kept.count ? t('{n} kept, the last one from {when}', { n: kept.count, when }) : t('No sudden end is recorded.')}</span>
        {kept.count > 0 && <span className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => { void door()!.open().then((opened) => setFailed(!opened), () => setFailed(true)); }}>{t('Open the folder')}</Button>
          <Button variant="ghost" size="sm" onClick={() => { void door()!.clear().then((now) => { setKept(now); setFailed(false); }, () => undefined); }}>{t('Delete the records')}</Button>
        </span>}
      </div>
      {failed && <p role="alert" className="text-xs text-muted-foreground">{t('The folder could not be opened.')}</p>}
    </SettingsCard>
  );
}
