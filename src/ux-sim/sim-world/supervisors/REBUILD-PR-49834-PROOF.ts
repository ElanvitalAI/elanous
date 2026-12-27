import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { pickTarget } from '../../../land-graph/win-receipt-runner-target.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { replay } from './GOAL-RECEIPT-CARRY-WIN-RERUN-LOOP-PROOF.js';
import { reviewIsolation } from '../land/win-real-machine-gate.js';
import { exerciseRunner } from '../land/win-receipt-auto-runner.js';
import { mergeFixture } from '../land/smart-receipt-common.js';
import { exerciseParallels } from '../land/win-test-host-parallels-register.js';
import type { SimWorldScenario } from '../types.js';

/**
 * REBUILD-PR-49834-PROOF — synthetic evidence for the one remaining behavior
 * from PR #49834 and its existing Windows receipt boundaries.
 *
 * The boundary helpers deliberately run in separate universes: this keeps the
 * proof tied to the same gate, runner, receipt-carry, and Parallels seams while
 * ensuring that one fixture cannot satisfy another fixture's assertions.
 */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-49834-PROOF',
  title: 'Tagged arm64 Windows carrier is preferred and receipt boundaries remain green',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const p = runnerPolicy();
    const host = (name: string, tags: string[]) => ({ host: name, tags, roles: [], hq: false,
      paid: false, paidApproved: false, health: 'healthy' as const });
    const arm64 = host('arm64-carrier', ['role:' + p.host_role, 'arch:arm64',
      `${p.prl.vm_tag}:arm64-vm`, `${p.prl.snapshot_tag}:clean`]);
    const unknown = host('unknown-carrier', ['role:' + p.host_role,
      `${p.prl.vm_tag}:unknown-vm`, `${p.prl.snapshot_tag}:clean`]);
    const x64 = host('x64-windows', [p.host_tag, 'role:' + p.host_role, 'arch:x86_64']);

    // C1: the explicit arm64 tag wins over an earlier valid but untagged VM.
    assert.deepEqual(pickTarget([unknown, arm64], p, false), {
      kind: 'prl', host: arm64.host, vm: 'arm64-vm', snapshot: 'clean', arch: 'arm64',
    });
    // The x64-sensitive boundary remains unchanged: carriers do not provide x64 proof.
    assert.deepEqual(pickTarget([arm64], p, true), { reason: 'x64-wait' });
    assert.deepEqual(pickTarget([arm64, x64], p, true), { kind: 'ssh', host: x64.host, arch: 'x86_64' });

    // E1/U1: exercise the existing receipt and transport boundaries, each in a
    // fresh synthetic universe so the result is independently attributable.
    const carryRoot = join(ctx.universeRoot, 'carry');
    const gateRoot = join(ctx.universeRoot, 'gate');
    const runnerRoot = join(ctx.universeRoot, 'runner');
    const parallelsRoot = join(ctx.universeRoot, 'parallels');
    for (const root of [carryRoot, gateRoot, runnerRoot, parallelsRoot]) mkdirSync(root, { recursive: true });
    const carry = await replay(carryRoot);
    assert.deepEqual(carry, { firstHead: 1, nextHead: 1 });
    const gate = await reviewIsolation(gateRoot);
    assert.equal(gate.holds.length, 1);
    assert.equal(gate.boarded.length, 1);
    const runner = await exerciseRunner(runnerRoot);
    assert.equal(runner.locked, true);
    const parallels = await exerciseParallels(parallelsRoot);
    assert.deepEqual(parallels, { x64: 'x64-wait', missing: 'prl-base-snapshot-missing', busy: 'vm-busy',
      pass: 'pass', exposed: 'host-not-prepared:home_share', stale: 'prl-lock-stale',
      unreadable: 'prl-lock-unreadable', red: 'fail', restore: 'prl-restore' });

    // smart-receipt-common boundary: an exact receipt carries, but a changed
    // Windows patch does not silently reuse it.
    const smartRoot = join(ctx.universeRoot, 'smart-receipt');
    mkdirSync(smartRoot, { recursive: true });
    const fixture = mergeFixture(smartRoot);
    const store = winStore(smartRoot, fixture.patch, undefined, fixture.repo);
    store.write({ pr: 49834, head: fixture.oldHead, result: 'pass', host: 'sim', summary: '1 pass · 0 fail' });
    assert.equal(store.decide({ number: 49834, head: fixture.oldHead, files: ['setup.ps1'] }), 'receipt-pass');
    assert.equal(store.decide({ number: 49834, head: fixture.changed, files: ['setup.ps1'] }), 'missing');

    ctx.recorder.event('rebuild-pr-49834', { carrier: 'arm64', carry, gate: gate.holds.length,
      runner: runner.locked, parallels: parallels.pass, changedHead: 'missing' });
    return { ok: true };
  },
}];
