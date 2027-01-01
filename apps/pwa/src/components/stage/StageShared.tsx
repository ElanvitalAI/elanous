'use client';

// DESKTOP-STAGE-ON-PANES — shared stage UX components rendered by ElanStage, CopilotView, and TerminalPaneGrid
// from the same copilot view model (src/copilot/copilot-view.ts).

import { useState, type ReactNode } from 'react';
import { StatusDot } from '@/components/home/StatusDot';
import type { StatusWord } from '@/lib/desktop-home';
import {
  answerNote,
  BODY_LABEL,
  type CopilotAsk,
  type CopilotDoneWhenRow,
  type CopilotHandoff,
  type CopilotMemberState,
  type CopilotShelfItem,
} from '../../../../../src/copilot/copilot-view';
import type { CopilotBodyId } from '../../../../../src/copilot/event-schema';
import { useWords } from '@/lib/screen-words';
import type { CopilotSource } from '@/lib/copilot-source';

export type StageBadgeTone = 'neutral' | 'accent' | 'warn' | 'bad' | 'good';

export function StageBadge({
  children,
  title,
  tone = 'neutral',
  kind,
  attrName,
  attrValue,
}: {
  children: ReactNode;
  title?: string;
  tone?: StageBadgeTone;
  kind?: string;
  attrName?: string;
  attrValue?: string;
}) {
  const colors: Record<StageBadgeTone, string> = {
    neutral: 'border-border bg-background/80 text-muted-foreground',
    accent: 'border-primary/40 bg-primary/10 text-primary',
    warn: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
    bad: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
    good: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  };
  const extra = attrName && attrValue !== undefined ? { [attrName]: attrValue } : {};
  return (
    <span
      title={title}
      data-stage-badge={kind}
      {...extra}
      className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0 text-[11px] leading-4 ${colors[tone]}`}
    >
      {children}
    </span>
  );
}

export function memberStateWord(state: CopilotMemberState): string {
  switch (state) {
    case 'running': return 'Working';
    case 'needs-you': return 'Needs you';
    case 'done': return 'Done';
    case 'failed': return 'Failed';
    default: return 'Idle';
  }
}

export function memberStatusTone(state: CopilotMemberState): StatusWord {
  switch (state) {
    case 'running': return 'running';
    case 'needs-you': return 'need';
    case 'failed': return 'need';
    case 'done': return 'ok';
    default: return 'idle';
  }
}

export function memberBadgeTone(state: CopilotMemberState): StageBadgeTone {
  switch (state) {
    case 'running': return 'accent';
    case 'needs-you': return 'warn';
    case 'failed': return 'bad';
    case 'done': return 'good';
    default: return 'neutral';
  }
}

/** Shared `role · brain · state` member badge worn by panes and stage tiles. */
export function StageMemberBadge({
  body,
  role,
  brain,
  state,
  stateLabel,
  dotStatus,
  badgeTone,
}: {
  body: string;
  role: string;
  brain: string;
  state: string;
  stateLabel: string;
  dotStatus: StatusWord;
  badgeTone: StageBadgeTone;
}) {
  return (
    <span
      data-stage-member-badge={body}
      data-stage-role={role}
      data-stage-brain={brain}
      data-stage-state={state}
      className="inline-flex min-w-0 items-center gap-1"
    >
      <StatusDot status={dotStatus} label={stateLabel} />
      <StageBadge kind="role" tone="neutral" title={`Role: ${role}`} attrName="data-stage-badge-role" attrValue={role}>
        {role}
      </StageBadge>
      <StageBadge kind="brain" tone="accent" title={`Brain: ${brain}`} attrName="data-stage-badge-brain" attrValue={brain}>
        {brain}
      </StageBadge>
      <StageBadge kind="state" tone={badgeTone} title={`State: ${stateLabel}`} attrName="data-stage-badge-state" attrValue={state}>
        {stateLabel}
      </StageBadge>
    </span>
  );
}

/** Speech / handoff bubble shown on a pane or stage tile from the latest stream message. */
export function StageSpeechBubble({
  body,
  kind,
  text,
}: {
  body: string;
  kind: string;
  text: string;
}) {
  const short = text.length > 140 ? `${text.slice(0, 140)}…` : text;
  return (
    <div
      data-stage-speech-bubble={body}
      data-speech-kind={kind}
      className="flex items-start gap-1.5 rounded-md border border-primary/25 bg-primary/5 px-2 py-1 text-[11px] text-foreground shadow-sm"
    >
      <StageBadge kind="speech" tone={kind === 'handoff' ? 'accent' : kind === 'steer' ? 'warn' : 'neutral'}>
        {kind}
      </StageBadge>
      <span className="min-w-0 flex-1 truncate" title={text}>{short}</span>
    </div>
  );
}

export interface StagePaneRect {
  readonly id: string;
  readonly body: CopilotBodyId | null;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** SVG overlay drawing curved handoff arrows and labels between panes from normalized split rects. */
export function StageHandoffArrows({
  handoffs,
  panes,
}: {
  handoffs: readonly CopilotHandoff[];
  panes: readonly StagePaneRect[];
}) {
  const byBody = new Map<CopilotBodyId, StagePaneRect>();
  for (const pane of panes) {
    if (pane.body && !byBody.has(pane.body)) byBody.set(pane.body, pane);
  }
  const seenEdges = new Set<string>();
  const arrows: Array<{
    key: string;
    handoff: CopilotHandoff;
    from: CopilotBodyId;
    to: CopilotBodyId;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    cx: number;
    cy: number;
    mx: number;
    my: number;
  }> = [];

  for (const h of handoffs) {
    if (!h.fromBody || h.fromBody === h.toBody) continue;
    const edgeKey = `${h.fromBody}->${h.toBody}`;
    if (seenEdges.has(edgeKey)) continue;
    const fromRect = byBody.get(h.fromBody);
    const toRect = byBody.get(h.toBody);
    if (!fromRect || !toRect) continue;
    seenEdges.add(edgeKey);
    const fx = (fromRect.x + fromRect.w * 0.5) * 100;
    const fy = (fromRect.y + fromRect.h * 0.5) * 100;
    const tx = (toRect.x + toRect.w * 0.5) * 100;
    const ty = (toRect.y + toRect.h * 0.5) * 100;
    const dx = tx - fx;
    const dy = ty - fy;
    const dist = Math.hypot(dx, dy) || 1;
    const pull = Math.min(8, dist * 0.18);
    const x1 = fx + (dx / dist) * pull;
    const y1 = fy + (dy / dist) * pull;
    const x2 = tx - (dx / dist) * pull;
    const y2 = ty - (dy / dist) * pull;
    const cx = (x1 + x2) / 2 - (dy / dist) * 6;
    const cy = (y1 + y2) / 2 + (dx / dist) * 6;
    const mx = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
    const my = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
    arrows.push({ key: edgeKey, handoff: h, from: h.fromBody, to: h.toBody, x1, y1, x2, y2, cx, cy, mx, my });
  }

  if (arrows.length === 0) return null;

  return (
    <div
      aria-label="Handoff arrows between panes"
      data-stage-handoff-layer={arrows.length}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full">
        <defs>
          <marker id="stage-handoff-arrowhead" markerWidth="4" markerHeight="4" refX="3.2" refY="2" orient="auto">
            <path d="M0,0.4 L3.6,2 L0,3.6 Z" fill="var(--status-running, #2563eb)" />
          </marker>
        </defs>
        {arrows.map((a) => (
          <path
            key={a.key}
            data-stage-handoff-arrow={a.key}
            data-from={a.from}
            data-to={a.to}
            data-part={a.handoff.part}
            data-kind={a.handoff.kind}
            d={`M ${a.x1.toFixed(2)} ${a.y1.toFixed(2)} Q ${a.cx.toFixed(2)} ${a.cy.toFixed(2)} ${a.x2.toFixed(2)} ${a.y2.toFixed(2)}`}
            fill="none"
            stroke="var(--status-running, #2563eb)"
            strokeWidth="0.65"
            strokeDasharray={a.handoff.kind === 'reassign' ? '1.8 1.2' : undefined}
            strokeOpacity="0.88"
            markerEnd="url(#stage-handoff-arrowhead)"
          />
        ))}
      </svg>
      {arrows.map((a) => (
        <div
          key={`label-${a.key}`}
          data-stage-handoff-label={a.key}
          data-part={a.handoff.part}
          style={{ left: `${a.mx.toFixed(2)}%`, top: `${a.my.toFixed(2)}%`, transform: 'translate(-50%, -50%)' }}
          className="absolute rounded-full border border-primary/40 bg-background/95 px-2 py-0.5 text-[11px] font-medium text-foreground shadow-sm"
        >
          {BODY_LABEL[a.from]} → {BODY_LABEL[a.to]} · {a.handoff.part}
        </div>
      ))}
    </div>
  );
}

/** Goal-based organ frame grouping the panes / tiles participating in one goal. */
export function StageOrganFrame({
  runId,
  goal,
  deliverable,
  memberCount,
  state,
  headerRight,
  children,
}: {
  runId: string;
  goal: string;
  deliverable?: string | null;
  memberCount: number;
  state: 'live' | 'done' | 'needs-you' | 'failed';
  headerRight?: ReactNode;
  children: ReactNode;
}) {
  const borderColor =
    state === 'done'
      ? 'border-emerald-500/45'
      : state === 'needs-you' || state === 'failed'
        ? 'border-amber-500/50'
        : 'border-primary/45';
  return (
    <section
      aria-label={`Goal organ · ${goal}`}
      data-stage-organ-frame={runId}
      data-goal={goal}
      data-organ-state={state}
      className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border-2 ${borderColor} bg-background`}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/35 px-2.5 py-1.5 text-xs">
        <StageBadge kind="organ" tone={state === 'done' ? 'good' : state === 'live' ? 'accent' : 'warn'}>
          Organ
        </StageBadge>
        <span className="min-w-0 truncate font-medium text-foreground" data-stage-organ-goal>{goal}</span>
        {deliverable && (
          <span className="hidden truncate text-[11px] text-muted-foreground md:inline">· {deliverable}</span>
        )}
        <span className="shrink-0 text-[11px] text-muted-foreground" data-stage-organ-members>
          {memberCount} {memberCount === 1 ? 'pane' : 'panes'}
        </span>
        {headerRight && <div className="ml-auto flex min-w-0 items-center gap-2">{headerRight}</div>}
      </header>
      {children}
    </section>
  );
}

