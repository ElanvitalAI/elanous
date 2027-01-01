'use client';

// PHONE-DIARY — «진단 기록»: the person reads what this phone wrote about itself, switches its sending on or off, and clears it with one press.
import { useEffect, useState } from 'react';
import { PageFrame, PageSection } from '@/components/shell/PageFrame';
import { SettingsCard } from '@/components/settings/SettingsCard';
import { Button } from '@/components/ui/button';
import { askPhone } from '@/lib/phone-look';
import { appHasDiary, DIARY_CHANGED, phoneDiary } from '@/lib/phone-diary';
import { useKorean, useWords } from '@/lib/screen-words';
import { sayLine, sayWord } from '../../../../../src/phone-diary/say';
import type { DiaryRow } from '../../../../../src/phone-diary/words';

const SHOWN = 300; // not-policy: one page of a phone
const values = ({ book: _book, n: _n, at: _at, what: _what, id: _id, ...rest }: DiaryRow): Record<string, string | number | boolean> => rest;
const plain = (row: DiaryRow): string => [row.what, ...Object.entries(values(row)).map(([name, value]) => `${name} ${value}`)].join(' · ');

interface Now { rows: DiaryRow[]; sends: boolean; inApp: boolean; off: readonly string[] }
function useDiary(): Now | null {
  const [now, setNow] = useState<Now | null>(null);
  useEffect(() => {
    const read = (): void => { const diary = phoneDiary(); setNow(diary && { rows: diary.rows().reverse(), sends: diary.sends(), inApp: appHasDiary(), off: diary.offs() }); };
    read();
    window.addEventListener(DIARY_CHANGED, read);
    return () => window.removeEventListener(DIARY_CHANGED, read);
  }, []);
  return now;
}

export function PhoneDiaryPage() {
  const t = useWords(), korean = useKorean(), diary = useDiary();
  if (!diary) return <PageFrame title={t('Diary of this phone')} lead={t('Only the Elanous app on a phone keeps one.')}>{null}</PageFrame>;
  if (diary.inApp) return <PageFrame title={t('Diary of this phone')}><Button data-el="diary.app" onClick={() => askPhone({ act: 'diary' })}>{t('Read the diary')}</Button></PageFrame>;
  const days = new Map<string, DiaryRow[]>();
  for (const row of diary.rows.slice(0, SHOWN)) { const day = new Date(row.at).toLocaleDateString(korean ? 'ko-KR' : undefined, { month: 'long', day: 'numeric', weekday: 'short' }); days.set(day, [...(days.get(day) ?? []), row]); }
  const time = (at: number): string => new Date(at).toLocaleTimeString(korean ? 'ko-KR' : undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  return (
    <PageFrame title={t('Diary of this phone')} lead={t('Names, times and numbers of the last 7 days. No chat words, files, addresses, places or keys.')}>
      <SettingsCard title={t('Send to my computer')} lead={t('Only to the computer this phone is connected to. When something is wrong there, one look shows why.')}
        actions={<Button size="sm" className="max-sm:h-11 max-sm:px-4" variant={diary.sends ? 'outline' : 'default'} data-el="diary.send" aria-pressed={diary.sends} onClick={() => phoneDiary()?.choose(!diary.sends)}>{t(diary.sends ? 'Switch off sending' : 'Switch on sending')}</Button>}>
        <p className="text-sm">{t(diary.sends ? 'Sending is on.' : 'Sending is off. The diary stays on this phone.')}</p>
      </SettingsCard>
      {diary.off.length > 0 && <SettingsCard title={t('Switched off for now')} lead={t('Your computer switched this off because it has a fault in this version of the app.')}><p className="text-sm">{diary.off.map((name) => (korean ? sayWord(name) : name)).join(', ')}</p></SettingsCard>}
      {diary.rows.length === 0 ? <p className="text-sm text-muted-foreground">{t('Nothing is written down yet.')}</p>
        : <PageSection title={t('What happened')} actions={<Button size="sm" className="max-sm:h-11 max-sm:px-4" variant="outline" data-el="diary.clear" onClick={() => phoneDiary()?.clear()}>{t('Clear the diary')}</Button>}>
          <div className="space-y-4" data-el="diary.rows">
            {[...days].map(([day, rows]) => (
              <div key={day} className="overflow-hidden rounded-lg border border-border bg-card">
                <h3 className="border-b border-border px-4 py-2 text-xs font-medium text-muted-foreground">{day}</h3>
                <ul className="divide-y divide-border">
                  {rows.map((row) => (
                    <li key={`${row.book}-${row.n}`} className="flex gap-3 px-4 py-2 text-sm">
                      <time className="shrink-0 tabular-nums text-muted-foreground">{time(row.at)}</time>
                      <span className="min-w-0 break-words">{korean ? sayLine({ what: row.what, values: values(row) }) : plain(row)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {diary.rows.length > SHOWN && <p className="text-xs text-muted-foreground">{t('The newest {count} lines are shown.', { count: SHOWN })}</p>}
        </PageSection>}
    </PageFrame>
  );
}

/** In the settings of the phone app: the door to the page above. */
export function PhoneDiaryCard() {
  const t = useWords(), diary = useDiary();
  if (!diary) return null;
  return <SettingsCard title={t('Diary of this phone')} lead={t(diary.sends ? 'It is sent to my computer only.' : 'It stays on this phone.')} actions={<a href="/app/diary/" className="text-link hover:underline">{t('Read the diary')}</a>} />;
}
