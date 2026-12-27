'use client';

// JOB-STAGE-BAR — one stacked, color-coded bar per job showing each stage's duration and time spent waiting for a person.
// Measured durations always add up to the job's total time; missing, empty, or unreadable timings are shown as "not measured".

export type JobStageKind = 'stage' | 'human-wait';

export interface JobStageInput {
  readonly id: string;
  readonly label: string;
  readonly kind?: JobStageKind;
  readonly durationMs?: number | null;
  readonly startedAt?: string | null;
  readonly endedAt?: string | null;
  readonly readError?: string | boolean | null;
  readonly color?: string | null;
}

export interface JobStageBarJob {
  readonly id: string;
  readonly title: string;
  readonly stages?: readonly JobStageInput[] | null;
  readonly humanWaitMs?: number | null;
  readonly timingReadError?: string | boolean | null;
}

export interface JobStageSummaryItem {
  readonly id: string;
  readonly label: string;
  readonly kind: JobStageKind;
  readonly measured: boolean;
  readonly rawMs: number | null;
  readonly displayUnits: number | null;
  readonly displayDuration: string;
  readonly pct: number;
  readonly color: string;
}

export interface JobStageSummary {
  readonly id: string;
  readonly title: string;
  readonly stages: readonly JobStageSummaryItem[];
  readonly measuredCount: number;
  readonly unmeasuredCount: number;
  readonly totalMeasured: boolean;
  readonly totalMs: number | null;
  readonly totalUnits: number | null;
  readonly unit: 'ms' | 's';
  readonly totalLabel: string;
  readonly humanWaitMs: number | null;
  readonly humanWaitLabel: string;
}

export const STAGE_PALETTE = [
  '#2563eb',
  '#0d9488',
  '#7c3aed',
  '#059669',
  '#4f46e5',
  '#0284c7',
  '#db2777',
  '#65a30d',
] as const;

export const HUMAN_WAIT_COLOR = '#d97706';
export const UNMEASURED_COLOR = '#9ca3af';

