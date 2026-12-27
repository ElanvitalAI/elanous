import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE = 'GOAL-FU-MAIN-D45F69A37D6E0B702C6A-PROOF';
const FOCUSED_TEST = 'src/ux-sim/sim-world/expect-load.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'Recovery 112A6DC83841B6C92674-9144: no failing test on origin/main; focused check is green',
  async run(ctx) {
    const repoRoot = process.cwd();
    const packPath = join(repoRoot, 'src/ux-sim/worlds/packs/supervisors', `${SCENE}.yaml`);
    const expectPath = join(repoRoot, 'src/ux-sim/worlds/expect/supervisors', `${SCENE}.json`);
    if (!existsSync(packPath)) {
      return simWorldFailure(`missing pack file: ${packPath}`, 'proof pack registration missing');
    }
    if (!existsSync(expectPath)) {
      return simWorldFailure(`missing expect file: ${expectPath}`, 'proof expect entry missing');
    }
    const expectJson = JSON.parse(readFileSync(expectPath, 'utf8')) as {
      entries?: Record<string, { expect?: string }>;
    };
    const entry = expectJson.entries?.[`supervisors/${SCENE}`];
    if (entry?.expect !== 'green') {
      return simWorldFailure(`unexpected expect entry: ${JSON.stringify(entry)}`, 'proof expect entry is not green');
    }

    const run = spawnSync(process.execPath, ['test', FOCUSED_TEST], { encoding: 'utf8', timeout: 120_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b10 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`, 'focused clean-main check did not pass');
    }

    ctx.recorder.event('recovery.no-main-failure-green', {
      scene: SCENE,
      record: '112A6DC83841B6C92674-9144',
      file: FOCUSED_TEST,
      pass: 10,
      fail: 0,
    });
    return { ok: true };
  },
}];
