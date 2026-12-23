import type { Fact } from './ledger.js';

/** Producer port for OFFICE-FANOUT-JOB / OFFICE-ELANOUS-ROLLOUT.
 * One final receipt per job execution on a PC; identifiers are opaque scoped handles.
 * Fact.ts is collector time, never the remote clock. Counters cover the whole job.
 * Completion/human-step denominators are final job/PC executions in that window;
 * layer 1 is API/CLI steps / all steps, minutes/PC is summed duration / distinct PCs.
 * Producers retain active jobs; this port does not infer unobserved running work.
 * No command, customer, credential or machine name belongs in this receipt.
 */
export interface OfficeJobReceipt {
  jobHandle: string;
  pcHandle: string;
  startedAt: string;
  finishedAt: string;
  outcome: 'completed' | 'failed' | 'needs-human';
  humanSteps: number;
  layer1Steps: number;
  totalSteps: number;
}

export function officeKpi(facts: readonly Fact[], start: Date, end: Date) {
  const jobs = new Map<string, OfficeJobReceipt>();
  let clockSkewExcluded = 0, invalidExcluded = 0;
  const officeFacts = facts.filter(f => f.type === 'work' && f.kind === 'office-job');
  for (const fact of officeFacts.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts))) {
    const received = Date.parse(fact.ts);
    if (!(received >= +start && received < +end)) continue;
    const row = fact.officeJob;
    if (!row || typeof row.jobHandle !== 'string' || !row.jobHandle.trim() ||
        typeof row.pcHandle !== 'string' || !row.pcHandle.trim() ||
        !['completed', 'failed', 'needs-human'].includes(row.outcome) ||
        ![row.humanSteps, row.layer1Steps, row.totalSteps].every(n => Number.isSafeInteger(n) && n >= 0) ||
        row.layer1Steps > row.totalSteps) { invalidExcluded++; continue; }
    const from = Date.parse(row.startedAt), to = Date.parse(row.finishedAt);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to || to > received) {
      clockSkewExcluded++; continue;
    }
    jobs.set(JSON.stringify([row.jobHandle, row.pcHandle]), row);
  }
  const rows = [...jobs.values()], pcs = new Set(rows.map(r => r.pcHandle)).size;
  const sum = (f: (r: OfficeJobReceipt) => number) => rows.reduce((n, r) => n + f(r), 0);
  const ratio = (n: number, d: number) => d ? Math.round(n / d * 100) / 100 : 0;
  const completed = rows.filter(r => r.outcome === 'completed').length;
  const totalSteps = sum(r => r.totalSteps);
  return {
    jobs: rows.length, completed, pcs,
    completionPct: ratio(completed * 100, rows.length),
    humanStepsPerJob: ratio(sum(r => r.humanSteps), rows.length),
    layer1Pct: ratio(sum(r => r.layer1Steps) * 100, totalSteps),
    minutesPerPc: ratio(sum(r => Date.parse(r.finishedAt) - Date.parse(r.startedAt)), pcs * 60_000),
    clockSkewExcluded, invalidExcluded,
  };
}

export function officeKpiLines(k: ReturnType<typeof officeKpi>, start: string, end: string): string[] {
  const note = `window ${start} → ${end} (collector time) · clock-skew excluded ${k.clockSkewExcluded} · invalid excluded ${k.invalidExcluded}${k.jobs ? '' : ' · no office jobs in window'}`;
  return [
    `Office job completion: ${k.completionPct}% (${k.completed}/${k.jobs}) · ${note}`,
    `Office human steps per job: ${k.humanStepsPerJob}`,
    `Office layer 1 share: ${k.layer1Pct}%`,
    `Office minutes per PC: ${k.minutesPerPc} (${k.pcs} PCs)`,
  ];
}
