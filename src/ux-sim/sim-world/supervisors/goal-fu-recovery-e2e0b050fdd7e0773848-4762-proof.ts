// GOAL-FU-RECOVERY-E2E0B050FDD7E0773848-4762-PROOF — Gate desk reports only genuine inline reservations.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchClaim, dispatchOnce, fileDeskStore, submit, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-RECOVERY-E2E0B050FDD7E0773848-4762-PROOF';
const at = Date.parse('2026-12-28T01:00:00Z');

function deps(room: readonly { host: string; free: number; tags?: readonly string[] }[], launch: (job: Job) => number | null = () => 7) {
  return {
    nowMs: at,
    runnerHost: 'hq',
    alive: () => true,
    kill: () => {},
    launch,
    room: () => room,
    registryHosts: () => new Set(room.map(host => host.host)),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Gate desk reports only genuine inline reservations',
  async run(ctx) {
    const kinds = loadJobKinds();
    const root = mkdtempSync(join(ctx.universeRoot, 'gate-desk-repair-'));
    try {
      const normalStore = fileDeskStore(join(root, 'normal'));
      const normalJob = submit(normalStore, kinds, {
        kind: 'pregate-light', by: 'JUDGE', params: { pr: '4762', head: 'a'.repeat(40), merged: 'true' },
      }, at).job;
      const normalReport = dispatchOnce(normalStore, kinds, deps([{ host: 'vm1', free: 1, tags: [] }], running => {
        const current = normalStore.read(running.key)!;
        const { host: _host, runner: _runner, startedAt: _startedAt, ...queuedAgain } = current;
        normalStore.write({ ...queuedAgain, status: 'queued', updatedAt: new Date(at).toISOString() });
        return 7;
      }));
      const normalWhy = normalReport.waiting?.find(row => row.key === normalJob.key)?.why;
      const normalIsNotInline = normalWhy !== 'reserved by inline claim';
      if (normalWhy !== 'queue changed during dispatch' || !normalIsNotInline) {
        return simWorldFailure(`C1: expected queue changed during dispatch, got ${normalWhy ?? 'missing'}; normalIsNotInline=${normalIsNotInline}`);
      }

      const inlineStore = fileDeskStore(join(root, 'inline'));
      const target = submit(inlineStore, kinds, {
        kind: 'sim-scene', by: 'JUDGE',
        params: { pr: '4762', head: 'b'.repeat(40), cell: 'cell', build: 'build', world: 'supervisors', scene: id, required_tools: '' },
      }, at).job;
      const peer = submit(inlineStore, kinds, {
        kind: 'pregate-light', by: 'JUDGE', params: { pr: '4762', head: 'c'.repeat(40), merged: 'true' },
      }, at + 1).job;
      const inlineReport = dispatchClaim(inlineStore, kinds, deps([{ host: 'vm1', free: 1, tags: [] }]), target.key);
      const inlineWhy = inlineReport.waiting?.find(row => row.key === peer.key)?.why;
      if (inlineWhy !== 'reserved by inline claim') {
        return simWorldFailure(`W1: expected reserved by inline claim for virtual peer, got ${inlineWhy ?? 'missing'}`);
      }

      const reservedPeer = inlineStore.read(peer.key);
      if (!reservedPeer || reservedPeer.status !== 'queued') return simWorldFailure('C1: inline reservation did not preserve the queued peer');
      const beforeHolds = verdictHolds([reservedPeer], inlineReport, []);
      if (beforeHolds?.length !== 1 || beforeHolds[0]?.why !== 'reserved by inline claim') {
        return simWorldFailure(`C1: verdict consumer did not observe the reservation: ${JSON.stringify(beforeHolds)}`);
      }
      const recoveryReport = dispatchOnce(inlineStore, kinds, deps([{ host: 'vm1', free: 1, tags: [] }]));
      const recoveredPeer = inlineStore.read(peer.key);
      if (recoveryReport.launched.filter(row => row.key === peer.key).length !== 1 || recoveredPeer?.status !== 'running') {
        return simWorldFailure(`C1: reserved peer was not launched on the next pass: ${JSON.stringify(recoveryReport.waiting)}`);
      }
      const afterHolds = verdictHolds([recoveredPeer], recoveryReport, []);
      if (!afterHolds || afterHolds.length !== 0) return simWorldFailure(`C1: recovered peer still held verdicts: ${JSON.stringify(afterHolds)}`);
      const repeatedReport = dispatchOnce(inlineStore, kinds, deps([{ host: 'vm1', free: 1, tags: [] }]));
      if (repeatedReport.launched.some(row => row.key === peer.key)) return simWorldFailure('C1: recovered peer launched twice');

      const heldStore = fileDeskStore(join(root, 'held'));
      const heldJob = submit(heldStore, kinds, {
        kind: 'pregate-light', by: 'JUDGE', params: { pr: '4762', head: 'd'.repeat(40), merged: 'true' },
      }, at).job;
      const heldReport = dispatchOnce(heldStore, kinds, {
        ...deps([{ host: 'vm1', free: 1, tags: [] }]),
        held: () => 'waiting for the land check',
      });
      const heldWhy = heldReport.waiting?.find(row => row.key === heldJob.key)?.why;
      if (heldWhy !== 'waiting for the land check') {
        return simWorldFailure(`W2: expected concrete hold reason, got ${heldWhy ?? 'missing'}`);
      }

      const realDispatchPathWasDriven = normalReport.launched.some(row => row.key === normalJob.key)
        && inlineReport.waiting?.some(row => row.key === peer.key) === true
        && heldReport.waiting?.some(row => row.key === heldJob.key) === true;
      const checks = {
        C1_normal_queue_change: normalWhy === 'queue changed during dispatch' && normalIsNotInline,
        W1_virtual_peer_inline_claim: inlineWhy === 'reserved by inline claim',
        C1_recovery_launched_once_and_cleared_hold: recoveredPeer.status === 'running' && afterHolds.length === 0 && !repeatedReport.launched.some(row => row.key === peer.key),
        W2_concrete_hold_reason: heldWhy === 'waiting for the land check',
        W4_real_dispatch_path: realDispatchPathWasDriven,
      };
      if (Object.values(checks).some(value => value !== true)) return simWorldFailure(`literal checks failed: ${JSON.stringify(checks)}`);
      ctx.recorder.event('gate-desk-reservation-verdicts', checks);
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
