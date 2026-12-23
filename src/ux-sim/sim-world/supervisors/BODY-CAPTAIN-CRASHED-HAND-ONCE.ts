import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { createLiveElsWorkerReporter } from '../../../els/worker-ledger-live.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { bodyCaptainsFailedPath, bodyCaptainsPath, type CaptainRow } from '../../../kit/immune/body-captains.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

function immuneThresholdMinutes(): number {
  const doc = parse(readFileSync(new URL('../../../../graphs/policies/immune-body.yaml', import.meta.url), 'utf8')) as {
    bodies: { kind: string; thresholdMinutes: number }[];
  };
  return doc.bodies.find(b => b.kind === 'hand-tab')!.thresholdMinutes;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-CAPTAIN-CRASHED-HAND-ONCE',
  title: 'A crashed hand tab is reported to RUN-DOCTOR once through guardian patrol',
  async run({ universeRoot, recorder }) {
    mkdirSync(universeRoot, { recursive: true });
    const root = mkdtempSync(join(universeRoot, 'case-'));
    let clock = new Date('2026-12-22T12:00:00.000Z');
    const store = new WorkerRegistryStore(join(root, 'workers.sqlite'), () => clock);
    try {
      let journal = emptyJournal();
      let crash: () => void = () => { throw Error('No PTY'); };
      const core = createElsCore({
        load: () => journal, save: next => { journal = next; },
        workerReporter: createLiveElsWorkerReporter(store, {
          journalPaneIds: () => new Set(journal.panes.map(p => p.id)),
        }),
        spawn: () => {
          let alive = true;
          let exit: () => void = () => {};
          const stop = () => { alive = false; exit(); };
          crash = stop;
          return {
            id: 'fake-pty', isAlive: () => alive, write() {}, renderScreen: async () => '',
            onExit(cb) { exit = cb; }, kill: stop, exitInfo: () => ({ code: 1, reason: 'process exited' }),
          };
        },
      });
      core.start();

      const thresholdMs = immuneThresholdMinutes() * 60_000;
      const oldClock = new Date(+clock - thresholdMs - 60_000);
      const currentClock = clock;

      // 1. Pre-existing old failed record finished before the patrol window -> must NOT be reported.
      clock = oldClock;
      store.registerWorker({
        id: 'worker-old-failed',
        kind: 'pane-agent',
        owner: 'TC',
        capabilities: { fleet: { driver: 'hand' } },
      });
      store.setActualState('worker-old-failed', 'failed');
      clock = currentClock;

      const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const pulsePatrol = (empty = false, stateRoot = root): CaptainRow => {
        const census = buildWorkerCensus({
          hands: [],
          discovery: null,
          registry: empty ? [] : store.listWorkers(),
          policy: loadWorkerProfilePolicy(),
          census: loadCensusPolicy(),
          now: +clock,
          sourceErrors: [],
        });
        const deps: PulseDeps = {
          stateRoot,
          now: clock,
          memory: stateRoot === root ? memory : fileMemory(stateRoot),
          onlySub: 'patrol',
          probes: () => [{ host: 'sim-host', reachable: true, load1: 0.5, ncpu: 4 }],
          fuelSnapshot: () => null,
          credentials: () => [],
          scanSecrets: () => [],
          refreshFuel: () => {},
          supervisors: () => [],
          post: () => 1,
          census: () => census,
          heavy: () => { throw Error('heavy not expected in onlySub patrol'); },
          beat: () => {},
        };
        runResidentPulse(deps);
        const rows = JSON.parse(readFileSync(bodyCaptainsPath(stateRoot), 'utf8')) as CaptainRow[];
        return rows.find(r => r.kind === 'hand-tab')!;
      };

      // 2. Normal closure -> done -> must NOT be reported; old failed record -> must NOT be reported.
      assert.equal(core.newPane({ ws: 'TC', title: 'CLEAN', cwd: root, command: ['eln'] }).exitCode, 0);
      const cleanPane = journal.panes[0]!;
      assert.equal(core.closeTab(cleanPane.tabId).exitCode, 0);
      assert.equal(store.getWorker('worker-' + cleanPane.id)?.actualState, 'done');

      const first = pulsePatrol();
      assert.equal(first.observed, 2);
      assert.deepEqual(first.failures, []);
      assert.deepEqual(failures(root), []);

      // 3. Hand tab crashes -> reported to RUN-DOCTOR once on next patrol.
      clock = new Date(+clock + 10_000);
      assert.equal(core.newPane({ ws: 'TC', title: 'CRASH', cwd: root, command: ['eln'] }).exitCode, 0);
      const crashedPane = journal.panes.find(p => p.id !== cleanPane.id)!;
      crash();
      assert.equal(core.closeTab(crashedPane.tabId).exitCode, 0);
      assert.equal(store.getWorker('worker-' + crashedPane.id)?.actualState, 'failed');

      const second = pulsePatrol();
      assert.equal(second.failures.length, 1);
      assert.deepEqual(
        failures(root).map(f => [f.line, f.by, f.ref, f.count]),
        [['Body hand-tab: failed', 'RUN-DOCTOR', 'worker:worker-' + crashedPane.id, 1]],
      );

      // 4. Second patrol -> does NOT go again.
      clock = new Date(+clock + 10_000);
      const third = pulsePatrol();
      assert.deepEqual(third.failures, []);
      assert.deepEqual(
        failures(root).map(f => [f.line, f.by, f.ref, f.count]),
        [['Body hand-tab: failed', 'RUN-DOCTOR', 'worker:worker-' + crashedPane.id, 1]],
      );

      // 5. Crash recovery: pending before recordFailure (lost) vs pending after recordFailure (not duplicated).
      const pendingLostRef = 'worker:worker-pending-lost';
      const pendingAt = +clock + 5_000;
      clock = new Date(pendingAt);
      store.registerWorker({
        id: 'worker-pending-lost',
        kind: 'pane-agent',
        owner: 'TC',
        capabilities: { fleet: { driver: 'hand' } },
      });
      store.setActualState('worker-pending-lost', 'failed');
      const stateBefore = JSON.parse(readFileSync(bodyCaptainsFailedPath(root), 'utf8')) as {
        lastPatrolAt: number | null;
        seen: Record<string, { episodeAt: number; status: string; failureId?: string }>;
      };
      stateBefore.seen[pendingLostRef] = { episodeAt: pendingAt, status: 'pending' };
      writeFileSync(bodyCaptainsFailedPath(root), JSON.stringify(stateBefore));
      recordFailure('Body hand-tab: failed', { kind: 'loop', ref: 'worker:other', evidence: JSON.stringify({ host: null, body: 'seat-tab', state: 'failed', heartbeatAt: pendingAt, parent: null, cell: null }), by: 'RUN-DOCTOR' }, root, pendingAt);
      const beforeOther = failures(root).reduce((sum, f) => sum + f.count, 0);
      const recovered = pulsePatrol();
      assert.equal(recovered.failures.length, 1);
      assert.equal(failures(root).reduce((sum, f) => sum + f.count, 0), beforeOther + 1);

      // Simulate crash AFTER recordFailure but BEFORE status='done' was saved.
      const pendingDupAt = +clock + 5_000;
      clock = new Date(pendingDupAt);
      store.registerWorker({
        id: 'worker-pending-dup',
        kind: 'pane-agent',
        owner: 'TC',
        capabilities: { fleet: { driver: 'hand' } },
      });
      store.setActualState('worker-pending-dup', 'failed');
      const dupDetail = JSON.stringify({
        host: null, body: 'seat-tab', state: 'failed', heartbeatAt: pendingDupAt, parent: null, cell: null, episodeId: JSON.stringify(['worker:worker-pending-dup', pendingDupAt]),
      });
      recordFailure('Body hand-tab: failed', { kind: 'loop', ref: 'worker:worker-pending-dup', evidence: dupDetail, by: 'RUN-DOCTOR' }, root, pendingDupAt);
      const countBeforeDup = failures(root).reduce((sum, f) => sum + f.count, 0);
      const stateDup = JSON.parse(readFileSync(bodyCaptainsFailedPath(root), 'utf8')) as {
        lastPatrolAt: number | null;
        seen: Record<string, { episodeAt: number; status: string; failureId?: string }>;
      };
      stateDup.seen['worker:worker-pending-dup'] = { episodeAt: pendingDupAt, status: 'pending' };
      writeFileSync(bodyCaptainsFailedPath(root), JSON.stringify(stateDup));
      clock = new Date(+clock + 1_000);
      store.touchWorker('worker-pending-dup');
      const deduped = pulsePatrol();
      assert.deepEqual(deduped.failures, []);
      assert.equal(failures(root).reduce((sum, f) => sum + f.count, 0), countBeforeDup);

      // Two real failed workers have identical census evidence apart from their identities.
      // Stop a separate guardian process before it delivers the second worker.
      clock = new Date(+clock + 5_000);
      for (const id of ['worker-twin-a', 'worker-twin-b']) {
        store.registerWorker({ id, kind: 'pane-agent', owner: 'TC', capabilities: { fleet: { driver: 'hand' } } });
        store.setActualState(id, 'failed');
      }
      const twinCensus = () => buildWorkerCensus({ hands: [], discovery: null, registry: store.listWorkers(),
        policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: +clock, sourceErrors: [] });
      const twins = twinCensus().profiles.filter(w => w.id === 'worker-twin-a' || w.id === 'worker-twin-b');
      assert.equal(twins.length, 2);
      assert.deepEqual({ ...twins[0], id: '' }, { ...twins[1], id: '' });
      const child = (census: ReturnType<typeof twinCensus>, stop: string) => spawnSync(process.execPath,
        [new URL('./crashed-hand-patrol-child.ts', import.meta.url).pathname, root, String(+clock), JSON.stringify(census), stop],
        { encoding: 'utf8' });
      const allTwins = twinCensus();
      const firstTwin = { ...allTwins, profiles: allTwins.profiles.filter(w => w.id !== 'worker-twin-b') };
      const countBeforeTwins = failures(root).reduce((sum, f) => sum + f.count, 0);
      assert.equal(child(firstTwin, 'none').status, 0);
      const stoppedBefore = child(twinCensus(), 'before');
      assert.equal(stoppedBefore.status, 77, stoppedBefore.stderr);
      const twinPending = JSON.parse(readFileSync(bodyCaptainsFailedPath(root), 'utf8')) as {
        seen: Record<string, { episodeId?: string; status: string }>;
      };
      assert.equal(twinPending.seen['worker:worker-twin-b']?.status, 'pending');
      assert.ok(twinPending.seen['worker:worker-twin-b']?.episodeId);
      assert.equal(pulsePatrol().failures.length, 1);
      assert.equal(failures(root).reduce((sum, f) => sum + f.count, 0), countBeforeTwins + 2);
      const twinRevisions = readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { evidence?: string })
        .map(row => row.evidence ? JSON.parse(row.evidence) as { episodeId?: string } : {});
      for (const id of ['worker-twin-a', 'worker-twin-b']) {
        assert.ok(twinRevisions.some(row => row.episodeId === JSON.stringify([`worker:${id}`, +clock])));
      }

      // The child really exits after writing the inbox but before saving done.
      clock = new Date(+clock + 5_000);
      store.registerWorker({ id: 'worker-stop-after', kind: 'pane-agent', owner: 'TC', capabilities: { fleet: { driver: 'hand' } } });
      store.setActualState('worker-stop-after', 'failed');
      const stoppedAfter = child(twinCensus(), 'after');
      assert.equal(stoppedAfter.status, 77, stoppedAfter.stderr);
      const afterPending = JSON.parse(readFileSync(bodyCaptainsFailedPath(root), 'utf8')) as {
        seen: Record<string, { episodeId?: string; status: string }>;
      };
      const savedEpisode = afterPending.seen['worker:worker-stop-after']?.episodeId;
      assert.ok(savedEpisode);
      assert.equal(afterPending.seen['worker:worker-stop-after']?.status, 'pending');
      const beforeRestart = failures(root).reduce((sum, f) => sum + f.count, 0);
      clock = new Date(+clock + 1_000);
      store.touchWorker('worker-stop-after');
      assert.deepEqual(pulsePatrol().failures, []);
      assert.deepEqual(pulsePatrol().failures, []);
      assert.equal(failures(root).reduce((sum, f) => sum + f.count, 0), beforeRestart);
      assert.ok(readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').trim().split('\n').some(line => {
        const revision = JSON.parse(line) as { evidence?: string };
        return revision.evidence && (JSON.parse(revision.evidence) as { episodeId?: string }).episodeId === savedEpisode;
      }));

      // Two guardian processes patrol the same new worker at the same time.
      clock = new Date(+clock + 5_000);
      store.registerWorker({ id: 'worker-concurrent', kind: 'pane-agent', owner: 'TC', capabilities: { fleet: { driver: 'hand' } } });
      store.setActualState('worker-concurrent', 'failed');
      const beforeConcurrent = failures(root).reduce((sum, f) => sum + f.count, 0);
      const args = [new URL('./crashed-hand-patrol-child.ts', import.meta.url).pathname, root, String(+clock), JSON.stringify(twinCensus()), 'none'];
      const runChild = () => new Promise<number | null>((resolve, reject) => {
        const childProcess = spawn(process.execPath, args, { stdio: 'ignore' });
        childProcess.once('error', reject);
        childProcess.once('exit', resolve);
      });
      assert.deepEqual(await Promise.all([runChild(), runChild()]), [0, 0]);
      assert.deepEqual(pulsePatrol().failures, []);
      assert.equal(failures(root).reduce((sum, f) => sum + f.count, 0), beforeConcurrent + 1);

      // An inbox and pending marker written by the previous release have no episodeId.
      // Keep this compatibility fixture isolated from newer shared-incident revisions.
      const legacyRoot = join(root, 'legacy');
      mkdirSync(join(legacyRoot, 'immune'), { recursive: true });
      const legacyId = 'worker-legacy';
      clock = new Date(+clock + 5_000);
      store.registerWorker({ id: legacyId, kind: 'pane-agent', owner: 'TC', capabilities: { fleet: { driver: 'hand' } } });
      store.setActualState(legacyId, 'failed');
      const legacyAt = +clock;
      const legacyWorker = twinCensus().profiles.find(w => w.id === legacyId)!;
      const legacyRef = `worker:${legacyId}`;
      recordFailure('Body hand-tab: failed', { kind: 'loop', ref: legacyRef, by: 'RUN-DOCTOR', evidence: JSON.stringify({
        host: legacyWorker.host, body: legacyWorker.body, state: legacyWorker.state,
        heartbeatAt: legacyWorker.heartbeatAt, parent: legacyWorker.parent, cell: legacyWorker.cell,
      }) }, legacyRoot, legacyAt);
      writeFileSync(bodyCaptainsFailedPath(legacyRoot), JSON.stringify({ lastPatrolAt: legacyAt - 1,
        seen: { [legacyRef]: { episodeAt: legacyAt, status: 'pending' } } }));
      clock = new Date(+clock + 1_000);
      store.touchWorker(legacyId);
      pulsePatrol(false, legacyRoot);
      pulsePatrol(false, legacyRoot);
      assert.equal(failures(legacyRoot).find(f => f.ref === legacyRef)?.count, 1);

      // 6. Unreadable state file -> incomplete set, never treated as empty/none.
      const malformed = JSON.stringify({ lastPatrolAt: +clock, seen: { broken: { episodeAt: 'bad', status: 'bogus' } } });
      writeFileSync(bodyCaptainsFailedPath(root), malformed);
      assert.ok(pulsePatrol().incomplete?.includes('unreadable'));
      assert.equal(readFileSync(bodyCaptainsFailedPath(root), 'utf8'), malformed);
      writeFileSync(bodyCaptainsFailedPath(root), '{corrupt');
      const corrupt = pulsePatrol();
      assert.ok(corrupt.incomplete?.includes('unreadable'));
      assert.ok(pulsePatrol(true).incomplete?.includes('unreadable'));

      recorder.event('crashed-hand-once', {
        firstFailures: first.failures.length,
        secondFailures: second.failures.length,
        thirdFailures: third.failures.length,
        recoveredFailures: recovered.failures.length,
        corruptIncomplete: corrupt.incomplete,
      });
      return { ok: true };
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
