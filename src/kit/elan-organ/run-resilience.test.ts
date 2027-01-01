import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseOrganSpec, loadOrgans } from './spec.js';
import { simCli } from '../../ux-sim/in-process-cli.js';
import * as elanCli from '../../loop-agent/v5/elan-cli.js';
const { selectLiveOrganGeneration, requestExpiredOrganStops, applyExpiredOrganMoves } = elanCli;
import { createElanLedger } from '../../loop-agent/v5/elan-ledger.js';
import { elanRunDir, loadElanWorkdirPolicy } from '../../worker/workdir-contract.js';
import { emptyBoard, organTick } from './tick.js';

test('failed unit is not reassigned in the failure tick', async () => {
  const spec = parseOrganSpec(readFileSync('graphs/loop-agents/_organs/dev-mission/organ.yaml', 'utf8')).spec!;
  const now = new Date('2026-12-06T00:00:00.000Z');
  const facts = { pending: [{ id: 'one', since: now.toISOString() }], members: { convener: 'up' as const }, hands: null };
  let starts = 0;
  const assign = async () => { starts++; return 'elan:test'; };
  const first = await organTick(spec, null, facts, emptyBoard(), now, { assign });
  expect(starts).toBe(1);
  await organTick(spec, first.state, { ...facts, stages: { 'slot-1': 'failed' } }, first.board, new Date(now.getTime() + 1000), { assign });
  expect(starts).toBe(1);
});

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireTickLock } from '../tick-lock/index.js';
import { parseOrganRetryPolicy } from './retry.js';
import { appendOrganEvent, readOrganEvents, readOrganMemory, readOrganState, runOrganTick, selectOrganGeneration, markBlockedNotified, organStatePath, organsStateRoot, confirmOrganSlotStopped } from './store.js';

const stopAndLock = `
generation_stale_s: 7200
stop: { grace_s: 2, kill_wait_ms: 50 }
lock: { wait_ms: 300, retry_ms: 10 }
`;
const retryPolicy = parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 10, max_per_unit: 3 }' + stopAndLock);
const devSpec = () => parseOrganSpec(readFileSync('graphs/loop-agents/_organs/dev-mission/organ.yaml', 'utf8')).spec!;
const startAt = Date.parse('2026-12-06T00:00:00.000Z');
const at = (s: number) => new Date(startAt + s * 1000);
const pending = [{ id: 'one', since: at(0).toISOString() }];
const liveFacts = { pending, members: { convener: 'up' as const }, hands: null };

