import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/supervisors/GOAL-TICK-SPAWN-REFLEX-STARVATION-PROOF.sim.test.ts';
const testName = 'reflex holders fill only their own share, leaving the entire think budget available';

// Mirror only the path to the test; all other repository inputs are read-only symlinks.
// In particular, loop-logs is private because the original test wrote there.
function fixture(root: string, text: string) {
  let source = repo;
  let dest = root;
  for (const part of ['src', 'ux-sim', 'sim-world', 'supervisors']) {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(source)) {
      if (entry === part || (source === repo && entry === 'loop-logs')) continue;
      symlinkSync(join(source, entry), join(dest, entry));
    }
    if (source === repo) mkdirSync(join(dest, 'loop-logs'));
    source = join(source, part);
    dest = join(dest, part);
  }
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, file.split('/').at(-1)!), text);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-CF68C2307BA026A53969-PROOF',
  title: 'Reflex starvation regression passes and its gate-desk mutation fails',
  async run(ctx) {
    const text = readFileSync(join(repo, file), 'utf8');
    const fixed = "await fire('sensor-overflow')";
    const old = "await fire('gate-desk')";
    if (text.split(fixed).length !== 2) return simWorldFailure('Expected exactly one fixed overflow target');
    const results = [];
    for (const [name, testText] of [['fixed', text], ['mutant', text.replace(fixed, old)]] as const) {
      const root = join(ctx.universeRoot, name);
      fixture(root, testText);
      const run = spawnSync('bun', ['test', file], { cwd: root, encoding: 'utf8', timeout: 60_000 });
      const output = (run.stdout ?? '') + (run.stderr ?? '');
      ctx.recorder.event('reflex-test', { name, status: run.status, output });
      results.push({ name, status: run.status, output });
    }
    const [good, bad] = results;
    if (good!.status !== 0 || !/\b2 pass\b/.test(good!.output) || !/\b0 fail\b/.test(good!.output))
      return simWorldFailure(`Fixed test did not pass: ${good!.output}`);
    if (bad!.status !== 1 || !/\b1 pass\b/.test(bad!.output) || !/\b1 fail\b/.test(bad!.output) || !bad!.output.includes(`(fail) ${testName}`))
      return simWorldFailure(`Mutation did not reproduce the named failure: ${bad!.output}`);
    return { ok: true };
  },
}];
