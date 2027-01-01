import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-BDC1393B488134F33FC6-5242-PROOF',
  title: 'Held room verdict takes capacity recovery steps',
  async run(ctx) {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    const hosts = ['spot-aws-12241331-4df67c0e', 'spot-gcp-12240239-136c5c70', 'spot-gcp-12240819-369f7338'];
    for (const [i, host] of hosts.entries()) {
      // source: #63689 — the reported hosts have two occupied slots each.
      for (let slot = 0; slot < 2; slot++) {
        const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(10 + i * 2 + slot), head: String(i * 2 + slot).repeat(40) } }, now - 60000).job;
        store.write({ ...job, status: 'running', host, startedAt: new Date(now - 60000).toISOString(), runner: { host: 'sim', pid: null }, remoteRun: { id: `remote-${i}-${slot}`, delta: null } });
      }
    }
    const held = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '99', head: 'a'.repeat(40), avoid_hosts: 'avoided', head_move_not_measured: '1' } }, now - 1200000).job;
    const room = [{ host: 'avoided', free: 2, slotCap: 2 }, ...hosts.map(host => ({ host, free: 2, slotCap: 2 }))];
    const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => { throw new Error('must not launch'); }, runStates: () => new Map(store.open().filter(j => j.status === 'running').map(j => [j.key, 'running' as const])), room: () => room, registryHosts: () => new Set(room.map(h => h.host)) });
    // source: graphs/loop-agents/gate-desk/agent.yaml — verdict flow policy.
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const jobs = store.open(), lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const legacy = { waiting: [{ key: held.key, kind: held.kind, lane: 'pregate', why: 'room-0, avoided, spot-aws-12241331-4df67c0e busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240819-369f7338 busy (2 slots)' }] };
    const first = lookAtVerdicts(jobs, legacy, lanes, null, policy, new Date(now));
    const settled = first.steps[0] && lookAtVerdicts(jobs, legacy, lanes, withAct(first.row, first.steps[0]), policy, new Date(now + 1800000));
    const second = settled && lookAtVerdicts(jobs, legacy, lanes, settled.row, policy, new Date(now + 1800001));
    const why = report.waiting?.find(w => w.key === held.key)?.why ?? '';
    ctx.recorder.event('held-verdict', { why, first: first.steps, second: second && second.steps, launched: report.launched });
    if (!why.includes('avoided') || !why.includes('room-0') || !why.includes('spot-aws-12241331-4df67c0e busy (2 slots)') || !why.includes('spot-gcp-12240239-136c5c70 busy (2 slots)') || !why.includes('spot-gcp-12240819-369f7338 busy (2 slots)') || report.launched.length !== 0 || store.read(held.key)?.status !== 'queued' || first.steps[0]?.code !== 'no lane room' || first.steps[0]?.way !== 'gate-room-request' || second?.steps[0]?.way !== 'closed-hosts-recheck')
      return simWorldFailure(`capacity recovery mismatch: ${JSON.stringify({ why, first: first.steps, second: second && second.steps, launched: report.launched })}`);
    return { ok: true };
  },
}];
