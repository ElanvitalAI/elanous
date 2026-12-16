// DOCTOR-AUDIT-PARK-INPUT — the bottleneck doctor reads park-reason input, the phase keeps the decider's OP target,
// and the landing audit records non-candidate rows as excluded. Main already does this (park-input.sim.test.ts S1–S3 ·
// live.test PROBE-FAIL-CACHE); this scene is the evidence. run() drives the real observe() · decide() · activePhase() ·
// runAudit() against fake ledgers in ctx.universeRoot and checks each done-when line against independent literals.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decide, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { activePhase, type PhaseRow } from '../../../kit/op-phase/index.js';
import { appendRow, livePhasePolicy, readRows, standingTargets } from '../../../kit/op-phase/live.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const NOW = Date.parse('2026-12-16T07:50:15.419Z');
const MINUTE = 60_000;
const iso = (minAgo: number) => new Date(NOW - minAgo * MINUTE).toISOString();
const sha = (n: number) => n.toString(16).padStart(40, 'a');

// Independent literals — the 12-16 07:50Z replay the done-when names, not values read back from the product.
const PARKS = { 'review-hold': 7, 'win-real-machine': 2 };
const CAUSE = 'land-park-review-hold';
const OWNER = 'REVIEW-LOOP';
const BLIND_CAUSE = 'land-merge-conflict';
const OP_LAND = 30;
const STANDING_LAND = 50;
const SURGE_LAND = 60;
const DROPPED_PRS = [46982, 46943, 46920];
const FAIL_TTL_MIN = 2;

const reviewFail = (pr: number, minAgo: number) => ({ at: iso(minAgo), event: 'train.parked', pr, head: sha(pr),
  why: 'review hold (queued): review fail by reviewer on this head — blocks until a new PR-own diff clears (or a CROWN/OP waiver)' });
const train = [
  ...[46393, 46872, 46950, 46983, 45636, 46890, 46901, 46902].map((pr, i) => reviewFail(pr, 50 - i)),
  { at: iso(40), event: 'train.park-renew', pr: 46910, head: sha(46910), why: 'review hold (queued): win-real-machine-missing' },
  { at: iso(39), event: 'train.parked', pr: 46911, head: sha(46911), why: 'review hold (queued): win-real-machine-missing' },
  { at: iso(30), event: 'train.parked', pr: 46920, head: sha(46920), why: 'review hold (queued): claimed by the single-PR land graph (landing in flight)' },
  { at: iso(14), event: 'train.unpark-drop', pr: 46890, why: 'state MERGED' },
  { at: iso(25), event: 'train.landed', pr: 46943, head: sha(46943) },
  { at: iso(20), event: 'train.green-intake-skip', pr: 46982, why: 'draft' },
];
const ledger = [
  { at: iso(55), event: 'decision', action: 'refuse', cls: 'merge-conflict', pr: 43317, head: sha(43317), why: 'merge-tree conflict on base' },
  { at: iso(54), event: 'decision', action: 'refuse', cls: 'merge-conflict', pr: 46950, head: sha(46950), why: 'merge-tree conflict on base' },
  { at: iso(53), event: 'decision', action: 'refuse', cls: 'ratchet-preflight', pr: 46901, head: sha(46901), why: 'ratchet=1' },
  { at: iso(40), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 46943, head: sha(46943), why: 'receipt 7663424b3ff4 ≠ head 8c51e81a8f06' },
  { at: iso(35), event: 'decision', action: 'refuse', cls: 'review-must-fix', pr: 46943, head: sha(46943), why: 'review fail by reviewer on this head' },
  { at: iso(29), event: 'decision', action: 'skip', cls: null, pr: 46982, head: sha(46982), why: 'draft · event: gate-desk-pregate-light' },
  { at: iso(28), event: 'decision', action: 'skip', cls: null, pr: 46982, head: sha(46982), why: 'draft · event: gate-desk-pregate-light' },
];

function writeJsonl(root: string, name: string, rows: readonly unknown[]) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', name), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
}

function phaseRow(id: string, at: string, by: string, land: number, until: string, phase = 'ACCEL'): PhaseRow {
  return { v: 1, id, type: 'desired', at, by, why: id, phase, targets: { landsPerHour: land, greensPerHour: 10 },
    budgets: {}, until, expiresAt: until, decision: 'approved' } as PhaseRow;
}

function differ(actual: unknown, expected: unknown): string | null {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  return a === e ? null : `${e} != ${a}`;
}

