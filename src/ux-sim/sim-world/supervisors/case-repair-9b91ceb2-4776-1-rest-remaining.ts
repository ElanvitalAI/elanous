import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-9B91CEB2-4776-1-REST-REMAINING',
  title: 'Host reorder keeps one hold cause and repair history',
  async run(ctx) {
    const now = Date.parse('2026-12-23T01:05:00Z');
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    const ask = { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40), merged: 'true', avoid_hosts: 'spot1,spot2' } };
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '11', head: 'b'.repeat(40), merged: 'true' } }, now - 120_000);
    const occupying = dispatchOnce(store, kinds, { nowMs: now - 90_000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
      room: lane => lane === 'pregate' ? [{ host: 'full', free: 1, slotCap: 1 }] : [], registryHosts: () => new Set(['full']) });
    if (occupying.launched.length !== 1) return simWorldFailure(JSON.stringify(occupying), 'occupy full host');
    const job = submit(store, kinds, ask, now - 60_000).job;
    const repeat = submit(store, kinds, { ...ask, params: { ...ask.params, p0: '1' } }, now - 30_000);
    if (!repeat.reused || repeat.job.key !== job.key || repeat.job.params.p0 !== '1' || store.list().length !== 2)
      return simWorldFailure(JSON.stringify(repeat), 'existing ask-again reuses and updates waiting job');
    const hosts = [{ host: 'full', free: 1, slotCap: 1 }, { host: 'spot1', free: 4 }, { host: 'spot2', free: 4 }];
    const dispatch = (reverse: boolean) => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => { throw new Error('unexpected launch'); },
      room: lane => lane === 'pregate' ? (reverse ? [...hosts].reverse() : hosts) : [], registryHosts: () => new Set(['full', 'spot1', 'spot2']) });
    const first = dispatch(false), second = dispatch(true);
    const why1 = first.waiting?.find(w => w.key === job.key)?.why, why2 = second.waiting?.find(w => w.key === job.key)?.why;
    ctx.recorder.event('reordered', { why1, why2 });
    const held = 'full: room-0 (available 0, need 1), spot1: avoided, spot2: avoided, full busy (1 slots; 1/1 used), no seat available';
    if (why1 !== held || why2 !== held)
      return simWorldFailure(JSON.stringify({ why1, why2 }), 'sorted unique hold reasons');
    const p = { lateMs: 0, settleMs: 60_000, restMs: 3_600_000, idsMax: 10, repairsMax: 2, windowMs: 3_600_000 };
    const a = lookAtVerdicts(store.open(), first, [], null, p, new Date(now));
    if (a.steps.length !== 1 || a.steps[0]?.code !== 'no lane room' || a.steps[0]?.way !== 'gate-room-request')
      return simWorldFailure(JSON.stringify(a), 'one step for one hold');
    const recorded = withAct(a.row, a.steps[0]!);
    const b = lookAtVerdicts(store.open(), second, [], recorded, p, new Date(now + 1));
    ctx.recorder.event('repair-history', { row: b.row, steps: b.steps });
    if (b.row.held?.['no lane room'] !== 1 || b.row.acts.length !== 1 || b.row.acts[0]?.code !== 'no lane room' || b.steps.length !== 0)
      return simWorldFailure(JSON.stringify(b), 'reordering keeps the one step of this hold');
    const unread = lookAtVerdicts(null, second, [], recorded, p, new Date(now + 1));
    if (unread.row.held !== null || unread.steps.length !== 0) return simWorldFailure(JSON.stringify(unread), 'unread is not empty');
    const root = join(ctx.universeRoot, 'live');
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'empty-ledger.jsonl');
    try {
      const liveStore = liveDeskStore(root);
      submit(liveStore, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '23', head: 'c'.repeat(40), merged: 'true', failed_host: 'sim-failed-host' } }, now);
      let reverse = false;
      const liveHosts = [{ host: 'sim-failed-host', free: 4 }, { host: 'sim-other-host', free: 4 }];
      const tick = gateDeskScaleWith({ mailbox: () => ({}), boundary: {
        room: lane => lane === 'pregate' ? (reverse ? [...liveHosts].reverse() : liveHosts) : [],
        laneCap: () => null, launch: () => { throw new Error('unexpected launch'); }, sameHead: () => () => null,
      } });
      const run = async (at: number) => (await tick({ stateRoot: root, nowMs: at })).summary as any;
      const initial = await run(now + 21 * 60_000);
      const firstRows = failures(root);
      reverse = true;
      const reordered = await run(now + 22 * 60_000);
      const secondRows = failures(root);
      submit(liveStore, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '24', head: 'd'.repeat(40), merged: 'true', failed_host: 'sim-failed-host' } }, now + 360 * 60_000);
      const again = await run(now + 382 * 60_000);
      const finalRows = failures(root);
      ctx.recorder.event('persisted-failure', { initial: initial.verdict, reordered: reordered.verdict, again: again.verdict, firstRows, secondRows, finalRows });
      const signature = 'sim-failed-host: failed host, sim-other-host: registry miss';
      if (initial.verdict.results.length !== 1 || initial.verdict.results[0]?.way !== 'repair' || initial.verdict.results[0]?.ok !== true ||
          firstRows.length !== 1 || firstRows[0]?.signature !== signature || firstRows[0]?.ref !== `gate-verdict:${signature}` || firstRows[0]?.count !== 1 ||
          reordered.verdict.results.length !== 0 || reordered.verdict.row.repairs?.[signature] !== 1 || secondRows.length !== 1 || secondRows[0]?.id !== firstRows[0]?.id ||
          again.verdict.results.length !== 1 || again.verdict.results[0]?.way !== 'repair' || again.verdict.results[0]?.ok !== true ||
          finalRows.length !== 1 || finalRows[0]?.id !== firstRows[0]?.id || finalRows[0]?.signature !== signature || finalRows[0]?.count !== 2)
        return simWorldFailure(JSON.stringify({ initial: initial.verdict, reordered: reordered.verdict, again: again.verdict, firstRows, secondRows, finalRows }), 'persisted failure signature is reused');
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
    return { ok: true };
  },
}];
