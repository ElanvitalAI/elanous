import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
