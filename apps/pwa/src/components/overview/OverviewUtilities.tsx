'use client';

// DESKTOP-OVERVIEW-UTILITIES — the Overview's Utilities list, after the Elans: every unit service the one registry
// (graphs/policies/desktop-utilities.yaml) offers this viewer, with its one-line summary and where it stands — «Ready» or
// its first setup step (e.g. «Choose your vault folder»). Same rules as the rail and ⌘K (src/maturity/desktop-utilities.ts):
// a hidden utility stays hidden here, and a click opens the same page.
import Link from 'next/link';
import { useWords } from '@/lib/screen-words';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { DESKTOP_UTILITIES, useUtilityFolders } from '@/lib/desktop-utilities';
import { shownUtilities, utilityHref, utilityState, type DesktopUtilities } from '../../../../../src/maturity/desktop-utilities';
import { UTILITY_ICON } from '../utilities/UtilityIcon';

export function OverviewUtilities({ daemonUp, registry = DESKTOP_UTILITIES }: { daemonUp: boolean; registry?: DesktopUtilities }) {
  const t = useWords();
  const shell = useDesktopShell();
  const folders = useUtilityFolders(registry);
  const items = shownUtilities(registry, shell);
  if (items.length === 0) return null;
  return (
    <section aria-label={t(registry.sectionLabel)} data-elanous-overview-utilities={items.length}>
      <h2 className="mb-2 text-sm font-semibold">{t(registry.sectionLabel)}</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => {
          const Icon = UTILITY_ICON[item.icon];
          // the page itself runs the availability check; the list only knows daemon and folders
          const state = utilityState(item, { daemonUp, checkOk: true, folders });
          return (
            <Link key={item.id} href={utilityHref(item) as never} data-elanous-overview-utility={item.id} data-utility-state={state.kind}
              className="flex gap-3 rounded-lg border border-border bg-card p-4 text-sm hover:bg-muted/40">
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span className="block font-medium">{t(item.title)}</span>
                <span className="block text-xs text-muted-foreground">{t(item.summary)}</span>
                <span className="mt-1 block text-[11px] text-muted-foreground">{state.kind === 'ready' ? t('Ready') : t(state.title)}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
