// FLEET-CANDIDATES-TRUTH (12-22: five fleet values were due to expire in the night; nobody was going to be told).
// The real write door, the real ledger, the real registry and the real placement node. Stand-ins: clock, hosts, mail.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodePlace } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { rig } from '../fleet/spot-edge-conductor.js';

const FLEET = 'resource-readiness.yaml#placement.actions.fleet-goal.';
const hour = 3_600_000, start = Date.now(), until = start + 10 * hour;
let root: string, letters: Array<{ key: string; to: string; body: string }>, door: boolean;
const prev = process.env.ELANOUS_STATE_DIR;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ops-expiry-')); process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo(); letters = []; door = true; });
afterEach(() => { rmSync(root, { recursive: true, force: true }); if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; resetOpsValuesMemo(); });

const dir = () => join(root, 'loop-agents', 'fleet-conductor');
const put = async (key: string, value: string, untilMs: number | null) => expect((await setOpsValue({ key, value, by: 'GUARDIAN', why: 'measured', untilMs }, { stateRoot: root })).ok).toBe(true);
function tick(at: number) {
  const c = rig(dir(), 'GOAL-0', () => false, { hosts: () => [], mail: (key, _from, to, body) => {
    if (!door || letters.some(l => l.key === key)) return false;
    letters.push({ key, to, body }); return true;
  } });
  nodePlace(c.d(new Date(at)));
  return readFileSync(join(dir(), 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'ops-expiry');
}

test('C1 · six hours ahead the owner gets one letter with both numbers and the command · before that nobody is told', async () => {
  await put(`${FLEET}batches_max`, '8', until);              // larger = wider, default 5
  await put(`${FLEET}body_gib.codex-mission`, '3', until);   // smaller = wider, default 8
  expect(tick(until - 7 * hour)).toEqual([]);
  expect(tick(until - 5 * hour)[0].due.map((d: { key: string; value: number; after: number }) => [d.key, d.value, d.after]).sort())
    .toEqual([[`${FLEET}batches_max`, 8, 5], [`${FLEET}body_gib.codex-mission`, 3, 8]]);
  tick(until - 4 * hour);
  expect(letters.map(l => l.to)).toEqual(['GUARDIAN', 'GUARDIAN']);
  expect(letters.find(l => l.key.includes('batches_max'))!.body).toContain(`eln ops-value set '${FLEET}batches_max' 8`);
});

test('E1 · an expiry that widens, and a value with no expiry, are not a warning', async () => {
  await put(`${FLEET}batches_max`, '2', until);
  await put(`${FLEET}cores_per_batch`, '3', null);
  expect(tick(until - hour)).toEqual([]);
  expect(letters).toEqual([]);
});

test('E2 · a mail door that was shut is tried again · a value written again is a new notice', async () => {
  await put(`${FLEET}batches_max`, '8', until);
  door = false; expect(tick(until - 5 * hour)[0].due[0].mailed).toBe(false);
  door = true; tick(until - 4 * hour); expect(letters).toHaveLength(1);
  await put(`${FLEET}batches_max`, '9', until);
  tick(until - 3 * hour); expect(letters).toHaveLength(2);
});
