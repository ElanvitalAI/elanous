import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { baselineRatchet, ratchetNames } from './ratchet-baseline.js';
import { mainRatchetGate } from './live.js';

import { runGitCommand } from '../../git-fs/runner.js';
import { readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { pullRailForLanding } from '../../cli/rail-ledger-cli.js';
import { ratchetIncident, saveIncident } from './main-red-state.js';

const old = 'RATCHET_TEST (fail) llm-curve-door [3.45ms]';
test('only named measured failures on the exact main are subtracted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-red-'));
  try {
    let tip = 'a'.repeat(40);
    const gate = mainRatchetGate(root, () => tip, async () => []);
    const car = { rc: 1, out: old + '\nRATCHET_PREFLIGHT result=failed host=x sec=1' };
    let probes = 0;
    const probe = async () => { probes++; return { rc: 1, out: old.replace('3.45', '7') }; };
    const pair = await Promise.all([gate.compare(tip, car, probe), gate.compare(tip, car, probe)]);
    expect(pair.map(r => r.rc)).toEqual([0, 0]);
    expect(probes).toBe(1);
    const mixed = await gate.compare(tip, { rc: 1, out: old + '\nRATCHET_TEST (fail) new' }, probe);
    expect(mixed.rc).toBe(1);
    expect(ratchetNames(mixed.out)).toEqual(['new']);
    expect(baselineRatchet({ rc: 1, out: 'unknown' }, ['unknown']).rc).toBe(1);
    expect(baselineRatchet({ rc: 2, out: old }, ['llm-curve-door']).rc).toBe(2);
    expect(baselineRatchet({ rc: 1, out: old + '\nRATCHET_INCOMPLETE' }, ['llm-curve-door']).rc).toBe(1);
    tip = 'b'.repeat(40);
    expect(await gate.compare(tip, car, async () => ({ rc: 0, out: '' }))).toEqual(car);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [worldId, only] of [
  ['supervisors', 'GOAL-MAIN-RED-AUTO-RECOVER-PROOF'],
  ['supervisors', 'GOAL-TRAIN-LOADS-WHILE-MAIN-RATCHET-RED-PROOF'],
  ['land', 'LAND-TRAIN-V2-ARG-SHRINK'],
] as const) test(only, async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-red-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId, seed, engine: 'graph', only, stateRoot: root, runId: 'red-' + seed,
        expectBaseFile: null, isolate: 'inline', env: { ELANOUS_CONFIG_DIR: root } });
      expect(result.scenarios.map(s => [s.verdict, s.diffFirstLine])).toEqual([['pass', null]]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('repair evidence names the last landing touching the test and only its confirmed fix pulls rail', async () => {
  const root = mkdtempSync(join(tmpdir(), 'red-evidence-'));
  try {
    const git = (...args: string[]) => {
      const r = runGitCommand(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args]);
      if (r.status !== 0) throw Error(r.stderr);
      return r.stdout.trim();
    };
    git('init', '-q');
    mkdirSync(join(root, 'scripts/ratchets'), { recursive: true });
    writeFileSync(join(root, 'scripts/ratchets/llm-curve-door.test.ts'), '');
    git('add', 'scripts');
    git('commit', '-qm', 'last change (#123)');
    const suspect = git('rev-parse', 'HEAD');
    git('commit', '--allow-empty', '-qm', 'unrelated (#124)');
    const head = git('rev-parse', 'HEAD');
    saveIncident(root, { status: 'red', head, checkedAt: new Date().toISOString(), redSince: new Date().toISOString(), failingChecks: ['ratchet', old] });
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, root);
    await gate.pin();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const [row] = Object.values(readLedger({ dir }).goals);
    expect(row?.goal).toContain(suspect + ' last change (#123)');
    saveIncident(root, { ...ratchetIncident(root)!, fixPr: 125 });
    const receipt = { body: 'op-waiver:main-red', baseRefName: 'main', mergedAt: new Date().toISOString(), mergeCommit: { oid: 'c'.repeat(40) } };
    const emits: string[] = [];
    const deps = { stateRoot: root, emit: (args: readonly string[]) => { emits.push(args.join(' ')); return true; } };
    await gate.landed(124, head);
    expect(ratchetIncident(root)?.fixPr).toBe(125);
    expect(await pullRailForLanding(125, { ...receipt, mergeCommit: null }, root, deps)).toBeFalse();
    expect(await pullRailForLanding(125, receipt, root, deps)).toBeTrue();
    expect(ratchetIncident(root)).toBeUndefined();
    expect(emits).toHaveLength(1);
    expect(emits[0]).toContain('rail.now');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
