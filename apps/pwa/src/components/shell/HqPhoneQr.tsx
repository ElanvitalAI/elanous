'use client';

import { useEffect, useState } from 'react';
import { askThePhone, phoneAnswered } from '@/lib/hq-entry';
import { publishedPageQrDataUrl } from '@/lib/published-page-qr';
import { useWords } from '@/lib/screen-words';

// 출처: a person looks from the phone back to the computer within a few seconds; each question makes the headquarters ask Tailscale once.
const ASK_EVERY_MS = 3_000;

/** A device that the headquarters does not know yet: his phone lets it in once, with the finger, and after that it is not asked again. */
export function HqPhoneQr({ onIn, everyMs = ASK_EVERY_MS }: { onIn: () => void; everyMs?: number }) {
  const t = useWords();
  const [turn, setTurn] = useState(0), [shown, setShown] = useState<{ picture: string; number: string } | 'over' | null>(null);
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
    void askThePhone().then(async (asked) => {
      if (!asked) return; // the door outside is shut: the company sign-in below stays the way
      const picture = await publishedPageQrDataUrl(asked.link);
      if (!alive) return;
      setShown({ picture, number: asked.number });
      const look = async (): Promise<void> => {
        const said = await phoneAnswered();
        if (!alive) return;
        if (said === 'in') onIn(); else if (said === 'over') setShown('over'); else timer = setTimeout(() => void look(), everyMs); // wait-reason: the person is at the phone
      };
      timer = setTimeout(() => void look(), everyMs); // wait-reason: the person is at the phone
    });
    return () => { alive = false; clearTimeout(timer); };
  }, [turn, onIn, everyMs]);
  if (!shown) return null;
  if (shown === 'over') return <button type="button" className="min-h-11 text-base underline" onClick={() => { setShown(null); setTurn((n) => n + 1); }}>{t('Show a new QR')}</button>;
  return (
    <div data-elanous-hq-qr className="space-y-3">
      <p className="text-base">{t('Scan this with your phone. It asks for your finger once, and then this device is not asked again.')}</p>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={shown.picture} alt={t('QR for your phone')} width={220} height={220} className="mx-auto rounded-lg" />
      <p className="text-base text-muted-foreground">{t('Your phone must show this number:')} <strong className="text-2xl tabular-nums text-foreground">{shown.number}</strong></p>
    </div>
  );
}
