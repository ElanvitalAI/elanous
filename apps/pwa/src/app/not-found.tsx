'use client';

import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { PageFrame } from '@/components/shell/PageFrame';
import { SIDEBAR_NAV_ITEMS } from '@/components/shell/sidebar-nav-items';
import { buttonVariants } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';

export default function NotFound() {
  const t = useWords();
  const parts = (usePathname() ?? '').split('/').filter(Boolean); // `//browser/` and `/browser` are the same address to a person
  const browser = parts.join('/') === 'browser'; // the desktop draws it itself; a plain browser has no such screen

  return (
    <main data-testid="not-found">
      <PageFrame width="wide" title={t(browser ? 'The browser is in the Elanous app' : 'This page is not here')}
        lead={t(browser ? 'Open Elanous on your computer and press Browser there. The screens below work here too.' : 'Elanous has no screen at this address. Choose where to go.')}
        actions={<Link href="/home" className={buttonVariants()}>{t('Go to Home')}</Link>}>
        {!browser && <p className="text-xs text-muted-foreground"><code className="break-all font-mono">{parts.length > 0 ? `/${parts.join('/')}` : t('an unknown address')}</code></p>}
        <nav aria-label={t('Screens you can open')}>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {SIDEBAR_NAV_ITEMS.map(({ href, label, icon: Icon }) => <li key={href}>
              <Link href={href} className="flex items-center gap-2 rounded-lg border border-border bg-card p-4 text-sm font-medium hover:border-primary/50"><Icon className="h-4 w-4 text-muted-foreground" aria-hidden />{t(label)}</Link>
            </li>)}
          </ul>
        </nav>
      </PageFrame>
    </main>
  );
}
