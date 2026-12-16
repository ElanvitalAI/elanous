import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railDesiredPin, railDesiredRollback, railDesiredView, railLedgerRun } from '../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../resource-facts/facts.js';
import { DEFAULT_RETRY_HOSTS } from '../resource-facts/defaults.js';
import { desiredSha } from '../../nexus/host-registry/desired-sha.js';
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
        { stateRoot, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:fail' }, err: (l) => errs.push(l), spawn: () => 1 },
        { railDir, pinRepo: repo, rollbackOnFail: true },
      );
      expect(rcFail).toBe(1);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(c1);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.rolledBackFrom).toBe(c2);

      const restored = readFileSync(join(railDir, DESIRED_FILENAME), 'utf8');
      let retries = 0;
      const retry = await railLedgerRun(
        ['zsh', 'rail-now.sh'],
        { stateRoot, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:retry' }, err: l => errs.push(l),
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
