'use client';

// ADD-A-SERVER-OVER-SSH — Settings of the desktop window: where the work runs, and the way to another place. A server is named only in the app's
// own screen («Add a server…»), never from here.
import { askWorkingPlace, useWorkingPlace } from '@/lib/use-working-place';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

export function WorkingPlaceCard() {
  const t = useWords();
  const news = useWorkingPlace();
  if (!news) return null;
  const inHq = news.hq === 'there', here = !inHq && news.current === null;
  const quiet = 'h-7 shrink-0 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground';
  return (
    <SettingsCard title={t('Working place')} lead={t('Where chats, terminals and files run. A server you reach with ssh can do the work while this app shows it.')} data-el="working-place-card">
      <ul className="divide-y divide-border border-y border-border">
        <li className="flex h-9 items-center text-sm">
          <button type="button" aria-pressed={here} onClick={() => askWorkingPlace('here')} className={`min-w-0 flex-1 truncate text-left ${here ? 'font-semibold' : ''}`}>{t('This computer')}</button>
        </li>
        {news.hq && (
          <li data-working-place-hq="" className="flex h-9 items-center text-sm">
            <button type="button" aria-pressed={inHq} onClick={() => askWorkingPlace('hq')} className={`min-w-0 flex-1 truncate text-left hover:underline ${inHq ? 'font-semibold' : ''}`}>{t('Headquarters')}</button>
          </li>
        )}
        {news.places.map((place) => (
          <li key={place.name} data-working-place={place.name} className="flex h-9 items-center gap-2 text-sm">
            <button type="button" aria-pressed={news.current === place.name} title={t('Work on {name}', { name: place.name })} onClick={() => askWorkingPlace('open', place.name)}
              className={`min-w-0 flex-1 truncate text-left hover:underline ${news.current === place.name ? 'font-semibold' : ''}`}>{place.name}</button>
            {place.linked && <span className="text-xs text-muted-foreground">{t('connected')}</span>}
            {place.linked && <button type="button" className={quiet} onClick={() => askWorkingPlace('end')}>{t('End the connection')}</button>}
            <button type="button" className={quiet} onClick={() => askWorkingPlace('remove', place.name)}>{t('Remove from the list')}</button>
          </li>
        ))}
      </ul>
      <button type="button" data-el="working-place-add" className="h-8 rounded-lg border border-border px-3 text-[13px] font-medium hover:bg-muted" onClick={() => askWorkingPlace('add')}>{t('Add a server…')}</button>
    </SettingsCard>
  );
}