export function formatStageUnits(units: number, unit: 'ms' | 's'): string {
  if (unit === 'ms') return `${units}ms`;
  if (units < 60) return `${units}s`;
  const m = Math.floor(units / 60);
  const s = units % 60;
  if (m < 60) return `${m}m ${String(s).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

function measureStageMs(stage: JobStageInput): number | null {
  if (stage.readError) return null;
  if (stage.durationMs !== undefined && stage.durationMs !== null) {
    return typeof stage.durationMs === 'number' && Number.isFinite(stage.durationMs) && stage.durationMs >= 0
      ? stage.durationMs
      : null;
  }
  if (stage.startedAt && stage.endedAt) {
    const start = Date.parse(stage.startedAt);
    const end = Date.parse(stage.endedAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) return end - start;
  }
  return null;
}

function apportionUnits(rawValues: readonly number[], unitMs: number): { totalUnits: number; units: number[] } {
  const rawTotal = rawValues.reduce((sum, v) => sum + v, 0);
  const totalUnits = Math.round(rawTotal / unitMs);
  const exact = rawValues.map((v) => v / unitMs);
  const units = exact.map((v) => Math.floor(v));
  let deficit = totalUnits - units.reduce((sum, v) => sum + v, 0);
  if (deficit > 0) {
    const order = exact
      .map((v, index) => ({ index, rem: v - units[index]! }))
      .sort((a, b) => b.rem - a.rem || a.index - b.index);
    for (let i = 0; i < deficit && i < order.length; i++) units[order[i]!.index]! += 1;
  } else if (deficit < 0) {
    const order = exact
      .map((v, index) => ({ index, rem: v - units[index]! }))
      .sort((a, b) => a.rem - b.rem || a.index - b.index);
    for (let i = 0; deficit < 0 && i < order.length; i++) {
      const idx = order[i]!.index;
      if (units[idx]! > 0) { units[idx]! -= 1; deficit += 1; }
    }
  }
  return { totalUnits, units };
}

/** Safe JSON reader for stage timings; any parse or shape error returns timingReadError instead of 0. */
export function readJobStageTimings(rawJson: string): { stages: JobStageInput[] | null; timingReadError: string | null } {
  if (!rawJson.trim()) return { stages: null, timingReadError: 'empty stage timings' };
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { stages?: unknown }).stages)
        ? (parsed as { stages: unknown[] }).stages
        : null;
    if (!list) return { stages: null, timingReadError: 'invalid stage timings shape' };
    const stages: JobStageInput[] = list.map((entry, idx) => {
      if (!entry || typeof entry !== 'object') {
        return { id: `stage-${idx}`, label: `Stage ${idx + 1}`, readError: 'unreadable stage entry' };
      }
      const rec = entry as Record<string, unknown>;
      const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id : `stage-${idx}`;
      const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label : id;
      const kind: JobStageKind = rec.kind === 'human-wait' ? 'human-wait' : 'stage';
      return {
        id,
        label,
        kind,
        durationMs: typeof rec.durationMs === 'number' ? rec.durationMs : null,
        startedAt: typeof rec.startedAt === 'string' ? rec.startedAt : null,
        endedAt: typeof rec.endedAt === 'string' ? rec.endedAt : null,
        readError: rec.readError === true || typeof rec.readError === 'string' ? rec.readError : null,
        color: typeof rec.color === 'string' ? rec.color : null,
      };
    });
    return { stages, timingReadError: null };
  } catch (err) {
    return { stages: null, timingReadError: err instanceof Error ? err.message : 'failed to read stage timings' };
  }
}

export function summarizeJobStages(job: JobStageBarJob): JobStageSummary {
  const rawStages = Array.isArray(job.stages) ? [...job.stages] : [];
  if (job.humanWaitMs !== undefined && !rawStages.some((s) => s.kind === 'human-wait')) {
    rawStages.push({
      id: 'human-wait',
      label: 'Waiting for a person',
      kind: 'human-wait',
      durationMs: job.humanWaitMs,
    });
  }

  if (job.timingReadError || rawStages.length === 0) {
    const failedStages: JobStageSummaryItem[] = rawStages.map((s, idx) => {
      const kind: JobStageKind = s.kind === 'human-wait' ? 'human-wait' : 'stage';
      return {
        id: s.id,
        label: s.label,
        kind,
        measured: false,
        rawMs: null,
        displayUnits: null,
        displayDuration: 'not measured',
        pct: 0,
        color: s.color || (kind === 'human-wait' ? HUMAN_WAIT_COLOR : STAGE_PALETTE[idx % STAGE_PALETTE.length]!),
      };
    });
    return {
      id: job.id,
      title: job.title,
      stages: failedStages,
      measuredCount: 0,
      unmeasuredCount: failedStages.length,
      totalMeasured: false,
      totalMs: null,
      totalUnits: null,
      unit: 's',
      totalLabel: 'not measured',
      humanWaitMs: null,
      humanWaitLabel: 'not measured',
    };
  }

  let stageColorIdx = 0;
  const prelim = rawStages.map((s) => {
    const kind: JobStageKind = s.kind === 'human-wait' ? 'human-wait' : 'stage';
    const color = s.color || (kind === 'human-wait' ? HUMAN_WAIT_COLOR : STAGE_PALETTE[stageColorIdx++ % STAGE_PALETTE.length]!);
    const rawMs = measureStageMs(s);
    return { id: s.id, label: s.label, kind, color, rawMs };
  });

  const measuredEntries = prelim.filter((p): p is typeof p & { rawMs: number } => p.rawMs !== null);
  const rawTotalMs = measuredEntries.reduce((sum, p) => sum + p.rawMs, 0);
  const totalMeasured = measuredEntries.length > 0;
  const unit: 'ms' | 's' = totalMeasured && rawTotalMs > 0 && rawTotalMs < 1000 ? 'ms' : 's';
  const unitMs = unit === 'ms' ? 1 : 1000;

  const { totalUnits, units: apportioned } = totalMeasured
    ? apportionUnits(measuredEntries.map((m) => m.rawMs), unitMs)
    : { totalUnits: 0, units: [] as number[] };

  let mIdx = 0;
  const stages: JobStageSummaryItem[] = prelim.map((p) => {
    if (p.rawMs === null) {
      return {
        id: p.id,
        label: p.label,
        kind: p.kind,
        measured: false,
        rawMs: null,
        displayUnits: null,
        displayDuration: 'not measured',
        pct: 0,
        color: p.color,
      };
    }
    const displayUnits = apportioned[mIdx++]!;
    const pct = rawTotalMs > 0 ? (p.rawMs / rawTotalMs) * 100 : 0;
    return {
      id: p.id,
      label: p.label,
      kind: p.kind,
      measured: true,
      rawMs: p.rawMs,
      displayUnits,
      displayDuration: formatStageUnits(displayUnits, unit),
      pct,
      color: p.color,
    };
  });

  const humanMeasured = stages.filter((s) => s.kind === 'human-wait' && s.measured);
  const humanWaitMs = humanMeasured.length > 0 ? humanMeasured.reduce((sum, s) => sum + (s.rawMs ?? 0), 0) : null;
  const humanWaitUnits = humanMeasured.length > 0 ? humanMeasured.reduce((sum, s) => sum + (s.displayUnits ?? 0), 0) : null;

  return {
    id: job.id,
    title: job.title,
    stages,
    measuredCount: measuredEntries.length,
    unmeasuredCount: stages.length - measuredEntries.length,
    totalMeasured,
    totalMs: totalMeasured ? rawTotalMs : null,
    totalUnits: totalMeasured ? totalUnits : null,
    unit,
    totalLabel: totalMeasured ? formatStageUnits(totalUnits, unit) : 'not measured',
    humanWaitMs,
    humanWaitLabel: humanWaitUnits !== null ? formatStageUnits(humanWaitUnits, unit) : 'not measured',
  };
}

export interface WorkBoardCardLike {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly elapsedMs: number | null;
  readonly log: readonly { readonly at: string; readonly type: string }[];
}

export interface WorkBoardLike {
  readonly organ: string;
  readonly title: string;
  readonly columns: readonly { readonly cards: readonly WorkBoardCardLike[] }[];
}

/** Build a JobStageBarJob from a WorkBoard organ run, separating stage work from human wait intervals. */
export function jobFromWorkBoard(board: WorkBoardLike): JobStageBarJob {
  const cards = board.columns.flatMap((col) => col.cards);
  const stages: JobStageInput[] = [];
  let humanWaitMs = 0;
  let hasHumanWait = false;

  for (const card of cards) {
    let cardHumanMs = 0;
    let openNeedAt: number | null = null;
    for (const entry of card.log) {
      const at = Date.parse(entry.at);
      if (!Number.isFinite(at)) continue;
      if (entry.type === 'human.needed' && openNeedAt === null) openNeedAt = at;
      else if (entry.type === 'human.replied' && openNeedAt !== null && at >= openNeedAt) {
        cardHumanMs += at - openNeedAt;
        openNeedAt = null;
      }
    }
    if (cardHumanMs > 0) {
      humanWaitMs += cardHumanMs;
      hasHumanWait = true;
    }
    if (card.kind === 'human') {
      if (card.elapsedMs !== null) {
        humanWaitMs += card.elapsedMs;
        hasHumanWait = true;
      } else {
        stages.push({ id: card.id, label: card.label, kind: 'human-wait', durationMs: null });
      }
      continue;
    }
    const workMs = card.elapsedMs !== null ? Math.max(0, card.elapsedMs - cardHumanMs) : null;
    stages.push({
      id: card.id,
      label: card.label,
      kind: 'stage',
      durationMs: workMs,
    });
  }

  if (hasHumanWait) {
    stages.push({ id: 'human-wait', label: 'Waiting for a person', kind: 'human-wait', durationMs: humanWaitMs });
  }

  return {
    id: board.organ,
    title: board.title || board.organ,
    stages,
  };
}

export function JobStageBar({ job, compact = false }: { job: JobStageBarJob; compact?: boolean }) {
  const summary = summarizeJobStages(job);
  const measuredSegments = summary.stages.filter((s) => s.measured);

  return (
    <article
      data-job-stage-row={summary.id}
      data-total-measured={String(summary.totalMeasured)}
      data-total-units={summary.totalUnits ?? ''}
      data-unit={summary.unit}
      className={compact ? 'space-y-1.5 px-4 py-2 border-b border-border bg-card/50' : 'space-y-2 rounded-lg border border-border bg-card p-3'}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-foreground truncate">{summary.title}</span>
        <span className="flex items-center gap-3 text-muted-foreground tabular-nums">
          <span data-job-human-wait={summary.id}>
            Waiting for a person: {summary.humanWaitLabel}
          </span>
          <span data-job-total={summary.id} className="font-semibold text-foreground">
            Total: {summary.totalLabel}
          </span>
        </span>
      </div>

      <div
        role="img"
        aria-label={`${summary.title} stage durations, total ${summary.totalLabel}`}
        data-job-stage-bar={summary.id}
        data-stage-count={summary.stages.length}
        data-unmeasured-bar={summary.totalMeasured ? undefined : 'true'}
        className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
      >
        {summary.totalMeasured ? (
          measuredSegments.map((segment) => (
            <div
              key={segment.id}
              data-job-stage-segment={segment.id}
              data-stage-kind={segment.kind}
              data-duration-units={segment.displayUnits ?? ''}
              title={`${segment.label}: ${segment.displayDuration}`}
              className="h-full shrink-0 transition-[width]"
              style={{
                width: `${segment.pct}%`,
                minWidth: segment.rawMs && segment.rawMs > 0 ? '2px' : undefined,
                backgroundColor: segment.color,
              }}
            />
          ))
        ) : (
          <div
            data-job-stage-unmeasured-fill="true"
            className="h-full w-full"
            style={{ backgroundColor: UNMEASURED_COLOR, opacity: 0.35 }}
            title="not measured"
          />
        )}
      </div>

      {summary.stages.length === 0 ? (
        <p data-job-stage-empty={summary.id} className="text-[11px] text-muted-foreground">
          not measured
        </p>
      ) : (
        <ul data-job-stage-list={summary.id} className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {summary.stages.map((stage) => (
            <li
              key={stage.id}
              data-job-stage-item={stage.id}
              data-stage-kind={stage.kind}
              data-stage-measured={String(stage.measured)}
              data-duration-units={stage.measured ? stage.displayUnits ?? '' : ''}
              className="inline-flex items-center gap-1.5"
            >
              <span
                aria-hidden
                className="inline-block h-2 w-2 shrink-0 rounded-sm"
                style={{ backgroundColor: stage.measured ? stage.color : UNMEASURED_COLOR }}
              />
              <span className="text-foreground">{stage.label}</span>
              <span className="tabular-nums">{stage.displayDuration}</span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

export function JobStageList({ jobs }: { jobs: readonly JobStageBarJob[] }) {
  return (
    <section aria-label="Job stage durations" data-job-stage-list-root className="space-y-3">
      {jobs.map((job) => (
        <JobStageBar key={job.id} job={job} />
      ))}
    </section>
  );
}
