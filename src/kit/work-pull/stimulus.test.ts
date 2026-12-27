// WORK-STIMULUS-PULL — unit tests for YAML stimulus policy, stimulus/threshold math, skill reinforcement,
// supply-hole INCIDENT-ONE-OWNER-CLOCK creation/resolution, and failure paths. Expected values are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, tick as tickIncidents, type IncidentNotice } from '../incident/index.js';
import { loadSeatRoles, parseSeatRoles } from '../seat-area/index.js';
import { seatContract } from '../seat-area/contract.js';
import type { BoardCell } from '../../steward/space/work-next.js';
import { loadPullPolicy, parsePullPolicy } from './index.js';
import { cellAreaOf, cellStimulus, evaluateStimulus, handThreshold } from './stimulus.js';
import { fileLearningStore, inMemoryLearningStore, seedLearningFromFacts } from './stimulus-learning.js';
import { detectSupplyHoles, syncSupplyHoleIncidents, syncSupplyHoleIncidentsWithResolveGuard } from './stimulus-incident.js';

const NOW = Date.parse('2026-11-30T14:00:00.000Z');
const ONE_MINUTE = 60_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

const BASE_POLICY_YAML = `
coordinator_depths: [1, 2]
order:
  priorities: [P0, P1, P2]
writer:
  lease_min: 45
  progress: [claim]
block:
  resolve_on: [reply-to]
`;

describe('WORK-STIMULUS-PULL YAML policy & failure paths', () => {
  test('reads positive stimulus & threshold policy numbers from shipped graphs/policies/work-pull.yaml', () => {
    const p = loadPullPolicy();
    expect(p.stimulus).not.toBeNull();
    const s = p.stimulus!;
    expect(s.enabled).toBe(true);
    expect(s.priorityWeight.P0).toBe(4);
    expect(s.priorityWeight.P1).toBe(2);
    expect(s.priorityWeight.P2).toBe(1);
    expect(s.priorityWeight.default).toBe(0.8);
    expect([s.age.unitMin, s.age.perUnit, s.age.maxFactor]).toEqual([15, 0.25, 6]);
    expect([s.boardPosition.decayPerBoard, s.boardPosition.minFactor, s.boardPosition.rosterBonus]).toEqual([0.15, 0.25, 0.5]);
    expect(s.unclaimedFactor).toBe(1);
    expect([s.threshold.base, s.threshold.homeArea, s.threshold.generalArea, s.threshold.skillStep, s.threshold.min]).toEqual([0.75, 0.55, 0.75, 0.1, 0.15]);
    expect([s.supplyHole.minStimulus, s.supplyHole.unclaimedMin, s.supplyHole.severity, s.supplyHole.clockMin, s.supplyHole.detector, s.supplyHole.ownerFallback]).toEqual([
      3,
      60,
      'P1',
      30,
      'WORK-STIMULUS-PULL',
      'DSP',
    ]);
  });

  test('failure path: missing or invalid stimulus YAML fails explicitly', () => {
    const dir = tempDir('stimulus-yaml-fail-');
    expect(() => loadPullPolicy(join(dir, 'missing-work-pull.yaml'))).toThrow('work-pull policy missing');

    const badYamlPath = join(dir, 'corrupt.yaml');
    writeFileSync(badYamlPath, 'coordinator_depths: [1, 2\n  bad: ::::', 'utf8');
    expect(() => loadPullPolicy(badYamlPath)).toThrow();

    expect(() => parsePullPolicy(BASE_POLICY_YAML + 'stimulus:\n  enabled: true\n')).toThrow('stimulus.priority_weight');
    const equalFloorYaml = BASE_POLICY_YAML + [
      'stimulus:',
      '  enabled: true',
      '  priority_weight: { P0: 4, P1: 2, P2: 1, default: 0.8 }',
      '  age: { unit_min: 15, per_unit: 0.25, max_factor: 6 }',
      '  board_position: { decay_per_board: 0.15, min_factor: 0.25, roster_bonus: 0.5 }',
      '  unclaimed_factor: 1',
      '  threshold: { base: 0.5, home_area: 0.5, general_area: 0.5, skill_step: 0.1, min: 0.5 }',
      '  supply_hole: { min_stimulus: 3, unclaimed_min: 60, severity: P1, clock_min: 30, detector: WORK-STIMULUS-PULL, owner_fallback: DSP }',
    ].join('\n');
    expect(() => parsePullPolicy(equalFloorYaml)).toThrow('stimulus.threshold.min must be strictly less');
    const negativeStepYaml = BASE_POLICY_YAML + [
      'stimulus:',
      '  enabled: true',
      '  priority_weight: { P0: 4, P1: 2, P2: 1, default: 0.8 }',
      '  age: { unit_min: 15, per_unit: 0.25, max_factor: 6 }',
      '  board_position: { decay_per_board: 0.15, min_factor: 0.25, roster_bonus: 0.5 }',
      '  unclaimed_factor: 1',
      '  threshold: { base: 0.75, home_area: 0.55, general_area: 0.75, skill_step: -0.1, min: 0.15 }',
      '  supply_hole: { min_stimulus: 3, unclaimed_min: 60, severity: P1, clock_min: 30, detector: WORK-STIMULUS-PULL, owner_fallback: DSP }',
    ].join('\n');
    expect(() => parsePullPolicy(negativeStepYaml)).toThrow('stimulus.threshold.skill_step');
  });

  test('HAND-TAB-ONE-CONTRACT: seat-roles.yaml thresholds flow onto SeatContract and fail on bad numbers', () => {
    const roles = parseSeatRoles(`
version: 1
default:
  kind: hand
  pool: true
seats:
  HAND-01:
    kind: hand
    pool: true
    thresholds:
      UX: 0.45
      MK: 1.8
`);
    const contract = seatContract('HAND-01', {
      policy: roles,
      ladder: { parentOf: () => 'OP', depthOf: () => 3 },
      defaultLeaseMin: 45,
      seatsRoot: '/tmp/sim',
    });
    expect(contract.thresholds).toEqual({ UX: 0.45, MK: 1.8 });
    expect(() => parseSeatRoles('version: 1\nseats:\n  HAND-01:\n    kind: hand\n    pool: true\n    thresholds:\n      UX: 0\n')).toThrow('thresholds.UX');
  });
});

