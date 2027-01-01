'use client';

import { useWords } from '../../lib/screen-words';

export function LiveMoney({ money }: { money: { seconds: number; usd: number; today: number; limit: number } }) {
  const t = useWords();
  const dollars = (usd: number) => `$${usd.toFixed(2)}`;
  const clock = `${Math.floor(money.seconds / 60)}:${String(Math.floor(money.seconds % 60)).padStart(2, '0')}`;
  return <p data-el="live.money" className="tabular-nums"><span className="text-xs text-muted-foreground">{t('This talk')}</span> <span className="text-base font-semibold">{dollars(money.usd)}</span> <span className="text-xs text-muted-foreground">{clock} · {t('Today')} {dollars(money.today)} {t('of {limit}', { limit: dollars(money.limit) })} · {t('Remaining today')} {dollars(Math.max(0, money.limit - money.today))}</span></p>;
}
