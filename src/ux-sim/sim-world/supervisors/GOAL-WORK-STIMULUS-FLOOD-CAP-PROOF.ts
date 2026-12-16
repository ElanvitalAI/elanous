// WORK-STIMULUS-FLOOD-CAP (0.4.17 P1 · DSP supply-refill). 12-15: the case flood:WORK-STIMULUS-PULL carried 57,913 merge notes — the
// work-stimulus supply-hole detector raises on every tick, and once it holds more open incidents than flood.open_per_detector_max every
// further hole folds into the one roll-up incident, whose repeat detections each appended a ledger row (36 MB · every incident fold slow
// for DSP, run doctor and COS; PR46680 made the fold linear — this cell fixes the producer). Scene (synthetic ledger · temp universe):
//   C1 · 10,000 repeated detections of the same flood (the detector's own sync path opens the 12 holes that fill the cap, then the 13th
//        hole repeats 10,000×) leave ONE open case flood:<detector> with count = 10000 and lastSeenAt = the last detection, and the case
//        stays a bounded number of ledger rows (a growth checkpoint now and then — never one row per repeat);
//   E1 · a flood that goes quiet past merge.episode_gap_min and comes back writes ONE new episode row (episode 2 · the true count keeps
//        growing) instead of merging silently forever; a resolved flood that returns opens a fresh case (count 1);
//   U1 · test universe only: a temp state root, the repo incident policy and work-pull policy — no live ledger, mail or hand is touched.
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { casePath } from '../../../kit/case-ledger/index.js';
import { loadIncidentPolicy, raise, readIncidents, resolve, type IncidentIo } from '../../../kit/incident/index.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { syncSupplyHoleIncidents, type SupplyHole } from '../../../kit/work-pull/stimulus-incident.js';
import type { SimWorldScenario } from '../types.js';

const DETECTIONS = 10_000;
const T0 = Date.parse('2026-12-15T11:00:00.000Z');
const SECOND = 1_000;
const MINUTE = 60_000;

export interface FloodRun { readonly fails: string[]; readonly floodRows: number; readonly ledgerRows: number; readonly count: number | null }

const rowsOf = (stateRoot: string, domain: string, id: string): number => {
  const path = casePath(stateRoot, domain);
  if (!existsSync(path)) return 0;
  return readFileSync(path, 'utf8').split('\n').filter(l => l.trim() && (JSON.parse(l) as { id?: string }).id === id).length;
};
const allRows = (stateRoot: string, domain: string): number => {
  const path = casePath(stateRoot, domain);
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(l => l.trim()).length : 0;
};

