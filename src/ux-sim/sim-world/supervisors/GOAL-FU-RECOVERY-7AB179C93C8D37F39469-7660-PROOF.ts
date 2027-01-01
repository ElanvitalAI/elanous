import { join } from 'node:path';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

// Recorded gate-verdict failure, not a value derived from the implementation.
const reason = 'room-0, avoided, spot-aws-12260459-3b7a22d6 busy (2 slots), spot-aws-12260529-ca4f2bb6 busy (2 slots), spot-aws-12260559-e3967013 busy (2 slots), spot-gcp-12231803-ad029f8b busy (2 slots), spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-1f9decdb busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots), spot-gcp-12260010-4d3f1525 busy (2 slots)';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-7AB179C93C8D37F39469-7660-PROOF',
  title: 'Capacity-held verdicts notify the server owner without opening a repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const start = Date.UTC(2026, 11, 23, 12);
      const store = liveDeskStore(root), kinds = loadJobKinds();
      const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start);
      // source: src/kit/gate-desk/verdict-wait.test.ts (flow policy fixture)
      const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
      const observed = lookAtVerdicts([job], { waiting: [{ key: job.key, kind: 'pregate-light', lane: 'pregate', why: reason }] }, [], null, policy, new Date(start + 20 * 60_000));
      ctx.recorder.event('recorded-dispatch', { reason, steps: observed.steps });
      if (observed.steps[0]?.code !== 'no lane room' || observed.steps[0]?.way !== 'gate-room-request' || observed.steps[0]?.why !== reason || observed.steps[0]?.count !== 1)
        return { ok: false, reason: 'recorded capacity hold was not classified as a room request', diff: JSON.stringify(observed.steps) };

      const registry = openTriggerRegistry(root);
      try { registerTrigger(registry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { registry.close(); }
      const sent: Array<{ body: string; key: string }> = [];
      let available = false;
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start),
        tellServers: (body, key) => { if (!available) return false; sent.push({ body, key }); return true; },
        boundary: { room: () => [], laneCap: () => null, launch: () => { throw new Error('no room to launch'); } } });
      const run = async (minutes: number) => (await tick({ stateRoot: root, nowMs: start + minutes * 60_000 })).summary as any;
      await run(0);
      const first = await run(20), second = await run(50), failed = await run(80);
      available = true;
      const retry = await run(81), later = await run(802);
      const inbox = failures(root);
      ctx.recorder.event('recovery', { first: first.verdict, second: second.verdict, failed: failed.verdict, retry: retry.verdict, later: later.verdict, sent, inbox });
      if (first.verdict.steps[0]?.code !== 'no lane room' || first.verdict.results[0]?.way !== 'gate-room-request' || second.verdict.results[0]?.way !== 'closed-hosts-recheck' || failed.verdict.results[0]?.ok !== false || retry.verdict.results[0]?.way !== 'repair' || retry.verdict.results[0]?.ok !== true || sent.length !== 1 || sent[0]?.key !== 'checks-wait-for-a-server:2026-12-23T12:00' || !sent[0]?.body.startsWith('1 checks wait for a server since 2026-12-23T12:00Z (81 min):') || inbox.length !== 0)
        return { ok: false, reason: 'capacity recovery must retry notification once and open no repair', diff: JSON.stringify({ first: first.verdict, second: second.verdict, failed: failed.verdict, retry: retry.verdict, sent, inbox }) };
      // source: #63689, recorded nine two-seat spot servers and one avoided server.
      const hosts = ['spot-aws-12260459-3b7a22d6', 'spot-aws-12260529-ca4f2bb6', 'spot-aws-12260559-e3967013', 'spot-gcp-12231803-ad029f8b', 'spot-gcp-12231850-928b91e4', 'spot-gcp-12240239-136c5c70', 'spot-gcp-12240339-1f9decdb', 'spot-gcp-12240339-c86b76f4', 'spot-gcp-12260010-4d3f1525'];
      const hostRoot = join(ctx.universeRoot, 'recorded-hosts');
      process.env.ELANOUS_STATE_DIR = hostRoot;
      process.env.RESOURCE_FACTS_LEDGER = join(hostRoot, 'resources.jsonl');
      for (const host of ['avoided-host', ...hosts]) {
        const result = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'simulation fixture' }, { ledgerPath: process.env.RESOURCE_FACTS_LEDGER, now: new Date(start) });
        if (result.result !== 'applied') return { ok: false, reason: 'host registry fixture failed', diff: JSON.stringify(result) };
      }
      resetResourceFactsCache();
      const hostStore = liveDeskStore(hostRoot);
      const held = submit(hostStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'b'.repeat(40), avoid_hosts: 'avoided-host', head_move_not_measured: '1' } }, start).job;
      const occupiedJobs = hosts.flatMap(host => [0, 1].map(seat => ({ host, job: submit(hostStore, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `${host}-${seat}`, version: 'sim', build: 'sim' } }, start).job })));
      // Each observation injects fresh outside work occupying both seats, not a single expired run.
      const occupy = (minutes: number) => { for (const { host, job } of occupiedJobs) hostStore.write({ ...job, status: 'running', host, startedAt: new Date(start + minutes * 60_000).toISOString(), runner: { host: 'outside', pid: null } }); };
      const hostRegistry = openTriggerRegistry(hostRoot);
      try { registerTrigger(hostRegistry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { hostRegistry.close(); }
      const hostSent: string[] = [];
      const hostTick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), tellServers: body => { hostSent.push(body); return true; },
        boundary: { room: lane => lane === 'pregate' ? [{ host: 'avoided-host', free: 2, slotCap: 2 }, ...hosts.map(host => ({ host, free: 2, slotCap: 2 }))] : [], laneCap: () => null, launch: () => { throw new Error('all usable hosts are busy'); } } });
      const hostRun = async (minutes: number) => { occupy(minutes); return (await hostTick({ stateRoot: hostRoot, nowMs: start + minutes * 60_000 })).summary as any; };
      await hostRun(0);
      const hostFirst = await hostRun(20), hostSecond = await hostRun(50), hostThird = await hostRun(80);
      const hostWaiting = hostFirst.dispatch?.waiting?.find((w: { key: string }) => w.key === held.key);
      ctx.recorder.event('recorded-hosts-through-desk', { waiting: hostWaiting, first: hostFirst.verdict, second: hostSecond.verdict, third: hostThird.verdict, sent: hostSent, inbox: failures(hostRoot) });
      if (hostWaiting?.code !== 'no lane room' || !hostWaiting.why.includes('avoided-host: avoided') || !hosts.every(host => hostWaiting.why.includes(`${host} busy (2 slots; 2/2 used)`)) || hostFirst.verdict.steps[0]?.code !== 'no lane room' || hostFirst.verdict.results[0]?.way !== 'gate-room-request' || hostSecond.verdict.results[0]?.way !== 'closed-hosts-recheck' || hostThird.verdict.results[0]?.way !== 'repair' || hostThird.verdict.results[0]?.ok !== true || hostSent.length !== 1 || failures(hostRoot).length !== 0)
        return { ok: false, reason: 'recorded hosts did not pass through desk recovery', diff: JSON.stringify({ waiting: hostWaiting, first: hostFirst.verdict, second: hostSecond.verdict, third: hostThird.verdict, sent: hostSent, inbox: failures(hostRoot) }) };
      return { ok: true };
    } finally {
      resetResourceFactsCache();
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];
