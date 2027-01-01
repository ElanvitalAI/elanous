/**
 * BROWSER-TEN-JOBS-BESIDE-ASIDE comparison table: renders Elanous and Aside
 * results side by side per job. A missing body entry is always rendered as
 * "not measured" while the available body's data remains visible.
 */

export interface BodyJobMeasurement {
  readonly ok: boolean;
  readonly ms?: number | null;
  readonly detail?: string | null;
}

export interface TenJobsCompareEntry {
  readonly job: string;
  readonly title?: string;
  readonly elanous?: BodyJobMeasurement | null;
  readonly aside?: BodyJobMeasurement | null;
}

export interface TenJobsCompareInput {
  readonly rows: readonly TenJobsCompareEntry[];
}

export interface TenJobsBodyCell {
  readonly measured: boolean;
  readonly ok: boolean | null;
  readonly ms: number | null;
  readonly detail: string | null;
  readonly text: string;
}

export interface TenJobsCompareRow {
  readonly job: string;
  readonly title: string;
  readonly elanous: TenJobsBodyCell;
  readonly aside: TenJobsBodyCell;
}

export interface TenJobsBodySummary {
  readonly measured: number;
  readonly passed: number;
  readonly missing: number;
  readonly text: string;
}

export interface TenJobsCompareReport {
  readonly schema: 'browser-ten-jobs-compare@1';
  readonly bodies: readonly ['Elanous', 'Aside'];
  readonly rows: readonly TenJobsCompareRow[];
  readonly summary: {
    readonly totalJobs: number;
    readonly elanous: TenJobsBodySummary;
    readonly aside: TenJobsBodySummary;
  };
  readonly table: string;
}

const text = (s: unknown): s is string => typeof s === 'string' && s.trim().length > 0;
const escapeCell = (s: string): string => s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').trim();

function validateMeasurement(m: unknown, label: string): BodyJobMeasurement | null {
  if (m === undefined || m === null) return null;
  if (typeof m !== 'object' || Array.isArray(m)) throw new Error(`Invalid measurement for ${label}`);
  const row = m as Record<string, unknown>;
  if (typeof row.ok !== 'boolean') throw new Error(`Measurement ok must be boolean for ${label}`);
  if (row.ms !== undefined && row.ms !== null && (typeof row.ms !== 'number' || !Number.isFinite(row.ms) || row.ms < 0)) {
    throw new Error(`Measurement ms must be a non-negative finite number for ${label}`);
  }
  if (row.detail !== undefined && row.detail !== null && typeof row.detail !== 'string') {
    throw new Error(`Measurement detail must be a string for ${label}`);
  }
  return {
    ok: row.ok,
    ms: typeof row.ms === 'number' ? Math.round(row.ms) : null,
    detail: typeof row.detail === 'string' && row.detail.trim() ? row.detail.trim() : null,
  };
}

function formatBodyCell(m: BodyJobMeasurement | null): TenJobsBodyCell {
  if (!m) {
    return { measured: false, ok: null, ms: null, detail: null, text: 'not measured' };
  }
  const status = m.ok ? 'pass' : 'fail';
  const timing = m.ms !== null && m.ms !== undefined ? ` (${m.ms} ms)` : '';
  const detail = m.detail ? ` · ${escapeCell(m.detail)}` : '';
  return {
    measured: true,
    ok: m.ok,
    ms: m.ms ?? null,
    detail: m.detail ?? null,
    text: `${status}${timing}${detail}`,
  };
}

function summarizeBody(bodyName: 'Elanous' | 'Aside', cells: readonly TenJobsBodyCell[], totalJobs: number): TenJobsBodySummary {
  const measuredCells = cells.filter(c => c.measured);
  const measured = measuredCells.length;
  const passed = measuredCells.filter(c => c.ok === true).length;
  const missing = totalJobs - measured;
  let summaryText: string;
  if (measured === 0) {
    summaryText = `${bodyName}: not measured (0/${totalJobs})`;
  } else if (missing > 0) {
    summaryText = `${bodyName}: ${passed}/${measured} passed (${missing} not measured)`;
  } else {
    summaryText = `${bodyName}: ${passed}/${totalJobs} passed`;
  }
  return { measured, passed, missing, text: summaryText };
}

/** Build a side-by-side comparison table for Elanous and Aside across browser jobs. */
export function compareTenJobsBesideAside(input: unknown): TenJobsCompareReport {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray((input as TenJobsCompareInput).rows)) {
    throw new Error('Expected an object with a rows array.');
  }
  const rawRows = (input as TenJobsCompareInput).rows;
  const seen = new Set<string>();
  const rows: TenJobsCompareRow[] = [];

  for (const entry of rawRows) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !text(entry.job)) {
      throw new Error('Each comparison row must have a non-empty job identifier.');
    }
    const job = entry.job.trim();
    if (seen.has(job)) throw new Error(`Duplicate job in comparison table: ${job}`);
    seen.add(job);
    const title = text(entry.title) ? entry.title.trim() : job;
    const elanous = formatBodyCell(validateMeasurement(entry.elanous, `${job}.elanous`));
    const aside = formatBodyCell(validateMeasurement(entry.aside, `${job}.aside`));
    rows.push({ job, title, elanous, aside });
  }

  const elanousSummary = summarizeBody('Elanous', rows.map(r => r.elanous), rows.length);
  const asideSummary = summarizeBody('Aside', rows.map(r => r.aside), rows.length);

  const lines = [
    '| Job | Elanous | Aside |',
    '| --- | --- | --- |',
    ...rows.map(r => `| ${escapeCell(r.title)} | ${escapeCell(r.elanous.text)} | ${escapeCell(r.aside.text)} |`),
    '',
    elanousSummary.text,
    asideSummary.text,
  ];

  return {
    schema: 'browser-ten-jobs-compare@1',
    bodies: ['Elanous', 'Aside'],
    rows,
    summary: {
      totalJobs: rows.length,
      elanous: elanousSummary,
      aside: asideSummary,
    },
    table: lines.join('\n'),
  };
}
