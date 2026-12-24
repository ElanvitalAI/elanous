// Shared demand for the guardian, desk, stage owner and pipeline judge row.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../ops-values/reader.js';
import { fileDeskStore, judgeKind, type Job } from '../gate-desk/index.js';

type Waiting = { cell?: unknown; lane?: unknown; since?: string; why?: string; waitsOn?: unknown };
export function judgeEvidenceStart(root: string) {
  const read = (key: string) => opsNumber('stage-slots.yaml#judge_evidence.' + key, root);
  const positive = (n: number) => Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1;
  return Math.min(positive(read('start')), positive(read('max_bodies')));
}
export function judgeEvidenceDemand(root: string, now: number, current?: { jobs: readonly Job[]; factsWaiting: readonly { id: string; waitsOn?: readonly number[] }[] }) {
  const value = (key: string) => opsNumber('stage-slots.yaml#judge_evidence.' + key, root);
  const jobs = (current?.jobs ?? fileDeskStore(join(root, 'gate-desk')).open()).filter(j => judgeKind(j.kind));
  const queued = jobs.filter(j => j.status === 'queued');
  const busyJobs = jobs.filter(j => j.status === 'running').length;
  let tick: { at?: string; queue?: Waiting[]; notSigned?: Waiting[]; queueUnread?: number } = {};
  try { tick = JSON.parse(readFileSync(join(root, 'loop-agents/judge-butler/last-tick.json'), 'utf8')) ?? {}; }
  catch { /* Desk work remains demand even without a butler snapshot. */ }
  const signalAgeMin = (now - Date.parse(tick.at ?? '')) / 60_000;
  const fresh = Array.isArray(tick.queue) && Number.isFinite(signalAgeMin) && signalAgeMin >= 0 && signalAgeMin <= value('signal_max_age_min');
  if (!fresh && !queued.length && !busyJobs && !current?.factsWaiting.length) return undefined;
  const evidence: Waiting[] = fresh ? tick.queue!.filter(r => r && (r.lane === 'evidence' || r.lane === 'butler')) : [];
  if (fresh && Array.isArray(tick.notSigned)) evidence.push(...tick.notSigned.filter(r => r && /^Waiting for (fleet )?PR facts\b/.test(r.why ?? '')));
  evidence.push(...(current?.factsWaiting ?? []).map(c => ({ cell: c.id, waitsOn: c.waitsOn })));
  const uncelled = evidence.filter(r => typeof r.cell !== 'string' || r.cell === '').length;
  const cells = new Map<string, Waiting>();
  for (const [i, r] of evidence.entries()) {
    const key = typeof r.cell === 'string' && r.cell !== '' ? 'cell:' + r.cell : 'row:' + i;
    const previous = cells.get(key)?.since;
    const valid = (since?: string) => Number.isFinite(Date.parse(since ?? '')) && Date.parse(since!) <= now;
    const since = valid(previous) && (!valid(r.since) || Date.parse(previous!) < Date.parse(r.since!)) ? previous : r.since;
    cells.set(key, { ...r, since });
  }
  // Count every queued job; a cell already represented by a queued job is not a second unit.
  // A pr-facts job names its PR, not the cells: a cell that waits on that PR's facts is the same demand, not one more body.
  const queuedCells = new Set(queued.map(j => j.params.cell).filter(Boolean));
  const queuedFacts = new Set(queued.filter(j => j.kind === 'pr-facts').map(j => Number(j.params.pr)));
  for (const r of evidence) if (Array.isArray(r.waitsOn) && r.waitsOn.some(pr => queuedFacts.has(pr as number))) queuedCells.add(String(r.cell));
  const uncovered = [...cells.values()].filter(r => !queuedCells.has(String(r.cell)));
  const waitMinutes = [...uncovered.map(r => r.since), ...queued.map(j => {
    const since = cells.get('cell:' + j.params.cell)?.since;
    return since && Date.parse(since) < Date.parse(j.queuedAt) ? since : j.queuedAt;
  })]
    .map(at => (now - Date.parse(at ?? '')) / 60_000).filter(n => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const queueDepth = uncovered.length + queued.length;
  const waitP50Min = waitMinutes[Math.floor(waitMinutes.length / 2)] ?? null;
  const pressure = Math.min(1, Math.max(1 / Math.max(1, value('cells_per_body')), (waitP50Min ?? 0) / Math.max(1, value('wait_target_min'))));
  const floor = queued.length || busyJobs ? judgeEvidenceStart(root) : 0;
  const cap = Math.max(floor, Math.min(value('max_bodies'), Math.ceil(queueDepth * pressure)));
  // `wholeQueue`: the butler's own tick was read. Without it only the desk's part is known, and that is not the queue.
  return { queueDepth, wholeQueue: fresh ? queueDepth + (tick.queueUnread ?? 0) : null, waitingCells: cells.size, queuedJobs: queued.length, busyJobs, signalAgeMin: queued.length || busyJobs || current ? 0 : signalAgeMin,
    waitMinutes, waitP50Min, oldestAgeMin: waitMinutes.at(-1) ?? null,
    cap, requestedCap: cap, uncelled, kpi: { waitPerSlot: queueDepth / Math.max(1, cap) } };
}