describe('stimulus scoring, skill reinforcement, and supply-hole incidents', () => {
  test('stimulus = priority × age × board_position × unclaimed grows over time and drops to 0 when claimed', () => {
    const stim = loadPullPolicy().stimulus!;
    const fresh = cellStimulus({ priority: 'P1', updatedAt: new Date(NOW).toISOString() }, { nowMs: NOW, boardIndex: 0, unclaimed: true }, stim);
    const aged = cellStimulus({ priority: 'P1', updatedAt: new Date(NOW - 60 * ONE_MINUTE).toISOString() }, { nowMs: NOW, boardIndex: 0, unclaimed: true }, stim);
    const laterBoard = cellStimulus({ priority: 'P1', updatedAt: new Date(NOW).toISOString() }, { nowMs: NOW, boardIndex: 2, unclaimed: true }, stim);
    const ranked = cellStimulus({ priority: 'P1', updatedAt: new Date(NOW).toISOString() }, { nowMs: NOW, boardIndex: 0, rosterRank: 0, unclaimed: true }, stim);
    const claimed = cellStimulus({ priority: 'P0', updatedAt: new Date(NOW - 120 * ONE_MINUTE).toISOString() }, { nowMs: NOW, boardIndex: 0, unclaimed: false }, stim);

    expect(fresh.stimulus).toBe(2);
    expect(aged.stimulus).toBe(4);
    expect(aged.stimulus).toBeGreaterThan(fresh.stimulus);
    expect(laterBoard.stimulus).toBe(1.4);
    expect(laterBoard.stimulus).toBeLessThan(fresh.stimulus);
    expect(ranked.stimulus).toBe(3);
    expect(ranked.stimulus).toBeGreaterThan(fresh.stimulus);
    expect(claimed.stimulus).toBe(0);
  });

  test('skill reinforcement lowers threshold per (seat, area) and persists via fileLearningStore', () => {
    const stim = loadPullPolicy().stimulus!;
    const dir = tempDir('stimulus-learning-');
    const store = fileLearningStore(dir);
    expect(store.count('HAND-01', 'UX')).toBe(0);

    const before = handThreshold({ seat: 'HAND-01', area: 'UX', completions: store.count('HAND-01', 'UX') }, stim);
    expect(before.effective).toBe(0.75);

    // Record 3 completions in UX (plus 1 duplicate replay that must be ignored).
    expect(store.recordCompletion({ seat: 'HAND-01', area: 'UX', cellId: 'UX-1' })).toEqual({ count: 1, recorded: true });
    expect(store.recordCompletion({ seat: 'HAND-01', area: 'UX', cellId: 'UX-1' })).toEqual({ count: 1, recorded: false });
    expect(store.recordCompletion({ seat: 'HAND-01', area: 'UX', cellId: 'UX-2' })).toEqual({ count: 2, recorded: true });
    expect(store.recordCompletion({ seat: 'HAND-01', area: 'UX', cellId: 'UX-3' })).toEqual({ count: 3, recorded: true });

    // Re-open store from disk to verify atomic persistence.
    const reloaded = fileLearningStore(dir);
    expect(reloaded.count('HAND-01', 'UX')).toBe(3);
    expect(reloaded.count('HAND-01', 'MK')).toBe(0);

    const afterUx = handThreshold({ seat: 'HAND-01', area: 'UX', completions: reloaded.count('HAND-01', 'UX') }, stim);
    const afterMk = handThreshold({ seat: 'HAND-01', area: 'MK', completions: reloaded.count('HAND-01', 'MK') }, stim);
    expect(Number(afterUx.effective.toFixed(4))).toBe(0.45);
    expect(afterUx.effective).toBeLessThan(before.effective);
    expect(afterMk.effective).toBe(0.75);

    // Floor at min (0.15) after many completions.
    const floored = handThreshold({ seat: 'HAND-01', area: 'UX', completions: 20 }, stim);
    expect(floored.effective).toBe(0.15);

    // Seed from fed-state facts.
    const mem = inMemoryLearningStore();
    const added = seedLearningFromFacts(mem, [
      { ts: new Date(NOW).toISOString(), type: 'cell', state: 'green', cell: 'UX-99', doneBy: 'HAND-02' },
    ], () => 'UX');
    expect(added).toBe(1);
    expect(mem.count('HAND-02', 'UX')).toBe(1);
  });

  test('cellAreaOf classifies cells from seat-roles areas, cell prefixes, and coordinator owners', () => {
    const roles = loadSeatRoles();
    expect(cellAreaOf({ id: 'UX-BUTTON', title: 'update src/tui/a.ts' }, { seatRoles: roles })).toBe('UX');
    expect(cellAreaOf({ id: 'DOCS-LANDING', title: 'website/index.html' }, { seatRoles: roles })).toBe('MK');
    expect(cellAreaOf({ id: 'LAND-QUEUE', title: 'land queue', owner: 'OP' }, { isCoordinator: (s) => s === 'OP' })).toBe('LAND');
    expect(cellAreaOf({ id: 'STANDALONE', title: 'misc', owner: 'TC' }, { isCoordinator: (s) => s === 'TC' })).toBe('TC');

    const stim = loadPullPolicy().stimulus!;
    const ev = evaluateStimulus(
      { id: 'UX-1', title: 'src/tui/x.ts', priority: 'P2', updatedAt: new Date(NOW).toISOString() },
      { seat: 'HAND-01', nowMs: NOW, completions: 2, contractThresholds: { UX: 1.1 }, seatRoles: roles },
      stim,
    );
    expect(ev.area).toBe('UX');
    expect(Number(ev.threshold.effective.toFixed(4))).toBe(0.9);
    expect(ev.stimulated).toBe(true);
  });

  test('supply-hole detection opens ONE INCIDENT-ONE-OWNER-CLOCK case, climbs on clock expiry, and resolves when claimed', () => {
    const stim = loadPullPolicy().stimulus!;
    const incPolicy = loadIncidentPolicy().policy!;
    const stateRoot = tempDir('stimulus-incident-');
    const notices: IncidentNotice[] = [];
    const io = { stateRoot, policy: incPolicy, notify: (n: IncidentNotice) => { notices.push(n); } };

    const staleP0: BoardCell = {
      id: 'HOLE-P0',
      title: 'high stimulus unclaimed P0',
      status: 'yellow',
      owner: 'TC',
      priority: 'P0',
      doneCriterion: 'verified',
      updatedAt: new Date(NOW - 75 * ONE_MINUTE).toISOString(),
    };
    const freshP2: BoardCell = {
      id: 'FRESH-P2',
      title: 'fresh P2',
      status: 'yellow',
      priority: 'P2',
      doneCriterion: 'verified',
      updatedAt: new Date(NOW - 5 * ONE_MINUTE).toISOString(),
    };

    const holes = detectSupplyHoles([staleP0, freshP2], { nowMs: NOW, policy: stim, isCoordinator: (s) => s === 'TC' || s === 'OP' });
    expect(holes.map((h) => [h.cellId, h.owner])).toEqual([['HOLE-P0', 'TC']]);
    expect(holes[0]!.stimulus).toBe(9);
    expect(holes[0]!.ageMin).toBe(75);

    // First sync opens ONE incident with single named owner TC and 30m clock.
    const r1 = syncSupplyHoleIncidents(io, holes, new Date(NOW), stim);
    expect(r1.opened.length).toBe(1);
    expect(r1.notices.length).toBe(1);
    const inc = readIncidents(io)[0]!;
    expect(inc.key).toBe('supply-hole:HOLE-P0');
    expect(inc.owner).toBe('TC');
    expect(inc.meta.clockMin).toBe(30);
    expect(Date.parse(inc.meta.deadlineAt) - NOW).toBe(30 * ONE_MINUTE);

    // Second sync merges idempotently without duplicate mail.
    const r2 = syncSupplyHoleIncidents(io, holes, new Date(NOW + 10 * ONE_MINUTE), stim);
    expect(r2.opened.length).toBe(0);
    expect(r2.merged.length).toBe(1);
    expect(r2.notices.length).toBe(0);

    // Clock expiry climbs ladder from TC to next rung.
    const climbed = tickIncidents(io, new Date(NOW + 31 * ONE_MINUTE));
    expect(climbed.climbed.length).toBe(1);

    // Once a hand claims the cell, holes becomes empty and the incident resolves automatically.
    const claimedCell: BoardCell = { ...staleP0, writer: { seat: 'HAND-01', at: new Date(NOW + 35 * ONE_MINUTE).toISOString() } };
    const holesAfterClaim = detectSupplyHoles([claimedCell], { nowMs: NOW + 35 * ONE_MINUTE, policy: stim, isCoordinator: (s) => s === 'TC' || s === 'OP' });
    expect(holesAfterClaim).toEqual([]);
    const r3 = syncSupplyHoleIncidents(io, holesAfterClaim, new Date(NOW + 35 * ONE_MINUTE), stim);
    expect(r3.resolved.length).toBe(1);
    expect(readIncidents(io)[0]!.state).toBe('resolved');
  });

  test('edge path: empty board produces zero supply holes', () => {
    const stim = loadPullPolicy().stimulus!;
    expect(detectSupplyHoles([], { nowMs: NOW, policy: stim })).toEqual([]);
  });
});

