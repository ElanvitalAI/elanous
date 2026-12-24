import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-PREGATE-HOSTS-LIST-TO-LEDGER-PROOF.test.ts';
const testName = 'supervisors/GOAL-REVIEW-FIX-48926-PROOF isolated scene seed 1';
const tools = join(repo, 'seat-state/RES/tools');
const patch = "              patch.object(pregate, 'send_head', return_value=''),\n";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-384832825B990CEA7AA7-PROOF',
  title: 'Pregate receipt replay passes and removing host preflight isolation reproduces its failure',
  async run(ctx) {
    const source = readFileSync(join(tools, 'test_pregate_same_head.py'), 'utf8');
    if (source.split(patch).length !== 2) return simWorldFailure('fixture preflight patch missing or ambiguous', 'mutation cannot be measured');
    const mutated = join(ctx.universeRoot, 'mutated-replay.py');
    const root = join(ctx.universeRoot, 'mutation-state');
    mkdirSync(root, { recursive: true });
    writeFileSync(mutated, source.replace(patch, ''));
    const mutation = spawnSync('python3', ['-B', mutated, root], {
      cwd: repo, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, PYTHONPATH: [tools, process.env.PYTHONPATH].filter(Boolean).join(delimiter) },
    });
    const mutationOutput = `${mutation.stdout ?? ''}\n${mutation.stderr ?? ''}`;
    if (mutation.error || mutation.status === 0 || !mutationOutput.includes('FileNotFoundError') || !mutationOutput.includes('receipt.json'))
      return simWorldFailure(mutationOutput.slice(-3000), 'removing the preflight isolation did not reproduce the receipt failure');
    const tested = spawnSync(process.execPath, ['test', testFile, '-t', testName], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
    const output = `${tested.stdout ?? ''}\n${tested.stderr ?? ''}`;
    ctx.recorder.event('recovery.test-failure', { testFile, testName, mutationStatus: mutation.status, testStatus: tested.status, output });
    if (tested.error || tested.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return simWorldFailure(output.slice(-3000), `reported test failed or did not run: ${tested.error?.message ?? tested.status}`);
    return { ok: true };
  },
}];
