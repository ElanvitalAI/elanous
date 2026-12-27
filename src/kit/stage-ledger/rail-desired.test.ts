import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railDesiredPin, railDesiredRollback, railDesiredView, railLedgerRun, worldInstallVerdict } from '../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../resource-facts/facts.js';
import { DEFAULT_RETRY_HOSTS } from '../resource-facts/defaults.js';
import { desiredSha } from '../../nexus/host-registry/desired-sha.js';
import { partialHostsVerdict } from './partial-hosts-verdict.js';
import { createRailInstallDevice, remoteStepScript } from './rail-world-install.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import {
  acquireRailLock,
  defaultAtomicWrite,
  DESIRED_FILENAME,
  DESIRED_PREV_FILENAME,
  dispatchPinnedRail,
  pinDesiredSha,
  readDesiredRecord,
  rollbackDesiredSha,
} from './rail-desired.js';

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

const SHA_1 = '1'.repeat(40);
const SHA_2 = '2'.repeat(40);
const SHA_3 = '3'.repeat(40);

describe('RAIL-PIN-DESIRED-SHA · exact SHA pinning, concurrent lock & DESIRED.prev rollback', () => {
  test('pinDesiredSha backs up DESIRED.prev.json, bumps generation, and fails closed if prev backup fails', () => {
    const dir = makeTempDir('rail-pin-unit-');
    try {
      const p1 = pinDesiredSha({ railDir: dir, sha: SHA_1, by: 'OP', hosts: 'local' });
      expect(p1.ok).toBe(true);
      if (p1.ok) expect(p1.record).toMatchObject({ sha: SHA_1, gen: 1, prevSha: null, by: 'OP' });
      expect(desiredSha(join(dir, DESIRED_FILENAME))).toBe(SHA_1);

      const beforeRaw = readFileSync(join(dir, DESIRED_FILENAME), 'utf8');
      const fault = pinDesiredSha({
        railDir: dir,
        sha: SHA_2,
        by: 'OP',
        fsOps: {
          writeAtomic: (p, c) => {
            if (p.endsWith(DESIRED_PREV_FILENAME)) throw new Error('disk full');
            defaultAtomicWrite(p, c);
          },
        },
      });
      expect(fault.ok).toBe(false);
      if (!fault.ok) expect(fault.reason).toContain('prev-backup-failed');
      // DESIRED.json must remain byte-for-byte untouched on backup failure
      expect(readFileSync(join(dir, DESIRED_FILENAME), 'utf8')).toBe(beforeRaw);

      // Generation mismatch is refused
      const badGen = pinDesiredSha({ railDir: dir, sha: SHA_2, by: 'OP', expectedPrevGen: 99 });
      expect(badGen.ok).toBe(false);

      // Clean pin to SHA_2 backs up SHA_1 into DESIRED.prev.json
      const p2 = pinDesiredSha({ railDir: dir, sha: SHA_2, by: 'OP', expectedPrevGen: 1 });
      expect(p2.ok).toBe(true);
      expect(readDesiredRecord(join(dir, DESIRED_FILENAME))).toMatchObject({ sha: SHA_2, gen: 2, prevSha: SHA_1 });
      expect(readDesiredRecord(join(dir, DESIRED_PREV_FILENAME))).toMatchObject({ sha: SHA_1, gen: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('acquireRailLock refuses concurrent runs and reclaims stale locks', () => {
    const dir = makeTempDir('rail-lock-unit-');
    try {
      const t0 = new Date('2026-12-01T01:00:00Z');
      const l1 = acquireRailLock(dir, 'run-1', t0, 60_000);
      expect(l1.ok).toBe(true);
      const l2 = acquireRailLock(dir, 'run-2', new Date(t0.getTime() + 1000), 60_000);
      expect(l2).toEqual({ ok: false, reason: 'rail-locked', holder: 'run-1' });

      // Advance clock past staleMs to simulate crashed stale holder
      const l3 = acquireRailLock(dir, 'run-3', new Date(t0.getTime() + 120_000), 60_000);
      expect(l3.ok).toBe(true);
      if (l3.ok) l3.release();
      if (l1.ok) l1.release();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rollbackDesiredSha restores DESIRED.prev.json and fails closed when prev is missing or corrupt', () => {
    const dir = makeTempDir('rail-rb-unit-');
    try {
      expect(rollbackDesiredSha({ railDir: dir, by: 'OP' })).toMatchObject({ ok: false, reason: 'prev-missing' });
      writeFileSync(join(dir, DESIRED_PREV_FILENAME), '{corrupt', 'utf8');
      expect(rollbackDesiredSha({ railDir: dir, by: 'OP' })).toMatchObject({ ok: false, reason: 'prev-invalid' });

      pinDesiredSha({ railDir: dir, sha: SHA_1, by: 'OP' });
      pinDesiredSha({ railDir: dir, sha: SHA_2, by: 'OP' });
      const rb = rollbackDesiredSha({ railDir: dir, by: 'REL' });
      expect(rb.ok).toBe(true);
      if (rb.ok) {
        expect(rb.rolledBackTo).toBe(SHA_1);
        expect(rb.rolledBackFrom).toBe(SHA_2);
        expect(rb.record.gen).toBe(3);
      }
      expect(desiredSha(join(dir, DESIRED_FILENAME))).toBe(SHA_1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('dispatchPinnedRail delivers exact SHA+env to local & remote hosts and auto-rolls back on mismatch', async () => {
    const dir = makeTempDir('rail-dispatch-unit-');
    try {
      const hosts = ['local', ...DEFAULT_RETRY_HOSTS];
      const received: Array<{ host: string; sha: string; envSha: string | undefined }> = [];
      const r1 = await dispatchPinnedRail({
        railDir: dir,
        hosts,
        by: 'OP',
        targetSha: SHA_1,
        installHost: (call) => {
          received.push({ host: call.host, sha: call.sha, envSha: call.env.RAIL_SHA });
          return { ok: true, installedSha: call.env.RAIL_SHA ?? null };
        },
      });
      expect(r1.ok).toBe(true);
      expect(received).toHaveLength(hosts.length);
      expect(received.every((r) => r.sha === SHA_1 && r.envSha === SHA_1)).toBe(true);

      // Host mismatch triggers rollbackOnFailure -> DESIRED.json reverts to SHA_1
      const r2 = await dispatchPinnedRail({
        railDir: dir,
        hosts,
        by: 'OP',
        targetSha: SHA_2,
        rollbackOnFailure: true,
        installHost: (call) => ({
          ok: true,
          installedSha: call.host === 'local' ? SHA_3 : call.sha,
        }),
      });
      expect(r2.ok).toBe(false);
      expect(r2.rolledBackTo).toBe(SHA_1);
      const retry = await dispatchPinnedRail({
        railDir: dir, hosts, by: 'OP', targetSha: SHA_2,
        installHost: () => { throw new Error('rolled-back revision reached installer'); },
      });
      expect(retry).toMatchObject({ ok: false, reason: 'rolled-back-sha', results: [] });
      expect(desiredSha(join(dir, DESIRED_FILENAME))).toBe(SHA_1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CLI helpers railDesiredPin / railDesiredView / railDesiredRollback round-trip cleanly', () => {
    const dir = makeTempDir('rail-cli-unit-');
    const lines: string[] = [];
    const deps = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) };
    try {
      expect(railDesiredPin(SHA_1, { dir, by: 'OP', json: true }, deps)).toBe(0);
      expect(railDesiredPin(SHA_2, { dir, by: 'OP', json: true }, deps)).toBe(0);
      expect(railDesiredView({ dir, json: true }, deps)).toBe(0);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ desired: { sha: SHA_2 }, prev: { sha: SHA_1 } });
      expect(railDesiredRollback({ dir, by: 'OP', json: true }, deps)).toBe(0);
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ ok: true, rolledBackTo: SHA_1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('partial rail advances global desired only when targeting an eligible Linux headquarters', async () => {
    const stateRoot = makeTempDir('rail-eligibility-');
    const railDir = join(stateRoot, 'rail');
    const facts = resolveFacts({
      policy: null,
      actors: [
        { host: 'worker-a', tags: ['os:linux', 'role:hand'], registryHealth: 'ready' },
        { host: 'office-hq', tags: ['os:macos', 'role:hq'], registryHealth: 'ready' },
        { host: 'offline-hq', tags: ['os:linux', 'role:hq'], registryHealth: 'down' },
        { host: 'new-hq', tags: ['os:linux', 'role:hq'], registryHealth: 'ready' },
      ].map(({ host, tags, registryHealth }) => ({
        id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
        meta: { tags, registryHealth },
      })),
    });
    const dispatched: Array<string | undefined> = [];
    const run = (hosts: string) => railLedgerRun(['install'], {
      stateRoot, facts,
      env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:eligibility' },
      spawn: (_argv, env) => { dispatched.push(env.RAIL_EXPECTED_SHA); return 0; },
    }, { railDir, pin: SHA_2, hosts });

    try {
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);
      const original = readFileSync(join(railDir, DESIRED_FILENAME), 'utf8');
      expect(await run('worker-a office-hq offline-hq')).toBe(0);
      expect(readFileSync(join(railDir, DESIRED_FILENAME), 'utf8')).toBe(original);
      expect(existsSync(join(railDir, DESIRED_PREV_FILENAME))).toBe(false);

      expect(await run('worker-a new-hq')).toBe(0);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(SHA_2);
      expect(readDesiredRecord(join(railDir, DESIRED_PREV_FILENAME))?.sha).toBe(SHA_1);
      expect(dispatched).toEqual([SHA_2, SHA_2]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });

  test('railLedgerRun holds .rail-now.lock, pins DESIRED.json from repo, forwards SHA env, and rolls back on failure', async () => {
    const dir = makeTempDir('rail-run-pin-');
    const stateRoot = makeTempDir('rail-run-state-');
    const repo = join(dir, 'repo');
    const railDir = join(dir, 'rail');
    const errs: string[] = [];
    try {
      mkdirSync(repo, { recursive: true });
      const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.local', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.local' };
      execFileSync('git', ['init', '-b', 'main', repo], { env: gitEnv });
      writeFileSync(join(repo, 'a.txt'), 'one\n');
      execFileSync('git', ['-C', repo, 'add', '.'], { env: gitEnv });
      execFileSync('git', ['-C', repo, 'commit', '-m', 'one'], { env: gitEnv });
      const c1 = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', c1]);

      // Seed prior DESIRED.json (SHA_1) so pinning c1 backs up DESIRED.prev.json
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);

      let capturedEnv: Record<string, string | undefined> = {};
      let lockPresentDuringRun = false;
      const rcOk = await railLedgerRun(
        ['zsh', 'rail-now.sh'],
        {
          stateRoot,
          // The host installation is outside this temporary repository's history.
          installedCommit: () => null,
          env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:test' },
          err: (l) => errs.push(l),
          spawn: (_argv, childEnv) => {
            capturedEnv = childEnv;
            lockPresentDuringRun = existsSync(join(railDir, '.rail-now.lock'));
            return 0;
          },
        },
        { railDir, pinRepo: repo, rollbackOnFail: true },
      );
      expect(rcOk).toBe(0);
      expect(lockPresentDuringRun).toBe(true);
      expect(existsSync(join(railDir, '.rail-now.lock'))).toBe(false);
      expect(capturedEnv.RAIL_SHA).toBe(c1);
      expect(capturedEnv.RAIL_PINNED_SHA).toBe(c1);
      expect(capturedEnv.RAIL_EXPECTED_SHA).toBe(c1);
      expect(capturedEnv.ELANOUS_RAIL_LOCK_HELD).toBe('1');
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(c1);
      expect(readDesiredRecord(join(railDir, DESIRED_PREV_FILENAME))?.sha).toBe(SHA_1);

      // Concurrent lock refuses with rc=75 without touching DESIRED.json
      const held = acquireRailLock(railDir, 'other-run');
      expect(held.ok).toBe(true);
      const rcLocked = await railLedgerRun(
        ['zsh', 'rail-now.sh'],
        { stateRoot, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'concurrent' }, err: (l) => errs.push(l), spawn: () => 0 },
        { railDir, pin: SHA_2, rollbackOnFail: true },
      );
      expect(rcLocked).toBe(75);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(c1);
      if (held.ok) held.release();

      // New commit c2 fails inside child -> --rollback-on-fail restores DESIRED.json to c1
      writeFileSync(join(repo, 'a.txt'), 'two\n');
      execFileSync('git', ['-C', repo, 'add', '.'], { env: gitEnv });
      execFileSync('git', ['-C', repo, 'commit', '-m', 'two'], { env: gitEnv });
      const c2 = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', c2]);

      const rcFail = await railLedgerRun(
        ['zsh', 'rail-now.sh'],
        { stateRoot, installedCommit: () => c1, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:fail' }, err: (l) => errs.push(l), spawn: () => 1 },
        { railDir, pinRepo: repo, rollbackOnFail: true },
      );
      expect(rcFail).toBe(1);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(c1);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.rolledBackFrom).toBe(c2);

      const restored = readFileSync(join(railDir, DESIRED_FILENAME), 'utf8');
      let retries = 0;
      const retry = await railLedgerRun(
        ['zsh', 'rail-now.sh'],
        { stateRoot, installedCommit: () => c1, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:retry' }, err: l => errs.push(l),
          spawn: () => { retries++; return 0; } },
        { railDir, pinRepo: repo, rollbackOnFail: true },
      );
      expect(retry).toBe(2);
      expect(retries).toBe(0);
      expect(errs.at(-1)).toContain('rolled-back-sha');
      expect(readFileSync(join(railDir, DESIRED_FILENAME), 'utf8')).toBe(restored);

      // --use-desired refuses mismatch and succeeds cleanly on matching expectedSha without overwriting DESIRED.json
      const rcMismatch = await railLedgerRun(
        ['zsh', 'rail-now.sh'],
        { stateRoot, env: { ELANOUS_ACTOR: 'RES-INFRA', ELANOUS_WHY: 'catchup' }, err: (l) => errs.push(l), spawn: () => 0 },
        { railDir, pinRepo: repo, useDesired: true, expectedSha: c2 },
      );
      expect(rcMismatch).toBe(2);

      let catchupSha: string | undefined;
      const rcMatch = await railLedgerRun(
        ['zsh', 'rail-now.sh'],
        {
          stateRoot,
          env: { ELANOUS_ACTOR: 'RES-INFRA', ELANOUS_WHY: 'catchup', RAIL_USE_DESIRED: '1' },
          err: (l) => errs.push(l),
          spawn: (_a, e) => { catchupSha = e.RAIL_SHA; return 0; },
        },
        { railDir, pinRepo: repo, expectedSha: c1 },
      );
      expect(rcMatch).toBe(0);
      expect(catchupSha).toBe(c1);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(c1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});

describe('RAIL-PIN-DESIRED-SHA · SIM-WORLD supervisors/RAIL-PIN-DESIRED-SHA (seeds 1..5 · both)', () => {
  test('supervisors/RAIL-PIN-DESIRED-SHA passes across seeds 1..5 in legacy and graph engines', async () => {
    const stateRoot = makeTempDir('sim-rail-pin-');
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'RAIL-PIN-DESIRED-SHA',
          engine: 'both',
          seed,
          stateRoot,
          runId: `rail-pin-desired-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
          ['RAIL-PIN-DESIRED-SHA', 'legacy', 'pass'],
          ['RAIL-PIN-DESIRED-SHA', 'graph', 'pass'],
        ]);
        for (const row of res.scenarios) {
          const logPath = join(row.dir, 'events.jsonl');
          expect(existsSync(logPath)).toBe(true);
          expect(readFileSync(logPath, 'utf-8')).toContain('supervisors:rail-pin-desired-sha');
        }
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 30_000); // 출처: kernel.test.ts inline runs — allowance for a loaded gate host.
});

describe('RAIL-INSTALL-FAIL-NO-REASON · one dying remote host is isolated · the rail goes on and says why', () => {
  const fleet = ['hq', 'worker-a', 'worker-b', 'spot-1'];
  const facts = resolveFacts({
    policy: null,
    actors: fleet.map(host => ({
      id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
      meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' },
    })),
  });

  test('verdict: a remote minority is isolated · the local host or a remote majority is systemic', () => {
    expect(worldInstallVerdict(fleet, 'hq', [])).toEqual({ systemic: false, isolated: [], line: '' });
    const one = worldInstallVerdict(fleet, 'hq', [{ host: 'spot-1', detail: 'git failed (255)' }]);
    expect(one.systemic).toBe(false);
    expect(one.isolated.map(f => f.host)).toEqual(['spot-1']);
    expect(one.line).toContain('isolated 1 host(s)');
    expect(one.line).toContain('spot-1 (git failed (255))');
    const local = worldInstallVerdict(fleet, 'hq', [{ host: 'hq', detail: 'installed SHA mismatch' }]);
    expect(local).toMatchObject({ systemic: true, isolated: [] });
    expect(local.line).toContain('local host failed');
    const most = worldInstallVerdict(fleet, 'hq', ['worker-a', 'worker-b'].map(host => ({ host, detail: 'probe failed' })));
    expect(most.systemic).toBe(true); // 2 of 3 remotes is a majority — the SHA, not a host
    expect(most.line).toContain('2/3 remote hosts failed');
    const majority = worldInstallVerdict(fleet, 'hq', ['worker-a', 'worker-b', 'spot-1'].map(host => ({ host, detail: 'probe failed' })));
    expect(majority.systemic).toBe(true);
    expect(majority.line).toContain('3/3 remote hosts failed');
  });

  test('restarts HQ after its verification without waiting for a slow remote', async () => {
    const stateRoot = makeTempDir('rail-fast-hq-');
    const railDir = join(stateRoot, 'rail');
    const remote = Promise.withResolvers<void>();
    const restarted = Promise.withResolvers<string>();
    try {
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);
      const run = railLedgerRun([], {
        stateRoot, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:fast-hq' },
        out: () => {}, err: () => {}, railAllowed: () => true, readWorldFacts: () => facts,
        installHost: async call => {
          if (call.host === 'worker-a') await remote.promise;
          return { ok: true, installedSha: call.sha };
        },
        restartHQ: async (_root, sha) => { restarted.resolve(sha); },
        spawn() { throw new Error('unexpected shell wrapper'); },
      }, { worldHosts: true, railDir, pin: SHA_2, rollbackOnFail: true });
      const observed = await Promise.race([restarted.promise, Bun.sleep(1000).then(() => 'timeout')]);
      remote.resolve();
      await run;
      expect(observed).toBe(SHA_2);
    } finally { remote.resolve(); rmSync(stateRoot, { recursive: true, force: true }); }
  });

  test('restarts HQ at its verified newer install without waiting for a slow remote', async () => {
    const stateRoot = makeTempDir('rail-fast-newer-hq-');
    const railDir = join(stateRoot, 'rail');
    const remote = Promise.withResolvers<void>();
    const restarted = Promise.withResolvers<string>();
    try {
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);
      const run = railLedgerRun([], {
        stateRoot, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:fast-hq' },
        out: () => {}, err: () => {}, railAllowed: () => true, readWorldFacts: () => facts,
        installHost: async call => {
          if (call.host === 'worker-a') await remote.promise;
          return { ok: true, installedSha: call.host === 'hq' ? SHA_3 : call.sha };
        },
        restartHQ: async (_root, sha) => { restarted.resolve(sha); },
        spawn() { throw new Error('unexpected shell wrapper'); },
      }, { worldHosts: true, railDir, pin: SHA_2, rollbackOnFail: true });
      const observed = await Promise.race([restarted.promise, Bun.sleep(1000).then(() => 'timeout')]);
      remote.resolve();
      await run;
      expect(observed).toBe(SHA_3);
    } finally { remote.resolve(); rmSync(stateRoot, { recursive: true, force: true }); }
  });

  // INSTALL-LIMIT-IS-NOT-THE-COMMIT (12-25 13:44): HQ was over its time, the other servers had the commit, and the same commit was refused after that.
  const again = async (limit: string | undefined, others: boolean) => {
    const stateRoot = makeTempDir('rail-limit-'), railDir = join(stateRoot, 'rail'), errs: string[] = [];
    const tries: string[] = [];
    try {
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);
      const install = () => railLedgerRun([], {
        stateRoot, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:limit' }, out: () => {}, err: line => errs.push(line),
        railAllowed: () => true, readWorldFacts: () => facts,
        installHost: async call => {
          if (call.host === 'hq') tries.push(call.sha);
          return call.host === 'hq' || !others ? { ok: false, installedSha: null, detail: 'self-update failed (125)', ...(limit ? { limit } : {}) } : { ok: true, installedSha: call.sha };
        },
        observeHostFailure: () => {}, raiseIncident: () => 'raised', spawn() { throw new Error('unexpected shell wrapper'); },
      }, { worldHosts: true, railDir, pin: SHA_2, rollbackOnFail: true });
      expect(await install()).not.toBe(0);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(SHA_1);
      for (let i = 0; i < 2; i++) await install();
      return { tries: tries.length, refused: errs.filter(line => line.includes('rolled-back-sha')).length };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  };

  test('a commit HQ had no time for, and other servers have, may be tried once more and then waits for a newer one', async () => {
    expect(await again('time 797 s', true)).toEqual({ tries: 2, refused: 1 });
  });

  test('a failure of the commit, or a limit that nobody got past, refuses the same commit at once', async () => {
    expect(await again(undefined, true)).toEqual({ tries: 1, refused: 2 });
    expect(await again('time 797 s', false)).toEqual({ tries: 1, refused: 2 });
  });

  type Fail = string | { detail: string; transportRc?: number } | { reject: Error };
  const runWith = async (failing: Record<string, Fail>) => {
    const stateRoot = makeTempDir('rail-isolate-');
    const railDir = join(stateRoot, 'rail');
    const errs: string[] = [];
    const observed: Array<{ host: string; rc: number | null }> = [];
    const incidents: Array<{ key: string; owner: string; severity: string; detail: string }> = [];
    try {
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);
      const rc = await railLedgerRun([], {
        stateRoot, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:isolate' },
        out: () => {}, err: line => errs.push(line), railAllowed: () => true,
        readWorldFacts: () => facts,
        installHost: async call => {
          const f = failing[call.host];
          if (!f) return { ok: true, installedSha: call.sha };
          if (typeof f === 'string') return { ok: false, installedSha: null, detail: f };
          if ('reject' in f) throw f.reject;
          return { ok: false, installedSha: null, ...f };
        },
        observeHostFailure: (host, _detail, rc) => observed.push({ host, rc }),
        raiseIncident: i => { incidents.push(i); return 'raised'; },
        spawn() { throw new Error('world-host rail invoked a shell wrapper'); },
      }, { worldHosts: true, railDir, pin: SHA_2, rollbackOnFail: true });
      const ledger = readFileSync(join(stateRoot, 'stage-ledger', 'rail.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { phase?: string; meta?: { failedHosts?: Array<{ host: string; detail: string }>; isolatedHosts?: Array<{ host: string; detail: string; pinnedSha: string; installedSha: string | null; transportRc?: number }> } });
      const result = ledger.filter(row => row.phase === 'result').at(-1)?.meta;
      const isolatedHosts = result?.isolatedHosts ?? [];
      const failedHosts = result?.failedHosts ?? [];
      return { rc, errs, observed, incidents, isolatedHosts, failedHosts, desired: readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  };

  test('12-17 09:45 replay: 1 spot of 4 fails with git 255 → rc 0 · pin kept · guardian hears it · last stderr line names the host', async () => {
    const r = await runWith({ 'spot-1': { detail: 'git failed (255)', transportRc: 255 } });
    expect(r.rc).toBe(0);
    expect(r.desired).toBe(SHA_2);
    expect(r.observed).toEqual([{ host: 'spot-1', rc: 255 }]);
    expect(r.incidents).toEqual([]);
    expect(r.isolatedHosts).toEqual([{ host: 'spot-1', detail: 'git failed (255)', pinnedSha: SHA_2, installedSha: null, transportRc: 255 }]);
    expect(r.errs.at(-1)).toContain('isolated 1 host(s), rail goes on — 3/4 installed · spot-1 (git failed (255))');
    expect(r.errs.some(l => l.includes('rolled back'))).toBe(false);
  });

  test('local host failure still fails and rolls back · the cause is the last stderr line (not the rollback note)', async () => {
    const r = await runWith({ hq: 'installed SHA mismatch' });
    expect(r.rc).toBe(1);
    expect(r.desired).toBe(SHA_1);
    expect(r.observed).toEqual([]);
    expect(r.incidents).toEqual([]);
    expect(r.errs.some(l => l.includes('rolled back DESIRED.json'))).toBe(true);
    expect(r.errs.at(-1)).toContain('install failed — local host failed · 3/4 installed · hq (installed SHA mismatch)');
  });

  test('r1 m3: a «255» in free text is not a transport failure — no guardian observation · one RELEASE-ROCKET P2 incident instead', async () => {
    const r = await runWith({ 'spot-1': 'probe 192.168.1.255 failed (1)' });
    expect(r.rc).toBe(0);
    expect(r.observed).toEqual([]);
    expect(r.incidents).toHaveLength(1);
    expect(r.incidents[0]).toMatchObject({ key: `rail-install-isolated:${SHA_2.slice(0, 12)}`, owner: 'RELEASE-ROCKET', severity: 'P2' });
    expect(r.incidents[0]!.detail).toContain('spot-1 (probe 192.168.1.255 failed (1))');
    expect(r.isolatedHosts.map(h => [h.host, h.transportRc])).toEqual([['spot-1', undefined]]);
  });

  test('r1 m1: a rejected install keeps its reason in the stderr line and the verdict', async () => {
    const r = await runWith({ 'worker-a': { reject: new Error('ssh: connect to host refused') } });
    expect(r.rc).toBe(0);
    expect(r.errs.at(-1)).toContain('worker-a (device rejected the install: ssh: connect to host refused)');
    expect(r.incidents).toHaveLength(1);
  });

  test('r1 m2: a multi-line failure detail is folded to one line — the real last stderr line names the host and the verdict', async () => {
    const r = await runWith({ hq: 'self-update failed (1)\nhealth probe: nexus did not answer\n' });
    expect(r.rc).toBe(1);
    const last = r.errs.at(-1)!;
    expect(last.includes('\n')).toBe(false);
    expect(last).toContain('install failed — local host failed');
    expect(last).toContain('hq (self-update failed (1) ⏎ health probe: nexus did not answer)');
    expect(r.errs.every(l => !l.includes('\n'))).toBe(true);
  });

  test('a two-host fleet: the one remote failing is the remote majority → systemic, rolled back', async () => {
    const stateRoot = makeTempDir('rail-two-');
    const railDir = join(stateRoot, 'rail');
    const errs: string[] = [];
    const two = resolveFacts({ policy: null, actors: ['hq', 'worker-a'].map(host => ({
      id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
      meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
    try {
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);
      const rc = await railLedgerRun([], {
        stateRoot, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:two' }, out: () => {}, err: l => errs.push(l),
        railAllowed: () => true, readWorldFacts: () => two,
        installHost: async call => call.host === 'worker-a' ? { ok: false, installedSha: null, detail: 'git failed (255)', transportRc: 255 } : { ok: true, installedSha: call.sha },
        observeHostFailure: () => {}, raiseIncident: () => 'raised',
        spawn() { throw new Error('shell wrapper'); },
      }, { worldHosts: true, railDir, pin: SHA_2, rollbackOnFail: true });
      expect(rc).toBe(1);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(SHA_1);
      expect(errs.at(-1)).toContain('1/1 remote hosts failed');
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });

  test('r1b m1: a systemic failure keeps every failing host and its reason in the ledger result row', async () => {
    const r = await runWith({ hq: { reject: new Error('self-update failed (1)\nnexus probe refused') }, 'spot-1': 'git failed (128)' });
    expect(r.rc).toBe(1);
    expect(r.isolatedHosts).toEqual([]);
    expect(r.failedHosts).toEqual([
      { host: 'hq', detail: 'device rejected the install: self-update failed (1) ⏎ nexus probe refused' },
      { host: 'spot-1', detail: 'git failed (128)' },
    ]);
  });

  test('should: an isolated host catches up on the next rail at the same pin (no rolled-back-sha refusal)', async () => {
    const stateRoot = makeTempDir('rail-catchup-');
    const railDir = join(stateRoot, 'rail');
    const installed = new Map<string, string>();
    let spotDown = true;
    const deps = {
      stateRoot, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:catchup' }, out: () => {}, err: () => {},
      railAllowed: () => true, readWorldFacts: () => facts, observeHostFailure: () => {}, raiseIncident: () => 'raised',
      installHost: async (call: { host: string; sha: string }) => {
        if (call.host === 'spot-1' && spotDown) return { ok: false, installedSha: null, detail: 'git failed (255)', transportRc: 255 };
        installed.set(call.host, call.sha); return { ok: true, installedSha: call.sha };
      },
      spawn() { throw new Error('shell wrapper'); },
    };
    try {
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);
      expect(await railLedgerRun([], deps, { worldHosts: true, railDir, pin: SHA_2, rollbackOnFail: true })).toBe(0);
      expect(installed.has('spot-1')).toBe(false);
      spotDown = false;
      expect(await railLedgerRun([], deps, { worldHosts: true, railDir, pin: SHA_2, rollbackOnFail: true })).toBe(0);
      expect(installed.get('spot-1')).toBe(SHA_2);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(SHA_2);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
});

describe('PARTIAL-HOSTS-VERDICT · the one rule both rail fan-outs use', () => {
  test('local failure or a strict remote majority is systemic · a remote minority is isolated', () => {
    expect(partialHostsVerdict({ remoteHosts: ['a', 'b', 'c'], failedRemote: [], localFailed: false })).toEqual({ systemic: false, isolated: [], why: '' });
    expect(partialHostsVerdict({ remoteHosts: ['a', 'b', 'c'], failedRemote: ['a'], localFailed: false })).toMatchObject({ systemic: false, isolated: ['a'] });
    expect(partialHostsVerdict({ remoteHosts: ['a', 'b'], failedRemote: ['a'], localFailed: false })).toMatchObject({ systemic: false, isolated: ['a'] });
    expect(partialHostsVerdict({ remoteHosts: ['a', 'b', 'c'], failedRemote: ['a', 'b'], localFailed: false })).toMatchObject({ systemic: true, why: '2/3 remote hosts failed' });
    expect(partialHostsVerdict({ remoteHosts: ['a'], failedRemote: [], localFailed: true })).toMatchObject({ systemic: true, why: 'local host failed' });
    expect(partialHostsVerdict({ remoteHosts: [], failedRemote: [], localFailed: false }).systemic).toBe(false);
  });
});

describe('r1b m2: ssh exit 255 is a transport failure only when ssh itself said it — the remote command\'s 255 folds to 254', () => {
  const fakeSsh = (dir: string, body: string) => {
    const path = join(dir, 'fake-ssh');
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return path;
  };
  const withOrigin = (dir: string) => {
    const repo = join(dir, 'pin');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://example.invalid/repo.git']);
    return repo;
  };

  test('remoteStepScript folds only 255', () => {
    expect(remoteStepScript(['git', 'fetch'])).toBe(`'git' 'fetch'; rc=$?; [ "$rc" = 255 ] && rc=254; exit $rc`);
    expect(() => execFileSync('sh', ['-c', `sh -c 'exit 255'; rc=$?; [ "$rc" = 255 ] && rc=254; exit $rc`])).toThrow();
    try { execFileSync('sh', ['-c', `sh -c 'exit 255'; rc=$?; [ "$rc" = 255 ] && rc=254; exit $rc`]); } catch (e) { expect((e as { status: number }).status).toBe(254); }
    try { execFileSync('sh', ['-c', `sh -c 'exit 3'; rc=$?; [ "$rc" = 255 ] && rc=254; exit $rc`]); } catch (e) { expect((e as { status: number }).status).toBe(3); }
  });

  test('the remote command exits 255 → detail «(254)» · no transportRc · ssh itself exits 255 → transportRc 255', async () => {
    const dir = makeTempDir('rail-ssh-');
    try {
      const pin = withOrigin(dir);
      // the fake «remote» runs the last argument with a git that always exits 255 (a remote command failure, not ssh)
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 255\n', { mode: 0o755 });
      const remoteFails = fakeSsh(dir, `for a; do last="$a"; done; PATH="${bin}:$PATH" exec sh -c "$last"`);
      const viaRemote = await createRailInstallDevice('hq', pin, undefined, { sshCommand: remoteFails })({ host: 'spot-1', sha: SHA_1, env: {} });
      expect(viaRemote.ok).toBe(false);
      expect(viaRemote.detail).toBe('git failed (254)');
      expect(viaRemote.transportRc).toBeUndefined();
      const sshDown = join(dir, 'ssh-down');
      writeFileSync(sshDown, '#!/bin/sh\nexit 255\n', { mode: 0o755 });
      const viaSsh = await createRailInstallDevice('hq', pin, undefined, { sshCommand: sshDown })({ host: 'spot-1', sha: SHA_1, env: {} });
      expect(viaSsh.detail).toBe('git failed (255)');
      expect(viaSsh.transportRc).toBe(255);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('RAIL-ASKS-AFTER-LOST-CONNECTION: ssh drops during the update → the server is asked which build it runs', async () => {
    const dir = makeTempDir('rail-lost-');
    try {
      const pin = withOrigin(dir);
      const install = (name: string, builds: string) => {
        const ssh = join(dir, name), asked = join(dir, name + '-asked');
        writeFileSync(ssh, `#!/bin/sh
for a; do last="$a"; done
case "$last" in
  *"'self-update'"*) exit 255;;
  *"'eln' '--version'"*) echo x >> '${asked}'; set -- ${builds}; n=$(wc -l < '${asked}'); while [ "$n" -gt 1 ] && [ $# -gt 1 ]; do shift; n=$((n-1)); done
    [ "$1" = down ] && exit 255; echo "0.4 build $1";;
  *"'rev-parse' 'HEAD'"*) echo ${SHA_1};;
esac
`, { mode: 0o755 });
        return createRailInstallDevice('hq', pin, undefined, { sshCommand: ssh, restMs: 0 })({ host: 'spot-1', sha: SHA_1, env: {} })
          .then(r => ({ r, asked: readFileSync(asked, 'utf8').trim().split('\n').length }));
      };
      const late = await install('late', `down ${SHA_2} ${SHA_1}`); // still away, still the old build, then the new one
      expect(late.r).toMatchObject({ ok: true, installedSha: SHA_1 });
      expect(late.asked).toBe(3);
      const last = await install('last', `${'down '.repeat(8)}${SHA_1} down`); // the ninth answer is the last one: nobody asks a tenth time
      expect(last.r).toMatchObject({ ok: true, installedSha: SHA_1 });
      expect(last.asked).toBe(9);
      const old = await install('old', SHA_2); // it answers, but never with the new build
      expect(old.r).toMatchObject({ ok: false, detail: 'self-update failed (255)', transportRc: 255 });
      expect(old.asked).toBe(9);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// #47232 r1c should (closed here): the real entry (railLedgerRun --world-hosts) on the fleet shapes the verdict rule names, and the
// ledger keeping the lag after a catch-up.
describe('RAIL-INSTALL-FAIL-NO-REASON · entry-point fleet shapes and the lag left in the ledger', () => {
  const fleetOf = (hosts: readonly string[]) => resolveFacts({ policy: null, actors: hosts.map(host => ({
    id: `host:${host}`, kind: 'host', host, declaredState: 'on', state: 'on', reason: null,
    meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
  const run = async (hosts: readonly string[], down: () => readonly string[], times = 1) => {
    const stateRoot = makeTempDir('rail-shape-');
    const railDir = join(stateRoot, 'rail');
    const facts = fleetOf(hosts);
    const rcs: number[] = [];
    try {
      expect(pinDesiredSha({ railDir, sha: SHA_1, by: 'OP' }).ok).toBe(true);
      for (let i = 0; i < times; i++) rcs.push(await railLedgerRun([], {
        stateRoot, host: 'hq', env: { ELANOUS_ACTOR: 'graph:rail', ELANOUS_WHY: 'rail:shape' }, out: () => {}, err: () => {},
        railAllowed: () => true, readWorldFacts: () => facts, observeHostFailure: () => {}, raiseIncident: () => 'raised',
        installHost: async call => down().includes(call.host) ? { ok: false, installedSha: null, detail: 'git failed (255)', transportRc: 255 } : { ok: true, installedSha: call.sha },
        spawn() { throw new Error('shell wrapper'); },
      }, { worldHosts: true, railDir, pin: SHA_2, rollbackOnFail: true }));
      const results = readFileSync(join(stateRoot, 'stage-ledger', 'rail.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { phase?: string; meta?: { isolatedHosts?: Array<{ host: string; pinnedSha: string }> } })
        .filter(row => row.phase === 'result').map(row => row.meta?.isolatedHosts?.map(h => h.host) ?? []);
      return { rcs, results, desired: readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha };
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  };

  test('two remotes, one down → isolated, rc 0, pin moves', async () => {
    const r = await run(['hq', 'worker-a', 'worker-b'], () => ['worker-b']);
    expect(r.rcs).toEqual([0]);
    expect(r.desired).toBe(SHA_2);
    expect(r.results).toEqual([['worker-b']]);
  });

  test('a local-only fleet whose local install fails → systemic, rc 1, rolled back', async () => {
    const r = await run(['hq'], () => ['hq']);
    expect(r.rcs).toEqual([1]);
    expect(r.desired).toBe(SHA_1);
  });

  test('catch-up: the first rail\'s isolatedHosts row stays in the ledger · the next row has none once the host installs', async () => {
    let n = 0;
    const r = await run(['hq', 'worker-a', 'worker-b'], () => (n++ < 3 ? ['worker-b'] : []), 2);
    expect(r.rcs).toEqual([0, 0]);
    expect(r.results).toEqual([['worker-b'], []]);
  });
});
