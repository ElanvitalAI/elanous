'use client';

// PHONE-DIARY — once in the layout: starts the diary in the phone app, and shows the one line a computer may put there («there is a newer app»).
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { setPageTap } from '@/lib/debug';
import { DIARY_UPDATE_ASKED, phoneDiary, startPhoneDiary } from '@/lib/phone-diary';
import { useWords } from '@/lib/screen-words';
import { PHONE_DIARY_PATH, type DiaryAnswer } from '../../../../../src/phone-diary/words';

export function PhoneDiaryWatch() {
  const t = useWords();
  const { client } = useDaemon();
  const pathname = usePathname();
  const run = useRef<ReturnType<typeof startPhoneDiary> | null>(null);
  const [update, setUpdate] = useState(false);
  useEffect(() => {
    const diary = phoneDiary();
    if (!diary) return;
    run.current = startPhoneDiary(diary, setPageTap);
    const ask = (): void => setUpdate(true);
    window.addEventListener(DIARY_UPDATE_ASKED, ask);
    return () => { window.removeEventListener(DIARY_UPDATE_ASKED, ask); run.current?.stop(); run.current = null; };
  }, []);
  useEffect(() => {
    const diary = phoneDiary();
    if (!diary) return;
    diary.setRoad(async (body) => {
      const answer = await client.fetchResponse(PHONE_DIARY_PATH, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
      // An older computer has no such door, and a key that is no phone's is not taken: the rows stay here.
      if (answer.ok) return await answer.json() as DiaryAnswer;
      return answer.status < 500 ? 'refused' : null;
    });
    return () => diary.setRoad(null);
  }, [client]);
  useEffect(() => { run.current?.screen(pathname ?? '/'); }, [pathname]);
  if (!update) return null;
  return (
    <div role="status" data-el="diary.update" className="fixed inset-x-3 bottom-3 z-[60] mx-auto flex max-w-md items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm shadow-lg">
      <span className="flex-1 break-keep">{t('There is a newer app. Open TestFlight or the App Store and update Elanous.')}</span>
      <Button size="sm" className="max-sm:h-11 max-sm:px-4" variant="outline" onClick={() => setUpdate(false)}>{t('Got it')}</Button>
    </div>
  );
}
