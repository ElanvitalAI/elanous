import { strict as assert } from 'node:assert';
import { Database } from 'bun:sqlite';
import { spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import * as federation from '../../../els/federation-client.js';
import * as kpiModule from '../../../fed-state/kpi.js';
import * as workModule from '../../../kit/work-pull/board-walk-live.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { idleHasWork, observeIdleKpi, readIdleCells } from '../../../fed-state/idle-kpi-live.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live-policy.js';
import { writerLeaseSilenceMin, type CellWriterLease } from '../../../nexus/cell-writer-lease.js';
import type { WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IDLE-PROBE-8S-TIMEOUT-PROOF',
  title: 'Idle probe measures released and stalled hands within the doctor deadline',
  async run(ctx) {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE assignments (version TEXT, feature_id TEXT, owner TEXT, status TEXT);
        CREATE TABLE events (seq INTEGER PRIMARY KEY, version TEXT, feature_id TEXT, field TEXT, "to" TEXT);
        INSERT INTO assignments VALUES ('v', 'a', NULL, 'yellow');
        INSERT INTO events VALUES (1, 'v', 'a', 'writer', '{"seat":"HAND"}'), (2, 'v', 'a', 'claim', NULL);`);
      const now = new Date('2026-12-18T14:00:00Z');
      const limit = loadDoctor().policy.probe_limits?.idle;
      assert.ok(limit);
      const lease: CellWriterLease = { version: 'v', cell: 'a', seat: 'HAND', worktree: '', head: '',
        startedAt: now.toISOString(), lastReceipt: null, lastReceiptAt: null, endedAt: null };
      // Distinct historical cells trigger a full ledger rescan per cell in the regression.
      const leases: CellWriterLease[] = Array.from({ length: 130000 }, (_, i) =>
        ({ ...lease, cell: 'past-' + i, endedAt: now.toISOString() }));
      leases.push(lease, { ...lease, endedAt: now.toISOString() }, { ...lease, cell: 'b', seat: 'BUSY' });
      let ledgerScans = 0;
      const iterateLeases = leases[Symbol.iterator].bind(leases);
      leases[Symbol.iterator] = () => { ledgerScans++; return iterateLeases(); };
      const started = performance.now();
      const result = await observeIdleKpi(now, async at => ({
        panes: ['HAND', 'BUSY'].map(seat => ({ seat, state: 'IDLE', sinceMs: 1 })),
        cells: readIdleCells(db), leases, nowMs: at.getTime(), leaseSilenceMin: writerLeaseSilenceMin(),
        isHand: () => true, hasWork: () => true,
      }));
      const ms = performance.now() - started;
      assert.ok(ms < limit.timeout_ms, `Idle probe took ${ms} ms (deadline ${limit.timeout_ms} ms)`);
      assert.deepEqual(result, { idleWithWork: [{ seat: 'HAND', sinceMs: 1 }],
        stalledHolders: [{ seat: 'BUSY', sinceMs: 1 }] });
      assert.equal(ledgerScans, 1, `C1 lease ledger scans: expected 1, observed ${ledgerScans}`);
      // Drive the probe through its actual classification path with a failed board read.
      // The next-work adapter would otherwise turn the failure into code 3 (no work).
      let nextCalls = 0;
      const workCtx = { active: () => [], waitFacts: () => ({}), parkFacts: () => ({}),
        crossVersionStatus: () => ({}), crossVersionStatusFailed: () => false,
        cells: () => null } as unknown as WorkNextContext;
      const boards = (() => ({ versions: ['v'] })) as unknown as typeof import('../../../kit/work-pull/board-walk-live.js').liveWorkNextBoards;
      const next = (() => { nextCalls++; return { code: 3 }; }) as unknown as typeof import('../../../kit/work-pull/board-walk-live.js').liveWorkNext;
      const failed = await observeIdleKpi(now, async at => ({ panes: [{ seat: 'HAND', state: 'IDLE', sinceMs: 1 }],
        cells: [], leases: [], nowMs: at.getTime(), isHand: () => true, hasWork: idleHasWork(workCtx, boards, next) }));
      assert.equal(failed, null, 'a failed board read must leave the probe unmeasured');
      assert.equal(nextCalls, 0, 'do not ask for work after a failed board read');
      const partial = await observeIdleKpi(now, async at => ({
        panes: [{ seat: 'HAND', state: 'IDLE', sinceMs: 1 }, { seat: 'BUSY', state: 'IDLE', sinceMs: 2 }],
        cells: [{ owner: 'BUSY', status: 'yellow' }], leases: [], nowMs: at.getTime(),
        isHand: () => true, hasWork: () => null,
      }));
      assert.deepEqual(partial?.stalledHolders, [{ seat: 'BUSY', sinceMs: 2 }],
        `E1 stalled holders must preserve BUSY when HAND is unmeasured: expected BUSY, observed ${JSON.stringify(partial)}`);
      assert.deepEqual(partial?.unmeasuredSeats, ['HAND'],
        `E1 unmeasured seats: expected HAND, observed ${JSON.stringify(partial?.unmeasuredSeats)}`);
      let cliOutput = '';
      let cliObserverCalls = 0;
      const exit = await runFedKpiCli({ json: true, window: '1h' }, {
        now: () => now,
        print: text => { cliOutput = text; },
        observeIdle: at => {
          cliObserverCalls++;
          return observeIdleKpi(at, async when => ({
            panes: [{ seat: 'READY', state: 'IDLE', sinceMs: 3 }, { seat: 'BUSY', state: 'IDLE', sinceMs: 2 },
              { seat: 'FAILED', state: 'IDLE', sinceMs: 4 }],
            cells: [{ owner: 'BUSY', status: 'yellow' }], leases: [], nowMs: when.getTime(),
            isHand: () => true, hasWork: seat => seat === 'FAILED' ? null : true,
          }));
        },
      });
      const cli = JSON.parse(cliOutput);
      const actual = { exit, cliObserverCalls, idle: cli.idleWithWorkSeats, stalled: cli.stalledHolders,
        unmeasured: cli.idleUnmeasuredSeats };
      const expected = { exit: 0, cliObserverCalls: 1, idle: ['READY'],
        stalled: [{ seat: 'BUSY', sinceMs: 2 }], unmeasured: ['FAILED'] };
      assert.deepEqual(actual, expected, `U1 fed kpi partial observation: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      // C1 and U1: default CLI observer reads an actual two-board SQLite ledger.
      // Only the external federation and work-next sources are synthetic.
      const root = mkdtempSync(join(ctx.universeRoot, 'idle-ledger-'));
      mkdirSync(join(root, 'release'));
      const ledger = new Database(join(root, 'release', 'features.sqlite'));
      try {
        ledger.exec(`CREATE TABLE assignments (version TEXT, feature_id TEXT, owner TEXT, status TEXT);
          CREATE TABLE events (seq INTEGER PRIMARY KEY, version TEXT, feature_id TEXT, field TEXT, "to" TEXT);
          INSERT INTO assignments VALUES ('v1','a','BUSY','yellow'), ('v2','b','BUSY2','yellow');`);
      } finally { ledger.close(); }
      const oldRoot = getElanousConfigDirOverride(), oldSource = getElanousConfigDirOverrideSource();
      const panesSpy = spyOn(federation, 'federationPanesForPool').mockResolvedValue(
        ['READY', 'BUSY', 'BUSY2', 'FAILED'].map((seat, i) => ({ seat, status: { state: 'IDLE', since: i + 1 } })));
      const handSpy = spyOn(kpiModule, 'liveHandPredicate').mockReturnValue(() => true);
      const contextSpy = spyOn(workModule, 'liveWorkNextContext').mockReturnValue({
        pull: { error: null }, active: () => [], waitFacts: () => ({}), parkFacts: () => ({}),
        crossVersionStatus: () => ({}), crossVersionStatusFailed: () => false, cells: () => [],
      } as unknown as WorkNextContext);
      const boardsSpy = spyOn(workModule, 'liveWorkNextBoards').mockReturnValue({
        versions: ['v1', 'v2'], depsFor: () => { throw new Error('unexpected board dependency read'); },
      });
      const nextSpy = spyOn(workModule, 'liveWorkNext').mockImplementation(seat => ({ code: seat === 'FAILED' ? 1 : 0 }) as ReturnType<typeof workModule.liveWorkNext>);
      try {
        setElanousConfigDir(root);
        let realOutput = '';
        const began = performance.now();
        const realExit = await runFedKpiCli({ json: true, window: '1h' }, { now: () => now, print: text => { realOutput = text; }, observeIdle: observeIdleKpi });
        const realMs = performance.now() - began;
        const realJson = JSON.parse(realOutput);
        const realActual = { exit: realExit, idle: realJson.idleWithWorkSeats, stalled: realJson.stalledHolders, unmeasured: realJson.idleUnmeasuredSeats };
        const realExpected = { exit: 0, idle: ['READY'], stalled: [{ seat: 'BUSY', sinceMs: 2 }, { seat: 'BUSY2', sinceMs: 3 }], unmeasured: ['FAILED'] };
        const c1Actual = { exit: realExit, idle: realJson.idleWithWorkSeats, stalled: realJson.stalledHolders };
        const c1Expected = { exit: 0, idle: ['READY'], stalled: [{ seat: 'BUSY', sinceMs: 2 }, { seat: 'BUSY2', sinceMs: 3 }] };
        assert.deepEqual(c1Actual, c1Expected, `C1 real multi-board idle observation: expected ${JSON.stringify(c1Expected)}, observed ${JSON.stringify(c1Actual)}`);
        assert.ok(realMs < limit.timeout_ms, `C1 real multi-board probe deadline: expected less than ${limit.timeout_ms}ms, observed ${realMs}ms`);
        assert.deepEqual(realActual, realExpected, `U1 real fed kpi multi-board partial observation: expected ${JSON.stringify(realExpected)}, observed ${JSON.stringify(realActual)}`);
        assert.equal(panesSpy.mock.calls.length, 1, `C1 real federation read: expected 1 call, observed ${panesSpy.mock.calls.length}`);
      } finally {
        nextSpy.mockRestore(); boardsSpy.mockRestore(); contextSpy.mockRestore(); handSpy.mockRestore(); panesSpy.mockRestore();
        if (oldRoot) setElanousConfigDir(oldRoot, oldSource); else resetElanousConfigDir();
      }
      ctx.recorder.event('idle-board-read-unmeasured', { failed, nextCalls });
      ctx.recorder.event('idle-ownership-projection', { ...result, ms, rows: leases.length });
      return { ok: true };
    } finally { db.close(); }
  },
}];
