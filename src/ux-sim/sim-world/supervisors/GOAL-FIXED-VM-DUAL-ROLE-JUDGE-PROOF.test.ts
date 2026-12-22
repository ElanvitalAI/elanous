// Test universe only. No process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { reconcileFixedJudges } from '../../../kit/stage-slots/fixed-judge.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { liveJudgeDemand } from '../../../kit/gate-desk/judge-fleet.js';
import { liveDeskStore, loadJobKinds, liveDispatch } from '../../../kit/gate-desk/live.js';
import { finish, submit, collect } from '../../../kit/gate-desk/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { MINUTE_MS as minute } from '../../../kit/kpi/index.js';

test('GUARDIAN borrows idle fixed pads for REVIEW, parks through receipt and hands red probes to HEAL', () => {
  const root = mkdtempSync(join(tmpdir(), 'fixed-judge-')), ledger = resourceLedgerPath(root);
  const env = { RESOURCE_FACTS_LEDGER: ledger, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' };
  const before = Object.keys(env).map(k => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  try {
    const host = 'synthetic-pad', start = Date.now();
    let now = start;
    const iso = () => new Date(now).toISOString();
    const fact = () => resourceFacts({ fresh: true, now: new Date(now) }).hosts.find(f => f.host === host)!;
    const file = (name: string, key: string, row: unknown) => {
      const dir = join(root, 'loop-agents', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, key + '.json'), JSON.stringify(row));
    };
    const probe = (green: boolean) => {
      recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: iso(), actor: { id: 'vm:' + host, host,
        mode: 'owner', kind: 'vm', registered: true, meta: { paid: true, paidApproved: true, ncpu: 32, load1: 0,
          memAvailGb: 128, factsAt: iso(), registryHealth: 'ready', health: 'healthy', registryState: 'active',
          tags: ['billing:fixed', 'role:hand', 'role:mission-pad'] } } }], ledger);
      liveWriteRows([{ host, row: { at: iso(), passed: ['base', 'root_disk', 'data_disk', 'unheld', 'tailnet_name',
        'eln_version', 'work_tree', 'git_identity', 'worker_identity', 'impl_role', 'pty_spawn', 'gh', 'codex', 'gh_auth', 'userns',
        ...(green ? ['brain_login'] : [])], verdict: 'ready', failed: [] } }], ledger, new Date(now));
    };
    const tick = (queued = false, demand = true, active = false) => {
      file('fleet-conductor', 'ledger', { goals: queued ? { wave: { status: 'verified' } } : {}, batches: active ? { batch: { host, state: 'placed' } } : {} });
      // JUDGE-FIXEDPAD-STAGE-SHARE-JOIN: since #49532 the evidence share is sized per waiting cell (one slot per cell at the wait
      // target). Two cells — REVIEW's facts (butler lane) and CELL's evidence — at the target give the pad two judge slots.
      // The first row is the cell waiting on the facts of #101/#102 — the very jobs asked below, so they add no third unit.
      const since = new Date(now - 10 * minute).toISOString();
      file('judge-butler', 'last-tick', { at: iso(), queue: demand
        ? [{ cell: 'PR-FACTS', lane: 'butler', since, waitsOn: [101, 102] }, { cell: 'CELL', lane: 'evidence', since }] : [] });
      const judge = liveJudgeDemand(root, now);
      expect(judge?.queueDepth).toBe(2 * Number(demand));
      return reconcileFixedJudges(root, now, judge, liveStageSlotsPolicy().snapshotMaxAgeMin);
    };
    const store = liveDeskStore(root), kinds = loadJobKinds(), by = 'REVIEW';
    const ask = (pr: string) => submit(store, kinds, { by, kind: 'pr-facts',
      params: { pr, head: 'a'.repeat(40), old: 'false', policy: 'sim' } }, now).job.key;
    const dispatch = () => liveDispatch(root, now, {
      room: lane => ['hand-placement', 'test-run'].includes(lane) ? [{ host, free: 3 }] : [],
      launch: () => process.pid,
    }).launched;
    probe(true);
    tick(false, true, true);
    now += 10 * minute;
    probe(true);
    tick();
    expect(fact().tags).toContain('role:mission-pad');
    now += 9 * minute;
    tick();
    expect(fact().tags).toContain('role:mission-pad');
    now += minute;
    probe(true);
    // No row and no queued job = no demand (a queued job alone is demand since #49852, so the ask comes after this check).
    tick(false, false);
    expect(fact().tags).toContain('role:mission-pad');
    const first = ask('101');
    expect(dispatch()).toHaveLength(0);
    tick();
    expect(fact().tags).toContain('role:judge-body');
    expect(fact().tags).not.toContain('role:mission-pad');
    expect(eligibility(fact(), 'ta-launch').ok).toBeFalse();
    expect(dispatch().map(j => j.host)).toEqual([host]);
    const evidence = submit(store, kinds, { by, kind: 'e4-evidence', params: { cell: 'CELL', build: 'sim' } }, now).job.key;
    expect(dispatch().map(j => j.host)).toEqual([host]);
    finish(store, evidence, store.read(evidence)!.attempt, { rc: 0 }, now);
    const second = ask('102');
    tick(true);
    expect(fact().tags).toContain('role:judge-park');
    expect(dispatch()).toHaveLength(0);
    expect(store.read(first)?.status).toBe('running');
    finish(store, first, store.read(first)!.attempt, { rc: 0 }, now);
    tick(true);
    expect(fact().tags).toContain('role:mission-pad');
    expect(fact().tags).not.toContain('role:judge-body');
    expect(collect(store, by).map(j => j.key).sort()).toEqual([first, evidence].sort());
    expect(eligibility(fact(), 'ta-launch').ok).toBeTrue();
    expect(store.read(second)?.status).toBe('queued');
    tick();
    now += 10 * minute;
    probe(false);
    tick();
    expect(fact().tags).toContain('role:mission-pad');
    expect(failures(root)).toMatchObject([{ owner: 'HEAL', status: 'routed' }]);
  } finally {
    for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});
