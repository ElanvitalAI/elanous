import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rig } from '../../ux-sim/sim-world/fleet/spot-edge-conductor.js';
import { loadSpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import { nodePull, readCheckpointState } from './graph-nodes.js';

test('the checkpoint pull retains open case work while removing unrelated ended work', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-checkpoint-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const pulls: string[] = [];
    const r = rig(dir, 'goal', () => false, { fetchCheckpoints: host => { pulls.push(host); return { ok: true, refs: [] }; } }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    ledger.batches.active = { id: 'active', host: 'old', state: 'placed', ship: true, goals: [], at: '2026-12-27T00:00:00Z' };
    ledger.goals.goal.status = 'carded';
    ledger.goals.other = { ...ledger.goals.goal, id: 'other', status: 'carded' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const row = (goal: string) => ({ goal, host: 'old', head: 'a'.repeat(40), ref: `refs/kept/${goal}`, base: null, reason: null, at: '2026-12-27T00:00:00.000Z' });
    writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: { goal: row('goal'), other: row('other') } }));
    const failure = { id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: [JSON.stringify(['batch', 'goal'])] };
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(failure) + '\n');
    const d = r.d(new Date('2026-12-27T00:05:00Z'));
    nodePull(d);
    expect(pulls).toEqual(['old']);
    expect(Object.keys(readCheckpointState(d).goals)).toEqual(['goal']);
    expect(readCheckpointState(d).goals.goal!.head).toBe('a'.repeat(40));
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals)).toEqual(['goal']);
    writeFileSync(join(root, 'failure-inbox.jsonl'), '{broken\n');
    expect(() => nodePull(d)).toThrow();
    expect(Object.keys(readCheckpointState(d).goals)).toEqual(['goal']);
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failure, status: 'closed' }) + '\n');
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals)).toEqual(['goal']);
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failure, status: 'closed', proof: 'unknown' }) + '\n');
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals)).toEqual(['goal']);
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failure, status: 'closed', proof: 'merged #42' }) + '\n');
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals)).toEqual(['goal']);
    ledger.goals.goal.status = 'done';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('open cases and missing proof evidence both retain checkpoints until their own release', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-and-proof-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const r = rig(dir, 'case-goal', () => false, { fetchCheckpoints: () => ({ ok: true, refs: [] }) }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    ledger.goals['case-goal'].status = 'carded';
    ledger.goals['proof-goal'] = { ...ledger.goals['case-goal'], id: 'proof-goal', cls: 'missing-proof-evidence' };
    ledger.goals.other = { ...ledger.goals['case-goal'], id: 'other' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const row = (goal: string) => ({ goal, host: 'old', head: 'a'.repeat(40), ref: `refs/kept/${goal}`, base: null, reason: null, at: '2026-12-27T00:00:00.000Z' });
    writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: { 'case-goal': row('case-goal'), 'proof-goal': row('proof-goal'), other: row('other') } }));
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: [JSON.stringify(['batch', 'case-goal'])] }) + '\n');
    const d = r.d(new Date('2026-12-27T00:05:00Z'));
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals).sort()).toEqual(['case-goal', 'proof-goal']);
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals).sort()).toEqual(['case-goal', 'proof-goal']);
    ledger.goals['proof-goal'].doctored = [{ way: 'partial' }];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals)).toEqual(['case-goal']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a finished case batch is pulled even after the ordinary recovery window', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-checkpoint-ended-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const pulls: string[] = [];
    const r = rig(dir, 'goal', () => false, { fetchCheckpoints: host => { pulls.push(host); return { ok: true, refs: [{ goal: 'goal', head: 'cccccccccccccccccccccccccccccccccccccccc', base: null, reason: 'finished' }] }; } }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    ledger.goals.goal = { ...ledger.goals.goal, status: 'carded', batch: 'batch', host: 'old' };
    ledger.batches.batch = { id: 'batch', host: 'old', state: 'harvested', ship: true, goals: ['goal'], at: '2026-12-27T00:00:00Z', finishedAt: '2026-12-27T00:01:00Z' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: [JSON.stringify(['batch', 'goal'])] }) + '\n');
    const d = r.d(new Date('2026-12-27T06:00:00Z'));
    nodePull(d);
    expect(pulls).toEqual(['old']);
    expect(readCheckpointState(d).goals.goal?.head).toBe('cccccccccccccccccccccccccccccccccccccccc');
    nodePull(d);
    expect(pulls).toEqual(['old']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a case checkpoint saved before the batch ended is fetched again', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-checkpoint-final-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    let calls = 0;
    const r = rig(dir, 'goal', () => false, { fetchCheckpoints: () => { calls++; return { ok: true, refs: [{ goal: 'goal', head: 'ffffffffffffffffffffffffffffffffffffffff', base: null, reason: 'final' }] }; } }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    ledger.goals.goal = { ...ledger.goals.goal, status: 'carded', batch: 'batch', host: 'old' };
    ledger.batches.batch = { id: 'batch', host: 'old', state: 'harvested', ship: true, goals: ['goal'], at: '2026-12-27T00:00:00Z', finishedAt: '2026-12-27T00:10:00Z' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: { goal: { goal: 'goal', host: 'old', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', ref: 'refs/kept/goal', base: null, reason: null, at: '2026-12-27T00:05:00Z' } } }));
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: [JSON.stringify(['batch', 'goal'])] }) + '\n');
    const d = r.d(new Date('2026-12-27T06:00:00Z'));
    nodePull(d);
    expect(calls).toBe(1);
    expect(readCheckpointState(d).goals.goal?.head).toBe('ffffffffffffffffffffffffffffffffffffffff');
    nodePull(d);
    expect(calls).toBe(1);
    const saved = readCheckpointState(d);
    saved.goals.goal = { ...saved.goals.goal!, at: '2026-12-27T00:05:00Z' };
    saved.hosts = {};
    writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify(saved));
    nodePull(d);
    expect(calls).toBe(2);
    expect(readCheckpointState(d).goals.goal?.at).toBe('2026-12-27T06:00:00.000Z');
    nodePull(d);
    expect(calls).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('case recovery retries a failed pull but never follows a stale batch receipt', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-checkpoint-retry-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    let calls = 0;
    const r = rig(dir, 'goal', () => false, { fetchCheckpoints: () => {
      calls++;
      return calls === 1 ? { ok: false, detail: 'unreachable' } : { ok: true, refs: [{ goal: 'goal', head: 'dddddddddddddddddddddddddddddddddddddddd', base: null, reason: 'finished' }] };
    } }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    ledger.goals.goal = { ...ledger.goals.goal, status: 'carded', batch: 'new', host: 'old' };
    ledger.batches.old = { id: 'old', host: 'old', state: 'harvested', ship: true, goals: ['goal'], at: '2026-12-27T00:00:00Z' };
    ledger.batches.new = { ...ledger.batches.old, id: 'new' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const caseFile = join(root, 'failure-inbox.jsonl');
    const incident = { id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: [JSON.stringify(['old', 'goal'])] };
    writeFileSync(caseFile, JSON.stringify(incident) + '\n');
    nodePull(r.d(new Date('2026-12-27T06:00:00Z')));
    expect(calls).toBe(0);
    writeFileSync(caseFile, JSON.stringify({ ...incident, fleetSources: [JSON.stringify(['new', 'goal'])] }) + '\n');
    const first = r.d(new Date('2026-12-27T06:01:00Z'));
    nodePull(first);
    expect(calls).toBe(1);
    expect(readCheckpointState(first).goals.goal).toBeUndefined();
    expect(readCheckpointState(first).hosts.old?.ok).toBe(false);
    const later = r.d(new Date('2026-12-27T07:00:00Z'));
    nodePull(later);
    expect(calls).toBe(2);
    expect(readCheckpointState(later).goals.goal?.head).toBe('dddddddddddddddddddddddddddddddddddddddd');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the real pull collects 229 case checkpoints from a finished batch', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-checkpoint-229-pull-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const ids = Array.from({ length: 229 }, (_, i) => `goal-${i}`);
    let calls = 0;
    const r = rig(dir, ids[0]!, () => false, { fetchCheckpoints: () => { calls++; return { ok: true, refs: ids.map(goal => ({ goal, head: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', base: null, reason: 'finished' })) }; } }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    const template = ledger.goals[ids[0]!];
    ledger.goals = Object.fromEntries(ids.map(id => [id, { ...template, id, status: 'carded', batch: 'batch', host: 'old' }]));
    ledger.batches.batch = { id: 'batch', host: 'old', state: 'harvested', ship: true, goals: ids, at: '2026-12-27T00:00:00Z' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: ids.map(id => JSON.stringify(['batch', id])) }) + '\n');
    const d = r.d(new Date('2026-12-27T06:00:00Z'));
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals)).toHaveLength(229);
    expect(readCheckpointState(d).goals['goal-228']?.head).toBe('eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
    nodePull(d);
    expect(calls).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one host pull retains all 229 case checkpoint records', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-checkpoint-many-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const r = rig(dir, 'seed', () => false, { fetchCheckpoints: () => ({ ok: true, refs: [] }) }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    ledger.batches.active = { id: 'active', host: 'old', state: 'placed', ship: true, goals: [], at: '2026-12-27T00:00:00Z' };
    const ids = Array.from({ length: 229 }, (_, i) => `goal-${i}`);
    for (const id of ids) ledger.goals[id] = { ...ledger.goals.seed, id, status: 'carded' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const goals = Object.fromEntries(ids.map(id => [id, { goal: id, host: 'old', head: 'b'.repeat(40), ref: `refs/kept/${id}`, base: null, reason: null, at: '2026-12-27T00:00:00Z' }]));
    writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals }));
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: ids.map(id => JSON.stringify(['batch', id])) }) + '\n');
    const d = r.d(new Date('2026-12-27T00:05:00Z'));
    nodePull(d);
    expect(Object.keys(readCheckpointState(d).goals).length).toBe(229);
    expect(readCheckpointState(d).goals['goal-0']?.head).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(readCheckpointState(d).goals['goal-228']?.head).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a server whose machine has ended is asked no more and its goals are named once; one that only does not answer is asked ever more rarely', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-checkpoint-gone-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor'), start = Date.parse('2026-12-27T00:00:00Z');
    const pulls: string[] = [], letters: string[] = [];
    let quietIsBack = false;
    const r = rig(dir, 'lost', () => false, {
      fetchCheckpoints: host => { pulls.push(host); return host === 'quiet' && quietIsBack ? { ok: true, refs: [] } : { ok: false, detail: 'fetch: no answer' }; },
      machineEnded: (host, since) => host === 'ended' && Date.parse(since) < start,
      mail: (_key, _from, _to, body) => { if (body.includes('have ended')) letters.push(body); return true; },
    }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    const at = '2026-12-26T00:00:00Z', finishedAt = '2026-12-26T01:00:00Z';
    const goal = (id: string, host: string) => { ledger.goals[id] = { ...ledger.goals.lost, id, status: 'verified', host, batch: `on-${host}` }; };
    goal('older', 'ended'); goal('waits', 'quiet'); goal('lost', 'ended');
    for (const [host, goals] of [['ended', ['lost', 'older']], ['quiet', ['waits']]] as const) ledger.batches[`on-${host}`] = { id: `on-${host}`, host, state: 'harvested', ship: true, goals, at, finishedAt };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: { ended: { pulledAt: at, ok: false, failed: 152, since: at, stuck: true } },
      goals: { older: { goal: 'older', host: 'ended', head: 'a'.repeat(40), ref: 'refs/kept/older', base: null, reason: null, at } } }));
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass',
      fleetSources: [['on-ended', 'lost'], ['on-ended', 'older'], ['on-quiet', 'waits']].map(x => JSON.stringify(x)) }) + '\n');
    const day = 24 * 60;
    for (let min = 0; min < day; min++) nodePull(r.d(new Date(start + min * 60_000)));
    const quiet = pulls.length;
    expect(pulls).not.toContain('ended');
    expect(letters).toHaveLength(1);
    expect(letters[0]).toContain('no copy at HQ of lost');
    expect(letters[0]).toContain('only an earlier copy of older');
    const s = readCheckpointState(r.d(new Date(start)));
    expect(s.hosts.ended).toBeUndefined();
    expect(s.goals.older!.head).toBe('a'.repeat(40));
    expect(quiet).toBeLessThan(day / 60);         // it was asked every two minutes: 720 times a day
    expect(quiet).toBeGreaterThan(day / 360);
    quietIsBack = true;
    nodePull(r.d(new Date(start + 2 * day * 60_000)));
    expect(pulls).toHaveLength(quiet + 1);        // and it is still asked
    expect(readCheckpointState(r.d(new Date(start))).hosts.quiet!.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
