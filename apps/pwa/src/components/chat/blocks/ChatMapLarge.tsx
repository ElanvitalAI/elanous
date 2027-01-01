'use client';

import { useEffect, useId, useState } from 'react';
import { browserWidgetLine } from '@/lib/browser-activity';
import { useIsDesktopApp } from '../use-stage-link';
import { createPortal } from 'react-dom';
import type { ChatMapData } from '../../../../../../src/domains/chat-map';
import { placeName } from '@/lib/map-style';
import { useWords } from '@/lib/screen-words';
import { MapPicture } from './ChatMap';

// Cards announce ownership so a later map replaces the earlier one.
const MAP_OPEN = 'elanous-map-large-open';
const LARGE_MAP_HEIGHT = 480; // not-policy: comfortable map viewport in the side panel

export function ChatMapLarge({ map, picked, onPick, onClose }: {
  map: ChatMapData;
  picked: number | null;
  onPick: (pin: number) => void;
  onClose: () => void;
}) {
  const t = useWords();
  const id = useId();
  const desktop = useIsDesktopApp();
  const [navigation, setNavigation] = useState({ zoomDelta: 0, x: 0, y: 0 });
  useEffect(() => {
    if (!desktop) return undefined;
    console.log(browserWidgetLine('cover'));
    return () => { console.log(browserWidgetLine('uncover')); };
  }, [desktop]);
  useEffect(() => {
    const other = (event: Event) => { if ((event as CustomEvent<string>).detail !== id) onClose(); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener(MAP_OPEN, other);
    document.addEventListener('keydown', key);
    document.dispatchEvent(new CustomEvent(MAP_OPEN, { detail: id }));
    return () => { document.removeEventListener(MAP_OPEN, other); document.removeEventListener('keydown', key); };
  }, [id, onClose]);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <aside data-elanous-map-large="" role="dialog" aria-label={map.title || t('Map')} className="fixed inset-0 z-50 flex flex-col bg-background shadow-lg md:inset-y-0 md:left-auto md:w-[min(48rem,55vw)] md:border-l md:border-border">
      <header className="flex items-center gap-2 border-b border-border p-4">
        <strong className="flex-1">{map.title || t('Map')}</strong>
        <button type="button" onClick={onClose}>{t('Close map')}</button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="flex gap-2 p-2">
          <button type="button" onClick={() => setNavigation((n) => ({ ...n, zoomDelta: n.zoomDelta + 1 }))}>{t('Zoom in')}</button>
          <button type="button" onClick={() => setNavigation((n) => ({ ...n, zoomDelta: n.zoomDelta - 1 }))}>{t('Zoom out')}</button>
        </div>
        <MapPicture title={map.title} places={map.places} onPick={onPick} height={LARGE_MAP_HEIGHT} navigation={navigation} onPan={(x, y) => setNavigation((n) => ({ ...n, x: n.x + x, y: n.y + y }))} onZoom={(delta) => setNavigation((n) => ({ ...n, zoomDelta: n.zoomDelta + delta }))} />
        <div className="divide-y divide-border px-4">
          {map.places.map((place) => <button type="button" key={place.index} onClick={() => place.pinNumber !== null && onPick(place.pinNumber)} aria-pressed={picked !== null && picked === place.pinNumber} className="block w-full py-3 text-left aria-pressed:bg-muted">
            {place.pinNumber !== null && <span className="mr-3">{place.pinNumber}</span>}{placeName(place)}
            {place.address && <span className="block text-muted-foreground">{place.address}</span>}
            {place.note && <span className="block text-muted-foreground">{place.note}</span>}
          </button>)}
        </div>
      </div>
    </aside>, document.body,
  );
}
