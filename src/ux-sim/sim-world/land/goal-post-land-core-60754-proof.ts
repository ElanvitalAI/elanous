import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { SpotPullQueueProof } from '../supervisors/spot-pull-queue-proof.js';
import { runSpotPullQueueProof } from '../supervisors/spot-pull-queue-proof.js';
import { checkSpotPullKinds } from '../supervisors/spot-pull-queue-check.js';

// Each subprocess gets its own relay slot directory via TMPDIR, including parallel seeds.
async function runIsolated(root: string, args: string[], fault = '') {
  mkdirSync(root, { recursive: true });
  const temp = mkdtempSync(join(root, 'spot-kind-'));
  try {
    const child = Bun.spawn(['bun', ...args], {
      env: { ...process.env, TMPDIR: temp, SIM_SPOT_KIND_FAULT: fault }, stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(90000),
    });
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { status, stdout, stderr };
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

// Exercise the actual regression test, not a second implementation of its assertions.
async function expectRegressionToReject(root: string, fault: string, expected: string, received: string): Promise<void> {
  const { status, stdout, stderr } = await runIsolated(root, ['test', 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-PULL-QUEUE-ALL-WORK-PROOF.test.ts'], fault);
  const output = stdout + stderr;
  if (status !== 1 || !output.includes('error: expect(received).toBe(expected)') || !output.includes(expected) || !output.includes(received) || !output.includes('1 fail')) {
    throw Error(`C1: regression test did not reject ${fault} at its expected assertion (exit ${status}): ${output.slice(-2000)}`);
  }
}

function rejectsKindRegression(candidate: Parameters<typeof checkSpotPullKinds>[0], expectedPart: string): boolean {
  try {
    checkSpotPullKinds(candidate);
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes(expectedPart);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-60754-PROOF',
  title: 'Post-land 60754: pull-queue entrance enforces kind parity and unique HQ receipts',
  async run(ctx) {
    try {
      const run = await runIsolated(ctx.universeRoot, ['-e', "import { runSpotPullQueueProof } from './src/ux-sim/sim-world/supervisors/spot-pull-queue-proof.ts'; console.log(JSON.stringify(await runSpotPullQueueProof()));"]);
      if (run.status !== 0) throw Error(`C1: real pull proof failed (exit ${run.status}): ${run.stderr}`);
      const proof = JSON.parse(run.stdout) as SpotPullQueueProof;
      if (proof.assignments.length !== 9 || proof.assignments.some(({ requested, assigned }) => requested !== assigned)) throw Error('C1: every one of nine assignments must match its request');
      if (proof.receipts.length !== 9 || new Set(proof.receipts).size !== 9) throw Error('C1: HQ must return nine unique receipt kinds');
      checkSpotPullKinds(proof);
      const swapped = proof.assignments.map(a => ({ ...a }));
      [swapped[0]!.assigned, swapped[1]!.assigned] = [swapped[1]!.assigned, swapped[0]!.assigned];
      if (!rejectsKindRegression({ ...proof, assignments: swapped }, 'assignment for')) {
        throw new Error('C1: checkSpotPullKinds accepted swapped assignment kinds');
      }
      const duplicateReceipts = [...proof.receipts];
      duplicateReceipts[1] = duplicateReceipts[0]!;
      if (!rejectsKindRegression({ ...proof, receipts: duplicateReceipts }, 'HQ receipt kinds')) {
        throw new Error('C1: checkSpotPullKinds accepted duplicate HQ receipt kinds');
      }
      if (!proof.darwinRunDir) {
        throw new Error('C1: workerRunDir(darwin) returned empty');
      }
      if (proof.receivedKinds.length !== 9 || new Set(proof.receivedKinds).size !== 9 || proof.receipts.length !== 9 || proof.seatMismatch.length !== 0) {
        throw new Error(`C1: expected 9 unique received/receipt kinds without seat mismatch, got received=${proof.receivedKinds.length}, receipts=${proof.receipts.length}, seatMismatch=${proof.seatMismatch.join(',')}`);
      }
      await expectRegressionToReject(ctx.universeRoot, 'swapped-assignments', 'Expected: "mission"', 'Received: "review"');
      await expectRegressionToReject(ctx.universeRoot, 'duplicate-receipts', 'Expected: 9', 'Received: 8');
      if (proof.invalidReceiptStatus !== 409 || proof.inboundHits !== 0) throw Error('E1: invalid receipt must be refused and no inbound call made');
      if (proof.editedMarkers.length !== 4 || proof.harvestShipped.length !== 4) throw Error('U1: synthetic work must edit and ship four markers');
      if (proof.invalidReceiptStatus !== 409) {
        throw new Error(`E1: expected invalidReceiptStatus 409, got ${proof.invalidReceiptStatus}`);
      }
      if (proof.inboundHits !== 0) {
        throw new Error(`E1: expected inboundHits 0, got ${proof.inboundHits}`);
      }
      const queuedOk = [...proof.queuedOk].sort();
      if (JSON.stringify(queuedOk) !== JSON.stringify(['heal-recipe', 'judge', 'review'])) {
        throw new Error(`E1: queuedOk mismatch: ${queuedOk.join(',')}`);
      }
      const harvestShipped = [...proof.harvestShipped].sort();
      if (JSON.stringify(harvestShipped) !== JSON.stringify(['fleet-goal', 'land-repair', 'mission', 'rail-canary'])) {
        throw new Error(`E1: harvestShipped mismatch: ${harvestShipped.join(',')}`);
      }
      const editedMarkers = [...proof.editedMarkers].sort();
      if (JSON.stringify(editedMarkers) !== JSON.stringify(['fleet-goal', 'land-repair', 'mission', 'rail-canary'])) {
        throw new Error(`E1: editedMarkers mismatch: ${editedMarkers.join(',')}`);
      }
      const receiptsMatched = [...proof.receiptsMatched].sort();
      if (JSON.stringify(receiptsMatched) !== JSON.stringify(['heal-recipe', 'judge', 'review', 'test-shard'])) {
        throw new Error(`E1: receiptsMatched mismatch: ${receiptsMatched.join(',')}`);
      }
      ctx.recorder.event('land.goal-post-land-core-60754-proof', {
        claim: 'C1+E1',
        assignments: proof.assignments.length,
        receipts: proof.receipts.length,
        invalidReceiptStatus: proof.invalidReceiptStatus,
        inboundHits: proof.inboundHits,
      });
      ctx.recorder.event('land.pull-queue-proof', { assignments: proof.assignments, receipts: proof.receipts });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
