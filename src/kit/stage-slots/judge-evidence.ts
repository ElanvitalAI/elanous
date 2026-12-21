// Shared demand for the guardian snapshot, gate desk and TC's fleet-share table.
// Unknown/stale is not an empty backlog. Existing jobs retain bounded admission.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../ops-values/reader.js';

export function judgeEvidenceDemand(root: string, now: number) {
  const value = (key: string) => opsNumber('stage-slots.yaml#judge_evidence.' + key, root);
  const maxAge = value('signal_max_age_min');
  let tick: { at?: string; queue?: { cell?: unknown; lane?: unknown; since?: string }[] };
  try { tick = JSON.parse(readFileSync(join(root, 'loop-agents/judge-butler/last-tick.json'), 'utf8')); }
  catch { return undefined; }
  if (!tick || typeof tick !== 'object') return undefined;
  const signalAgeMin = (now - Date.parse(tick.at ?? '')) / 60_000;
  if (!Array.isArray(tick.queue) || !Number.isFinite(signalAgeMin) || signalAgeMin < 0 || signalAgeMin > maxAge) return undefined;
  // JUDGE-FIXEDPAD-STAGE-SHARE-JOIN: dedupe by cell, but a row without a cell id is still demand (its own unit), never
  // silently dropped. It is counted and surfaced as `uncelled` so the producer gap stays visible.
  const evidence = tick.queue.filter(r => r && typeof r === 'object' && (r.lane === 'evidence' || r.lane === 'butler'));
  const uncelled = evidence.filter(r => typeof r.cell !== 'string' || r.cell === '').length;
  const cells = new Map(evidence.map((r, i) => [typeof r.cell === 'string' && r.cell !== '' ? 'cell:' + r.cell : 'row:' + i, r]));
  const waitMinutes = [...cells.values()].map(r => (now - Date.parse(r.since ?? '')) / 60_000).filter(n => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  const queueDepth = cells.size;
  const waitP50Min = waitMinutes[Math.floor(waitMinutes.length / 2)] ?? null;
  const pressure = Math.min(1, Math.max(1 / value('cells_per_body'), (waitP50Min ?? 0) / value('wait_target_min')));
  const cap = Math.min(value('max_bodies'), Math.ceil(queueDepth * pressure));
  return { queueDepth, signalAgeMin, waitMinutes, waitP50Min, oldestAgeMin: waitMinutes.at(-1) ?? null,
    cap, requestedCap: cap, uncelled, kpi: { waitPerSlot: queueDepth / Math.max(1, cap) } };
}
