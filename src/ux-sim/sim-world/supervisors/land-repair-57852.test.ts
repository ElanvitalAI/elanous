import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';

for (const scene of ['TC-MAIL-482216', 'CORE-FINDINGS-OTHER-5-REST-C1']) {
  test(`${scene} consumes real head-bound receipts for five seeds`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'land-57852-'));
    try {
      const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: scene, seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toEqual([expect.objectContaining({ scenario: scene, expected: 'green', actual: 'pass', verdict: 'pass' })]);
      expect(result.ok).toBe(true);
      const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      if (scene === 'CORE-FINDINGS-OTHER-5-REST-C1') {
        const original = events.find(event => event.kind === 'c1.original-head')?.data;
        expect(original).toMatchObject({ published: true, accepted: true, wrongHead: false, unchanged: true });
        expect(original.sourceHead).toBe(original.original);
        expect(original.original).not.toBe(original.later);
      }
      const intake = events.filter(event => event.kind === 'liaison.receipt.intake');
      expect(intake.map(event => [event.data.seed, event.data.accepted])).toEqual([[1, true], [2, true], [3, true], [4, true], [5, true]]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 120_000);
}

test('both receipt scenes work when the historical commit cannot be resolved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-57852-no-history-'));
  const originalPath = process.env.PATH;
  const gitPath = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  if (!gitPath) throw new Error('git executable unavailable');
  const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  const attempted = join(root, 'old-commit-requested');
  const wrapper = join(root, 'git');
  writeFileSync(wrapper, `#!/bin/sh\ncase "$*" in *7c50b6baf337*) touch ${quote(attempted)}; exit 1;; esac\nexec ${quote(gitPath)} "$@"\n`);
  chmodSync(wrapper, 0o755); // not-policy: executable permissions for the temporary git wrapper
  process.env.PATH = `${root}:${originalPath ?? ''}`;
  try {
    for (const scene of ['TC-MAIL-482216', 'CORE-FINDINGS-OTHER-5-REST-C1']) {
      const result = await runSimWorlds({ stateRoot: join(root, scene), runId: 'proof', worldId: 'supervisors', only: scene, seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null }); // not-policy: one outer seed exercises the scene's five intake seeds
      expect(result.scenarios).toEqual([expect.objectContaining({ scenario: scene, expected: 'green', actual: 'pass', verdict: 'pass' })]);
      expect(result.ok).toBe(true);
      const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const history = events.find(event => event.kind === 'liaison.fixture.history')?.data;
      expect(history).toMatchObject({ unchanged: true });
      expect(history.original).not.toBe(history.later);
      expect(events.filter(event => event.kind === 'liaison.receipt.intake').map(event => [event.data.seed, event.data.accepted]))
        .toEqual([[1, true], [2, true], [3, true], [4, true], [5, true]]); // not-policy: the five required receipt seeds
    }
    expect(existsSync(attempted)).toBe(false);
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000); // not-policy: time budget for real two-engine simulation runs

test('PR 57852 does not accept a quoted or commented tests-only declaration', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const files = [{ path: 'src/ux-sim/sim-world/supervisors/core-findings-other-5-rest-c1.ts', removed: '0' }];
  const facts = { ...policy.proofOnly!, kinds: policy.systemLands!.kinds, names: ['CORE-FINDINGS-OTHER-5'],
    cells: [{ id: 'CORE-FINDINGS-OTHER-5', kind: 'code', owner: 'TC' }] };
  expect(proofOnly(files, { ...facts, body: '<!-- Changes: tests only — scene proof -->' })).not.toBeNull();
  expect(proofOnly(files, { ...facts, body: '> Changes: tests only — scene proof' })).not.toBeNull();
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — scene proof' })).toBeNull();
});

test('PR 57852 proof-only gate requires the tests-only declaration in the body', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const files = [
    { path: 'src/ux-sim/sim-world/supervisors/core-findings-other-5-rest-c1.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/supervisors/land-repair-57852.test.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/supervisors/tc-mail-482216.ts', removed: '11' },
    { path: 'src/ux-sim/worlds/expect/supervisors/core-findings-other-5-rest-c1.json', removed: '0' },
    { path: 'src/ux-sim/worlds/expect/supervisors/tc-mail-482216.json', removed: '1' },
    { path: 'src/ux-sim/worlds/packs/supervisors/core-findings-other-5-rest-c1.yaml', removed: '0' },
  ];
  const facts = { ...policy.proofOnly!, kinds: policy.systemLands!.kinds, names: ['CORE-FINDINGS-OTHER-5'],
    cells: [{ id: 'CORE-FINDINGS-OTHER-5', kind: 'code', owner: 'TC' }], body: 'CORE-FINDINGS-OTHER-5' };
  expect(proofOnly(files, facts)).toMatchObject({ cell: 'CORE-FINDINGS-OTHER-5', reason: 'proof only: CORE-FINDINGS-OTHER-5 asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.' });
  expect(proofOnly(files, { ...facts, body: 'CORE-FINDINGS-OTHER-5\nChanges: tests only — this change exercises publication and isolated intake of measured, head-bound liaison simulation receipts; no product behavior changes.' })).toBeNull();
  expect(proofOnly(files, { ...facts, body: 'CORE-FINDINGS-OTHER-5\nChanges: tests only — ' })).not.toBeNull();
});