export function runFloodScene(root: string, detections = DETECTIONS): FloodRun {
  const fails: string[] = [];
  const { policy } = loadIncidentPolicy();
  const stim = loadPullPolicy().stimulus;
  if (!policy || !stim) return { fails: ['incident or work-pull policy unavailable'], floodRows: 0, ledgerRows: 0, count: null };
  const stateRoot = join(root, 'state'); mkdirSync(stateRoot, { recursive: true });
  const io: IncidentIo = { stateRoot, policy };
  const detector = stim.supplyHole.detector;
  const floodKey = `flood:${detector}`;
  const hole = (i: number): SupplyHole => ({ key: `supply-hole:CELL-${i}`, cellId: `CELL-${i}`, area: 'GENERAL', owner: stim.supplyHole.ownerFallback, stimulus: 9, ageMin: 90, detail: `supply hole CELL-${i}` });

  // The detector's own sync path fills the per-detector cap (every hole open) …
  const cap = policy.flood.openPerDetectorMax;
  const filled = syncSupplyHoleIncidents(io, Array.from({ length: cap }, (_, i) => hole(i)), new Date(T0), stim);
  if (filled.opened.length !== cap) fails.push(`the sync path opened ${filled.opened.length} of ${cap} supply-hole incidents`);
  // … and the next hole repeats `detections` times: every repeat folds into the roll-up flood case (one per second).
  const extra = hole(cap);
  for (let i = 0; i < detections; i++) {
    const r = raise(io, { key: extra.key, owner: extra.owner, severity: stim.supplyHole.severity, clockMin: stim.supplyHole.clockMin, by: detector, detail: extra.detail, refs: [`cell:${extra.cellId}`] }, new Date(T0 + (i + 1) * SECOND));
    if (r.outcome === 'refused') { fails.push(`detection ${i + 1} refused: ${r.error ?? '?'}`); break; }
  }
  const lastAt = new Date(T0 + detections * SECOND).toISOString();
  const flood = readIncidents(io).find(i => i.key === floodKey && i.state !== 'resolved');
  if (!flood) { fails.push(`no open ${floodKey} case`); return { fails, floodRows: 0, ledgerRows: allRows(stateRoot, policy.domain), count: null }; }

  // ── C1 ──
  if (flood.meta.count !== detections) fails.push(`C1 · ${floodKey} count ${flood.meta.count} ≠ ${detections}`);
  if (flood.meta.lastSeenAt !== lastAt) fails.push(`C1 · lastSeenAt ${String(flood.meta.lastSeenAt)} ≠ ${lastAt}`);
  const bound = Math.ceil(Math.log(detections) / Math.log(policy.merge?.checkpointGrowth ?? 2)) + 3;
  const rows = rowsOf(stateRoot, policy.domain, floodKey);
  if (rows > bound) fails.push(`C1 · ${floodKey} carries ${rows} ledger rows for ${detections} detections (bound ${bound})`);
  if (flood.history.length > bound) fails.push(`C1 · ${floodKey} history ${flood.history.length} > ${bound}`);

  // ── E1 ──
  const gapMin = policy.merge?.episodeGapMin;
  if (gapMin === undefined) fails.push('E1 · incident policy has no merge.episode_gap_min');
  else {
    const before = rowsOf(stateRoot, policy.domain, floodKey);
    const back = T0 + detections * SECOND + (gapMin + 1) * MINUTE;
    const again = (n: number) => { for (let i = 0; i < n; i++) raise(io, { key: extra.key, owner: extra.owner, severity: stim.supplyHole.severity, by: detector, detail: extra.detail }, new Date(back + i * SECOND)); };
    again(1);
    const afterBack = readIncidents(io).find(i => i.key === floodKey && i.state !== 'resolved');
    if (rowsOf(stateRoot, policy.domain, floodKey) !== before + 1) fails.push(`E1 · the returning flood wrote ${rowsOf(stateRoot, policy.domain, floodKey) - before} rows, expected exactly 1 episode row`);
    if (afterBack?.meta.episode !== 2) fails.push(`E1 · episode ${String(afterBack?.meta.episode)} ≠ 2 after a ${gapMin + 1}m quiet gap`);
    if (afterBack?.meta.count !== detections + 1) fails.push(`E1 · count ${String(afterBack?.meta.count)} ≠ ${detections + 1} after the return`);
    const mid = rowsOf(stateRoot, policy.domain, floodKey);
    again(40);
    const afterMore = readIncidents(io).find(i => i.key === floodKey && i.state !== 'resolved');
    if (afterMore?.meta.count !== detections + 41) fails.push(`E1 · count ${String(afterMore?.meta.count)} ≠ ${detections + 41} after 40 more repeats`);
    if (rowsOf(stateRoot, policy.domain, floodKey) - mid > 1) fails.push('E1 · 40 repeats inside the new episode wrote more than one checkpoint row');
    // A resolved flood that returns is a new case — its count starts at 1 (the tally never carries a count across cases).
    resolve(io, floodKey, { by: detector, why: 'scene: detector fixed' }, new Date(back + 3_600_000));
    raise(io, { key: extra.key, owner: extra.owner, by: detector, detail: extra.detail }, new Date(back + 3_700_000));
    const reopened = readIncidents(io).find(i => i.key === floodKey && i.state !== 'resolved');
    if (reopened?.meta.count !== 1 || reopened.meta.episode !== undefined) fails.push(`E1 · a reopened flood must start clean: ${JSON.stringify(reopened?.meta ?? null)}`);
  }
  return { fails, floodRows: rows, ledgerRows: allRows(stateRoot, policy.domain), count: flood.meta.count };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-WORK-STIMULUS-FLOOD-CAP-PROOF',
  title: 'WORK-STIMULUS-FLOOD-CAP — 10,000 repeats of one flood = one case · bounded rows · count 10000 · a quiet gap opens an episode row',
  async run(ctx) {
    const out = runFloodScene(ctx.universeRoot);
    ctx.recorder.event('work-stimulus.flood-cap', { floodRows: out.floodRows, ledgerRows: out.ledgerRows, count: out.count });
    return out.fails.length ? { ok: false, diff: out.fails.join('\n') } : { ok: true };
  },
}];
