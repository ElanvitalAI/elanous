// ELAN-SIM-SCENE-TRIGGER-SHARE-CADENCE — the scene is GREEN on the shipped trigger-registry.yaml and the policy-change gate turns RED
// on the two 12-11~12 regressions (re-created as text edits of the shipped pack in a temp checkout — the gate reads the PR head):
//   · #45212 ⊕ #45324 shape — no start_rate.ordinary_aging → the 55 hourly ordinaries never start (incident)
//   · #45493 shape — aging on, fleet-conductor not in supervisor_reserve.graphs → its beat slips (tick-stop row fleet-conductor)
// and a broken pack is an error (exit 2), never a pass.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPolicyChangeGate } from '../policy-change-gate.js';
import { REPO_ROOT } from '../policy.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';

setDefaultTimeout(240_000); // 출처: one scene = 40 passes × 90 triggers on SQLite — ~10 s locally, headroom for a loaded host
const PACK = 'graphs/policies/trigger-registry.yaml';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function checkout(edit?: (text: string) => string): string {
  const root = mkdtempSync(join(tmpdir(), 'trigger-share-gate-')); dirs.push(root);
  for (const p of ['graphs/policies', 'graphs/loop-agents', 'src/ux-sim/elan-sim/scenes/trigger-registry']) cpSync(join(REPO_ROOT, p), join(root, p), { recursive: true });
  if (edit) {
    const file = join(root, PACK); const before = readFileSync(file, 'utf8'); const after = edit(before);
    if (after === before) throw new Error('the regression edit did not apply — the shipped pack changed shape; update this test');
    writeFileSync(file, after);
  }
  return root;
}
const summary = (g: Awaited<ReturnType<typeof runPolicyChangeGate>>) => ({
  exitCode: g.exitCode, warnings: g.warnings,
  scenes: g.results.map(r => [r.receipt?.scene, r.receipt?.verdict]),
  failed: g.results.flatMap(r => (r.receipt?.expect ?? []).filter(e => !e.pass).map(e => `${e.expect.kind}${e.expect.none ? ' none' : ''}`)),
});

test('shipped pack: a trigger-registry.yaml change runs TRIGGER-SHARE-CADENCE in the gate · GREEN', async () => {
  const g = await runPolicyChangeGate([PACK], checkout());
  expect(summary(g)).toEqual({ exitCode: 0, warnings: [], scenes: [['TRIGGER-SHARE-CADENCE', 'pass']], failed: [] });
});

test('#50880: the real policy gate accepts the full share-cadence scene', async () => {
  const scene = Bun.YAML.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/trigger-registry/TRIGGER-SHARE-CADENCE.yaml'), 'utf8')) as { world: { graphs: Array<{ count?: number }> } };
  // source: #50880 — the previous scene failed at the 30-member group cap.
  expect(scene.world.graphs.reduce((sum, graph) => sum + (graph.count ?? 1), 0)).toBeGreaterThan(30);
  const g = await runPolicyChangeGate([PACK], REPO_ROOT);
  expect(summary(g)).toEqual({ exitCode: 0, warnings: [], scenes: [['TRIGGER-SHARE-CADENCE', 'pass']], failed: [] });
});

test('#45212/#45324 shape (no ordinary_aging): the hourly ordinaries starve → gate RED (incident)', async () => {
  const g = await runPolicyChangeGate([PACK], checkout(t => t.replace(/^ {4}ordinary_aging:\n(?: {6}.*\n| *#.*\n)+/mu, '')));
  const s = summary(g);
  expect(s.exitCode).toBe(1);
  expect(s.failed).toContain('incident none');
  const starved = g.results[0]!.receipt!.expect.find(e => e.expect.kind === 'incident')!;
  expect(starved.why).toContain('sim-low-');
});

test('#45493 shape (aging on · fleet-conductor outside the reserve): its beat slips → gate RED (tick-stop row fleet-conductor)', async () => {
  const root = checkout(t => t.replace(/,\s*fleet-conductor,/u, ','));
  // #48647 made fleet-lead a supervisor whose own tick and primary KPI also derive this reserve member.
  const agent = join(root, 'graphs/loop-agents/fleet-lead/agent.yaml');
  const before = readFileSync(agent, 'utf8');
  expect(before).toContain('graph: fleet-conductor,');
  expect(before).toContain('registered_as: fleet-conductor');
  writeFileSync(agent, before.replace('graph: fleet-conductor,', 'graph: sim-fleet-conductor,')
    .replace('registered_as: fleet-conductor', 'registered_as: sim-fleet-conductor'));
  expect(loadRunTimeoutPolicy(join(root, PACK)).reserve?.graphs).not.toContain('fleet-conductor');
  const g = await runPolicyChangeGate([PACK], root);
  expect(summary(g).exitCode).toBe(1);
  const late = g.results[0]!.receipt!.expect.find(e => e.expect.kind === 'tick-stop')!;
  expect(late.pass).toBe(false);
  expect(late.why).toContain('fleet-conductor');
  expect(late.why).toContain('입력 몫');
});

test('a broken pack is an error (exit 2), never a pass', async () => {
  const g = await runPolicyChangeGate([PACK], checkout(t => t.replace(/^ {2}hq_max: \d+$/mu, '  hq_max: -1')));
  expect(g.exitCode).toBe(2);
  expect(g.results[0]!.receipt!.verdict).toBe('error');
});
