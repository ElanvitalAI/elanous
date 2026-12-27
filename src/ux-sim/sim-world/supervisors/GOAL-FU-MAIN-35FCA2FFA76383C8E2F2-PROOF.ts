import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-35FCA2FFA76383C8E2F2-PROOF';
const targetFile = 'src/ux-sim/sim-world/supervisors/GOAL-MISSION-PR-PRELAND-CHECK-BATCH-LAND-PROOF.ts';
const targetTest = targetFile.replace(/\.ts$/, '.test.ts');
const targetTestName = 'mission pre-land check and landing window through the live queue and graph entry';
const root = resolve(import.meta.dir, '../../../..');
const requiredStubFields = ['unmeasured:', 'roomBeside:', 'beside:'] as const;

function stubMissing(source: string): string | null {
  const start = source.indexOf('const individualLaneStub = {');
  if (start < 0) return 'individual lane stub missing';
  const end = source.indexOf('\n    };', start);
  const stub = source.slice(start, end < 0 ? source.length : end);
  const missing = requiredStubFields.filter(field => !stub.includes(field));
  return missing.length ? `individual lane stub missing ${missing.join(', ')}` : null;
}

function runNamedTest(): { readonly status: number | null; readonly output: string; readonly error: string | null } {
  const result = spawnSync(process.execPath, ['test', targetTest, '-t', targetTestName], {
    cwd: root, encoding: 'utf8', timeout: 120_000,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    error: result.error?.message ?? null,
  };
}

function passed(run: ReturnType<typeof runNamedTest>): boolean {
  return run.error === null && run.status === 0 && /\b1 pass\b/.test(run.output) && /\b0 fail\b/.test(run.output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The pre-land proof keeps every individual-lane stub port and detects each omission',
  async run(ctx) {
    const source = readFileSync(resolve(root, targetFile), 'utf8');
    const mainFailure = stubMissing(source);
    if (mainFailure) return simWorldFailure(mainFailure, `${id}: registered proof stub is incomplete`);

    const live = runNamedTest();
    if (!passed(live)) {
      return simWorldFailure(`exit=${String(live.status)}; error=${live.error ?? 'none'}\n${live.output.slice(-4000)}`,
        `${id}: the recorded check is not green on main`);
    }

    const withoutPorts = source.replace(`      unmeasured: () => new Map(),\n      roomBeside: (riding: readonly Car[][]) => !riding.length,\n      beside: () => false,\n`, '');
    const mutationFailure = stubMissing(withoutPorts);
    const expected = 'individual lane stub missing unmeasured:, roomBeside:, beside:';
    if (mutationFailure !== expected) {
      return simWorldFailure(`expected ${expected}, got ${mutationFailure ?? 'no failure'}`,
        `${id}: taking the three stub ports out did not restore the recorded failure`);
    }

    ctx.recorder.event('fu-main-35fca2ffa76383c8e2f2.verified', {
      targetFile, targetTest, targetTestName,
      main: { pass: 1, fail: 0 },
      mutation: { removed: [...requiredStubFields], failure: mutationFailure },
    });
    return { ok: true };
  },
}];