describe('WORK-STIMULUS-FLOOD-CAP — the supply-hole flood roll-up counts repeats in place', () => {
  test('hole 13 repeating 2,000× keeps flood:<detector> one open case · count 2000 · a handful of ledger rows', () => {
    const stim = loadPullPolicy().stimulus!;
    const { policy } = loadIncidentPolicy();
    const io = { stateRoot: tempDir('stimulus-flood-cap-'), policy: policy! };
    const cap = policy!.flood.openPerDetectorMax;
    const hole = (i: number) => ({ key: `supply-hole:CELL-${i}`, cellId: `CELL-${i}`, area: 'GENERAL', owner: stim.supplyHole.ownerFallback, stimulus: 9, ageMin: 90, detail: `hole ${i}` });
    const filled = syncSupplyHoleIncidents(io, Array.from({ length: cap }, (_, i) => hole(i)), new Date(NOW), stim);
    expect(filled.opened.length).toBe(cap);
    syncSupplyHoleIncidentsWithResolveGuard(io, Array.from({ length: cap }, (_, i) => hole(i)), new Date(NOW), stim, false); // policy: only reobserved cases count
    const last = hole(cap);
    for (let i = 0; i < 2_000; i++) syncSupplyHoleIncidentsWithResolveGuard(io, [last], new Date(NOW + (i + 1) * 1_000), stim, false);
    const flood = readIncidents(io).filter((c) => c.key === `flood:${stim.supplyHole.detector}` && c.state !== 'resolved');
    expect(flood.length).toBe(1);
    expect(flood[0]!.meta.count).toBe(2_000);
    expect(flood[0]!.history.length).toBeLessThanOrEqual(8);
  });
});
