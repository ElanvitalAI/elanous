import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { contractAmendScene } from '../ops/checklist-contract-amend.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const revisions = [
  { from: 1, to: 2, by: 'OP', reason: '계약 개정 rev 2 · core +C2 · edges +E2 · 서명 무효 → yellow · by OP · 사유: review: the contract proves one direction only' },
  { from: 2, to: 3, by: 'OP', reason: '계약 개정 rev 3 · core −C2 · edges −E2 · by OP · 사유: back to one direction' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D15D92B0BCEE92981754-PROOF',
  title: 'Signed checklist revisions persist through revision 3 and the pinned regression test passes',
  async run(ctx) {
    // This fixture enters through the real checklist-set command and reads persisted history.
    const { observed } = await contractAmendScene(join(ctx.universeRoot, 'checklist'));
    ctx.recorder.event('signed-revisions', { signed: observed.signed });
    if (observed.signed.before !== 'green' || observed.signed.after !== 'yellow' ||
        JSON.stringify(observed.signed.revisions) !== JSON.stringify(revisions)) {
      return simWorldFailure('persisted signed revisions differ', JSON.stringify(observed.signed));
    }
    // The landed repair is in the regression test itself, so execute that test as well:
    // a scene that only checks product output would remain green if that repair were removed.
    const repo = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, ['test', 'src/ux-sim/sim-world/ops/checklist-contract-amend.sim.test.ts', '-t', 'verifies complete persisted signed revisions through rev 3'], {
      cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('pinned-regression', { status: result.status, signal: result.signal, error: result.error?.message, output: output.slice(-3000) });
    if (result.status !== 0 || result.error || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure('pinned regression did not pass', output.slice(-1500));
    }
    return { ok: true };
  },
}];
