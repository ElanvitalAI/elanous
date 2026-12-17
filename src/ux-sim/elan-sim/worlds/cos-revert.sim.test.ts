// ELAN-SIM-SCENE-COS-REVERT-CONFOUNDER — an op-phase.yaml change runs the cos-revert scenes in the policy-change gate:
//   · COS-REVERT-CLEAN-WINDOW (control): the same KPI drop with no confounder still reverts once → pass
//   · COS-REVERT-CONFOUNDER: an incident in the measurement window defers rollback once
//   · a broken op-phase.yaml is an error (exit 2), never a pass
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPolicyChangeGate } from '../policy-change-gate.js';
import { runElanSimScene } from '../run.js';
import { parseElanSimScene } from '../scene.js';
import { REPO_ROOT } from '../policy.js';

setDefaultTimeout(60_000); // 출처: two scenes × 4 COS ticks on a temp ledger — ~1 s locally
const PACK = 'graphs/policies/op-phase.yaml';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('op-phase.yaml change runs the clean and confounded scenes as blocking checks', async () => {
  const gate = await runPolicyChangeGate([PACK]);
  expect(gate.exitCode).toBe(0);
  expect(gate.results.filter(r => r.receipt?.agent === 'cos-revert').map(r => [r.receipt!.scene, r.receipt!.verdict])).toEqual([
    ['COS-REVERT-CLEAN-WINDOW', 'pass'],
    ['COS-REVERT-CONFOUNDER', 'pass'],
  ]);
});

const CONF = 'src/ux-sim/elan-sim/scenes/cos-revert/COS-REVERT-CONFOUNDER.yaml';
const CONTROL = 'src/ux-sim/elan-sim/scenes/cos-revert/COS-REVERT-CLEAN-WINDOW.yaml';

test('the simulation policy itself is guarded by both COS scenes', async () => {
  const gate = await runPolicyChangeGate(['graphs/policies/elan-sim.yaml']);
  expect(gate.exitCode).toBe(0);
  expect(gate.results.map(r => [r.receipt?.scene, r.receipt?.verdict])).toEqual([
    ['COS-REVERT-CLEAN-WINDOW', 'pass'],
    ['COS-REVERT-CONFOUNDER', 'pass'],
  ]);
});

for (const ledger of ['incident', 'landing']) {
  test(`unreadable ${ledger} evidence defers once and prevents rollback`, async () => {
    const { scene } = parseElanSimScene(readFileSync(join(REPO_ROOT, CONTROL), 'utf8'));
    const receipt = await runElanSimScene({
      ...scene!,
      world: { ...scene!.world, unreadable_evidence: ledger },
      expect: [
        { tick: null, kind: 'acted', row: 'adopt', count: 1 },
        { tick: null, kind: 'acted', row: 'revert', none: true },
        { tick: null, kind: 'acted', row: 'defer', count: 1 },
      ],
    });
    expect(receipt.verdict, JSON.stringify(receipt.expect)).toBe('pass');
  });
}

// The minute-35 KPI counts the trailing hour, including minute -25 even before adoption.
for (const [minute, expected] of [[-26, CONTROL], [-25, CONF]] as const) {
  test(`incident at minute ${minute} respects the trailing-hour boundary`, async () => {
    const { scene } = parseElanSimScene(readFileSync(join(REPO_ROOT, CONF), 'utf8'));
    const { scene: oracle } = parseElanSimScene(readFileSync(join(REPO_ROOT, expected), 'utf8'));
    const world = scene!.world!;
    const incident = (world.incidents as Record<string, unknown>[])[0]!;
    const receipt = await runElanSimScene({
      ...oracle!,
      world: { ...world, incidents: [{ ...incident, at_min: minute }] },
    });
    expect(receipt.verdict, JSON.stringify(receipt.expect)).toBe('pass');
  });
}

test('a broken op-phase.yaml is an error (exit 2), never a pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-revert-gate-')); dirs.push(root);
  for (const p of ['graphs/policies', 'graphs/loop-agents', 'src/ux-sim/elan-sim/scenes/cos-revert']) cpSync(join(REPO_ROOT, p), join(root, p), { recursive: true });
  const file = join(root, PACK); const before = readFileSync(file, 'utf8');
  const after = before.replace(/^delegation:\n/mu, 'delegation: broken\nnot-delegation:\n');
  expect(after).not.toBe(before);
  writeFileSync(file, after);
  const g = await runPolicyChangeGate([PACK], root);
  expect(g.exitCode).toBe(2);
  expect(g.results.filter(r => r.receipt?.agent === 'cos-revert').map(r => r.receipt!.verdict)).toEqual(['error', 'error']);
});

test('fail closed: a checkout with a valid op-phase.yaml but no src/kit/op-phase/live.ts is an error — never judged by another tree (review r1)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-revert-nolive-')); dirs.push(root);
  for (const p of ['graphs/policies', 'graphs/loop-agents', 'src/ux-sim/elan-sim/scenes/cos-revert']) cpSync(join(REPO_ROOT, p), join(root, p), { recursive: true });
  const g = await runPolicyChangeGate([PACK], root);
  expect(g.exitCode).toBe(2);
  expect(g.results.map(r => r.receipt?.verdict)).toEqual(['error', 'error']);
  expect(g.results[0]!.receipt!.reason).toContain('live.ts');
});

test('known_defect covers only its defect rows: an unmarked row that fails keeps the scene RED (review r1)', async () => {
  const text = readFileSync(join(REPO_ROOT, CONF), 'utf8');
  const broken = text.replace(/^ {2}- \{ kind: acted, row: adopt \}$/mu, '  - { kind: acted, row: adopt, count: 2 }');
  expect(broken).not.toBe(text);
  const { scene, errors } = parseElanSimScene(broken
    .replace(/^agent: cos-revert$/mu, 'agent: cos-revert\nknown_defect: { cell: COS-REVERT-CONFOUNDER-AWARE, owner: OP }')
    .replace('row: defer, count: 1', 'row: defer, count: 2, defect: true'));
  expect(errors).toEqual([]);
  const r = await runElanSimScene(scene!);
  expect(r.verdict).toBe('fail');
  expect(r.expect.find(e => e.expect.row === 'adopt')!.pass).toBe(false);
});

test('a gate.watch id with no registered scene fails closed (exit 2)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-revert-watch-')); dirs.push(root);
  cpSync(join(REPO_ROOT, 'graphs/policies'), join(root, 'graphs/policies'), { recursive: true });
  cpSync(join(REPO_ROOT, 'graphs/loop-agents'), join(root, 'graphs/loop-agents'), { recursive: true });
  const g = await runPolicyChangeGate([PACK], root);
  expect(g.exitCode).toBe(2);
  expect(g.results[0]!.errors.join(' ')).toContain('gate.watch names cos-revert');
});