test('a selected resume takes ownership before ticks and fences the former owner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-selected-resume-'));
  try {
    const spec = devSpec();
    const old = { host: 'former-remote-host', pid: 101, runId: 'former' };
    const next = { host: 'selected-host', pid: 202, runId: 'selected' };
    const first = await runOrganTick(spec, root, { ...liveFacts, generationOwner: old }, at(0), { assign: () => 'elan:one' });
    const event = await selectLiveOrganGeneration(root, spec.id, { resume: true }, at(1), () => {}, next);
    expect(event?.type).toBe('organ.resumed');
    const resumed = await runOrganTick(spec, root, { ...liveFacts, generationOwner: next }, at(2), {}, first.state.generation, 'active');
    expect(resumed.state.generationOwner).toEqual(next);
    const before = readOrganState(root, spec.id);
    await expect(runOrganTick(spec, root, { ...liveFacts, generationOwner: old }, at(3), {}, first.state.generation, 'active')).rejects.toThrow('organ generation changed');
    expect(readOrganState(root, spec.id)).toEqual(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('retry policy rejects invalid or absent bounds', () => {
  expect(parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 10, max_per_unit: 3 }' + stopAndLock)).toEqual(retryPolicy);
  expect(() => parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 0, max_per_unit: 3 }' + stopAndLock)).toThrow();
  expect(() => parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 1, max_per_unit: 1.2 }' + stopAndLock)).toThrow();
  expect(() => parseOrganRetryPolicy('version: 1')).toThrow();
  const retry = 'version: 1\nretry: { backoff_s: 10, max_per_unit: 3 }';
  expect(() => parseOrganRetryPolicy(retry)).toThrow('stop.grace_s');
  for (const key of ['grace_s', 'kill_wait_ms', 'wait_ms', 'retry_ms']) {
    const invalid = stopAndLock.replace(new RegExp(`\\b${key}: \\d+`, 'u'), `${key}: 0`);
    expect(() => parseOrganRetryPolicy(retry + invalid)).toThrow(key);
  }
});

test('shipped retry policy drives exponential delay and failure cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-shipped-policy-'));
  try {
    const spec = devSpec(); let starts = 0;
    const deps = { assign: async () => `elan:${++starts}` };
    await runOrganTick(spec, root, liveFacts, at(0), deps);
    await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-1': 'failed' }, failureReasons: { 'slot-1': 'first' } }, at(1), deps);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.nextAt).toBe(at(31).toISOString());
    await runOrganTick(spec, root, liveFacts, at(30), deps);
    expect(starts).toBe(1);
    await runOrganTick(spec, root, liveFacts, at(31), deps);
    await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-2': 'failed' }, failureReasons: { 'slot-2': 'second' } }, at(32), deps);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.nextAt).toBe(at(92).toISOString());
    await runOrganTick(spec, root, liveFacts, at(91), deps);
    expect(starts).toBe(2);
    await runOrganTick(spec, root, liveFacts, at(92), deps);
    const third = await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-3': 'failed' }, failureReasons: { 'slot-3': 'third' } }, at(93), deps);
    expect(starts).toBe(3);
    expect(third.moves.filter(m => m.kind === 'unit.blocked').map(m => m.why)).toEqual(['third']);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.failures).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('persisted backoff honors boundary and identical failures block exactly once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-retry-'));
  try {
    const spec = devSpec(); let starts = 0;
    const deps = { retryPolicy, assign: async () => `elan:${++starts}` };
    await runOrganTick(spec, root, liveFacts, at(0), deps);
    const failed = await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-1': 'failed' }, failureReasons: { 'slot-1': 'world locations gate · train' } }, at(1), deps);
    expect(failed.moves.filter(m => m.kind === 'unit.retry-deferred').map(m => m.why)).toEqual(['world locations gate · train']);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.nextAt).toBe(at(11).toISOString());
    await runOrganTick(spec, root, liveFacts, at(10), deps);
    expect(starts).toBe(1);
    await runOrganTick(spec, root, liveFacts, at(11), deps);
    expect(starts).toBe(2);
    const blocked = await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-2': 'failed' }, failureReasons: { 'slot-2': 'world locations gate · train' } }, at(12), deps);
    expect(blocked.moves.filter(m => m.kind === 'unit.blocked').map(m => m.why)).toEqual(['world locations gate · train']);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.blocked).toBe(true);
    const again = await runOrganTick(spec, root, liveFacts, at(100), deps);
    expect(again.moves.filter(m => m.kind === 'unit.blocked')).toHaveLength(0);
    expect(starts).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('different failures reach the configured retry cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-cap-'));
  try {
    const spec = devSpec(); let starts = 0;
    const deps = { retryPolicy, assign: async () => `elan:${++starts}` };
    await runOrganTick(spec, root, liveFacts, at(0), deps);
    await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-1': 'failed' }, failureReasons: { 'slot-1': 'first' } }, at(1), deps);
    await runOrganTick(spec, root, liveFacts, at(11), deps);
    await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-2': 'failed' }, failureReasons: { 'slot-2': 'second' } }, at(12), deps);
    await runOrganTick(spec, root, liveFacts, at(32), deps);
    const third = await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-3': 'failed' }, failureReasons: { 'slot-3': 'third' } }, at(33), deps);
    expect(third.moves.filter(m => m.kind === 'unit.blocked').map(m => m.why)).toEqual(['third']);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.failures).toBe(3);
    expect(starts).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('new mission supersedes active generation and actually assigns its unit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-generation-'));
  try {
    const spec = devSpec(); const starts: string[] = []; const stopped: string[] = [];
    const deps = { assign: async (need: { lease: string }) => { starts.push(need.lease); return `elan:${need.lease}`; } };
    await runOrganTick(spec, root, liveFacts, at(0), deps);
    const event = await selectLiveOrganGeneration(root, spec.id, { line: 'new mission' }, at(1), slot => stopped.push(slot.id));
    expect([event?.type, event?.reason]).toEqual(['organ.superseded', 'superseded by new mission']);
    expect(stopped).toEqual(['slot-1']);
    expect(readOrganMemory(root, spec.id)[0]?.reason).toBe('superseded by new mission');
    expect(readOrganEvents(root, spec.id, 1).map(e => e.type)).toEqual(['organ.superseded']);
    const formed = await runOrganTick(spec, root, liveFacts, at(2), deps);
    expect(formed.state.generation).toBe(2);
    expect(formed.moves.some(m => m.kind === 'split')).toBe(true);
    expect(starts).toEqual(['slot-1', 'slot-1']);
    const resumed = await selectOrganGeneration(root, spec.id, true, at(3), () => { throw new Error('must not stop'); });
    expect(resumed?.type).toBe('organ.resumed');
    expect(readOrganState(root, spec.id)?.phase).toBe('active');
    expect(readOrganState(root, spec.id)?.generation).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { driveLiveOrgan, type LiveOrganDeps, type OrganHumanAsk } from './live.js';
import type { ElanBrain } from './brain.js';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { tellUnitFailed } from './blocked-route.js';
import { liveOrganDeps, recoveredSlotTerminated } from './live-wiring.js';

test('live driver tells the run owner once of the original repeated failure, raises no card, and does not tell it again after reload', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-live-retry-'));
  try {
    const spec = devSpec(); let now = 0; let started = 0; const cards: OrganHumanAsk[] = [], mails: string[] = [];
    const ledger = new DecisionLedger({ stateDir: root, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const brain = { route: 'test', family: 'test', channel: 'native', model: 'test' } as ElanBrain;
    const deps: LiveOrganDeps = {
      door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() {} },
      async start() { started++; return { elan: `e${started}`, done: Promise.resolve({ verdict: 'failed', reason: 'gate · train', artifacts: [] }) }; },
      brainOf: () => brain,
      tick: (facts, clock, d) => runOrganTick(spec, root, facts, clock, { ...d, retryPolicy: parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 1, max_per_unit: 3 }' + stopAndLock) }),
      recoverState: () => readOrganState(root, spec.id),
      markBlockedNotified: (gen, unit, decision) => markBlockedNotified(root, spec.id, gen, unit, decision),
      human: { ask(q) { cards.push(q); return tellUnitFailed(q, { route: () => ({ to: 'RUN-DOCTOR', dueMin: 60, tier: 'delegated' }), mail: (_to, _ref, body) => mails.push(body) }); }, answer: () => null },
      emit() {}, now: () => at(now), sleep: async () => { now++; },
    };
    const input = { spec, units: [{ id: 'one', goal: 'one' }], maxTicks: 7, tickEveryMs: 1 };
    const first = await driveLiveOrgan(input, deps);
    expect(started).toBe(2);
    expect(first.events.filter(e => e.type === 'unit.blocked').map(e => e.reason)).toEqual(['gate · train']);
    expect(cards.map(c => c.problem)).toEqual(['gate · train']);
    expect(ledger.list({ status: 'all' })).toHaveLength(0);
    expect(mails.map(m => [m.includes(': one'), m.includes('gate · train')])).toEqual([[true, true]]);
    expect(first.events.filter(e => e.type === 'human.needed')).toHaveLength(0);
    await driveLiveOrgan(input, deps);
    expect(cards).toHaveLength(1);
    expect(started).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a stuck unit told only to the log is told once and does not hold the organ open (CUSTOMER-NO-INTERNAL-DECISION-CARD)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-live-retry-'));
  try {
    const spec = devSpec(); let now = 0; let started = 0; const cards: OrganHumanAsk[] = [];
    const ledger = new DecisionLedger({ stateDir: root, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const brain = { route: 'test', family: 'test', channel: 'native', model: 'test' } as ElanBrain;
    const deps: LiveOrganDeps = {
      door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() {} },
      async start() { started++; return { elan: `e${started}`, done: Promise.resolve({ verdict: 'failed', reason: 'gate · train', artifacts: [] }) }; },
      brainOf: () => brain,
      tick: (facts, clock, d) => runOrganTick(spec, root, facts, clock, { ...d, retryPolicy: parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 1, max_per_unit: 3 }' + stopAndLock) }),
      recoverState: () => readOrganState(root, spec.id),
      markBlockedNotified: (gen, unit, decision) => markBlockedNotified(root, spec.id, gen, unit, decision),
      human: { ask(q) { cards.push(q); return { delegated: 'recorded on this PC' }; }, answer: () => null },
      emit() {}, now: () => at(now), sleep: async () => { now++; },
    };
    const input = { spec, units: [{ id: 'one', goal: 'one' }], maxTicks: 7, tickEveryMs: 1 };
    const first = await driveLiveOrgan(input, deps);
    expect(first.events.filter(e => e.type === 'human.needed')).toHaveLength(0);
    expect(first.events.filter(e => e.type === 'signal.sent' && e.kind === 'unit-blocked')).toHaveLength(1);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.notification).toBe('recorded on this PC');
    await driveLiveOrgan(input, deps);
    expect(cards).toHaveLength(1);
    expect(ledger.list({ status: 'all' })).toHaveLength(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resume observes an inherited running slot and handles its later failure without immediate reassignment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-resume-'));
  try {
    const spec = devSpec(); let starts = 0; let now = 0; let observations = 0;
    await runOrganTick(spec, root, liveFacts, at(0), { assign: async () => 'elan:previous' });
    const deps: LiveOrganDeps = {
      door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: h.elan, handle: h }; }, release() {} },
      async start() { starts++; return { elan: 'unexpected', done: new Promise(() => {}) }; },
      brainOf: () => ({ route: 'test', family: 'test', channel: 'native', model: 'test' } as ElanBrain),
      recoverSlots: () => [{ slot: 'slot-1', units: ['one'], status: ++observations < 3 ? 'running' : 'failed', reason: 'previous member failed' }],
      tick: (facts, clock, d) => runOrganTick(spec, root, facts, clock, { ...d, retryPolicy }),
      emit() {}, now: () => at(now), sleep: async () => { now++; },
    };
    const result = await driveLiveOrgan({ spec, units: [{ id: 'one', goal: 'one' }], maxTicks: 3, tickEveryMs: 1 }, deps);
    expect(result.events.filter(e => e.type === 'unit.retry-deferred').map(e => e.reason)).toEqual(['previous member failed']);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.failures).toBe(1);
    expect(starts).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('generation saves its original live units and clears them on supersession', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-units-'));
  try {
    const spec = devSpec();
    const original = [{ id: 'one', role: 'part', goal: 'original mission', doneWhen: ['probe:mission-done'] }];
    await runOrganTick(spec, root, { ...liveFacts, liveUnits: original }, at(0), { assign: async () => 'elan:first' });
    expect(readOrganState(root, spec.id)?.liveUnits).toEqual(original);
    selectOrganGeneration(root, spec.id, true, at(1), () => { throw new Error('resume must not stop'); });
    expect(readOrganState(root, spec.id)?.liveUnits).toEqual(original);
    selectOrganGeneration(root, spec.id, false, at(2), () => {});
    expect(readOrganState(root, spec.id)?.liveUnits).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('blocked card refusal and exception are retried across runs until recorded', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-notify-'));
  try {
    const spec = devSpec(); let now = 0; let attempts = 0;
    const deps: LiveOrganDeps = {
      door: { async open(_n, _b, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() {} },
      async start() { return { elan: 'failure', done: Promise.resolve({ verdict: 'failed', reason: 'gate unavailable', artifacts: [] }) }; },
      brainOf: () => ({ route: 'test', family: 'test', channel: 'native', model: 'test' } as ElanBrain),
      tick: (facts, clock, d) => runOrganTick(spec, root, facts, clock, { ...d, retryPolicy: parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 1, max_per_unit: 1 }' + stopAndLock) }),
      recoverState: () => readOrganState(root, spec.id),
      markBlockedNotified: (gen, unit, decision) => markBlockedNotified(root, spec.id, gen, unit, decision),
      human: { ask() { attempts++; if (attempts === 1) return { refused: 'ledger busy' }; if (attempts === 2) throw new Error('offline'); return { id: 'D-1', options: [] }; }, answer: () => null },
      emit() {}, now: () => at(now), sleep: async () => { now++; },
    };
    const input = { spec, units: [{ id: 'one', goal: 'one' }], maxTicks: 2, tickEveryMs: 1 };
    await driveLiveOrgan(input, deps);
    expect(attempts).toBe(1);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.notification).toBeUndefined();
    await driveLiveOrgan(input, deps);
    expect(attempts).toBe(3);
    expect(readOrganState(root, spec.id)?.units.one?.retry?.notification).toBe('D-1');
    await driveLiveOrgan(input, deps);
    expect(attempts).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supersession leaves state active until the old member has stopped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-stop-'));
  try {
    const spec = devSpec(); let starts = 0; let alive = true; let stops = 0;
    const deps = { assign: async () => `elan:${++starts}` };
    await runOrganTick(spec, root, liveFacts, at(0), deps);
    const stop = () => { stops++; if (alive) throw new Error('waiting for previous Elans to exit'); };
    expect(() => selectOrganGeneration(root, spec.id, false, at(1), stop)).toThrow('waiting for previous Elans');
    expect(readOrganState(root, spec.id)?.phase).toBe('active');
    expect(starts).toBe(1);
    expect(readOrganEvents(root, spec.id, 1).filter(e => e.type === 'organ.superseded')).toHaveLength(0);
    alive = false;
    selectOrganGeneration(root, spec.id, false, at(2), stop);
    await runOrganTick(spec, root, liveFacts, at(3), deps);
    expect(stops).toBe(2); expect(starts).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('resume restores already completed units and packages when the inherited member finishes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-resume-done-'));
  try {
    const base = devSpec();
    const spec = { ...base, package: { package: { id: 'p', title: 'P', parts: [] }, checks: [], conflict: { site: 'test', maxReassign: 0 } } } as typeof base;
    const both = [{ id: 'one', since: at(0).toISOString() }, { id: 'two', since: at(0).toISOString() }];
    await runOrganTick(spec, root, { ...liveFacts, pending: both }, at(0), { assign: async () => 'elan:old' });
    const state = readOrganState(root, spec.id)!;
    state.units.one!.done = true;
    state.units.one!.slot = null;
    state.slots[0]!.units = ['two'];
    state.slots.push({ ...state.slots[0]!, id: 'slot-old', units: ['one'], status: 'done' });
    const artifact = (name: string) => ({ apiVersion: 'elanous/elan-artifact@1' as const, id: `part.${name}`, kind: 'doc' as const, title: name, path: `/${name}`, producedBy: { elan: 'old', template: 'test', role: 'part' }, version: 1, facts: { count: 42 } });
    const firstArtifact = artifact('first'); const secondArtifact = artifact('second');
    let packagedParts: unknown;
    writeFileSync(organStatePath(root, spec.id), JSON.stringify(state));
    let now = 1; let observations = 0; let packages = 0; let premature = false;
    const deps: LiveOrganDeps = {
      door: { async open() { throw new Error('must not reassign'); }, release() {} },
      async start() { throw new Error('must not restart'); },
      brainOf: () => ({ route: 'test', family: 'test', channel: 'native', model: 'test' } as ElanBrain),
      recoverState: () => readOrganState(root, spec.id),
      recoverOutputs: (_gen, slots) => ({ part: slots.map(slot => slot === 'slot-old' ? firstArtifact : secondArtifact) }),
      recoverSlots: () => [{ slot: 'slot-1', units: ['two'], status: ++observations < 3 ? 'running' : 'done', reason: 'finished' }],
      tick: (facts, clock, d) => runOrganTick(spec, root, facts, clock, d),
      async aggregate(input) { packagedParts = input.parts; packages++; premature = observations < 3; return { outcome: 'package-ok', path: [], package: { id: 'p', title: 'P', parts: [] }, checks: [], moves: [] }; },
      emit() {}, now: () => at(now), sleep: async () => { now++; },
    };
    const result = await driveLiveOrgan({ spec, units: [{ id: 'one', goal: 'one' }, { id: 'two', goal: 'two' }], maxTicks: 4, tickEveryMs: 1 }, deps);
    expect(packagedParts).toEqual({ part: [secondArtifact, firstArtifact] });
    expect(premature).toBe(false); expect(packages).toBe(1); expect(result.delivered).toBe(true);
    expect(result.note?.unitsDone).toEqual(['one', 'two']);
    expect(result.events.find(e => e.type === 'aggregate')?.gen).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('pending blocked notification survives budget dissolution until delivery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-notify-budget-'));
  try {
    const base = devSpec();
    const spec = { ...base, budget: { ...base.budget, elanRunsMax: 1 } };
    const deps = { retryPolicy: parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 1, max_per_unit: 1 }' + stopAndLock), assign: async () => 'elan:test' };
    await runOrganTick(spec, root, liveFacts, at(0), deps);
    const failed = await runOrganTick(spec, root, { ...liveFacts, stages: { 'slot-1': 'failed' }, failureReasons: { 'slot-1': 'gate unavailable' } }, at(1), deps);
    expect(failed.state.phase).toBe('active');
    expect(failed.state.units.one?.retry?.blocked).toBe(true);
    markBlockedNotified(root, spec.id, failed.state.generation, 'one', 'D-1');
    const after = await runOrganTick(spec, root, liveFacts, at(2), deps);
    expect(after.state.phase).toBe('dormant');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('supersession rejects orphan and missing ledger rows, and waits for actual termination', () => {
  const slot = { id: 'slot-1', body: 'elan:elan-old-1' } as import('./tick.js').OrganSlot;
  const row = { id: 'elan-old-1', parent: 'organ:dev-mission:slot-1', state: 'active', endedAt: null, reason: null } as import('../../loop-agent/v5/elan-ledger.js').ElanRow;
  const stops: string[] = [];
  const request = (id: string) => { stops.push(id); return true; };
  expect(() => confirmOrganSlotStopped(slot, 'dev-mission', [], request)).toThrow('ledger row missing');
  expect(() => confirmOrganSlotStopped(slot, 'dev-mission', [row], request)).toThrow('waiting for previous Elans');
  expect(stops).toEqual(['elan-old-1']);
  row.state = 'retired'; row.endedAt = at(1).toISOString(); row.reason = 'orphan: no tick since yesterday';
  expect(() => confirmOrganSlotStopped(slot, 'dev-mission', [row], request)).toThrow('cannot confirm clean termination');
  row.reason = 'cleanse: 1 residue · stopped';
  expect(() => confirmOrganSlotStopped(slot, 'dev-mission', [row], request)).toThrow('cannot confirm clean termination');
  row.reason = 'stopped: superseded by new mission';
  expect(() => confirmOrganSlotStopped(slot, 'dev-mission', [row], request)).not.toThrow();
});


test('stale live holder cannot be treated as terminated for reassignment', () => {
  const row = { state: 'active', holderPid: 123, holderHost: 'here', endedAt: null, reason: null } as import('../../loop-agent/v5/elan-ledger.js').ElanRow;
  expect(recoveredSlotTerminated(row, 'here', () => true)).toBe(false);
  expect(recoveredSlotTerminated(row, 'here', () => false)).toBe(true);
  expect(recoveredSlotTerminated(row, 'elsewhere', () => false)).toBe(false);
  expect(recoveredSlotTerminated(undefined, 'here', () => false)).toBe(false);
  row.state = 'retired'; row.endedAt = at(1).toISOString(); row.reason = 'orphan: stale';
  expect(recoveredSlotTerminated(row, 'here', () => true)).toBe(false);
});


test('live resume recovers completed and inherited artifacts from actual run directories', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-artifact-recovery-'));
  try {
    const base = devSpec();
    const spec = { ...base, package: { package: { id: 'p', title: 'P', parts: [] }, checks: [], conflict: { site: 'test', maxReassign: 0 } } } as typeof base;
    const ledger = createElanLedger(join(root, 'elans', 'ledger'), () => at(1));
    const claim = ledger.claim({ template: 'dev-mission', area: 'test', goal: 'two', owner: 'test', parent: `organ:${spec.id}:slot-1`, holder: 'test', holderPid: process.pid, maxActive: 1, staleMs: 60000, reuse: null });
    if (!claim.ok) throw new Error(claim.detail);
    const id = claim.row.id;
    const both = ['one', 'two'].map(id => ({ id, since: at(0).toISOString() }));
    await runOrganTick(spec, root, { ...liveFacts, pending: both }, at(0), { assign: async () => `elan:${id}` });
    const state = readOrganState(root, spec.id)!;
    state.units.one!.done = true; state.units.one!.slot = null;
    state.slots[0]!.units = ['two'];
    state.slots.push({ ...state.slots[0]!, id: 'slot-old', units: ['one'], status: 'done', body: 'elan:previous' });
    writeFileSync(organStatePath(root, spec.id), JSON.stringify(state));
    for (const [elan, name] of [['previous', 'first'], [id, 'second']]) {
      const dir = join(elanRunDir(root, elan!, loadElanWorkdirPolicy()), 'bodies', 'body', 'artifacts');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${name}.artifact.json`), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: `part.${name}`, kind: 'doc', title: name, path: `/${name}`, producedBy: { elan, template: 'test', role: 'part' }, version: 1, facts: { value: 42 } }));
    }
    const previousDir = join(elanRunDir(root, 'previous', loadElanWorkdirPolicy()), 'bodies', 'body', 'artifacts');
    const first = JSON.parse(readFileSync(join(previousDir, 'first.artifact.json'), 'utf8'));
    writeFileSync(join(previousDir, 'extra.artifact.json'), JSON.stringify({ ...first, id: 'part.extra', title: 'extra', path: '/extra' }));
    const recorded = { organ: spec.id, gen: state.generation, type: 'artifact.produced', slot: 'slot-old', dept: 'part', envelope: first };
    appendOrganEvent(root, recorded);
    const live = await liveOrganDeps(spec, root);
    expect(live.recoverSlots!()[0]?.status).toBe('running');
    ledger.end(id, 'test', 'done', 'finished', null, 0);
    expect(live.recoverSlots!()[0]?.status).toBe('done');
    let parts: Record<string, readonly import('./artifact.js').ArtifactEnvelope[]> | undefined;
    const deps: LiveOrganDeps = { ...live, door: { ...live.door, release() {} }, context: undefined, emit() {}, now: () => at(2), sleep: async () => {},
      async aggregate(input) { parts = input.parts; return { outcome: 'package-ok', path: [], package: { id: 'p', title: 'P', parts: [] }, checks: [], moves: [] }; } };
    await driveLiveOrgan({ spec, units: [{ id: 'one', goal: 'one' }, { id: 'two', goal: 'two' }], maxTicks: 2, tickEveryMs: 1 }, deps);
    expect(parts?.part?.filter(a => a.id !== 'part.extra').map(a => [a.id, a.facts.value])).toEqual([['part.second', 42], ['part.first', 42]]);
    expect(parts?.part?.map(a => a.id).sort()).toEqual(['part.extra', 'part.first', 'part.second']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('--units preserves the active generation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plain-organ-'));
  try {
    const config = join(root, 'config'); const bin = join(root, 'bin');
    mkdirSync(join(config, 'land-graph'), { recursive: true }); mkdirSync(bin, { recursive: true });
    const head = 'a'.repeat(40); const now = new Date();
    const lines = [101, 102, 103].map(pr => JSON.stringify({ at: now.toISOString(), mode: 'live', pr, head, event: 'decision', action: 'refuse', cls: 'review-must-fix', why: 'fix', next: { owner: 'OP', action: 'fix' } }));
    writeFileSync(join(config, 'land-graph', 'ledger.jsonl'), lines.join('\n') + '\n');
    const gh = join(bin, 'gh');
    writeFileSync(gh, `#!/bin/sh\nprintf '%s\\n' '{"state":"OPEN","isDraft":false,"headRefOid":"${head}"}'\n`); chmodSync(gh, 0o755);
    const spec = loadOrgans().find(o => o.name === 'land-repair')!.spec!;
    const old = ['old-one', 'old-two', 'old-three'].map(id => ({ id, since: now.toISOString() }));
    await runOrganTick(spec, config, { pending: old, members: { convener: 'up', doctor: 'up' }, hands: null }, now);
    expect(readOrganState(config, spec.id)?.phase).toBe('active');
    const unitsFile = join(root, 'units.json');
    writeFileSync(unitsFile, JSON.stringify(old.map(u => ({ id: u.id, goal: u.id }))));
    const child = await simCli(['elan', 'organs', '--run', 'land-repair', '--units', unitsFile, '--max-ticks', '1'], { mode: 'spawn', stateRoot: config, configRoot: config, env: { PATH: `${bin}:${process.env.PATH}` }, allowPaths: [['elan', 'organs']] });
    expect(child.stdout + child.stderr).not.toContain('organ.superseded');
    expect(readOrganEvents(config, spec.id, 1).some(e => e.type === 'organ.superseded')).toBe(false);
    const state = readOrganState(config, spec.id)!;
    expect(state.generation).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 45000);

test('expired organ cannot dissolve over a still-live inherited member', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-inherited-live-'));
  try {
    const spec = devSpec();
    const ledger = createElanLedger(join(root, 'elans', 'ledger'), () => at(0));
    const claim = ledger.claim({ template: 'dev-mission', area: 'test', goal: 'one', owner: 'test', parent: `organ:${spec.id}:slot-1`, holder: 'test', holderPid: process.pid, maxActive: 1, staleMs: 60000, reuse: null });
    if (!claim.ok) throw new Error(claim.detail);
    await runOrganTick(spec, root, liveFacts, at(0), { assign: async () => `elan:${claim.row.id}` });
    const live = await liveOrganDeps(spec, root);
    let starts = 0;
    const deps: LiveOrganDeps = { ...live, door: { async open() { starts++; throw new Error('must not reassign'); }, release() {} },
      context: undefined, emit() {}, now: () => at((spec.budget.wallMin + spec.dissolve.idleMin + 10) * 60), sleep: async () => {} };
    const result = await driveLiveOrgan({ spec, units: [{ id: 'one', goal: 'one' }], maxTicks: 2, tickEveryMs: 1 }, deps);
    expect(starts).toBe(0);
    expect(result.dissolved).toBe(false);
    expect(readOrganState(root, spec.id)?.slots[0]?.status).toBe('running');
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('wall budget requests stop before dissolving after slot termination', async () => {
  const spec = devSpec();
  const first = await organTick(spec, null, liveFacts, emptyBoard(), at(0), { assign: async () => 'elan:test' });
  const expired = await organTick(spec, first.state, liveFacts, first.board, at((spec.budget.wallMin + 1) * 60), {});
  expect(expired.moves.some(m => m.kind === 'stop' && m.slot === 'slot-1')).toBe(true);
  expect(expired.state.phase).toBe('active');
  const requests: string[] = [];
  requestExpiredOrganStops(expired.moves, (id, reason) => requests.push(`${id}: ${reason}`));
  expect(requests).toEqual([`test: wall budget ${spec.budget.wallMin}m`]);
  const ended = await organTick(spec, expired.state, { ...liveFacts, members: { ...liveFacts.members, 'slot-1': 'down' as const } }, expired.board, at((spec.budget.wallMin + 1) * 60 + 1), {});
  expect(ended.moves.some(m => m.kind === 'dissolve')).toBe(true);
});


test('expired organ escalates past grace and dissolves after its holder exits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-kill-'));
  // Ignored TERM survives exec, so the sleep can only exit here after SIGKILL.
  const child = Bun.spawn(['sh', '-c', 'trap "" TERM; echo ready; exec sleep 60'], { stdout: 'pipe' });
  try {
    await child.stdout.getReader().read();
    const spec = devSpec();
    const ledger = createElanLedger(join(root, 'elans', 'ledger'), () => at(0));
    const claim = ledger.claim({ template: 'dev-mission', area: 'test', goal: 'one', owner: 'test', parent: `organ:${spec.id}:slot-1`,
      holder: 'test', holderPid: child.pid, maxActive: spec.budget.elanRunsMax, staleMs: Infinity, reuse: null });
    if (!claim.ok) throw new Error(claim.detail);
    const id = claim.row.id;
    const deps = { retryPolicy, assign: async () => `elan:${id}` };
    await runOrganTick(spec, root, liveFacts, at(0), deps);
    const expiry = (spec.budget.wallMin + 1) * 60; // not-policy: seconds per minute and one step past the boundary
    const stopping = await runOrganTick(spec, root, liveFacts, at(expiry), deps);
    expect(stopping.state.stoppingSince).toBe(at(expiry).toISOString());
    expect(stopping.moves.some(move => move.kind === 'stop')).toBe(true);
    await applyExpiredOrganMoves(stopping.moves, spec.id, ledger, retryPolicy.stop);
    expect(ledger.get(id)?.stopRequested).toBe(`wall budget ${spec.budget.wallMin}m`);
    const graceEnd = expiry + retryPolicy.stop.graceSeconds;
    const withinGrace = await runOrganTick(spec, root, liveFacts, at(graceEnd), deps);
    expect(withinGrace.moves.some(move => move.kind === 'kill')).toBe(false);
    expect(child.signalCode).toBeNull();

    const overdue = await runOrganTick(spec, root, liveFacts, at(graceEnd + 1), deps);
    expect(overdue.moves.find(move => move.kind === 'kill')?.body).toBe(`elan:${id}`);
    await applyExpiredOrganMoves(overdue.moves, spec.id, ledger, retryPolicy.stop);
    await child.exited;
    expect(child.signalCode).toBe('SIGKILL');
    expect(ledger.get(id)).toMatchObject({ state: 'retired', verdict: 'failed' });

    const live = await liveOrganDeps(spec, root);
    expect(live.recoverSlots?.()).toEqual([expect.objectContaining({ slot: 'slot-1', status: 'failed' })]);
    const ended = await runOrganTick(spec, root, { ...liveFacts, members: { ...liveFacts.members, 'slot-1': 'down' } }, at(graceEnd + 2), deps);
    expect(ended.state.phase).toBe('dormant');
    expect(ended.moves.some(move => move.kind === 'dissolve')).toBe(true);
  } finally {
    child.kill('SIGKILL');
    await child.exited;
    rmSync(root, { recursive: true, force: true });
  }
});

test('tick waits for a shared board holder and times out while it stays held', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-board-contention-'));
  const boardRoot = organsStateRoot(root);
  const fileName = 'hand-board.lock';
  const spec = devSpec();
  const deps = { retryPolicy };
  mkdirSync(boardRoot, { recursive: true });
  try {
    const holder = acquireTickLock(boardRoot, new Date(), { fileName });
    if (holder.held) throw new Error('test could not hold board');
    const release = setTimeout(holder.release, retryPolicy.lock.retryMs);
    try {
      await runOrganTick(spec, root, liveFacts, at(0), deps);
      expect(readOrganState(root, spec.id)?.phase).toBe('active');
    } finally { clearTimeout(release); }

    const busy = acquireTickLock(boardRoot, new Date(), { fileName });
    if (busy.held) throw new Error('test could not hold board again');
    try {
      const start = performance.now();
      await expect(runOrganTick(spec, root, liveFacts, at(1), deps)).rejects.toThrow(
        `organ board busy during tick: ${fileName} held by pid ${process.pid} after ${retryPolicy.lock.waitMs}ms`,
      );
      expect(performance.now() - start).toBeGreaterThanOrEqual(retryPolicy.lock.waitMs);
      expect(readOrganState(root, spec.id)?.lastTickAt).toBe(at(0).toISOString());
    } finally { busy.release(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('wall stop remains in effect after a member reports termination', async () => {
  const spec = devSpec();
  const first = await organTick(spec, null, liveFacts, emptyBoard(), at(0), { assign: async () => 'elan:test' });
  const expired = await organTick(spec, first.state, liveFacts, first.board, at((spec.budget.wallMin + 1) * 60), {});
  expect(expired.moves.some(m => m.kind === 'stop')).toBe(true);
  const ended = await organTick(spec, expired.state, { ...liveFacts, stages: { 'slot-1': 'failed' } }, expired.board, at((spec.budget.wallMin + 1) * 60 + 1), {});
  expect(ended.moves.some(m => m.kind === 'dissolve')).toBe(true);
  expect(ended.moves.some(m => m.kind === 'split' || m.kind === 'resplit')).toBe(false);
});

test('exhausted run budget lets the last live slot finish without starting backlog', async () => {
  const base = devSpec();
  const spec = { ...base, budget: { ...base.budget, elanRunsMax: 1 }, members: base.members.map(m => m.kind === 'task' ? { ...m, max: 1 } : m) };
  const facts = { ...liveFacts, pending: [{ id: 'one', since: at(0).toISOString() }, { id: 'two', since: at(0).toISOString() }] };
  let starts = 0;
  const deps = { assign: async () => { starts++; return 'elan:test'; } };
  let result = await organTick(spec, null, facts, emptyBoard(), at(0), deps);
  expect(result.moves.some(m => m.kind === 'stop')).toBe(false);
  expect(result.state.phase).toBe('active');
  for (let i = 0; i < spec.verbs.length; i++) {
    const pendingNow = i === spec.verbs.length - 1 ? facts.pending.filter(u => u.id !== 'one') : facts.pending;
    result = await organTick(spec, result.state, { ...facts, pending: pendingNow, stages: { 'slot-1': 'done' } }, result.board, at(i + 1), deps);
    expect(result.moves.some(m => m.kind === 'stop')).toBe(false);
  }
  expect(starts).toBe(1);
  expect(result.note?.unitsDone).toEqual(['one']);
  expect(result.note?.unitsLeft).toEqual(['two']);
  expect(result.moves.some(m => m.kind === 'dissolve')).toBe(true);
});

test('stale generation tick is rejected without changing the new generation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-stale-generation-'));
  try {
    const spec = devSpec();
    await runOrganTick(spec, root, liveFacts, at(0), { assign: async () => 'elan:old' });
    selectOrganGeneration(root, spec.id, false, at(1), () => {});
    await runOrganTick(spec, root, { ...liveFacts, pending: [{ id: 'new', since: at(2).toISOString() }] }, at(2));
    const before = readFileSync(organStatePath(root, spec.id), 'utf8');
    await expect(runOrganTick(spec, root, liveFacts, at(3), {}, 1)).rejects.toThrow('generation');
    expect(readFileSync(organStatePath(root, spec.id), 'utf8')).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supersede requests both members and waits for delayed receipts in one selection', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-stop-two-'));
  try {
    const spec = devSpec();
    await runOrganTick(spec, root, liveFacts, at(0), { assign: async () => 'elan:first' });
    const state = readOrganState(root, spec.id)!;
    state.slots.push({ ...state.slots[0]!, id: 'slot-2', body: 'elan:second' });
    writeFileSync(organStatePath(root, spec.id), JSON.stringify(state));
    const rows = state.slots.map(slot => ({ id: slot.body!.slice(5), parent: `organ:${spec.id}:${slot.id}`, state: 'active', endedAt: null, reason: null } as import('../../loop-agent/v5/elan-ledger.js').ElanRow));
    const requested: string[] = []; let waits = 0;
    const event = await selectOrganGeneration(root, spec.id, false, at(1), slot => confirmOrganSlotStopped(slot, spec.id, rows, id => { requested.push(id); return true; }), async () => {
      waits++;
      expect(requested).toEqual(['first', 'second']);
      for (const row of rows) { row.state = 'retired'; row.endedAt = at(2).toISOString(); row.reason = 'stopped'; }
    });
    expect(waits).toBe(1); expect(event?.type).toBe('organ.superseded');
    const formed = await runOrganTick(spec, root, liveFacts, at(3));
    expect(formed.state.generation).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supersede times out without creating a new generation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-stop-timeout-'));
  try {
    const spec = devSpec();
    await runOrganTick(spec, root, liveFacts, at(0), { assign: async () => 'elan:first' });
    const slot = readOrganState(root, spec.id)!.slots[0]!;
    const row = { id: 'first', parent: `organ:${spec.id}:${slot.id}`, state: 'active', endedAt: null, reason: null } as import('../../loop-agent/v5/elan-ledger.js').ElanRow;
    await expect(selectOrganGeneration(root, spec.id, false, at(1), s => confirmOrganSlotStopped(s, spec.id, [row], () => true), async () => {})).rejects.toThrow('stop confirmation timed out');
    expect(readOrganState(root, spec.id)?.generation).toBe(1);
    expect(readOrganState(root, spec.id)?.phase).toBe('active');
    expect(readOrganEvents(root, spec.id, 1).some(e => e.type === 'organ.superseded')).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('old live driver stops when superseded before its next tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-driver-fenced-'));
  try {
    const spec = devSpec();
    await runOrganTick(spec, root, liveFacts, at(0), { assign: async () => 'elan:old' });
    const live = await liveOrganDeps(spec, root);
    let snapshot = '';
    const deps: LiveOrganDeps = { ...live, context: undefined, door: { async open() { throw new Error('unexpected assignment'); }, release() {} },
      emit() {}, now: () => at(2), sleep: async () => {
        await selectOrganGeneration(root, spec.id, false, at(3), () => {});
        await runOrganTick(spec, root, { ...liveFacts, pending: [{ id: 'new', since: at(4).toISOString() }] }, at(4));
        snapshot = readFileSync(organStatePath(root, spec.id), 'utf8');
      } };
    const result = await driveLiveOrgan({ spec, units: [{ id: 'one', goal: 'old' }], maxTicks: 2, tickEveryMs: 1 }, deps);
    expect(result.events.filter(e => e.type === 'organ.fenced')).toHaveLength(1);
    expect(readFileSync(organStatePath(root, spec.id), 'utf8')).toBe(snapshot);
    expect(readOrganState(root, spec.id)?.units.new).toBeDefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
