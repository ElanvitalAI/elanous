'use client';

// MAP-CARD-IN-THE-CHAT — the one map of the chat: a ```map block is a small map with numbered pins and the same numbers in a list.
// The map is plain pictures (tiles) of the source named in graphs/policies/chat-map.yaml; nothing is loaded as a program. The list
// never waits for the map. No place name and no position goes into a log.
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CHAT_MAP_ATTRIBUTION,
  CHAT_MAP_ATTRIBUTION_URL,
  CHAT_MAP_TILE_PX,
  computeMapView,
  readMapBlock,
  type ChatMapKind,
  type ChatMapPlace,
} from '../../../../../../src/domains/chat-map';
import { mapLink, type MapProvider } from '../../../../../../src/domains/map-links';
import { usePageDark } from '@/lib/draw/page-dark';
import { chatMapStyle, placeName } from '@/lib/map-style';
import { useWords } from '@/lib/screen-words';
import { AnswerArriving, AnswerStopped } from './ChatDiagram';
import { ChatMapLarge } from './ChatMapLarge';

const MAP_HEIGHT = 208;
const FIRST_WIDTH = 512; // until the card is measured

const PIN = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-foreground text-xs font-semibold text-background';

function kindLabelKey(kind: ChatMapKind): string {
  if (kind === 'route') return 'Route';
  if (kind === 'area') return 'Area';
  return 'Places';
}

export function MapPicture({ title, places, onPick, onOpen, height = MAP_HEIGHT, navigation, onPan, onZoom }: { title: string; places: readonly ChatMapPlace[]; onPick?: (pin: number) => void; onOpen?: () => void; height?: number; navigation?: { zoomDelta: number; x: number; y: number }; onPan?: (x: number, y: number) => void; onZoom?: (delta: number) => void }) {
  const t = useWords();
  const dark = usePageDark();
  const style = chatMapStyle(dark ? 'dark' : 'light');
  const box = useRef<HTMLDivElement | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [width, setWidth] = useState(FIRST_WIDTH);
  const [attempt, setAttempt] = useState(0);
  const [arrived, setArrived] = useState(false);
  const [missing, setMissing] = useState(false);
  const view = useMemo(() => computeMapView(places, width, height, navigation), [places, width, height, navigation]);

  useEffect(() => {
    const node = box.current;
    if (!node || typeof ResizeObserver !== 'function') return undefined;
    const watch = new ResizeObserver(() => { if (node.clientWidth > 0) setWidth(node.clientWidth); });
    watch.observe(node);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (!view || arrived || missing) return undefined;
    // source: 내부 문서 `MANUAL-chat-map-tiles`
    // wait-reason: allow a slow picture supplier a few seconds before reporting missing ground.
    const timer = setTimeout(() => setMissing(true), 3000); // not-policy: presentation deadline, not a supplier guarantee
    return () => clearTimeout(timer);
  }, [view, arrived, missing, attempt]);

  // Asked again when the browser says the connection is back, not by a clock.
  useEffect(() => {
    if (!missing) return undefined;
    const again = () => { setMissing(false); setAttempt((n) => n + 1); };
    globalThis.addEventListener('online', again);
    return () => globalThis.removeEventListener('online', again);
  }, [missing]);

  useEffect(() => {
    const node = box.current;
    if (!node || !onPan || !onZoom) return undefined;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey) onZoom(event.deltaY < 0 ? 1 : -1);
      else onPan(-event.deltaX, -event.deltaY);
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [onPan, onZoom, view]);

  if (!view) return null;
  const nothing = missing && !arrived;
  return (
    <>
      <div
        ref={box}
        onClick={onOpen}
        onPointerDown={(event) => { if (onPan && event.target === event.currentTarget) { pointer.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); } }}
        onPointerMove={(event) => { if (pointer.current && onPan) { onPan(event.clientX - pointer.current.x, event.clientY - pointer.current.y); pointer.current = { x: event.clientX, y: event.clientY }; } }}
        onPointerUp={() => { pointer.current = null; }}
        onPointerCancel={() => { pointer.current = null; }}
        data-elanous-map-viewport=""
        data-elanous-map-zoom={String(view.zoom)}
        data-elanous-map-ground={arrived ? 'arrived' : missing ? 'missing' : 'asked'}
        role="group"
        aria-label={title ? t('Map of {title}', { title }) : t('Map')}
        style={{ height, backgroundColor: style.colors.ground }}
        className="relative w-full overflow-hidden border-b border-border bg-muted"
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ opacity: style.tileOpacity }}>
          {view.tiles.map((tile) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={`${attempt}:${tile.key}`}
              data-elanous-map-tile=""
              src={tile.url}
              alt=""
              loading="lazy"
              draggable={false}
              // The source answers only pages that say their address (its terms, 3.1).
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => setArrived(true)}
              onError={(event) => { (event.currentTarget as HTMLElement | undefined)?.style?.setProperty('visibility', 'hidden'); setMissing(true); }}
              style={{ left: tile.left, top: tile.top, width: CHAT_MAP_TILE_PX, height: CHAT_MAP_TILE_PX, maxWidth: 'none', filter: style.tileFilter }}
              className="absolute m-0 select-none"
            />
          ))}
        </div>
        {view.pins.map((pin) => (
          <button
            type="button"
            onClick={() => onPick?.(pin.pinNumber)}
            key={pin.pinNumber}
            data-elanous-map-pin={String(pin.pinNumber)}
            aria-label={t('Pin {number}: {name}', { number: pin.pinNumber, name: placeName(pin) })}
            className={`${PIN} absolute -translate-x-1/2 -translate-y-1/2 ring-2 ring-background`}
            style={{ left: pin.left, top: pin.top, backgroundColor: style.colors.stations, color: style.colors.ground }}
          >
            {pin.pinNumber}
          </button>
        ))}
        <a
          data-elanous-map-attribution=""
          href={CHAT_MAP_ATTRIBUTION_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="absolute right-0 bottom-0 bg-background px-1.5 py-0.5 text-xs text-muted-foreground"
        >
          {CHAT_MAP_ATTRIBUTION}
        </a>
      </div>
      {nothing && (
        <p data-elanous-map-missing="" role="status" className="m-0 px-4 pt-3 text-sm text-muted-foreground">
          {t('The map picture did not arrive. The list below is complete.')}
        </p>
      )}
    </>
  );
}

