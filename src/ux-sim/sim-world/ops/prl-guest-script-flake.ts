import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { vmProbe, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { fakePrl, fakeCarrier } from '../desktop/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRL-GUEST-SCRIPT-FLAKE', title: 'Parallels guest script readiness and failure separation',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'probe'); mkdirSync(dir, { recursive: true });
    const target = { host: 'local', vm: 'sim-vm', snapshot: '{sim-snap}' };
    const retry = { tries: 3, baseMs: 0, maxMs: 0 };
    const f = fakePrl(); let staged = false; let readiness = 0; let scripts = 0;
    const run: PrlRun = (args, ms) => {
      const body = args.at(-1) ?? '';
      if (body.includes('WriteAllBytes')) staged = true;
      if (staged && body === 'exit 0' && ++readiness === 1)
        return { status: 1, stdout: '', stderr: 'PrlJob_GetResult: Invalid argument' };
      if (body.includes("& (Join-Path") && body.includes("'probe.ps1'")) scripts++;
      return f.run(args, ms);
    };
    const recovered = await vmProbe(target, dir, run, 1000, { retry, carrier: fakeCarrier });
    assert.equal(recovered.result, 'pass'); assert.equal(readiness, 2); assert.equal(scripts, 1);
    assert.equal(recovered.restore.ok, true);
    const bad = fakePrl(); let attempts = 0;
    const ambiguous: PrlRun = (args, ms) => {
      if ((args.at(-1) ?? '').includes("& (Join-Path") && (args.at(-1) ?? '').includes("'probe.ps1'")) {
        attempts++; return { status: 1, stdout: '', stderr: 'PrlJob_GetResult: Invalid argument' };
      }
      return bad.run(args, ms);
    };
    const failed = await vmProbe(target, dir, ambiguous, 1000, { retry, carrier: fakeCarrier });
    assert.equal(failed.result, 'fail'); assert.equal(attempts, 1);
    assert.ok('error' in failed && failed.error?.includes('execution outcome unknown; not retried'));
    assert.equal(failed.restore.ok, true);
    const exhausted = fakePrl(); let stagedAgain = false; let refusedScripts = 0;
    const unavailable: PrlRun = (args, ms) => {
      const body = args.at(-1) ?? '';
      if (body.includes('WriteAllBytes')) stagedAgain = true;
      if (stagedAgain && body === 'exit 0') return { status: 1, stdout: '', stderr: 'PrlJob_GetResult: Invalid argument' };
      if (body.includes("& (Join-Path") && body.includes("'probe.ps1'")) refusedScripts++;
      return exhausted.run(args, ms);
    };
    const refused = await vmProbe(target, dir, unavailable, 1000, { retry, carrier: fakeCarrier });
    assert.equal(refused.result, 'fail'); assert.equal(refusedScripts, 0);
    assert.ok('error' in refused && refused.error?.includes('guest script readiness (prlctl transient, retries exhausted)'));
    assert.equal(refused.restore.ok, true);
    ctx.recorder.event('prl-guest-script', { recovered: recovered.result, readiness, scripts, ambiguousAttempts: attempts });
    return { ok: true };
  },
}];
