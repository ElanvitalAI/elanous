// Test universe only. No process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd).
// JUDGE-FIXEDPAD-STAGE-SHARE-JOIN: #49523 (GUARDIAN borrows idle fixed pads as judge bodies) ⊕ #49532 (the judge evidence
// cap is the stage-slots share of fresh waiting cells). One scene: a cell-less demand row still counts, a borrowed pad stays
// inside the share, and the pad receives evidence as soon as the share allows it.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { reconcileFixedJudges } from '../../../kit/stage-slots/fixed-judge.js';
import { judgeEvidenceDemand } from '../../../kit/stage-slots/judge-evidence.js';
import { liveStageSlotsPolicy, measureStageSlots } from '../../../kit/stage-slots/live.js';
import { liveJudgeDemand } from '../../../kit/gate-desk/judge-fleet.js';
import { liveDeskStore, loadJobKinds, liveDispatch } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resourceFacts, resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { MINUTE_MS as minute } from '../../../kit/kpi/index.js';

test('a borrowed fixed pad serves judge evidence inside the stage-slots share; cell-less demand is counted, not dropped', () => {
  const root = mkdtempSync(join(tmpdir(), 'fixedpad-share-')), ledger = resourceLedgerPath(root);
  const env = { RESOURCE_FACTS_LEDGER: ledger, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' };
  const before = Object.keys(env).map(k => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  try {
    const host = 'synthetic-pad';
    let now = Date.now();
    const iso = (at = now) => new Date(at).toISOString();
    const tags = () => resourceFacts({ fresh: true, now: new Date(now) }).hosts.find(f => f.host === host)!.tags;
    const file = (name: string, key: string, row: unknown) => {
      const dir = join(root, 'loop-agents', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, key + '.json'), JSON.stringify(row));
    };
    const probe = () => {
      recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: iso(), actor: { id: 'vm:' + host, host,
        mode: 'owner', kind: 'vm', registered: true, meta: { paid: true, paidApproved: true, ncpu: 32, load1: 0,
          memAvailGb: 128, factsAt: iso(), registryHealth: 'ready', health: 'healthy', registryState: 'active',
          tags: ['billing:fixed', 'role:hand', 'role:mission-pad'] } } }], ledger);
      liveWriteRows([{ host, row: { at: iso(), passed: ['base', 'root_disk', 'data_disk', 'unheld', 'tailnet_name',
        'eln_version', 'work_tree', 'git_identity', 'worker_identity', 'impl_role', 'pty_spawn', 'gh', 'codex', 'gh_auth', 'userns',
        'brain_login'], verdict: 'ready', failed: [] } }], ledger, new Date(now));
    };
    const demand = (queue: unknown[]) => file('judge-butler', 'last-tick', { at: iso(), queue });
    const tick = (active = false) => {
      file('fleet-conductor', 'ledger', { goals: {}, batches: active ? { batch: { host, state: 'placed' } } : {} });
      return reconcileFixedJudges(root, now, liveJudgeDemand(root, now), liveStageSlotsPolicy().snapshotMaxAgeMin);
    };

    // 1. Demand rows without a cell id are demand, counted and surfaced — never a silent zero.
    demand([{ lane: 'evidence', since: iso() }, { lane: 'butler', since: iso() }, { cell: 'A', lane: 'evidence', since: iso() },
      { cell: 'A', lane: 'butler', since: iso() }, { cell: 'SIGN-ONLY', lane: 'jud', since: iso() }]);
    const counted = judgeEvidenceDemand(root, now);
    expect([counted?.queueDepth, counted?.uncelled]).toEqual([3, 2]);
    expect(counted?.cap).toBe(1);
    expect(measureStageSlots({ now, stateRoot: root, review: null, landActiveTick: null }).snapshot.stages.judge?.cap).toBe(1);

    // 2. The idle fixed pad is borrowed once the share wants a body the paid fleet cannot cover.
    const fresh = (cells: string[], since = iso()) => demand(cells.map(cell => ({ cell, lane: 'evidence', since })));
    probe();
    fresh(['PR-FACTS', 'CELL']);
    tick(true);
    now += 10 * minute;
    probe();
    fresh(['PR-FACTS', 'CELL']);
    tick();
    now += 10 * minute;
    probe();
    fresh(['PR-FACTS', 'CELL']);
    tick();
    expect(tags()).toContain('role:judge-body');

    const store = liveDeskStore(root), kinds = loadJobKinds(), by = 'REVIEW';
    const dispatch = () => liveDispatch(root, now, {
      room: lane => ['hand-placement', 'test-run'].includes(lane) ? [{ host, free: 3 }] : [],
      launch: () => process.pid,
    }).launched.map(j => j.host);
    submit(store, kinds, { by, kind: 'pr-facts', params: { pr: '101', head: 'a'.repeat(40), old: 'false', policy: 'sim' } }, now);
    expect(dispatch()).toEqual([host]);

    // 3. Two fresh cells = one slot (one body per four cells below the wait target): the pad has room but the share is spent.
    const evidence = submit(store, kinds, { by, kind: 'e4-evidence', params: { cell: 'CELL', build: 'sim' } }, now).job.key;
    expect(judgeEvidenceDemand(root, now)?.cap).toBe(1);
    expect(dispatch()).toEqual([]);
    expect(store.read(evidence)?.status).toBe('queued');

    // 4. The same cells at the wait target: the share allows two, and the borrowed fixed pad takes the evidence.
    fresh(['PR-FACTS', 'CELL'], iso(now - 10 * minute));
    expect(judgeEvidenceDemand(root, now)?.cap).toBe(2);
    expect(tags()).toContain('role:judge-body');
    expect(dispatch()).toEqual([host]);
    expect(store.read(evidence)).toMatchObject({ status: 'running', host, judgeBody: true });
  } finally {
    for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});
