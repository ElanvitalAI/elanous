// ELAN-SIM-SCENE-COS-REVERT-CONFOUNDER — an op-phase.yaml change runs the cos-revert scenes in the policy-change gate:
//   · COS-REVERT-CLEAN-WINDOW (control): the same KPI drop with no confounder still reverts once → pass
//   · COS-REVERT-CONFOUNDER: a confounding incident in the measuring window — main still reverts (fix #45621 not landed) → the scene
//     is `known-defect` (non-blocking · names cell COS-REVERT-CONFOUNDER-AWARE) · when the fix lands it turns pass with no edit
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

test('op-phase.yaml change: control reverts (pass) · confounded window is the known defect (non-blocking) · gate exit 0', async () => {
  const g = await runPolicyChangeGate([PACK]);
  const scenes = g.results.filter(r => r.receipt?.agent === 'cos-revert').map(r => [r.receipt!.scene, r.receipt!.verdict]);
  expect(scenes).toEqual([['COS-REVERT-CLEAN-WINDOW', 'pass'], ['COS-REVERT-CONFOUNDER', expect.stringMatching(/^(known-defect|pass)$/u)]]);
  const conf = g.results.find(r => r.receipt?.scene === 'COS-REVERT-CONFOUNDER')!.receipt!;
  expect(conf.knownDefect?.cell).toBe('COS-REVERT-CONFOUNDER-AWARE');
  if (conf.verdict === 'known-defect') {
    // main today: the confounded window is reverted anyway — exactly the defect the scene pins
    expect(conf.expect.find(e => e.expect.row === 'revert')!.pass).toBe(false);
  } else {
    // the fix landed: no revert, one deferral — drop known_defect from the scene
    expect(conf.warnings.some(w => w.includes('known_defect'))).toBe(true);
  }
  expect(g.exitCode).toBe(0);
});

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
  const text = readFileSync(join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/cos-revert/COS-REVERT-CONFOUNDER.yaml'), 'utf8');
  const broken = text.replace(/^ {2}- \{ kind: acted, row: adopt \}$/mu, '  - { kind: acted, row: adopt, count: 2 }');
  expect(broken).not.toBe(text);
  const { scene, errors } = parseElanSimScene(broken);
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