async function prove(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  writeJsonl(root, 'train.jsonl', train);
  writeJsonl(root, 'ledger.jsonl', ledger);
  const config = loadDoctor();
  const observed = await observe(root, NOW, config, { idle: async () => null, env: { ...process.env, LAND_TRAIN_QUEUE: '' } });
  const parks = observed.risk.sources.land?.dists.parks ?? null;
  const refusals = { 'merge-conflict': 2, 'ratchet-preflight': 1 };
  const land = { ok: true, error: null, raw: null, fields: {}, dists: { refusals, parks: parks ?? {} } };
  const facts: Facts = { ...observed, metrics: { ...observed.metrics, lands_per_hour: 5, 'target:lands_per_hour': OP_LAND },
    risk: { ...observed.risk, sources: { ...observed.risk.sources, land } } };
  const targets = { landsPerHour: OP_LAND, greensPerHour: 10 };
  const decided = decide(facts, config.policy, config.risk, targets, config.owners);
  const top = decided.candidates[0];
  const blindLand = { ...land, dists: { refusals } };
  const blind = decide({ ...facts, risk: { ...facts.risk, sources: { ...facts.risk.sources, land: blindLand } } },
    config.policy, config.risk, targets, config.owners);

  const policy = livePhasePolicy();
  const standing = standingTargets();
  const rows = [
    phaseRow('desired-20261216055109', '2026-12-16T05:51:09.306Z', 'OP', OP_LAND, '2026-12-16T13:51:09.306Z'),
    phaseRow('desired-20261216061525', '2026-12-16T06:15:25.685Z', 'GUARDIAN', STANDING_LAND, '2026-12-16T08:15:25.685Z'),
    phaseRow('desired-20261216071518', '2026-12-16T07:15:18.951Z', 'GUARDIAN', STANDING_LAND, '2026-12-16T09:15:18.951Z'),
    phaseRow('desired-20261216071645-auto', '2026-12-16T07:16:45.861Z', 'COS', STANDING_LAND, '2026-12-16T09:15:18.951Z'),
  ];
  for (const row of rows) appendRow(root, row);
  const kept = activePhase(readRows(root), policy, standing, NOW).targets.landsPerHour;
  const late = [...rows, phaseRow('desired-late', '2026-12-16T13:55:00.000Z', 'GUARDIAN', STANDING_LAND, '2026-12-16T15:55:00.000Z')];
  const afterWindow = activePhase(late, policy, standing, Date.parse('2026-12-16T14:00:00Z')).targets.landsPerHour;
  const surge = [...rows, phaseRow('desired-surge', '2026-12-16T07:40:00.000Z', 'GUARDIAN', SURGE_LAND, '2026-12-16T09:40:00.000Z', 'SURGE')];
  const otherPhase = activePhase(surge, policy, standing, NOW).targets.landsPerHour;

  const audit = runAudit({ stateRoot: root, nowMs: NOW, run: () => ({ rc: 0, out: 'sim' }) });
  const auditRow = 'reason' in audit ? null : audit;
  const topIds = auditRow?.top.map(item => item.id) ?? [];
  const reviewHoldPrs = auditRow?.top.find(item => item.id === 'review-hold')?.prs ?? [];

  const bounded = { ...config, policy: { ...config.policy, probe_limits: {
    ...config.policy.probe_limits, idle: { timeout_ms: 5, ttl_min: 1, fail_ttl_min: FAIL_TTL_MIN },
  } } };
  let idleCalls = 0;
  const hanging = () => { idleCalls += 1; return new Promise<null>(() => {}); };
  const probeRoot = join(root, 'probe-fail');
  mkdirSync(probeRoot, { recursive: true });
  const probeAt = Date.parse('2026-12-14T00:16:00Z');
  const first = await observe(probeRoot, probeAt, bounded, { idle: hanging, env: { ...process.env, LAND_TRAIN_QUEUE: '' } });
  const cached = await observe(probeRoot, probeAt + MINUTE, bounded, { idle: hanging, env: { ...process.env, LAND_TRAIN_QUEUE: '' } });
  await observe(probeRoot, probeAt + FAIL_TTL_MIN * MINUTE + 1, bounded, { idle: hanging, env: { ...process.env, LAND_TRAIN_QUEUE: '' } });

  const counts = (row: Record<string, number> | null) => row === null ? null
    : (['draft', 'merged', 'claimed'] as const).map(key => [key, row[key] ?? 0]);
  const actual = {
    parks, cause: top?.cause_key ?? null, owner: top?.owner ?? null, blind: blind.candidates[0]?.cause_key ?? null,
    kept, afterWindow, otherPhase,
    excluded: counts((auditRow?.excluded ?? null) as Record<string, number> | null),
    dropped: DROPPED_PRS.map(pr => auditRow?.top.some(item => item.prs.includes(pr))),
    draftInTop: topIds.includes('other:draft'), staleInTop: topIds.includes('stale-receipt'), mergedInReview: reviewHoldPrs.includes(46943),
    failCached: cached.probes?.idle?.ok === false && typeof cached.probes.idle.cached_at === 'string',
    idleCalls, firstFailed: first.probes?.idle?.ok === false,
  };
  const expected = {
    parks: PARKS, cause: CAUSE, owner: OWNER, blind: BLIND_CAUSE,
    kept: OP_LAND, afterWindow: STANDING_LAND, otherPhase: SURGE_LAND,
    excluded: [['draft', 2], ['merged', 3], ['claimed', 1]],
    dropped: [false, false, false],
    draftInTop: false, staleInTop: false, mergedInReview: false,
    failCached: true, idleCalls: 2, firstFailed: true,
  };
  ctx.recorder.event('doctor-audit-park-input', actual);
  ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: idleCalls, costUsd: 0, timeMs: 0 });
  const diff = differ(actual, expected);
  return diff === null ? { ok: true } : simWorldFailure(diff, 'doctor park input, phase OP target, or audit excluded differed');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DOCTOR-AUDIT-PARK-INPUT',
    title: 'Bottleneck doctor reads park-reason input, keeps the phase OP target, and records non-candidate audit rows as excluded',
    async run(ctx) { return prove(ctx); },
  },
];
