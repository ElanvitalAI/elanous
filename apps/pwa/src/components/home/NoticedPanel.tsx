'use client';

// DESKTOP-NOTICED-CROSS-PROJECT (0.4.6 P0) — Home's third panel: memory from one project that fits another one.
// Each suggestion = one sentence + one evidence line + Use / Show / Ignore (내부 문서 `DESKTOP-EXPERIENCE` §4).
// Use writes it into the target project's memory («What Elanous knows here»); Ignore is learned; Show opens the evidence.

import { useState } from 'react';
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
  const [shown, setShown] = useState<ReadonlySet<string>>(initiallyShown ?? new Set());
  const toggle = (id: string) => setShown((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  return (
    <section aria-label="Noticed across your projects" data-elanous-home-noticed>
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Noticed across your projects</h2>
      {!ok ? <p className="text-sm text-muted-foreground">Suggestions could not load.</p>
        : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {source === null ? 'Nothing yet — this Elanous does not look across projects.' : 'Nothing noticed yet.'}
          </p>
        ) : (
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.id} data-elanous-home-noticed-card={item.id} className="rounded-[10px] border border-border bg-card p-3">
                <p className="text-sm font-medium">{noticedHeadline(item)}</p>
                <p className="mt-0.5 text-sm">{item.proposal}</p>
                <p data-elanous-noticed-evidence className="mt-0.5 text-xs text-muted-foreground">{noticedEvidence(item)}</p>
                {shown.has(item.id) && (
                  <blockquote data-elanous-noticed-excerpt className="mt-2 border-l-2 border-border pl-2 text-xs text-muted-foreground">{item.evidence.excerpt}</blockquote>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {used?.has(item.id) ? <span role="status" className="text-xs text-muted-foreground">Added to {item.targetProject.name}</span> : (
                    <button type="button" disabled={busy !== null || !item.targetProject.id} onClick={() => onUse(item.id)}
                      title={item.targetProject.id ? undefined : `${item.targetProject.name} is not an open project`}
                      className="rounded-md border border-primary px-2.5 py-1 text-xs text-foreground disabled:opacity-40">Use in {item.targetProject.name}</button>
                  )}
                  <button type="button" aria-expanded={shown.has(item.id)} onClick={() => toggle(item.id)}
                    className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">{shown.has(item.id) ? 'Hide' : 'Show'}</button>
                  <button type="button" disabled={busy !== null} onClick={() => onIgnore(item.id)}
                    className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">Ignore</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
    </section>
  );
}
