import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { clampOpsNumber, opsNumber, resolveOpsValues } from '../kit/ops-values/reader.js';
import { setOpsValue } from '../kit/ops-values/door.js';
export interface RoomObservation { at: number; waiting: number; usedRatio: number; freeGib: number; freeCores: number; room: number; limit: number; blocked?: string | null }
/** One bounded CAS action through the existing operations ledger. Replays/concurrent ticks cannot lift twice. */
export async function capacityWaste(rows: readonly RoomObservation[], opts: { stateRoot: string; now: number }) {
  const p = parse(readFileSync(join(policiesDir(), 'body-cost.yaml'), 'utf8')).waste;
  if (![p.used_ratio, p.duration_ms, p.max_gap_ms, p.step].every(v => Number.isFinite(v) && v > 0)
    || p.used_ratio > 1 || p.max_gap_ms > p.duration_ms) throw Error('Invalid body-cost waste policy');
  const recent = rows.filter(r => r.at <= opts.now && r.at >= opts.now - p.duration_ms - p.max_gap_ms).sort((a, b) => a.at - b.at);
  const last = recent.at(-1);
  const kpi = { idleGib: last?.waiting ? last.freeGib : 0, idleCores: last?.waiting ? last.freeCores : 0 };
  const idle = last && recent.length > 1 && opts.now - recent[0]!.at >= p.duration_ms
    && opts.now - last.at <= p.max_gap_ms && recent.every((r, i) =>
      [r.at, r.waiting, r.usedRatio, r.freeGib, r.freeCores, r.room, r.limit].every(v => Number.isFinite(v) && v >= 0) && r.waiting > 0 && r.usedRatio < p.used_ratio
      && (!i || r.at - recent[i - 1]!.at <= p.max_gap_ms));
  if (!idle) return { kind: 'no-waste', kpi };
  const resolved = resolveOpsValues(opts.stateRoot);
  const previous = resolved.rows.find(r => r.key === p.binding_key);
  if (previous && opts.now - Date.parse(previous.setAt) < p.duration_ms)
    return { kind: 'capacity-waste', binding: p.binding_key, kpi, acted: false };
  const value = opsNumber(p.binding_key, opts.stateRoot);
  if (last.limit !== value) return { kind: 'capacity-waste', binding: 'unidentified-admission-limit', kpi, acted: false };
  if (last.blocked && last.blocked !== 'ceiling') return { kind: 'capacity-waste', binding: last.blocked, kpi, acted: false };
  if (last.room <= value) return { kind: 'capacity-waste', binding: 'physical-room', kpi, acted: false };
  const next = clampOpsNumber(p.binding_key, Math.min(last.room, value + p.step));
  if (next <= value) return { kind: 'capacity-waste', binding: p.binding_key, kpi, acted: false };
  const action = await setOpsValue({ key: p.binding_key, value: next, by: 'GUARDIAN',
    why: 'capacity-waste: goals waiting while hosts remain underused', ref: 'BODY-COST-MEASURED-LEDGER' },
    { stateRoot: opts.stateRoot, now: new Date(opts.now), expectedKeyRev: previous?.rev ?? 0 });
  return { kind: 'capacity-waste', binding: p.binding_key, kpi, acted: action.ok, previous: value, next, action };
}

/** Reconstruct demand and host usage from the guardian's existing observations; absent evidence cannot trigger growth. */
export async function liveCapacityRows(stateRoot: string, now = Date.now()): Promise<RoomObservation[]> {
  const { readResourceLedgerShared, resourceLedgerPath } = await import('./resource-ledger.js');
  const { resourceFacts } = await import('../kit/resource-facts/facts.js');
  const { readStageSignals, stageSignalsPath, stageSlotsSnapshotPath, fleetMissionRoom } = await import('../kit/stage-slots/live.js');
  const p = parse(readFileSync(join(policiesDir(), 'body-cost.yaml'), 'utf8')).waste;
  const hosts = resourceFacts().hosts.filter(h => fleetMissionRoom([h], now) > 0);
  const signals = readStageSignals(stageSignalsPath(stateRoot)) as { stage?: string; at?: string; waiting?: number }[];
  const events = readResourceLedgerShared(resourceLedgerPath(stateRoot)).filter(e => e.event === 'host-readiness-heartbeat'
    && Date.parse(e.at) <= now && now - Date.parse(e.at) <= p.duration_ms + p.max_gap_ms);
  let limit = 0;
  let blocked: string | null | undefined;
  try { const stage = JSON.parse(readFileSync(stageSlotsSnapshotPath(stateRoot), 'utf8')).stages['fleet-impl']; limit = stage.cap; blocked = stage.blocked ?? null; } catch { /* unknown binding refuses growth */ }
  const rows: RoomObservation[] = [];
  for (const e of events) {
    const at = Date.parse(e.at), samples = hosts.map(h => events.filter(x => x.event === 'host-readiness-heartbeat'
      && x.heartbeat.host === h.host && Date.parse(x.at) <= at).at(-1));
    if (!hosts.length || samples.some(x => !x || at - Date.parse(x.at) > p.max_gap_ms)) continue;
    const waiting = signals.filter(s => s.stage === 'fleet-impl' && s.at && Date.parse(s.at) <= at
      && at - Date.parse(s.at) <= p.max_gap_ms).at(-1)?.waiting ?? 0;
    const usage = samples.map(x => x?.event === 'host-readiness-heartbeat' ? x.heartbeat.sample : undefined);
    rows.push({ at, waiting, usedRatio: Math.max(...usage.map(s => s ? Math.max(s.loadPercent / 100, 1 - s.memoryAvailablePercent / 100) : 1)),
      freeGib: hosts.reduce((n, h) => n + (h.memAvailGb ?? 0), 0),
      freeCores: hosts.reduce((n, h) => n + Math.max(0, (h.ncpu ?? 0) - (h.load1 ?? h.ncpu ?? 0)), 0), room: fleetMissionRoom(hosts, now), limit, blocked });
  }
  return rows;
}
