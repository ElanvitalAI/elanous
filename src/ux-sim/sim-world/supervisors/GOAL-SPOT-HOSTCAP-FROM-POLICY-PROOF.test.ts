import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, copyFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { proofAsks, proofOnly } from '../../../land-graph/train/proof-only.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { shippedHostCapProblems } from './GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF.js';

test('spot host-cap proof passes seeds 1..3', async () => {
  for (const seed of [1, 2, 3]) {
    const runDir = mkdtempSync('/tmp/spot-hostcap-proof-');
    try {
      const { rows } = await runSimWorldPackInProcess({
        world: 'supervisors', only: 'GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF', seed,
        engine: 'legacy', runDir, packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF.json'),
      });
      expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }
}, 60_000);
// Independent inventory: these are the shipped configuration formats and files
// consumed by the slot path. No other format or arbitrary expression is claimed.
const slotInputs: [string][] = [
  '.elanous-typecheck/config.json',
  'graphs/policies/guardian-spot-workers.yaml',
  'graphs/policies/guardian-spot-workers/gateway.yaml',
  'graphs/policies/guardian-spot-workers/phases.yaml',
  'graphs/policies/guardian-spot-workers/fleet.yaml',
  'graphs/policies/land-checks-remote.yaml',
  'graphs/policies/job-kinds.yaml',
  'graphs/policies/host-registry-capacity.yaml',
  'graphs/policies/ops-values.yaml',
].map((file): [string] => [file]);

function copiedInputs(): string {
  const source = fileURLToPath(new URL('../../../../', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'slot-config-inventory-'));
  for (const [file] of slotInputs) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(source, file), join(root, file));
  }
  return root;
}

test.each(slotInputs)('shipped slot input %s rejects a named-server slot row', (relative) => {
  const root = copiedInputs();
  try {
    expect(shippedHostCapProblems(root)).toEqual([]);
    const file = join(root, relative);
    const original = readFileSync(file, 'utf8');
    const mutation = relative.endsWith('.json')
      ? JSON.stringify({ gateRemote: { hostCaps: { 'sample-server': 5 } } })
      : `${original}\nproof_forbidden: {serverName: sample-server, slotCount: 5}\n`;
    writeFileSync(file, mutation);
    const observed = shippedHostCapProblems(root).filter(row => row.file === file);
    expect({ file: relative, rejected: observed.some(row => row.expected === 'no server-specific slot counts') })
      .toEqual({ file: relative, rejected: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('slot input inventory remains non-empty string path tuples', () => {
  expect(slotInputs.length).toBeGreaterThan(0);
  expect(slotInputs.every(([relative]) => typeof relative === 'string' && relative.length > 0)).toBe(true);
});

test('unreadable and malformed inventoried JSON and YAML are not reported as clean', () => {
  const root = copiedInputs();
  try {
    for (const relative of ['.elanous-typecheck/config.json', 'graphs/policies/guardian-spot-workers/fleet.yaml']) {
      const file = join(root, relative);
      const original = readFileSync(file, 'utf8');
      writeFileSync(file, relative.endsWith('.json') ? '{]' : 'broken: [\n');
      expect(shippedHostCapProblems(root)).toContainEqual(expect.objectContaining({ kind: 'shipped-slot-input', file, expected: 'readable and parseable slot configuration' }));
      unlinkSync(file);
      expect(shippedHostCapProblems(root)).toContainEqual(expect.objectContaining({ kind: 'shipped-slot-input', file, expected: 'readable and parseable slot configuration' }));
      writeFileSync(file, original);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('spot host-cap proof declares test-only scope', () => {
  const source = readFileSync(join(import.meta.dir, 'GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF.ts'), 'utf8');
  expect(source).toContain('Changes: tests only —');
});

test('landing requires the tests-only explanation in the PR body', () => {
  const id = 'SCENE-SPOT-SLOTS-OF-THE-SMALL-SERVER';
  const facts = { body: '', names: [id], cells: [{ id, kind: 'code', owner: null }], exemptKinds: [], exemptIds: /^MAIN-RED-/ };
  expect(proofAsks(facts)?.reason).toBe('proof only: SCENE-SPOT-SLOTS-OF-THE-SMALL-SERVER asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.');
  expect(proofAsks({ ...facts, body: 'Changes: tests only — the spot host-cap behavior is already on main; this PR strengthens its simulation proof.' })).toBeNull();
});

test('the shipped landing policy evaluates the actual proof-only files and PR body', () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const id = 'SCENE-SPOT-SLOTS-OF-THE-SMALL-SERVER';
  const files = [
    { path: 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF.test.ts', removed: '0' },
  ];
  const facts = { ...policy.proofOnly!, kinds: policy.systemLands!.kinds, body: '', names: [id], cells: [{ id, kind: 'code', owner: null }] };
  expect(proofOnly(files, facts)?.reason).toBe('proof only: SCENE-SPOT-SLOTS-OF-THE-SMALL-SERVER asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — the spot host-cap behavior is already on main; this PR strengthens its simulation proof.' })).toBeNull();
});

test('a source comment cannot substitute for the PR body explanation', () => {
  const id = 'SCENE-SPOT-SLOTS-OF-THE-SMALL-SERVER';
  const body = readFileSync(join(import.meta.dir, 'GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF.ts'), 'utf8');
  const facts = { body, names: [id], cells: [{ id, kind: 'code', owner: null }], exemptKinds: [], exemptIds: /^MAIN-RED-/ };
  expect(proofAsks(facts)?.cell).toBe('SCENE-SPOT-SLOTS-OF-THE-SMALL-SERVER');
});
