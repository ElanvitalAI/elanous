'use client';
// ONE-DOOR-FOR-NOTICES — the bell. Its red number is what waits for the person, never what merely ended. No bell for somebody whose
// Elanous has no list (an older one, or a member's page).
import { Bell } from 'lucide-react';
import { setNotices, useNotices } from '@/lib/notices';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

/** `menu`, `menu-folded` = its line in the app window's left menu: the one place it has there, on every page and in both views. */
export function NoticeBell({ className, variant, onPress }: { className?: string; variant?: 'menu' | 'menu-folded' | 'sheet'; onPress?: () => void }) {
  const { known, waiting, open } = useNotices(), t = useWords();
  if (!known) return null;
  const label = waiting ? t('Notices, {n} waiting for you', { n: String(waiting) }) : t('Notices');
  if (variant === 'sheet') return (
    <button type="button" data-el="notices.bell" aria-expanded={open} onClick={() => { onPress?.(); setNotices({ open: true }); }} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-sm hover:bg-accent">
      <Bell className="h-4 w-4" aria-hidden="true" />{label}
    </button>
  );
  if (variant) return (
    <button type="button" data-el="notices.bell" aria-label={label} title={label} aria-expanded={open} onClick={() => setNotices({ open: !open })}
      className={cn('relative flex h-7 w-full items-center gap-3 rounded-md pl-[calc(14.5px-0.5rem)] text-[13px] text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground', variant === 'menu' && 'pr-2')}>
      <Bell className="h-[18px] w-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" data-rail-icon />
      {variant === 'menu' && t('Notices')}
      {waiting > 0 && <span className={cn('min-w-4 rounded-full bg-[#E95047] px-1 text-center text-[11px] font-semibold leading-4 text-white', variant === 'menu' ? 'ml-auto' : 'absolute -right-1 -top-0.5')}>{waiting > 9 ? '9+' : waiting}</span>}
    </button>
  );
  return (
    <button type="button" data-el="notices.bell" aria-label={label} title={label} aria-expanded={open} onClick={() => setNotices({ open: !open })}
      className={cn('relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground', className)}>
      <Bell className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      {waiting > 0 && <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-[#E95047] px-1 text-center text-[11px] font-semibold leading-4 text-white">{waiting > 9 ? '9+' : waiting}</span>}
    </button>
  );
}
