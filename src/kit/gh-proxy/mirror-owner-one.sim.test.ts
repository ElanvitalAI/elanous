// E4 simulation for MIRROR-OWNER-ONE (0.4.5 P1 · OCCAM-OPS-REVIEW §6 #2).
// Proves:
//   1) Consolidating all 7 mirror writers (gh-mirror + 6 legacy writers) into gh-mirror alone produces
//      per-unit rc=0 retirement receipts with rollback commands, leaves exactly 1 url.*.insteadOf owner,
//      and stops mirror-guard once single-owner + origin URL safety hold.
//   2) Real consumer repos preserve `remote.origin.url` and push URL as upstream GitHub across fresh
//      mirror fetch AND stale fallback -> recovery cycles (only 1 upstream fetch for 3 consumers).
//   3) Fail-closed behavior: non-zero retirement rc or corrupted `origin` URL keeps `mirror-guard`
//      active and reports `ok: false` / `singleOwner: false`; invalid policy YAML is rejected.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  mirrorTick,
  readMirrorState,
  realGit,
  setupMirror,
  type GitRun,
  type MirrorDeps,
} from './mirror.js';
import {
  auditMirrorOwnership,
  mirrorOwnerPolicyPath,
  mirrorOwnerReceiptPath,
  parseCrontabUnits,
  parseMirrorOwnerPolicy,
  readMirrorOwnerReceipt,
  retireLegacyMirrorWriters,
  verifyOriginUrlSafe,
  type MirrorRetirementPorts,
  type ScheduledMirrorUnit,
} from './mirror-owner.js';
import { ghProxyPolicyPath, parseGhProxyPolicy } from './policy.js';

const REPO = resolve(import.meta.dir, '../../..');
const GITHUB_UPSTREAM = 'https://github.invalid/acme/elanous.git';

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'mirror-owner-one-e4-'));
  tempDirs.push(d);
  return d;
}

