'use client';

import { usePathname } from 'next/navigation';
import { routeMaturity } from '@/lib/route-maturity';
import { useWords } from '@/lib/screen-words';

/** A beta page has a small chip in the free space above its title, not a row of its own. A page being repaired still says so in a row. */
export function MaturityBanner() {
  const pathname = usePathname();
  const t = useWords();
  const maturity = routeMaturity(pathname ?? '');
  if (maturity === 'broken') {
    return <div role="status" data-el="shell.maturity" className="border-b border-border bg-muted px-4 py-2 text-sm text-foreground">{t('This screen is being repaired.')}</div>;
  }
  if (maturity !== 'beta') return null;
  const why = t('Beta: how it looks and works may change.');
  return (
    <div className="relative h-0">
      <span role="status" data-el="shell.maturity" title={why} aria-label={why}
        className="absolute top-1 right-3 z-10 rounded-full border border-border bg-muted px-2 text-[11px] leading-4 text-muted-foreground">{t('Beta')}</span>
    </div>
  );
}
