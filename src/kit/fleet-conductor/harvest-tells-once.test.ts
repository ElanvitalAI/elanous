import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../failure-inbox/index.js';
import { failureLine } from './harvest-outcomes.js';
import { nodeHarvest, tellUnnamed, type ConductorDeps, type Ledger } from './graph-nodes.js';
import { rig } from '../../ux-sim/sim-world/fleet/spot-edge-conductor.js';

const now = new Date('2026-12-27T08:00:00.000Z');
const hour = 60 * 60 * 1000;
const batch = (id: string, hoursAgo: number, cause: string) => [id, { id, host: 'h1', state: 'harvested', at: new Date(+now - hoursAgo * hour).toISOString(),
  finishedAt: new Date(+now - hoursAgo * hour).toISOString(), goals: [`G-${id}`], outcomes: [{ goal: `G-${id}`, class: 'agent-fail', reason: `${cause} broke`, cause, body: 'subagent', wallMin: 6 }] }] as const;
function world(rows: ReadonlyArray<ReturnType<typeof batch>>) {
  const root = mkdtempSync(join(tmpdir(), 'harvest-tells-')), dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const inbox = () => { try { return readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').trim().split('\n').length; } catch { return 0; } };
  return { d: { dir, runId: 'run', now, ports: {}, policy: { cards: { from: 'FLEET-CONDUCTOR' } } } as unknown as ConductorDeps, l: { batches: Object.fromEntries(rows), goals: {} } as unknown as Ledger, inbox, end: () => rmSync(root, { recursive: true, force: true }) };
}

test('HARVEST-TELLS-EACH-FAILURE-ONCE: a second harvest reads nothing it already told, and history older than a day stays history', () => {
  const w = world([batch('new', 1, 'alpha'), batch('old', 48, 'beta')]);
  try {
    tellUnnamed(w.d, w.l);
    expect(w.l.batches.new!.outcomes![0]!.inboxCase).toBeTruthy();
    expect(w.l.batches.old!.outcomes![0]!.inboxCase).toBeUndefined();
    const told = w.inbox();
    expect(told).toBeGreaterThan(0);
    tellUnnamed(w.d, w.l);
    expect(w.inbox()).toBe(told);
    expect(readFileSync(join(w.d.dir, '..', '..', 'failure-inbox.jsonl'), 'utf8')).not.toContain('beta');
  } finally { w.end(); }
});

test('HARVEST-TELLS-EACH-FAILURE-ONCE: one round spends its share only, newest first, and the next round goes on', () => {
  const w = world([batch('a', 3, 'alpha'), batch('b', 2, 'beta'), batch('c', 1, 'gamma')]);
  try {
    let t = 0;
    tellUnnamed(w.d, w.l, () => (t += 3_000));   // the start, then one look before each failure
    expect(['a', 'b', 'c'].filter(id => w.l.batches[id]!.outcomes![0]!.inboxCase)).toEqual(['c']);
    tellUnnamed(w.d, w.l);
    expect(['a', 'b', 'c'].filter(id => w.l.batches[id]!.outcomes![0]!.inboxCase)).toEqual(['a', 'b', 'c']);
  } finally { w.end(); }
});

// 출처: #60284 — the harvest told all batches ever run through a new road beside the limited one, and nothing was placed for 17 minutes (2026-12-28).
test('TELL-ONLY-THE-NEW-FAILURES: the harvest itself leaves a long history alone, and a batch told before is not told again', () => {
  const w = world([...Array.from({ length: 400 }, (_, i) => batch(`old${i}`, 48, 'beta')), batch('told', 1, 'gamma'), batch('new', 1, 'alpha')]);
  try {
    w.l.batches.told!.failuresTold = true;
    const r = rig(w.d.dir, 'G', () => false);
    writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify({ ...w.l, pregates: {} }));
    nodeHarvest(r.d(now));
    const heard = readFileSync(join(w.d.dir, '..', '..', 'failure-inbox.jsonl'), 'utf8');
    expect(heard).toContain('alpha');
    expect(heard).not.toContain('beta');
    expect(heard).not.toContain('gamma');
  } finally { w.end(); }
});

test('NON-DIAGNOSTIC-REPORTED-REASON: "ok" failed outcomes split by body detail instead of grouping as fleet:reason:["ok",...], while meaningful reasons keep fleet:reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-ok-reason-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const r = rig(dir, 'G', () => false, {
      readBatch: () => JSON.stringify({
        plan: { slots: { slots: 5 } },
        envelopes: [
          { id: 'G1', state: 'failed', reason: 'ok', body: 'subagent', stage: 'S10', summary: 'incomplete merge', reply: 'incomplete merge' },
          { id: 'G2', state: 'failed', reason: 'ok', body: 'subagent', stage: 'S10', summary: 'proof-only refusal', reply: 'proof-only refusal' },
          { id: 'G3', state: 'failed', reason: 'ok', body: 'subagent', stage: 'S10', summary: 'incomplete merge', reply: 'incomplete merge' },
          { id: 'G4', state: 'failed', reason: 'merge-conflict', body: 'subagent', stage: 'S10', summary: 'conflict alpha', reply: 'conflict alpha' },
          { id: 'G5', state: 'failed', reason: 'merge-conflict', body: 'subagent', stage: 'S10', summary: 'conflict beta', reply: 'conflict beta' },
        ],
      }),
    });
    const initial = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    const template = initial.goals.G;
    const ids = ['G1', 'G2', 'G3', 'G4', 'G5'];
    const goals = Object.fromEntries(ids.map(id => [id, { ...template, id, title: id, status: 'placed', batch: 'b1', host: r.hosts[0] }]));
    const batches = { b1: { id: 'b1', host: r.hosts[0], goals: ids, state: 'placed', at: now.toISOString(), executionPath: 'subagent' } };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    nodeHarvest(r.d(now), undefined, new Set(['b1']));

    const rows = failures(root);
    expect(rows.some(row => row.signature?.startsWith('fleet:reason:["ok"'))).toBe(false);
    expect(rows.find(row => row.signature === 'fleet:body:["incomplete merge","unclassified","subagent"]')?.count).toBe(2);
    expect(rows.find(row => row.signature === 'fleet:body:["proof-only refusal","unclassified","subagent"]')?.count).toBe(1);
    expect(rows.find(row => row.signature === 'fleet:reason:["merge-conflict","unclassified","subagent"]')?.count).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('A-FAILURE-SAYS-WHAT-FAILED: a split opens no record, and a body that changed nothing is filed by what it was asked for', () => {
  const w = world([batch('split', 1, 'alpha'), batch('none', 1, 'beta')]);
  try {
    w.l.batches.split!.outcomes![0]!.reason = 'decompose G-split: split into 3 pieces → HQ writes and places them';
    w.l.batches.none!.outcomes![0]!.reason = 'incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed)';
    w.l.goals['G-none'] = { done: 'The page shows the error' } as never;
    tellUnnamed(w.d, w.l);
    expect(failures(join(w.d.dir, '..', '..')).map(r => r.line)).toEqual(['G-none changed nothing · asked for: The page shows the error']);
  } finally { w.end(); }
});

test('A-FAILURE-LINE-KEEPS-REPORTED-DETAIL: a no-artifact failure names the request without inventing a tool result', () => {
  const reason = 'incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed)';
  expect(failureLine({ goal: 'G-65757', reason }, 'Repair the sealed pregate')).toBe('G-65757 changed nothing · asked for: Repair the sealed pregate');
  expect(failureLine({ goal: 'G-65757', reason: `${reason} · last reply: waiting for decision` }, 'Repair the sealed pregate')).toBe('G-65757 changed nothing · asked for: Repair the sealed pregate · last reply: waiting for decision');
});
