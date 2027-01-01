import { strict as assert } from 'node:assert';
import { Database } from 'bun:sqlite';
import { spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as federation from '../../../els/federation-client.js';
import * as kpiModule from '../../../fed-state/kpi.js';
import * as workModule from '../../../kit/work-pull/board-walk-live.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { idleHasWork, observeIdleKpi, readIdleCells } from '../../../fed-state/idle-kpi-live.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { observe as observeDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live-policy.js';
import { writerLeaseSilenceMin, type CellWriterLease } from '../../../nexus/cell-writer-lease.js';
import type { WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import type { SimWorldScenario } from '../types.js';

/** Load the shipped observer, or a behavior-only copy with the pre-fix all-or-nothing branch restored. */
async function loadIdleObserverMutation(root: string): Promise<typeof observeIdleKpi> {
  const sourceRoot = join(root, 'src');
  const fedStateRoot = join(sourceRoot, 'fed-state');
  mkdirSync(fedStateRoot, { recursive: true });
  const sourcePath = join(import.meta.dir, '../../../fed-state/idle-kpi-live.ts');
  const source = readFileSync(sourcePath, 'utf8');
  const mutation = source.replace(
    '    if (!unmeasuredSeats.length) return result;',
    '    // IDLE-PROBE-8S-TIMEOUT named mutation: restore all-or-nothing handling.\n' +
    '    if (unmeasuredSeats.length) return null;\n' +
    '    if (!unmeasuredSeats.length) return result;',
  );
  if (mutation === source) throw new Error('IDLE-PROBE-8S-TIMEOUT mutation did not apply');
  writeFileSync(join(fedStateRoot, 'idle-kpi-live.ts'), mutation);
  for (const file of readdirSync(join(import.meta.dir, '../../../fed-state'))) {
    if (file !== 'idle-kpi-live.ts') symlinkSync(join(import.meta.dir, '../../../fed-state', file), join(fedStateRoot, file));
  }
  for (const entry of readdirSync(join(import.meta.dir, '../../../'), { withFileTypes: true })) {
    if (entry.name === 'fed-state') continue;
    symlinkSync(join(import.meta.dir, '../../../', entry.name), join(sourceRoot, entry.name), entry.isDirectory() ? 'dir' : 'file');
  }
  symlinkSync(join(import.meta.dir, '../../../../graphs'), join(root, 'graphs'), 'dir');
  symlinkSync(join(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'), 'dir');
  const loaded = await import(pathToFileURL(join(fedStateRoot, 'idle-kpi-live.ts')).href + `?idle-mutation=${Date.now()}`) as {
    observeIdleKpi: typeof observeIdleKpi;
  };
  return loaded.observeIdleKpi;
}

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
      // Warm the shipped classifier's hot path; retain the original timed check below.
      await observeIdleKpi(now, async at => ({
        panes: ['HAND', 'BUSY'].map(seat => ({ seat, state: 'IDLE', sinceMs: 1 })),
        cells: readIdleCells(db), leases, nowMs: at.getTime(), leaseSilenceMin: writerLeaseSilenceMin(),
        isHand: () => true, hasWork: () => true,
      }));
      ledgerScans = 0;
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
        // Warm the shipped CLI's lazy production imports before the measured run; the
        // deadline assertion below measures the probe, not Bun's first-module loader.
        await runFedKpiCli({ json: true, window: '1h' }, { now: () => now, print: () => {}, observeIdle: observeIdleKpi });
        panesSpy.mockClear();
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

      // E1 mutation proof: the named behavior-only mutation restores the old all-or-nothing
      // branch without changing imports, exports, inputs, or the production entry point.
      const mutatedObserveIdleKpi = await loadIdleObserverMutation(ctx.universeRoot);
      const mutatedPartial = await mutatedObserveIdleKpi(now, async at => ({
        panes: [{ seat: 'HAND', state: 'IDLE', sinceMs: 1 }, { seat: 'BUSY', state: 'IDLE', sinceMs: 2 }],
        cells: [{ owner: 'BUSY', status: 'yellow' }], leases: [], nowMs: at.getTime(),
        isHand: () => true, hasWork: () => null,
      }));
      let mutationFailure = '';
      try {
        assert.deepEqual(mutatedPartial?.stalledHolders, [{ seat: 'BUSY', sinceMs: 2 }],
          `E1 disabling mutation: expected stalled BUSY to remain measurable, observed ${JSON.stringify(mutatedPartial)}`);
      } catch (error) { mutationFailure = String(error); }
      assert.match(mutationFailure, /E1 disabling mutation: expected stalled BUSY to remain measurable/);
      assert.equal(mutatedPartial, null,
        `E1 disabling mutation red assertion: expected null from restored all-or-nothing handling, observed ${JSON.stringify(mutatedPartial)}`);
      ctx.recorder.event('idle-partial-mutation-red', {
        mutation: 'restore all-or-nothing handling of an unmeasured seat',
        assertion: mutationFailure,
      });

      // The partial-result path and the real doctor deadline are separate checks. This
      // enters the shipped doctor observer and waits for its configured idle timeout.
      let releaseTimeout!: () => void;
      const blockedIdle = new Promise<null>(resolve => { releaseTimeout = () => resolve(null); });
      const timeoutFacts = await observeDoctor(ctx.universeRoot, now.getTime(), loadDoctor(), {
        idle: async () => { await blockedIdle; return null; },
        jobKindZeroSuccess: async () => [],
      });
      releaseTimeout();
      const timeoutError = timeoutFacts.probes?.idle?.error ?? null;
      assert.equal(timeoutFacts.metrics.idle_with_work, null,
        `C1 actual idle timeout metric: expected null, observed ${JSON.stringify(timeoutFacts.metrics.idle_with_work)}`);
      assert.equal(timeoutFacts.metrics.stalled_hands, null,
        `C1 actual idle timeout stalled metric: expected null, observed ${JSON.stringify(timeoutFacts.metrics.stalled_hands)}`);
      assert.equal(timeoutError, `Error: timed out after ${limit.timeout_ms} ms`,
        `C1 actual idle timeout: expected Error: timed out after ${limit.timeout_ms} ms, observed ${JSON.stringify(timeoutError)}`);

      ctx.recorder.event('idle-board-read-unmeasured', { failed, nextCalls, timeoutError });
      ctx.recorder.event('idle-ownership-projection', { ...result, ms, rows: leases.length });
      return { ok: true };
    } finally { db.close(); }
  },
}];
