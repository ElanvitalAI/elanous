import { join } from 'node:path';
import { hostname } from 'node:os';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { dispatchOnce, fileDeskStore, pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-508936DAF4A7783864FF-7013-PROOF',
  title: 'Capacity waits do not open recurring gate verdict repairs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const start = Date.UTC(2026, 11, 23, 12);
      const store = liveDeskStore(root), kinds = loadJobKinds();
      const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start);
      const why = 'room-0, spot-gcp-12231739-4e9490f3 busy (2 slots), spot-gcp-12231803-ad029f8b busy (2 slots), spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-1f9decdb busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)';
      const hosts = ['spot-gcp-12231739-4e9490f3', 'spot-gcp-12231803-ad029f8b', 'spot-gcp-12231850-928b91e4', 'spot-gcp-12240239-136c5c70', 'spot-gcp-12240339-1f9decdb', 'spot-gcp-12240339-c86b76f4'];
      const dispatchStore = fileDeskStore(join(ctx.universeRoot, 'dispatch'), () => start);
      const queued = submit(dispatchStore, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, start).job;
      for (const host of hosts) for (let i = 0; i < 2; i++) {
        const running = submit(dispatchStore, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `${host}-${i}`, version: 'sim', build: 'sim' } }, start).job;
        dispatchStore.write({ ...running, status: 'running', host, startedAt: new Date(start).toISOString(), remoteRun: { id: `${host}-${i}`, delta: null } });
      }
      const dispatch = dispatchOnce(dispatchStore, kinds, { nowMs: start, runnerHost: 'hq', room: () => hosts.map(host => ({ host, free: 2, slotCap: 2, tags: ['capability:userns'] })), registryHosts: () => new Set(hosts), launch: () => { throw new Error('no capacity'); }, alive: () => false, kill: () => {}, poll: () => null, runStates: jobs => new Map(jobs.map(j => [j.key, 'running' as const])) });
      const actual = dispatch.waiting?.find(w => w.key === queued.key)?.why;
      const held = verdictHolds([job], { ...dispatch, waiting: [{ key: job.key, kind: job.kind, why: actual ?? 'dispatch outcome unknown' }] }, []);
      ctx.recorder.event('recorded.dispatch', { actual, held });
      if (actual !== `${why}, no seat available` || held?.length !== 1 || held[0]?.code !== 'no lane room' || held[0]?.why !== `${why}, no seat available`)
        return { ok: false, reason: 'recorded busy hosts were not classified as capacity', diff: JSON.stringify({ actual, held }) };
      const busyRoot = join(ctx.universeRoot, 'busy-desk');
      const ledger = join(busyRoot, 'hosts.jsonl');
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      for (const host of hosts) {
        const written = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'simulation' }, { ledgerPath: ledger, now: new Date(start) });
        if (written.result !== 'applied') return { ok: false, reason: 'synthetic host registry write failed', diff: JSON.stringify(written) };
      }
      resetResourceFactsCache();
      const busyStore = liveDeskStore(busyRoot);
      const waiting = submit(busyStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'b'.repeat(40) } }, start).job;
      for (const host of hosts) for (let i = 0; i < 2; i++) {
        const running = submit(busyStore, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `${host}-${i}`, version: 'sim', build: 'sim' } }, start).job;
        busyStore.write({ ...running, status: 'running', host, startedAt: new Date(start).toISOString(), runner: { host: hostname(), pid: process.pid }, remoteRun: { id: `${host}-${i}`, delta: null } });
      }
      const busySaid: string[] = [];
      const busyTick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), tellServers: (line, key) => { busySaid.push(`${key} | ${line}`); return true; }, boundary: { room: () => hosts.map(host => ({ host, free: 2, slotCap: 2, tags: ['capability:userns'] })), laneCap: () => null, launch: () => { throw new Error('no capacity'); } } });
      const busyRows = [];
      // source: #63689 — observe request, recheck, repair and the long-lived hold.
      for (const minute of [20, 50, 80, 441, 802]) busyRows.push((await busyTick({ stateRoot: busyRoot, nowMs: start + minute * 60_000 })).summary as any);
      const busyWhy = busyRows[0]?.dispatch?.waiting?.find((w: any) => w.key === waiting.key)?.why;
      const busyFailures = failures(busyRoot);
      ctx.recorder.event('desk.recorded-busy', { busyWhy, verdicts: busyRows.map(row => row.verdict), busySaid, busyFailures });
      if (busyWhy !== `${why}, no seat available` || busyRows[0]?.verdict?.steps[0]?.code !== 'no lane room' || busyRows[0]?.verdict?.results[0]?.way !== 'gate-room-request' || busyRows[1]?.verdict?.results[0]?.way !== 'closed-hosts-recheck' || busyRows[2]?.verdict?.results[0]?.way !== 'repair' || busyRows[2]?.verdict?.results[0]?.ok !== true || busySaid.length !== 1 || !busySaid[0]?.startsWith('checks-wait-for-a-server:2026-12-23T12:00 | 1 checks wait for a server since 2026-12-23T12:00Z (80 min): room-0, spot-gcp-12231739-4e9490f3 busy (2 slots)') || busyFailures.length !== 0)
        return { ok: false, reason: 'recorded busy hosts did not recover through the desk tick', diff: JSON.stringify({ busyWhy, busySaid, busyFailures, verdicts: busyRows.map(row => row.verdict) }) };
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
      resetResourceFactsCache();
      const said: string[] = [];
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), tellServers: (line, key) => { said.push(`${key} | ${line}`); return true; }, boundary: { room: () => [], laneCap: () => 0, launch: () => { throw new Error('no capacity'); } } });
      // source: #63689 — exercise the request, recheck, repair and subsequent observation turns.
      const times = [20, 50, 80, 441, 802];
      const rows = [];
      for (const minute of times) rows.push((await tick({ stateRoot: root, nowMs: start + minute * 60_000 })).summary as any);
      const recorded = failures(root);
      ctx.recorder.event('desk.turns', { verdicts: rows.map(row => row.verdict), said, failures: recorded });
      if (rows[0]?.verdict?.steps[0]?.code !== 'lane cap' || rows[2]?.verdict?.results[0]?.way !== 'repair' || rows[2]?.verdict?.results[0]?.ok !== true || said.length !== 1 || recorded.length !== 0)
        return { ok: false, reason: 'server wait did not notify once without opening a repair', diff: JSON.stringify({ said, recorded, results: rows.map(row => row.verdict?.results) }) };
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      resetResourceFactsCache();
    }
  },
}];