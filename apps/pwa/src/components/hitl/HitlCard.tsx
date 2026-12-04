'use client';
// DESKTOP-HITL-CARD — the one decision card every desktop surface draws: inline on the asking Elan's tile (the stage —
// `<HitlCardFor organ node />`), in Work's Needs you column, and wherever an open decision is shown. Amber pulse while
// open (none with prefers-reduced-motion), the question, 2–3 option buttons with the default marked, the deadline.
// Answering writes the decision ledger (POST /v1/decisions/<id>/decide — the same door as Telegram and the phone), so
// every other surface closes and the Elan resumes. Product text is English.
import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import { decide } from '@/lib/decisions-api';
import { deadlineLabel, defaultChoice, hitlPagePolicy } from '@/lib/hitl-card';
import { closeHitlLocally, useHitlDecisionFor } from './hitl-store';

export interface HitlCardProps {
  /** The decision-ledger id (the same id on every surface). */
  readonly id: string;
  readonly question: string;
  readonly options: readonly { readonly key: string; readonly label: string }[];
  readonly defaultKey: string | null;
  readonly dueAt: string | null;
  readonly tier?: string | null;
  /** Where the card sits — only for the observation line. */
  readonly surface: 'tile' | 'work' | 'home';
  readonly compact?: boolean;
  readonly onAnswered?: (choice: string) => void;
}

export function HitlCard({ id, question, options, defaultKey, dueAt, tier, surface, compact = false, onAnswered }: HitlCardProps) {
  const { client } = useDaemon();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t); }, []);
  const due = deadlineLabel(dueAt, now);
  const overdue = due?.startsWith('Overdue') ?? false;
  const pulseMs = hitlPagePolicy().pulseMs;

  const answer = async (key: string) => {
    setBusy(key);
    setError(null);
    try {
      await decide(client, id, key);
      debugLog('hitl.answer', { decision: id, choice: key, surface });
      setDone(options.find((o) => o.key === key)?.label ?? key);
      closeHitlLocally(id);
      onAnswered?.(key);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message === 'decision cancelled' ? null : 'Could not send the answer. It may have been answered elsewhere.');
      debugLog('hitl.answer-failed', { decision: id, surface, reason: message.slice(0, 80) });
    } finally { setBusy(null); }
  };

  if (done) {
    return (
      <div data-elanous-hitl-card={id} data-state="answered" className="rounded-lg border border-border bg-card px-2.5 py-2 text-xs text-muted-foreground">
        You chose <span className="font-medium text-foreground">{done}</span> · the Elan continues
      </div>
    );
  }
  return (
    <div data-elanous-hitl-card={id} data-state="open" data-tier={tier ?? undefined} role="group" aria-label={`Decision: ${question}`}
      className={`relative rounded-lg border border-amber-500/70 bg-amber-500/10 ${compact ? 'px-2 py-1.5' : 'px-2.5 py-2'}`}>
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-lg ring-2 ring-amber-500/50 motion-safe:animate-pulse" style={{ animationDuration: `${pulseMs}ms` }} />
      <div className="flex items-start gap-1.5">
        <span aria-hidden className="mt-1 h-2 w-2 shrink-0 rounded-full bg-amber-500" />
        <p className={`min-w-0 flex-1 font-medium leading-snug ${compact ? 'text-xs' : 'text-[13px]'}`}>{question}</p>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button key={o.key} type="button" disabled={busy !== null} onClick={() => void answer(o.key)} data-elanous-hitl-option={o.key}
            className={`relative rounded-md border px-2 py-0.5 text-xs transition-colors disabled:opacity-60 ${o.key === defaultKey ? 'border-amber-600 bg-amber-500 font-medium text-black hover:bg-amber-400' : 'border-border bg-card hover:bg-muted'}`}
            title={o.key === defaultKey ? 'Default' : undefined}>
            {busy === o.key ? 'Sending…' : o.label}{o.key === defaultKey && busy !== o.key ? ' · default' : ''}
          </button>
        ))}
      </div>
      <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
        {due && <span className={overdue ? 'font-medium text-amber-700 dark:text-amber-400' : undefined}>{due}</span>}
        <span className="truncate" title={id}>{id}</span>
      </div>
      {error && <p role="alert" className="mt-1 text-[11px] text-destructive">{error}</p>}
    </div>
  );
}

/** The inline tile card: the open decision an Elan's unit waits on, or nothing (the stage tile embeds this). */
export function HitlCardFor({ organ, node, compact = true, onAnswered }: { organ: string; node: string; compact?: boolean; onAnswered?: (choice: string) => void }) {
  const d = useHitlDecisionFor(organ, node);
  if (!d) return null;
  return (
    <HitlCard id={d.id} question={d.title} options={d.options.map((o) => ({ key: o.id, label: o.label }))} defaultKey={defaultChoice(d)}
      dueAt={d.dueAt ?? null} tier={d.tier ?? null} surface="tile" compact={compact} {...(onAnswered ? { onAnswered } : {})} />
  );
}