function PlaceSource({ source }: { source: string }) {
  const t = useWords();
  let page: URL | null = null;
  try { page = new URL(source); } catch { /* a name, not an address */ }
  if (page?.protocol !== 'https:' && page?.protocol !== 'http:') return <>{t('Source: {source}', { source })}</>;
  return <a href={page.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{t('Source: {source}', { source: page.hostname })}</a>;
}

const MAP_CHOICE_KEY = 'chat-map-provider';
const providers: MapProvider[] = ['kakao', 'naver', 'apple'];

function MapActions({ place }: { place: ChatMapPlace }) {
  const t = useWords();
  const [choice, setChoice] = useState<MapProvider>('kakao');
  const [other, setOther] = useState(false);
  const [copied, setCopied] = useState(false);
  const [android, setAndroid] = useState(false);
  useEffect(() => {
    setAndroid(/Android/i.test(navigator.userAgent));
    try {
      const saved = localStorage.getItem(MAP_CHOICE_KEY);
      if (providers.includes(saved as MapProvider)) setChoice(saved as MapProvider);
    } catch { /* storage may be unavailable */ }
  }, []);
  const label = (provider: MapProvider) => t(provider === 'kakao' ? 'Open in Kakao Map' : provider === 'naver' ? 'Open in Naver Map' : 'Open in Apple Maps');
  const remember = (provider: MapProvider) => {
    setChoice(provider);
    try { localStorage.setItem(MAP_CHOICE_KEY, provider); } catch { /* storage may be unavailable */ }
  };
  const link = (provider: MapProvider) => (
    <a key={provider} href={mapLink(provider, place, android)} target="_blank" rel="noopener noreferrer"
      onClick={() => remember(provider)} className="inline-flex min-h-8 items-center rounded-md border border-border px-3 text-xs">
      {label(provider)}
    </a>
  );
  return <div className="mt-2 flex flex-wrap items-center gap-2" data-elanous-map-actions="">
    {link(choice)}
    <button type="button" onClick={() => setOther(!other)} aria-expanded={other} className="min-h-8 rounded-md border border-border px-3 text-xs">{t('Other maps')}</button>
    {other && <>{providers.filter((provider) => provider !== choice).map(link)}
      {place.address && <button type="button" className="min-h-8 rounded-md border border-border px-3 text-xs" onClick={() => {
        void navigator.clipboard?.writeText(place.address).then(() => setCopied(true)).catch(() => setCopied(false));
      }}>{t('Copy address')}</button>}
      {copied && <span role="status" className="text-xs">{t('Address copied')}</span>}
    </>}
  </div>;
}

export function ChatMap({ text, code }: { text: string; code?: ReactNode }) {
  const t = useWords();
  const [large, setLarge] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const closeLarge = useCallback(() => setLarge(false), []);
  const arriving = useContext(AnswerArriving);
  const stopped = useContext(AnswerStopped);
  const stillWriting = arriving && !stopped;
  const read = useMemo(() => (stillWriting ? null : readMapBlock(text)), [stillWriting, text]);

  if (!read) {
    return (
      <div
        data-elanous-chat-map="waiting"
        className="not-prose my-2 rounded-[10px] border border-border bg-card px-4 py-3 text-xs text-muted-foreground"
      >
        {t('The map is being written. It shows here when all of it is there.')}
      </div>
    );
  }

  if (!read.ok) {
    if (read.fallbackPlaces.length === 0 && code) return <>{code}</>;
    return (
      <div
        data-elanous-chat-map="fallback"
        className="not-prose my-2 rounded-[10px] border border-border bg-card p-4 text-sm text-foreground"
      >
        {read.title && <h3 className="mb-1 text-sm font-semibold text-foreground">{read.title}</h3>}
        <p className="mb-2 text-xs text-muted-foreground">{t('Could not show the map. Showing the list instead.')}</p>
        <ul data-elanous-map-list="" className="flex flex-col gap-2">
          {read.fallbackPlaces.map((place, index) => (
            <li key={index} data-elanous-map-row="" className="flex flex-col gap-0.5 text-sm">
              <span className="font-medium text-foreground">{placeName(place)}</span>
              {place.address && <span className="text-xs text-muted-foreground">{place.address}</span>}
              {place.note && <span className="text-xs text-muted-foreground">{place.note}</span>}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const { map } = read;
  const pinned = map.places.some((place) => place.pinNumber !== null);
  return (
    <section
      data-elanous-chat-map="card"
      data-elanous-map-kind={map.kind}
      className="not-prose my-2 overflow-hidden rounded-[10px] border border-border bg-card text-foreground"
    >
      <div role="heading" aria-level={3} className="border-b border-border px-4 py-2.5 text-sm font-semibold">{map.title || t(kindLabelKey(map.kind))}</div>
      {pinned && <>
        <button type="button" onClick={() => setLarge(true)} className="w-full text-left px-4 py-2 text-sm underline">{t('Open map large')}</button>
        <MapPicture title={map.title} places={map.places} onOpen={() => setLarge(true)} onPick={(pin) => { setPicked(pin); setLarge(true); }} />
        {large && <ChatMapLarge map={map} picked={picked} onPick={setPicked} onClose={closeLarge} />}
      </>}
      <div role="list" data-elanous-map-list="" className="flex flex-col divide-y divide-border px-4 py-1">
        {map.places.map((place) => (
          <div
            role="listitem"
            key={place.index}
            data-elanous-map-row=""
            data-elanous-map-row-pin={place.pinNumber !== null ? String(place.pinNumber) : ''}
            className={`flex items-start gap-3 py-3 ${picked === place.pinNumber && picked !== null ? "bg-muted" : ""}`}
          >
            {place.pinNumber !== null
              ? <span className={PIN}>{place.pinNumber}</span>
              : <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border text-xs text-muted-foreground">–</span>}
            <div className="min-w-0 flex-1 text-sm">
              <div className="font-medium">{placeName(place)}</div>
              {place.address && <div className="text-muted-foreground">{place.address}</div>}
              {place.note && <div className="text-muted-foreground">{place.note}</div>}
              <MapActions place={place} />
              <div className="text-xs text-muted-foreground">
                {place.source && <PlaceSource source={place.source} />}
                {place.pinNumber === null && <span data-elanous-map-no-pin="">
                  {place.source ? ' · ' : ''}{t(place.source ? 'Position not known, so it is not on the map' : 'No source, so it is not on the map')}
                </span>}
              </div>
            </div>
          </div>
        ))}
        {map.overflowCount > 0 && (
          <div role="listitem" data-elanous-map-overflow="" className="py-3 text-sm text-muted-foreground">
            {t('+{count} more places', { count: map.overflowCount })}
          </div>
        )}
      </div>
      {map.kind === 'route' && <p className="m-0 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">{t('Open each place separately; the full route is not sent.')}</p>}
      {pinned && <p className="m-0 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
        {t('Positions are as the sources give them; they were not checked.')}
      </p>}
    </section>
  );
}
