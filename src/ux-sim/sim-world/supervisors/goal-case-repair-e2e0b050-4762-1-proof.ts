// GOAL-CASE-REPAIR-E2E0B050-4762-1-PROOF — Gate desk reports only genuine inline reservations.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchClaim, dispatchOnce, fileDeskStore, submit, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-CASE-REPAIR-E2E0B050-4762-1-PROOF';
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

      const unreadStore = fileDeskStore(join(root, 'unread'));
      submit(unreadStore, kinds, {
        kind: 'pregate-light', by: 'JUDGE', params: { pr: '4762', head: 'e'.repeat(40), merged: 'true' },
      }, at);
      let unreadWasNotEmptySuccess = false;
      try {
        dispatchOnce(unreadStore, kinds, { ...deps([{ host: 'vm1', free: 1, tags: [] }]), room: () => { throw new Error('snapshot read failed'); } });
      } catch (error) {
        unreadWasNotEmptySuccess = String(error).includes('snapshot read failed');
      }
      if (!unreadWasNotEmptySuccess) {
        return simWorldFailure('W3: failed snapshot read was reported as an empty success');
      }

      const realDispatchPathWasDriven = normalReport.launched.some(row => row.key === normalJob.key)
        && inlineReport.waiting?.some(row => row.key === peer.key) === true
        && heldReport.waiting?.some(row => row.key === heldJob.key) === true;
      const checks = {
        C1_normal_queue_change: normalWhy === 'queue changed during dispatch' && normalIsNotInline,
        W1_virtual_peer_inline_claim: inlineWhy === 'reserved by inline claim',
        W2_concrete_hold_reason: heldWhy === 'waiting for the land check',
        W3_failed_snapshot_not_empty_success: unreadWasNotEmptySuccess,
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
