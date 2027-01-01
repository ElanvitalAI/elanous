'use client';

// HQ-MENU (CEO 12-26) — the one door to what waits for the owner: the «Headquarters» entry of the left menu and of the phone's
// bottom tabs, with the number of open owner decisions and waiting approvals. It is drawn only where the daemon says this is
// the headquarters owner's screen, so a customer's menu has nothing new.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Landmark } from 'lucide-react';
import { useHeadquarters } from '@/components/hitl/hitl-store';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

export const HEADQUARTERS_PATH = '/headquarters';

export const onHeadquarters = (pathname: string | null | undefined): boolean => (pathname ?? '').replace(/\/+$/, '') === HEADQUARTERS_PATH;

/** `rail` = the narrow left rail · `row` = the opened menu · `tab` = the phone's bottom tabs ·
 *  `menu`, `menu-folded` = a line of the app window's left menu, open and folded: same height, same place of the icon. */
export function HeadquartersEntry({ variant, onNavigate }: { variant: 'rail' | 'row' | 'tab' | 'menu' | 'menu-folded'; onNavigate?: () => void }) {
  const { headquarters, count } = useHeadquarters();
  const active = onHeadquarters(usePathname());
  const t = useWords();
  if (!headquarters) return null;
  const name = t('Headquarters');
  if (variant === 'menu' || variant === 'menu-folded') return (
    <Link href={HEADQUARTERS_PATH as never} onClick={onNavigate} data-elanous-hq-entry={variant} aria-current={active ? 'page' : undefined}
      aria-label={count > 0 ? `${name} ${count}` : name} title={name}
      className={cn('relative mt-0.5 flex h-7 w-full items-center gap-3 rounded-md pl-[calc(14.5px-0.5rem)] text-[13px] transition-colors', variant === 'menu' && 'pr-2',
        active ? 'bg-sidebar-accent font-semibold text-sidebar-accent-foreground' : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground')}>
      <Landmark aria-hidden strokeWidth={1.75} data-rail-icon className={cn('h-[18px] w-[18px] shrink-0', active && 'text-primary')} />
      {variant === 'menu' && name}
      {count > 0 && <span data-elanous-hq-count="" className={cn('rounded-full bg-foreground px-1 text-center text-[11px] font-semibold leading-4 tabular-nums text-background',
        variant === 'menu' ? 'ml-auto min-w-5' : 'absolute -right-1 -top-0.5 min-w-4')}>{count}</span>}
    </Link>
  );
  // In the narrow rail the number stands under the word, so it covers neither the picture nor the word.
  const badge = count > 0 && (
    <span data-elanous-hq-count="" className={cn('min-w-5 rounded-full bg-foreground px-1.5 text-center text-[11px] font-semibold leading-5 tabular-nums text-background',
      variant === 'row' ? 'ml-auto' : variant === 'tab' && 'absolute left-1/2 top-0.5 ml-3')}>
      {count}
    </span>
  );
  return (
    <Link href={HEADQUARTERS_PATH as never} onClick={onNavigate} data-elanous-hq-entry={variant} aria-current={active ? 'page' : undefined}
      aria-label={count > 0 ? `${name} ${count}` : name} title={name}
      className={cn('relative flex min-h-11 min-w-11 items-center rounded-md text-sm transition-colors',
        variant === 'row' ? 'gap-3 px-3 py-2' : 'flex-col justify-center gap-0.5 py-1 text-xs',
        variant === 'tab' && 'min-w-0 flex-1',
        active ? 'bg-primary/15 font-semibold text-foreground' : 'text-muted-foreground hover:bg-sidebar-accent')}>
      <Landmark aria-hidden className={variant === 'tab' ? 'h-5 w-5' : 'h-4 w-4 shrink-0'} />
      <span className={variant === 'rail' ? 'text-[11px] leading-none' : undefined}>{name}</span>
      {badge}
    </Link>
  );
}
