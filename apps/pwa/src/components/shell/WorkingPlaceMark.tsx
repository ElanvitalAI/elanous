'use client';

// ADD-A-SERVER-OVER-SSH — the quiet mark at the lower left: the present working place, one press to the others. Only for a person who has another one.
import { useEffect, useRef, useState } from 'react';
import { Server } from 'lucide-react';
import { askWorkingPlace, useWorkingPlace } from '@/lib/use-working-place';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

export function WorkingPlaceMark({ compact }: { readonly compact: boolean }) {
  const t = useWords();
  const news = useWorkingPlace();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (event: Event): void => { if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', away);
    return () => { window.removeEventListener('pointerdown', away); window.removeEventListener('keydown', away); };
  }, [open]);
  if (!news || (news.places.length === 0 && !news.hq)) return null;
  const inHq = news.hq === 'there', here = !inHq && news.current === null;
  const now = inHq ? t('Headquarters') : news.current ?? t('This computer');
  const row = 'block w-full truncate rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted';
  const go = (ask: () => void): void => { setOpen(false); ask(); };
  return (
    <div ref={box} className={cn('relative', compact ? 'px-1 pb-2' : 'px-2 pb-2')}>
      {open && (
        <div role="menu" aria-label={t('Working place')} className="absolute bottom-full left-2 z-50 mb-1 w-56 rounded-lg border border-border bg-card p-1 text-foreground shadow-md">
          <button type="button" role="menuitemradio" aria-checked={here} className={cn(row, here && 'font-semibold')} onClick={() => go(() => askWorkingPlace('here'))}>{t('This computer')}</button>
          {news.hq && <button type="button" role="menuitemradio" aria-checked={inHq} className={cn(row, inHq && 'font-semibold')} onClick={() => go(() => askWorkingPlace('hq'))}>{t('Headquarters')}</button>}
          {news.places.map((place) => (
            <button key={place.name} type="button" role="menuitemradio" aria-checked={news.current === place.name} className={cn(row, news.current === place.name && 'font-semibold')} onClick={() => go(() => askWorkingPlace('open', place.name))}>{place.name}</button>
          ))}
          <button type="button" role="menuitem" className={cn(row, 'mt-1 border-t border-border text-muted-foreground')} onClick={() => go(() => askWorkingPlace('add'))}>{t('Add a server…')}</button>
        </div>
      )}
      <button type="button" data-el="working-place-mark" aria-haspopup="menu" aria-expanded={open} aria-label={`${t('Working place')}: ${now}`} title={`${t('Working place')}: ${now}`} onClick={() => setOpen((was) => !was)}
        className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1 text-xs text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground', compact && 'justify-center')}>
        <Server aria-hidden="true" size={16} strokeWidth={1.75} className="shrink-0" />
        {!compact && <span className="truncate">{now}</span>}
      </button>
    </div>
  );
}
