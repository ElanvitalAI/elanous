'use client';

// DESKTOP-CHAT-RICH-WIDGETS round 2 — the shared capture pieces: CaptureCrop (only the key region of a screenshot; one
// click shows the whole capture), ValueChips (price · date · number · text — click copies; a table chip opens the rows as
// a sheet), SourceLine (where it was read). FoundValuesCard = the three together for any tool result that carries
// structured values; the in-chat browser card (DESKTOP-SIMPLE-MODE) uses the pieces inside its own card. One renderer for
// web and desktop. Product text is English.

import { useState, type CSSProperties } from 'react';
import { cropStyle, CHIPS_SHOWN, keyRegion, sourceWords, type FoundSource, type FoundValues, type ValueChip } from '@/lib/found-values';
import { SheetWidget } from './SheetWidget';

const KIND_MARK: Record<ValueChip['kind'], string> = { price: 'Price', date: 'Date', number: 'Number', table: 'Table', text: 'Value' };

/** Only the key region of a capture (or its top strip when no value says where it was read); «Show the whole capture» is
 *  the explicit click for the full picture. The region is worked out against the picture's real size (from the tool, or
 *  read once the picture loads) so it never reaches past the capture's edges. */
export function CaptureCrop({ src, chips, width, height, alt }: { src: string; chips: readonly ValueChip[]; width?: number; height?: number; alt: string }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(width && height ? { w: width, h: height } : null);
  const [whole, setWhole] = useState(false);
  const crop = size ? keyRegion(chips, { width: size.w, height: size.h }) : null;
  const style = crop && size ? cropStyle(crop, size.w) : null;
  const onLoad = (img: HTMLImageElement) => { if (!size && img.naturalWidth && img.naturalHeight) setSize({ w: img.naturalWidth, h: img.naturalHeight }); };
  return (
    <div data-elanous-capture-crop={whole ? 'whole' : style ? 'region' : 'top'} className="border-b border-border bg-muted/30">
      {style && !whole ? (
        <div className="relative w-full overflow-hidden" style={style.frame as CSSProperties}>
          <img src={src} alt={alt} className="absolute max-w-none" style={style.image as CSSProperties} />
        </div>
      ) : (
        <img src={src} alt={alt} className={whole ? 'block w-full' : 'block max-h-40 w-full object-cover object-top'}
          onLoad={(e) => onLoad(e.currentTarget)} />
      )}
      <button type="button" data-elanous-capture-whole="" onClick={() => setWhole(!whole)}
        className="w-full px-2 py-0.5 text-left text-[11px] text-muted-foreground underline underline-offset-2">
        {whole ? (style ? 'Show the key region' : 'Show less') : 'Show the whole capture'}
      </button>
    </div>
  );
}

export function ValueChips({ chips }: { chips: readonly ValueChip[] }) {
  const [more, setMore] = useState(false);
  const [copied, setCopied] = useState<{ i: number; ok: boolean } | null>(null);
  const [table, setTable] = useState<number | null>(null);
  const shown = more ? chips : chips.slice(0, CHIPS_SHOWN);
  const copy = async (i: number, value: string) => {
    // «Copied» only when the clipboard took it; no clipboard (or a refusal) says so instead.
    const done = await (navigator.clipboard?.writeText(value).then(() => true, () => false) ?? Promise.resolve(false));
    setCopied({ i, ok: done });
    setTimeout(() => setCopied(null), 1200);
  };
  const open = table !== null ? chips[table] : undefined;
  return (
    <div data-elanous-value-chips={chips.length}>
      <div className="flex flex-wrap gap-1.5 px-2.5 py-1.5">
        {shown.map((c, i) => (
          <button key={i} type="button" data-elanous-value-chip={c.kind}
            onClick={() => (c.kind === 'table' ? setTable(table === i ? null : i) : void copy(i, c.value))}
            title={c.kind === 'table' ? 'Show the rows' : 'Copy'}
            aria-expanded={c.kind === 'table' ? table === i : undefined}
            className="inline-flex max-w-full items-baseline gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-xs">
            <span className="shrink-0 text-[10px] text-muted-foreground">{c.label ?? KIND_MARK[c.kind]}</span>
            <span className="truncate font-semibold tabular-nums text-foreground">{copied?.i === i ? (copied.ok ? 'Copied' : 'Copy failed') : c.value}</span>
          </button>
        ))}
        {chips.length > CHIPS_SHOWN && (
          <button type="button" onClick={() => setMore(!more)} className="text-xs text-muted-foreground underline underline-offset-2">
            {more ? 'Fewer' : `+${chips.length - CHIPS_SHOWN} more`}
          </button>
        )}
      </div>
      {open?.rows && (
        <div data-elanous-value-table="" className="px-2.5 pb-1.5">
          <SheetWidget text={open.rows.map((r) => r.map((c) => c.replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')} source="tsv"
            name={`${open.label ?? 'table'}.tsv`} />
        </div>
      )}
    </div>
  );
}

export function SourceLine({ source }: { source: FoundSource }) {
  const { title, host } = sourceWords(source);
  return (
    <div data-elanous-found-source={host} className="flex min-w-0 items-baseline gap-1.5 px-2.5 py-1 text-[11px] text-muted-foreground">
      <span className="shrink-0">Source:</span>
      <a href={source.url} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate underline underline-offset-2">{title}</a>
      {title !== host && <span className="shrink-0">· {host}</span>}
    </div>
  );
}

/** Values a tool read off a page: the crop of where they were, the chips, the source. */
export function FoundValuesCard({ found }: { found: FoundValues }) {
  return (
    <div data-elanous-found-values="" className="my-1 w-full max-w-md overflow-hidden rounded-lg border border-border bg-card text-xs not-prose">
      {found.capture && (
        <CaptureCrop src={found.capture.src} chips={found.chips} {...(found.capture.width ? { width: found.capture.width } : {})}
          {...(found.capture.height ? { height: found.capture.height } : {})}
          alt={found.source?.title ? `Capture of ${found.source.title}` : 'Capture of the page'} />
      )}
      <ValueChips chips={found.chips} />
      {found.source && <div className="border-t border-border"><SourceLine source={found.source} /></div>}
    </div>
  );
}