/** Shared progress / done-when meter used by both CopilotView and TerminalPaneGrid. */
export function StageProgressMeter({
  doneWhen,
  progress,
  compact = false,
}: {
  doneWhen: readonly CopilotDoneWhenRow[];
  progress: { readonly done: number; readonly total: number };
  compact?: boolean;
}) {
  const pct = progress.total ? (100 * progress.done) / progress.total : 0;
  if (compact) {
    return (
      <div
        data-stage-progress-meter
        data-progress-done={progress.done}
        data-progress-total={progress.total}
        className="flex items-center gap-2 text-[11px]"
      >
        <span className="shrink-0 font-medium text-foreground" data-elanous-copilot-progress>
          {progress.done} of {progress.total} checks pass
        </span>
        <div className="h-1.5 w-24 overflow-hidden rounded bg-muted" aria-hidden="true">
          <div className="h-full transition-all" style={{ width: `${pct}%`, background: 'var(--status-ok)' }} />
        </div>
        {doneWhen.length > 0 && (
          <ul className="hidden flex-wrap items-center gap-1 lg:flex">
            {doneWhen.map((d) => (
              <li
                key={d.id}
                title={d.detail ?? d.label}
                data-elanous-copilot-check={d.ok === null ? 'open' : d.ok ? 'pass' : 'fail'}
                data-stage-check-id={d.id}
                className="inline-flex items-center gap-1 rounded border border-border bg-background/80 px-1.5 py-0 text-[11px]"
              >
                <span style={{ color: d.ok === false ? 'var(--status-need)' : d.ok ? 'var(--status-ok)' : undefined }}>
                  {d.ok === null ? '○' : d.ok ? '✓' : '✗'}
                </span>
                <span className="max-w-[10rem] truncate">{d.label}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <section aria-label="Done when" data-elanous-copilot-donewhen data-stage-progress-meter data-progress-done={progress.done} data-progress-total={progress.total}>
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="text-sm font-medium">Done when</h2>
        <span className="text-xs text-muted-foreground" data-elanous-copilot-progress>
          {progress.done} of {progress.total} checks pass
        </span>
      </div>
      <div className="mb-2 h-1.5 overflow-hidden rounded bg-muted" aria-hidden="true">
        <div className="h-full transition-all" style={{ width: `${pct}%`, background: 'var(--status-ok)' }} />
      </div>
      <ul className="space-y-1 text-sm">
        {doneWhen.map((d) => (
          <li key={d.id} className="flex gap-2" data-elanous-copilot-check={d.ok === null ? 'open' : d.ok ? 'pass' : 'fail'} data-stage-check-id={d.id}>
            <span aria-hidden="true" className="w-4 shrink-0" style={{ color: d.ok === false ? 'var(--status-need)' : d.ok ? 'var(--status-ok)' : undefined }}>
              {d.ok === null ? '○' : d.ok ? '✓' : '✗'}
            </span>
            <span className="min-w-0 flex-1">
              {d.label}
              {d.ok === false && d.detail && <span className="block text-xs text-muted-foreground">{d.detail}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Shared results-shelf artifact chips docked under the pane grid or stage. */
export function StageResultsShelf({
  items,
  onSelect,
}: {
  items: readonly CopilotShelfItem[];
  onSelect?: (item: CopilotShelfItem) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section
      aria-label="Results shelf"
      data-stage-results-shelf={items.length}
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-border bg-muted/30 px-2.5 py-1.5 text-xs"
    >
      <span className="text-[11px] font-medium text-muted-foreground">Results shelf</span>
      {items.map((item) => {
        const bytes = item.artifact.bytes;
        const sizeLabel = bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
        return (
          <button
            key={item.artifact.path}
            type="button"
            onClick={() => onSelect?.(item)}
            data-stage-artifact-chip={item.artifact.path}
            data-artifact-body={item.body}
            data-artifact-part={item.part}
            className="inline-flex max-w-[20rem] items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] text-foreground hover:bg-muted"
          >
            <StageBadge kind="artifact-body" tone="neutral">{BODY_LABEL[item.body]}</StageBadge>
            <span className="truncate font-mono">{item.artifact.path}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">{sizeLabel}</span>
          </button>
        );
      })}
    </section>
  );
}

/** Shared Needs-you decision card used by both CopilotView and TerminalPaneGrid. */
export function StageNeedsYouCard({
  ask,
  source,
  onSent,
  onError,
  hideWhy = false,
}: {
  ask: CopilotAsk;
  source: CopilotSource;
  onSent: () => void;
  onError: (m: string) => void;
  /** The chat's card shows only the questions: the inner reason is for the board. */
  hideWhy?: boolean;
}) {
  const t = useWords();
  const [answers, setAnswers] = useState<string[]>(() => ask.questions.map(() => ''));
  const [sent, setSent] = useState(false);
  const send = async () => {
    if (!ask.card) return;
    const got = await source.answer(ask.card, answerNote(answers));
    if (got.kind === 'ok') { setSent(true); onSent(); }
    else onError(`Your answer was not sent (${got.kind === 'error' ? got.message : 'unavailable'}).`);
  };
  const later = async () => {
    if (!ask.card) return;
    const got = await source.notNow(ask.card);
    if (got.kind === 'ok') { setSent(true); onSent(); }
    else onError(`Could not set it aside (${got.kind === 'error' ? got.message : 'unavailable'}).`);
  };
  return (
    <div className="space-y-2 text-sm" data-stage-needs-you={ask.card ?? 'none'} data-elanous-copilot-ask={ask.card ?? 'none'}>
      {!hideWhy && <p className="text-muted-foreground">{ask.why}</p>}
      {ask.questions.map((q, i) => (
        <fieldset key={`${i}-${q}`} className="block">
          <legend className="mb-1 block">{q}</legend>
          <div className="mb-2 flex flex-wrap gap-2">
            {((ask.choices?.[i] ?? []).length > 1 ? ask.choices![i]! : [...new Set([...(ask.choices?.[i] ?? []), 'Use your best judgment'])]).map((choice) => <button key={choice} type="button" disabled={sent || !ask.card}
              aria-pressed={answers[i] === choice}
              onClick={() => setAnswers((prev) => prev.map((x, j) => j === i ? choice : x))}
              className="min-h-12 rounded border border-border px-3 py-1 aria-pressed:bg-primary aria-pressed:text-primary-foreground">{choice}</button>)}
          </div>
          <input
            aria-label={q}
            value={answers[i] ?? ''}
            disabled={sent || !ask.card}
            onChange={(e) => setAnswers((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
            className="w-full rounded border border-border bg-background px-2 py-1"
          />
        </fieldset>
      ))}
      {ask.card && !sent && (
        <div className="flex gap-2">
          <button
            type="button"
            data-stage-needs-send
            disabled={answers.some((x) => !x.trim())}
            onClick={() => void send()}
            className="rounded bg-primary px-3 py-1 text-primary-foreground disabled:opacity-50"
          >
            {t('Send answers')}
          </button>
          <button
            type="button"
            data-stage-needs-not-now
            onClick={() => void later()}
            className="rounded border border-border px-3 py-1 hover:bg-muted"
          >
            {t('Not now')}
          </button>
        </div>
      )}
      {sent && <p className="text-xs text-muted-foreground">{t('Sent. It goes on in a few seconds.')}</p>}
    </div>
  );
}