function gitOrThrow(args: readonly string[]): string {
  const r = realGit(args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed (rc=${r.status}): ${r.stderr.trim()}`);
  return r.stdout.trim();
}

function makeUpstreamRepo(root: string): { upstreamBare: string; authorDir: string; commit1: string } {
  const upstreamBare = join(root, 'upstream', 'elanous.git');
  const authorDir = join(root, 'author');
  mkdirSync(join(root, 'upstream'), { recursive: true });
  gitOrThrow(['init', '--quiet', '--bare', '--initial-branch=main', upstreamBare]);
  gitOrThrow(['init', '--quiet', '--initial-branch=main', authorDir]);
  writeFileSync(join(authorDir, 'README.md'), 'initial\n');
  gitOrThrow(['-C', authorDir, '-c', 'user.name=sim', '-c', 'user.email=sim@invalid', 'add', 'README.md']);
  gitOrThrow(['-C', authorDir, '-c', 'user.name=sim', '-c', 'user.email=sim@invalid', 'commit', '--quiet', '-m', 'init']);
  gitOrThrow(['-C', authorDir, 'push', '--quiet', upstreamBare, 'HEAD:refs/heads/main', 'HEAD:refs/pull/42/head']);
  const commit1 = gitOrThrow(['-C', authorDir, 'rev-parse', 'HEAD']);
  return { upstreamBare, authorDir, commit1 };
}

function advanceUpstreamRepo(authorDir: string, upstreamBare: string, content: string): string {
  writeFileSync(join(authorDir, 'README.md'), `${content}\n`);
  gitOrThrow(['-C', authorDir, '-c', 'user.name=sim', '-c', 'user.email=sim@invalid', 'commit', '--quiet', '-am', content]);
  gitOrThrow(['-C', authorDir, 'push', '--quiet', upstreamBare, 'HEAD:refs/heads/main']);
  return gitOrThrow(['-C', authorDir, 'rev-parse', 'HEAD']);
}

function makeConsumerRepo(root: string, name: string): string {
  const dir = join(root, 'consumers', `${name}.git`);
  gitOrThrow(['init', '--quiet', '--bare', dir]);
  gitOrThrow(['--git-dir', dir, 'remote', 'add', 'origin', GITHUB_UPSTREAM]);
  gitOrThrow(['--git-dir', dir, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main']);
  return dir;
}

function makeFakeGithubRunner(upstreamBare: string): {
  run: GitRun;
  fetches: () => number;
  resetFetches: () => void;
  setDown: (down: boolean) => void;
} {
  let fetchCount = 0;
  let isDown = false;
  const run: GitRun = (args, opts) => {
    if (!(args.includes(GITHUB_UPSTREAM) && args.includes('fetch'))) {
      return realGit(args, opts);
    }
    fetchCount++;
    if (isDown) {
      return {
        status: 128,
        stdout: '',
        stderr: "fatal: unable to access 'https://github.invalid/': Could not resolve host",
      };
    }
    return realGit(args.map(a => (a === GITHUB_UPSTREAM ? upstreamBare : a)), opts);
  };
  return {
    run,
    fetches: () => fetchCount,
    resetFetches: () => { fetchCount = 0; },
    setDown: (down: boolean) => { isDown = down; },
  };
}

function loadOwnerPolicy() {
  return parseMirrorOwnerPolicy(readFileSync(mirrorOwnerPolicyPath(REPO), 'utf8'));
}

function loadProxyPolicy() {
  const raw = readFileSync(ghProxyPolicyPath(REPO), 'utf8');
  return parseGhProxyPolicy(raw.replace(/refreshes_per_tick:\s*\d+/, 'refreshes_per_tick: 1'));
}

function buildSevenWriterUniverse(): ScheduledMirrorUnit[] {
  const crontab = [
    '# Active crontab snapshot with 4 legacy mirror writers + canonical gh-mirror',
    '*/2 * * * * /opt/elanous/bin/eln loop trigger tick gh-mirror # gh-mirror',
    '*/2 * * * * /opt/tools/mirror-sync-2m.sh >/dev/null 2>&1 # mirror-sync-2m',
    '2-59/5 * * * * /opt/tools/mirror-freshness-watch.sh >/dev/null 2>&1 # mirror-freshness-watch',
    '*/5 * * * * /opt/tools/k-east-git-mirror-heartbeat.sh >/dev/null 2>&1 # k-east-git-mirror-heartbeat',
    '*/3 * * * * /opt/tools/queue-mirror.sh >/dev/null 2>&1 # queue-mirror',
    '# Disabled comment line should be ignored: /opt/tools/mirror-sync-2m.sh',
  ].join('\n');

  const cronUnits = parseCrontabUnits(crontab);
  const extraUnits: ScheduledMirrorUnit[] = [
    {
      id: 'codex-mirror-push',
      kind: 'launchd',
      command: '/opt/tools/codex-mirror-push.sh',
      plistPath: '/tmp/sim-launchd/ai.elanous.codex-mirror-push.plist',
      enabled: true,
    },
    {
      id: 'worker1-mirror-push',
      kind: 'launchd',
      command: '/opt/tools/worker1-mirror-push.sh',
      plistPath: '/tmp/sim-launchd/ai.elanous.worker1-mirror-push.plist',
      enabled: true,
    },
    {
      id: 'mirror-guard',
      kind: 'process',
      command: '/bin/sh /tmp/sim-scratch/mirror-guard.sh',
      pid: 42424,
      enabled: true,
    },
  ];
  return [...cronUnits, ...extraUnits];
}

describe('MIRROR-OWNER-ONE E4 simulation', () => {
  test('consolidates 7 mirror writers to gh-mirror alone with rc=0 receipts and stops mirror-guard', () => {
    const root = makeTempDir();
    const stateRoot = join(root, 'state');
    const { upstreamBare } = makeUpstreamRepo(root);
    const gh = makeFakeGithubRunner(upstreamBare);
    const baseMs = Date.parse('2026-12-01T08:00:00.000Z');
    let nowMs = baseMs;

    const deps: MirrorDeps = {
      stateRoot,
      policy: loadProxyPolicy(),
      now: () => nowMs,
      git: gh.run,
      sleep: () => {},
    };
    const consumers = [
      makeConsumerRepo(root, 'seat-a'),
      makeConsumerRepo(root, 'seat-b'),
      makeConsumerRepo(root, 'seat-c'),
    ];
    const mirrorPath = join(root, 'mirror', 'elanous.git');
    const setup = setupMirror(deps, mirrorPath, GITHUB_UPSTREAM, consumers);
    expect(setup.ok).toBe(true);

    // Inject a legacy competing `url.*.insteadOf` rule on seat-a (as left behind by legacy mirror scripts).
    const legacyKey = 'url.file:///legacy-mirror/.insteadOf';
    expect(realGit(['--git-dir', consumers[0]!, 'config', '--add', legacyKey, GITHUB_UPSTREAM]).status).toBe(0);

    const policy = loadOwnerPolicy();
    let liveUnits = buildSevenWriterUniverse();

    const beforeAudit = auditMirrorOwnership({
      stateRoot,
      git: realGit,
      policy,
      units: liveUnits,
      expectedFresh: true,
    });
    expect(beforeAudit.singleOwner).toBe(false);
    expect(beforeAudit.activeWriters.length).toBe(7);
    expect(beforeAudit.legacyWritersActive.length).toBe(6);
    expect(beforeAudit.mirrorGuardActive).toBe(true);
    expect(beforeAudit.insteadOfWriterCount).toBe(2);

    const retiredIds = new Set<string>();
    const ports: MirrorRetirementPorts = {
      disableCron: (u) => {
        retiredIds.add(u.id);
        return { rc: 0, rollbackCmd: `eln schedule enable ${u.id}` };
      },
      bootoutLaunchd: (u) => {
        retiredIds.add(u.id);
        return { rc: 0, rollbackCmd: `launchctl bootstrap gui/501 ${u.plistPath ?? u.id}` };
      },
      stopProcess: (u) => {
        retiredIds.add(u.id);
        return { rc: 0, rollbackCmd: `restart ${u.command}` };
      },
    };

    const receipt = retireLegacyMirrorWriters({
      stateRoot,
      git: realGit,
      policy,
      units: liveUnits,
      expectedFresh: true,
      now: () => nowMs,
      ports,
      reloadUnits: () => liveUnits.map(u => (retiredIds.has(u.id) ? { ...u, enabled: false } : u)),
    });

    expect(receipt.ok).toBe(true);
    expect(receipt.failedCount).toBe(0);
    // 6 legacy writers + 1 legacy insteadOf rule + 1 mirror-guard = 8 rc=0 actions.
    expect(receipt.retiredCount).toBe(8);
    expect(receipt.actions.every(a => a.rc === 0 && a.rollbackCmd.length > 0)).toBe(true);
    expect(receipt.mirrorGuardStopped).toBe(true);
    expect(receipt.singleOwnerAfter).toBe(true);

    expect(receipt.after.activeWriters).toEqual(['gh-mirror']);
    expect(receipt.after.legacyWritersActive).toEqual([]);
    expect(receipt.after.legacyGuardsActive).toEqual([]);
    expect(receipt.after.mirrorGuardActive).toBe(false);
    expect(receipt.after.insteadOfWriterCount).toBe(1);
    expect(receipt.after.consumerChecks.every(c => c.safe && c.singleInsteadOfOwner)).toBe(true);

    // Persisted atomic receipt on disk matches returned receipt.
    const persisted = readMirrorOwnerReceipt(stateRoot);
    expect(persisted).not.toBeNull();
    expect(persisted?.ok).toBe(true);
    // Same receipt object as above: 6 writers + 1 legacy insteadOf removal + 1 guard stop = 8.
    expect(persisted?.retiredCount).toBe(8);
    expect(mirrorOwnerReceiptPath(stateRoot)).toContain('mirror-owner-receipt.json');
  });

  test('preserves origin URL and push URL across fresh mirror fetch, stale fallback, and recovery', () => {
    const root = makeTempDir();
    const stateRoot = join(root, 'state');
    const { upstreamBare, authorDir } = makeUpstreamRepo(root);
    const gh = makeFakeGithubRunner(upstreamBare);
    const baseMs = Date.parse('2026-12-01T09:00:00.000Z');
    let nowMs = baseMs;

    const deps: MirrorDeps = {
      stateRoot,
      policy: loadProxyPolicy(),
      now: () => nowMs,
      git: gh.run,
      sleep: () => {},
    };
    const consumers = [
      makeConsumerRepo(root, 'hand-1'),
      makeConsumerRepo(root, 'hand-2'),
      makeConsumerRepo(root, 'hand-3'),
    ];
    const mirrorPath = join(root, 'mirror', 'elanous.git');
    expect(setupMirror(deps, mirrorPath, GITHUB_UPSTREAM, consumers).ok).toBe(true);

    // Advance upstream, run one gh-mirror tick, fetch all 3 consumers via mirror.
    const commit2 = advanceUpstreamRepo(authorDir, upstreamBare, 'second-commit');
    gh.resetFetches();
    nowMs = baseMs + 120_000;
    const t1 = mirrorTick(deps);
    expect(t1.outcome).toBe('ok');
    expect(t1.fresh).toBe(true);
    expect(gh.fetches()).toBe(1);

    const stateFresh = readMirrorState(stateRoot)!;
    for (const c of consumers) {
      const fetchRes = realGit(['--git-dir', c, 'fetch', '--quiet', 'origin']);
      expect(fetchRes.status).toBe(0);
      expect(gitOrThrow(['--git-dir', c, 'rev-parse', 'refs/remotes/origin/main'])).toBe(commit2);
      const check = verifyOriginUrlSafe(realGit, c, stateFresh, true);
      expect(check.safe).toBe(true);
      expect(check.originUrl).toBe(GITHUB_UPSTREAM);
      expect(check.pushUrl).toBe(GITHUB_UPSTREAM);
      expect(check.fetchResolvedUrl).toBe(mirrorPath);
      expect(check.singleInsteadOfOwner).toBe(true);
    }
    // Consumers fetched from the local mirror, not GitHub.
    expect(gh.fetches()).toBe(1);

    // Trigger upstream outage -> stale fallback removes gh-mirror insteadOf without mutating origin URL.
    gh.setDown(true);
    nowMs = baseMs + 15 * 60_000;
    const t2 = mirrorTick(deps);
    expect(t2.outcome).toBe('fail');
    expect(t2.fresh).toBe(false);

    const stateFallback = readMirrorState(stateRoot)!;
    expect(stateFallback.fallback).toBe(true);
    for (const c of consumers) {
      const check = verifyOriginUrlSafe(realGit, c, stateFallback, false);
      expect(check.safe).toBe(true);
      expect(check.originUrl).toBe(GITHUB_UPSTREAM);
      expect(check.pushUrl).toBe(GITHUB_UPSTREAM);
      expect(check.fetchResolvedUrl).toBe(GITHUB_UPSTREAM);
      expect(check.insteadOfRules).toEqual([]);
    }

    // Upstream recovers -> gh-mirror restores insteadOf cleanly, origin URL still untouched.
    gh.setDown(false);
    nowMs = baseMs + 17 * 60_000;
    const t3 = mirrorTick(deps);
    expect(t3.outcome).toBe('ok');
    expect(t3.fresh).toBe(true);
    const stateRestored = readMirrorState(stateRoot)!;
    for (const c of consumers) {
      const check = verifyOriginUrlSafe(realGit, c, stateRestored, true);
      expect(check.safe).toBe(true);
      expect(check.originUrl).toBe(GITHUB_UPSTREAM);
      expect(check.fetchResolvedUrl).toBe(mirrorPath);
    }
  });

  test('fails closed and keeps mirror-guard running when retirement rc != 0 or origin URL is corrupted', () => {
    const root = makeTempDir();
    const stateRoot = join(root, 'state');
    const { upstreamBare } = makeUpstreamRepo(root);
    const gh = makeFakeGithubRunner(upstreamBare);
    const nowMs = Date.parse('2026-12-01T10:00:00.000Z');
    const deps: MirrorDeps = {
      stateRoot,
      policy: loadProxyPolicy(),
      now: () => nowMs,
      git: gh.run,
      sleep: () => {},
    };
    const consumer = makeConsumerRepo(root, 'seat-fail');
    const mirrorPath = join(root, 'mirror', 'elanous.git');
    expect(setupMirror(deps, mirrorPath, GITHUB_UPSTREAM, [consumer]).ok).toBe(true);

    const policy = loadOwnerPolicy();
    const units = buildSevenWriterUniverse();

    // Case A: launchd bootout returns rc=1 -> receipt fails closed and mirror-guard is NOT stopped.
    const retiredA = new Set<string>();
    const stopGuardCalls: string[] = [];
    const receiptA = retireLegacyMirrorWriters({
      stateRoot,
      git: realGit,
      policy,
      units,
      expectedFresh: true,
      now: () => nowMs,
      ports: {
        disableCron: (u) => {
          retiredA.add(u.id);
          return { rc: 0, rollbackCmd: `eln schedule enable ${u.id}` };
        },
        bootoutLaunchd: (u) => {
          if (u.id === 'worker1-mirror-push') {
            return { rc: 1, rollbackCmd: '', error: 'launchctl bootout permission denied' };
          }
          retiredA.add(u.id);
          return { rc: 0, rollbackCmd: `launchctl bootstrap gui/501 ${u.plistPath ?? u.id}` };
        },
        stopProcess: (u) => {
          stopGuardCalls.push(u.id);
          retiredA.add(u.id);
          return { rc: 0, rollbackCmd: `restart ${u.id}` };
        },
      },
      reloadUnits: () => units.map(u => (retiredA.has(u.id) ? { ...u, enabled: false } : u)),
    });

    expect(receiptA.ok).toBe(false);
    expect(receiptA.failedCount).toBe(1);
    expect(receiptA.mirrorGuardStopped).toBe(false);
    expect(stopGuardCalls).toEqual([]);
    expect(receiptA.after.mirrorGuardActive).toBe(true);
    expect(receiptA.after.singleOwner).toBe(false);

    // Case B: consumer's remote.origin.url drifted to the local mirror path -> verifyOriginUrlSafe fails
    // and mirror-guard stays active even when all legacy writer retirements succeed.
    expect(realGit(['--git-dir', consumer, 'remote', 'set-url', 'origin', mirrorPath]).status).toBe(0);
    const retiredB = new Set<string>();
    const guardStopsB: string[] = [];
    const receiptB = retireLegacyMirrorWriters({
      stateRoot,
      git: realGit,
      policy,
      units,
      expectedFresh: true,
      now: () => nowMs,
      ports: {
        disableCron: (u) => { retiredB.add(u.id); return { rc: 0, rollbackCmd: `enable ${u.id}` }; },
        bootoutLaunchd: (u) => { retiredB.add(u.id); return { rc: 0, rollbackCmd: `bootstrap ${u.id}` }; },
        stopProcess: (u) => { guardStopsB.push(u.id); retiredB.add(u.id); return { rc: 0, rollbackCmd: `restart ${u.id}` }; },
      },
      reloadUnits: () => units.map(u => (retiredB.has(u.id) ? { ...u, enabled: false } : u)),
    });

    expect(receiptB.ok).toBe(false);
    expect(receiptB.mirrorGuardStopped).toBe(false);
    expect(guardStopsB).toEqual([]);
    expect(receiptB.after.consumerChecks[0]?.originPreserved).toBe(false);
    expect(receiptB.after.consumerChecks[0]?.safe).toBe(false);
    expect(receiptB.after.singleOwner).toBe(false);
  });

  test('retirement is immune to concurrent legacy writer injection: after receipt, a writer re-injected mid-flight is caught and single ownership restored fail-closed', () => {
    const root = makeTempDir();
    const stateRoot = join(root, 'state');
    const { upstreamBare } = makeUpstreamRepo(root);
    const gh = makeFakeGithubRunner(upstreamBare);
    const nowMs = Date.parse('2026-12-01T11:00:00.000Z');
    const deps: MirrorDeps = {
      stateRoot,
      policy: loadProxyPolicy(),
      now: () => nowMs,
      git: gh.run,
      sleep: () => {},
    };
    const consumers = [makeConsumerRepo(root, 'seat-conc')];
    const mirrorPath = join(root, 'mirror', 'elanous.git');
    expect(setupMirror(deps, mirrorPath, GITHUB_UPSTREAM, consumers).ok).toBe(true);

    const policy = loadOwnerPolicy();
    let liveUnits = buildSevenWriterUniverse();
    const retiredIds = new Set<string>();

    const ports: MirrorRetirementPorts = {
      disableCron: (u) => {
        retiredIds.add(u.id);
        // Simulate a legacy writer's separate scheduler re-arming itself exactly while the retirement
        // recipe is running: the reloadUnits() probe below must observe it as still enabled.
        liveUnits = liveUnits.map(u2 => (u2.id === 'queue-mirror' ? { ...u2, enabled: false } : u2));
        liveUnits = [...liveUnits, {
          id: 'queue-mirror',
          kind: 'cron',
          command: '/opt/tools/queue-mirror.sh',
          enabled: true,
          lineIndex: 99,
        } as ScheduledMirrorUnit];
        return { rc: 0, rollbackCmd: `eln schedule enable ${u.id}` };
      },
      bootoutLaunchd: (u) => {
        retiredIds.add(u.id);
        return { rc: 0, rollbackCmd: `launchctl bootstrap gui/501 ${u.plistPath ?? u.id}` };
      },
      stopProcess: (u) => {
        retiredIds.add(u.id);
        return { rc: 0, rollbackCmd: `restart ${u.command}` };
      },
    };

    const receipt = retireLegacyMirrorWriters({
      stateRoot,
      git: realGit,
      policy,
      units: liveUnits,
      expectedFresh: true,
      now: () => nowMs,
      ports,
      reloadUnits: () => liveUnits,
    });

    // Fail-closed: the re-injected concurrent writer must keep the receipt red and mirror-guard active.
    expect(receipt.ok).toBe(false);
    expect(receipt.failedCount).toBe(0);
    expect(receipt.mirrorGuardStopped).toBe(false);
    expect(receipt.after.mirrorGuardActive).toBe(true);
    expect(receipt.after.singleOwner).toBe(false);
    expect(receipt.after.reasons.some(r => r.includes('queue-mirror'))).toBe(true);

    // Re-run retirement on the settled unit list: the re-injected writer is retired, receipt turns green.
    const retiredIds2 = new Set<string>();
    const receipt2 = retireLegacyMirrorWriters({
      stateRoot,
      git: realGit,
      policy,
      units: liveUnits,
      expectedFresh: true,
      now: () => nowMs + 60_000,
      ports: {
        disableCron: (u) => { retiredIds2.add(u.id); return { rc: 0, rollbackCmd: `eln schedule enable ${u.id}` }; },
        bootoutLaunchd: (u) => { retiredIds2.add(u.id); return { rc: 0, rollbackCmd: `launchctl bootstrap gui/501 ${u.plistPath ?? u.id}` }; },
        stopProcess: (u) => { retiredIds2.add(u.id); return { rc: 0, rollbackCmd: `restart ${u.command}` }; },
      },
      reloadUnits: () => liveUnits.map(u => (retiredIds2.has(u.id) ? { ...u, enabled: false } : u)),
    });
    expect(receipt2.ok).toBe(true);
    expect(receipt2.singleOwnerAfter).toBe(true);
    expect(receipt2.after.activeWriters).toEqual(['gh-mirror']);
    expect(receipt2.after.legacyWritersActive).toEqual([]);

    // Persisted receipt on disk is the settled green one (atomic write survives).
    const persisted = readMirrorOwnerReceipt(stateRoot);
    expect(persisted?.ok).toBe(true);
    expect(persisted?.retiredCount).toBe(7);
  });

  test('retirement survives restart: reloaded units + persisted receipt keep single ownership after a fresh process restart', () => {
    const root = makeTempDir();
    const stateRoot = join(root, 'state');
    const { upstreamBare } = makeUpstreamRepo(root);
    const gh = makeFakeGithubRunner(upstreamBare);
    const nowMs = Date.parse('2026-12-01T12:00:00.000Z');
    const deps: MirrorDeps = {
      stateRoot,
      policy: loadProxyPolicy(),
      now: () => nowMs,
      git: gh.run,
      sleep: () => {},
    };
    const consumers = [makeConsumerRepo(root, 'seat-restart')];
    const mirrorPath = join(root, 'mirror', 'elanous.git');
    expect(setupMirror(deps, mirrorPath, GITHUB_UPSTREAM, consumers).ok).toBe(true);

    const policy = loadOwnerPolicy();
    let liveUnits = buildSevenWriterUniverse();

    // Process A (before restart): full retirement, green receipt written atomically to disk.
    const retiredIds = new Set<string>();
    const ports: MirrorRetirementPorts = {
      disableCron: (u) => { retiredIds.add(u.id); return { rc: 0, rollbackCmd: `eln schedule enable ${u.id}` }; },
      bootoutLaunchd: (u) => { retiredIds.add(u.id); return { rc: 0, rollbackCmd: `launchctl bootstrap gui/501 ${u.plistPath ?? u.id}` }; },
      stopProcess: (u) => { retiredIds.add(u.id); return { rc: 0, rollbackCmd: `restart ${u.command}` }; },
    };
    const receiptA = retireLegacyMirrorWriters({
      stateRoot,
      git: realGit,
      policy,
      units: liveUnits,
      expectedFresh: true,
      now: () => nowMs,
      ports,
      reloadUnits: () => liveUnits.map(u => (retiredIds.has(u.id) ? { ...u, enabled: false } : u)),
    });
    expect(receiptA.ok).toBe(true);
    expect(receiptA.singleOwnerAfter).toBe(true);

    // Restart boundary: a fresh process re-reads state + units from scratch (no in-memory hints).
    // The crontab on disk still contains the legacy lines (commented out by the retirement recipe),
    // so parseCrontabUnits naturally drops them — simulating the real post-restart reload path.
    const crontabAfterRetirement = [
      '# Active crontab after MIRROR-OWNER-ONE retirement: only the canonical writer remains',
      '*/2 * * * * /opt/elanous/bin/eln loop trigger tick gh-mirror # gh-mirror',
      '# retired 2026-12-01: mirror-sync-2m.sh (receipt rc=0, rollback: eln schedule enable mirror-sync-2m)',
      '# retired 2026-12-01: mirror-freshness-watch.sh (receipt rc=0, rollback: eln schedule enable mirror-freshness-watch)',
    ].join('\n');
    const reloadedUnits = parseCrontabUnits(crontabAfterRetirement);
    expect(reloadedUnits.length).toBe(1);
    expect(reloadedUnits[0]!.id).toBe('gh-mirror');

    const restartAudit = auditMirrorOwnership({
      stateRoot,
      git: realGit,
      policy,
      units: reloadedUnits,
      expectedFresh: true,
    });
    // Post-restart invariants: single ownership holds, guard stays retired, consumers stay origin-safe.
    expect(restartAudit.singleOwner).toBe(true);
    expect(restartAudit.mirrorGuardActive).toBe(false);
    expect(restartAudit.activeWriters).toEqual(['gh-mirror']);
    const restartCheck = verifyOriginUrlSafe(realGit, consumers[0]!, readMirrorState(stateRoot)!, true);
    expect(restartCheck.safe).toBe(true);
    expect(restartCheck.originUrl).toBe(GITHUB_UPSTREAM);
    expect(restartCheck.singleInsteadOfOwner).toBe(true);

    // Idempotence: re-running retirement after restart is a no-op that keeps the green receipt.
    const receiptB = retireLegacyMirrorWriters({
      stateRoot,
      git: realGit,
      policy,
      units: reloadedUnits,
      expectedFresh: true,
      now: () => nowMs + 5 * 60_000,
      ports,
      reloadUnits: () => reloadedUnits,
    });
    expect(receiptB.ok).toBe(true);
    expect(receiptB.retiredCount).toBe(0);
    expect(receiptB.actions.length).toBe(0);
    expect(receiptB.singleOwnerAfter).toBe(true);
    // Receipt on disk is not regressed by the no-op re-run (idempotent persistence).
    const persisted = readMirrorOwnerReceipt(stateRoot);
    expect(persisted?.ok).toBe(true);
    expect(persisted?.retiredCount).toBe(7);
  });

  test('policy parser loads shipped mirror-owner.yaml and rejects broken schema or empty writers', () => {
    const policy = loadOwnerPolicy();
    expect(policy.canonicalOwner.id).toBe('gh-mirror');
    expect(policy.legacyWriters.length).toBe(6);
    expect(policy.legacyGuards.map(g => g.id)).toEqual(['mirror-guard']);

    expect(() => parseMirrorOwnerPolicy('schema: 2\n')).toThrow('schema must be 1');
    expect(() => parseMirrorOwnerPolicy('schema: 1\ncanonical_owner:\n  id: gh-mirror\n  graph: x\n  recipe: y\n  pattern: z\nlegacy_writers: []\n')).toThrow('legacy_writers');
  });
});
