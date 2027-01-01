'use client';

// DESKTOP-NOTICED-CROSS-PROJECT (0.4.6 P0) — Home's third panel: memory from one project that fits another one.
// Each suggestion = one sentence + one evidence line + Use / Show / Ignore (내부 문서 `DESKTOP-EXPERIENCE` §4).
// Use writes it into the target project's memory («What Elanous knows here»); Ignore is learned; Show opens the evidence.

import { useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { ProblemLine } from '@/components/shell/ProblemLine';
import { noticedEvidence, noticedHeadline, type HomeNoticed } from '@/lib/desktop-home';

export interface NoticedPanelProps {
  items: HomeNoticed[];
  /** null = the daemon has no suggestion source (older daemon) · false = the source could not be read. */
  source: string | null;
  ok: boolean;
  busy: string | null;
  error: string | null;
  /** Ids already added to the target's memory in this view (the card is gone on the next read). */
  used?: ReadonlySet<string>;
  onUse: (id: string) => void;
  onIgnore: (id: string) => void;
  /** Initially opened evidence ids (tests · scenes). */
  initiallyShown?: ReadonlySet<string>;
}

export function NoticedPanel({ items, source, ok, busy, error, used, onUse, onIgnore, initiallyShown }: NoticedPanelProps) {
  const t = useWords();
  const [shown, setShown] = useState<ReadonlySet<string>>(initiallyShown ?? new Set());
  const toggle = (id: string) => setShown((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  return (
    <section aria-label={t('Noticed across your projects')} data-elanous-home-noticed className="space-y-2">
      <h2 className="text-sm font-semibold">{t('Noticed across your projects')}</h2>
      {!ok ? <p className="text-sm text-muted-foreground">{t('Suggestions could not load.')}</p>
        : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t(source === null ? 'Nothing yet — this Elanous does not look across projects.' : 'Nothing noticed yet.')}
          </p>
        ) : (
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.id} data-elanous-home-noticed-card={item.id} className="rounded-lg border border-border bg-card p-4">
                <p className="text-sm font-medium">{noticedHeadline(item, t)}</p>
                <p className="mt-0.5 text-sm">{item.proposal}</p>
                <p data-elanous-noticed-evidence className="mt-0.5 text-xs text-muted-foreground">{noticedEvidence(item, t)}</p>
                {shown.has(item.id) && (
                  <blockquote data-elanous-noticed-excerpt className="mt-2 border-l-2 border-border pl-2 text-xs text-muted-foreground">{item.evidence.excerpt}</blockquote>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {used?.has(item.id) ? <span role="status" className="text-xs text-muted-foreground">{t('Added to {project}', { project: item.targetProject.name })}</span> : (
                    <button type="button" disabled={busy !== null || !item.targetProject.id} onClick={() => onUse(item.id)}
                      title={item.targetProject.id ? undefined : t('{project} is not an open project', { project: item.targetProject.name })}>{t('Use in {project}', { project: item.targetProject.name })}</button>
                  )}
                  <button type="button" aria-expanded={shown.has(item.id)} onClick={() => toggle(item.id)}>{t(shown.has(item.id) ? 'Hide' : 'Show')}</button>
                  <button type="button" disabled={busy !== null} onClick={() => onIgnore(item.id)}>{t('Ignore')}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      {error && <ProblemLine said="It could not be done. Try again." raw={error} />}
    </section>
  );
}
