'use client';

// RFC design loop §B — design directions as cards you can pick.
//
// Pure props, no react-query: the panel owns the mutation and passes `onPick`,
// so a test can drive a real click without a daemon.
//
// ⛔ Every colour on a card comes from the daemon's swatch — the panel never
//    invents one, so a system or theme edit shows up here without a second
//    place to update.

import { CheckCircle2 } from 'lucide-react';
import { useKorean, useWords } from '@/lib/screen-words';
import { DESIGN_SYSTEM_NAMES_KO } from '@/lib/words/design-system-names';
import type { DesignDirectionView } from '@/nexus/client';
import { groupDirections } from '@/nexus/hooks/use-design-check';
import { designComparisonCard } from '../workflows/alternatives';

export interface DirectionCardsProps {
  available: readonly DesignDirectionView[];
  declared: string | null;
  /** Writes the choice into DESIGN.md. Absent where there is no code to write it to. */
  onPick?: (id: string) => void;
  /** Starts a document in this look. */
  onStart?: (id: string) => void;
  /** The id being written right now — its button shows progress, all buttons wait. */
  pendingId: string | null;
  /** System ids that have an HTML preview. Cards outside this set show no Preview button. */
  previews?: ReadonlySet<string>;
  /** Opens the sandboxed preview for that id. */
  onPreview?: (id: string) => void;
  /** The page already has a heading for these cards. */
  untitled?: boolean;
}

export function DirectionCards({ available, declared, onPick, onStart, pendingId, previews, onPreview, untitled = false }: DirectionCardsProps) {
  const t = useWords(), { systems, themes } = groupDirections(available);
  return (
    <div className="space-y-4">
      {systems.length > 0 && (
        <CardGroup
          title={t('Design systems')}
          hint={t('colours, type and spacing for this folder')}
          items={systems}
          declared={declared}
          onPick={onPick}
          onStart={onStart}
          pendingId={pendingId}
          previews={previews}
          onPreview={onPreview}
          untitled={untitled}
        />
      )}
      {themes.length > 0 && (
        <CardGroup
          title={t('Terminal themes')}
          hint={t('one line in DESIGN.md')}
          items={themes}
          declared={declared}
          onPick={onPick}
          onStart={onStart}
          pendingId={pendingId}
          previews={previews}
          onPreview={onPreview}
          untitled={untitled}
        />
      )}
    </div>
  );
}

function CardGroup({
  title,
  hint,
  items,
  declared,
  onPick,
  onStart,
  pendingId,
  previews,
  onPreview,
  untitled,
}: {
  title: string;
  hint: string;
  items: readonly DesignDirectionView[];
  declared: string | null;
  onPick?: (id: string) => void;
  onStart?: (id: string) => void;
  pendingId: string | null;
  previews?: ReadonlySet<string>;
  onPreview?: (id: string) => void;
  untitled: boolean;
}) {
  const comparison = designComparisonCard(items.map((design) => ({ label: design.id, design })), null);
  const hasAlternatives = comparison.alternatives.length > 1;
  return (
    <section className="space-y-2" aria-label={title} data-el={hasAlternatives ? 'design.comparison' : undefined}>
      <h3 className={untitled ? 'sr-only' : 'flex items-baseline gap-2 text-xs font-medium text-muted-foreground'}>
        {title}
        <span className="font-normal">{items.length} · {hint}</span>
        {hasAlternatives && (
          <span data-el="design.comparison.verdict" className={comparison.badge === '미측정' ? 'hidden' : 'rounded border px-1'}>
            {comparison.badge}
          </span>
        )}
      </h3>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {comparison.alternatives.map(({ label, design: d }) => (
          <DirectionCard
            key={d.id}
            direction={d}
            chosen={d.id === declared}
            onPick={onPick && (() => onPick(comparison.pick(label).id))}
            onStart={onStart}
            pending={pendingId === d.id}
            busy={pendingId !== null}
            hasPreview={previews?.has(d.id) === true && onPreview !== undefined}
            onPreview={onPreview}
          />
        ))}
      </ul>
    </section>
  );
}

function DirectionCard({
  direction: d,
  chosen,
  onPick,
  onStart,
  pending,
  busy,
  hasPreview,
  onPreview,
}: {
  direction: DesignDirectionView;
  chosen: boolean;
  onPick?: (id: string) => void;
  onStart?: (id: string) => void;
  pending: boolean;
  busy: boolean;
  hasPreview: boolean;
  onPreview?: (id: string) => void;
}) {
  const t = useWords(), named = d.label ?? d.id, name = (useKorean() ? DESIGN_SYSTEM_NAMES_KO[named] : undefined) ?? named;
  const bg = d.swatch.bg ?? (d.isDark ? '#111111' : '#ffffff');
  const fg = d.swatch.fg ?? d.swatch.text;
  const fonts = d.typography?.display ?? d.typography?.body ?? null;
  return (
    <li
      data-direction={d.id}
      data-direction-id={d.id}
      data-state={chosen ? 'selected' : 'available'}
      className={`flex flex-col gap-3 rounded-lg border bg-card p-4 text-sm transition-colors ${chosen ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:border-primary/50'}`}
    >
      <div className="flex items-center gap-1.5" aria-hidden>
        {[bg, fg, d.swatch.accent].map((colour, i) => (
          <span
            key={i}
            className="h-5 w-5 rounded-full border"
            style={{ backgroundColor: colour, borderColor: d.swatch.muted }}
          />
        ))}
        {d.category && (
          <span className="ml-auto truncate text-[11px] text-muted-foreground">{t(d.category)}</span>
        )}
      </div>
      <div className="min-w-0">
        <p className="truncate font-medium">{name}</p>
        {fonts && <p className="truncate text-xs text-muted-foreground">{fonts}</p>}
        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{t(d.mood)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onStart && (
          <button
            type="button"
            data-el="design.home.themes.start"
            disabled={busy}
            onClick={() => onStart(d.id)}
            className="h-7 self-start rounded-lg border border-input bg-card px-2.5 text-[13px] font-medium hover:bg-muted disabled:opacity-50"
            aria-label={`${t('Start in this look')} ${name}`}
          >
            {t('Start in this look')}
          </button>
        )}
        {hasPreview && (
          <button
            type="button"
            onClick={() => onPreview?.(d.id)}
            className="h-7 self-start rounded-lg border border-input bg-card px-2.5 text-[13px] font-medium hover:bg-muted"
            aria-label={`${t('Preview')} ${name}`}
          >
            {t('Preview')}
          </button>
        )}
        {chosen ? (
          <span role="status" className="inline-flex items-center gap-1 text-xs font-medium text-primary">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
            {t('Selected')}
          </span>
        ) : onPick && (
          <button
            type="button"
            disabled={busy}
            aria-pressed={false}
            onClick={() => onPick(d.id)}
            className="h-7 self-start rounded-lg border border-input bg-card px-2.5 text-[13px] font-medium hover:bg-muted disabled:opacity-50"
            aria-label={`${t('Select')} ${name}`}
          >
            {pending ? t('Selecting…') : t('Select')}
          </button>
        )}
      </div>
    </li>
  );
}
