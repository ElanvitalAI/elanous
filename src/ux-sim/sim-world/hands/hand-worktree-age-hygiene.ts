// HAND-WORKTREE-AGE-HYGIENE — SimKit scene driving real worktree-age cleanup, pressure cache pruning,
// batch/pregate host hold & recovery, and guardian/macrophage heartbeat reporting in ctx.universeRoot.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { writeHostFacts, type HostProbe } from '../../../guardian-agent/hosts.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { readPulseSnapshot } from '../../../guardian-agent/world.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { readCases, unnormalizedCases } from '../../../kit/case-ledger/index.js';
import { loadHandWtAgePolicy, runHandWtAge, sweepHandDisk, type HandWtAgeAnswer, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { readJournal } from '../../../loop-agent/journal.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MIN_MS = 60_000;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.email=sim@elanous.local', '-c', 'user.name=SimKit', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

const initRepoWithBase = (repoDir: string): void => {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, 'init', '-b', 'main');
  writeFileSync(join(repoDir, 'a.txt'), 'base\n', 'utf8');
  git(repoDir, 'add', 'a.txt');
  git(repoDir, 'commit', '-m', 'init');
  git(repoDir, 'clone', '-q', '--bare', repoDir, repoDir + '.origin.git');
  git(repoDir, 'remote', 'add', 'origin', repoDir + '.origin.git');
};

const addWorktree = (repoDir: string, wtPath: string, branch: string, mtimeMs: number): void => {
  mkdirSync(join(wtPath, '..'), { recursive: true });
  git(repoDir, 'worktree', 'add', '-b', branch, wtPath, 'main');
  const t = new Date(mtimeMs);
  utimesSync(join(wtPath, 'a.txt'), t, t);
  utimesSync(wtPath, t, t);
};

const makeAgeDeps = (opts: {
  now: Date;
  freeMb: number[];
  busyPaths: string[];
}): HandWtAgeDeps => {
  let dfIdx = 0;
  return {
    now: () => opts.now,
    freeMb: () => opts.freeMb[Math.min(dfIdx++, opts.freeMb.length - 1)] ?? null,
    busyPaths: () => opts.busyPaths,
    git: (args, cwd) => {
      try {
        return {
          status: 0,
          stdout: execFileSync('git', ['-c', 'user.email=sim@elanous.local', '-c', 'user.name=SimKit', ...args], {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }),
        };
      } catch (e) {
        const x = e as { status?: number | null; stdout?: string };
        return { status: typeof x.status === 'number' ? x.status : 1, stdout: x.stdout ?? '' };
      }
    },
    removeDir: (p) => {
      try {
        rmSync(p, { recursive: true, force: true });
        return !existsSync(p);
      } catch {
        return false;
      }
    },
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HAND-WORKTREE-AGE-HYGIENE',
    title: 'Hand worktrees inactive 2d removed with dirty patches saved, pressure mode prunes 12h+ and build caches, held hosts excluded from batch/pregate until recovered, macrophage heartbeat reports cleanup/pressure/recovery',
    async run(ctx) {
      const base = realpathSync(mkdtempSync(join(ctx.universeRoot, `wt-age-${ctx.engine}-s${ctx.seed}-`)));
      const policy = loadHandWtAgePolicy();

      // Verify shipped policy defaults against independent literals
      if (
        policy.maxAgeDays !== 2 ||
        policy.pressure.freeMbBelow !== 20480 ||
        policy.pressure.maxAgeHours !== 12 ||
        policy.hold.freeMbBelow !== 20480 ||
        policy.hold.releaseFreeMbAtLeast !== 30720
      ) {
        return {
          ok: false,
          reason: 'shipped macrophage-hygiene policy thresholds differ from expected contract',
          diff: `expected maxAgeDays=2, pressure=(20480,12), hold=(20480,30720); observed ${JSON.stringify(policy)}`,
        };
      }

      // ── 1. Two-day inactive worktree cleanup + dirty patch salvage ──────────────────────────
      const nowNormal = new Date('2026-12-05T10:00:00.000Z');
      const normalRepo = join(base, 'normal', 'repo');
      const normalHands = join(base, 'normal', 'hands');
      initRepoWithBase(normalRepo);

      const oldClean = join(normalHands, 'HAND-1', 'worktrees', 'old-clean');
      const oldDirty = join(normalHands, 'HAND-1', 'worktrees', 'old-dirty');
      const recentTree = join(normalHands, 'HAND-2', 'worktrees', 'recent');
      const busyTree = join(normalHands, 'HAND-2', 'worktrees', 'busy');

      addWorktree(normalRepo, oldClean, 'b-old-clean', nowNormal.getTime() - 4 * DAY_MS);
      addWorktree(normalRepo, oldDirty, 'b-old-dirty', nowNormal.getTime() - 4 * DAY_MS);
      writeFileSync(join(oldDirty, 'a.txt'), 'changed\n', 'utf8');
      writeFileSync(join(oldDirty, 'new-file.ts'), 'export const preserved = true;\n', 'utf8');
      const dirtyTime = new Date(nowNormal.getTime() - 4 * DAY_MS);
      utimesSync(join(oldDirty, 'a.txt'), dirtyTime, dirtyTime);
      utimesSync(join(oldDirty, 'new-file.ts'), dirtyTime, dirtyTime);
      utimesSync(oldDirty, dirtyTime, dirtyTime);

      addWorktree(normalRepo, recentTree, 'b-recent', nowNormal.getTime() - 30 * MIN_MS);
      addWorktree(normalRepo, busyTree, 'b-busy', nowNormal.getTime() - 4 * DAY_MS);

      const normalReceipt = runHandWtAge(
        { root: normalHands, apply: true, policy },
        makeAgeDeps({ now: nowNormal, freeMb: [50000, 51200], busyPaths: [`bun run test --cwd ${busyTree}`] }),
      );
      ctx.recorder.event('phase-1-normal-cleanup', { receipt: normalReceipt });

      const salvageDir = join(normalHands, '_salvage', '20261205');
      const salvageFiles = existsSync(salvageDir) ? readdirSync(salvageDir).sort() : [];
      const patchPath = join(salvageDir, 'HAND-1__worktrees__old-dirty.patch');
      const headPath = join(salvageDir, 'HAND-1__worktrees__old-dirty.head');
      const patchText = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '';
      const headText = existsSync(headPath) ? readFileSync(headPath, 'utf8') : '';
      const remainingWtCount = git(normalRepo, 'worktree', 'list', '--porcelain')
        .split('\n')
        .filter((l) => l.startsWith('worktree '))
        .length;

      if (
        normalReceipt.mode !== 'normal' ||
        normalReceipt.trees !== 4 ||
        normalReceipt.removed.length !== 2 ||
        normalReceipt.removed[0] !== oldClean ||
        normalReceipt.removed[1] !== oldDirty ||
        normalReceipt.salvaged.length !== 1 ||
        normalReceipt.salvaged[0] !== oldDirty ||
        normalReceipt.kept.busy !== 1 ||
        normalReceipt.kept.recent !== 1 ||
        normalReceipt.caches.length !== 0 ||
        existsSync(oldClean) ||
        existsSync(oldDirty) ||
        !existsSync(recentTree) ||
        !existsSync(busyTree) ||
        remainingWtCount !== 3 ||
        salvageFiles.join(',') !== 'HAND-1__worktrees__old-dirty.head,HAND-1__worktrees__old-dirty.patch,HAND-1__worktrees__old-dirty.status' ||
        !patchText.includes('+changed') ||
        !patchText.includes('+export const preserved = true;') ||
        !headText.startsWith('b-old-dirty ')
      ) {
        return {
          ok: false,
          reason: '2-day normal worktree cleanup or dirty patch salvage failed',
          diff: `normalReceipt=${JSON.stringify(normalReceipt)} salvageFiles=${JSON.stringify(salvageFiles)} remainingWtCount=${remainingWtCount}`,
        };
      }

      // ── 2. Disk-pressure mode: 12h shorter age threshold + build-cache pruning ───────────────
      const pressureRepo = join(base, 'pressure', 'repo');
      const pressureHands = join(base, 'pressure', 'hands');
      const pressureHome = join(base, 'pressure', 'home');
      initRepoWithBase(pressureRepo);

      const halfDayTree = join(pressureHands, 'HAND-3', 'worktrees', 'half-day');
      addWorktree(pressureRepo, halfDayTree, 'b-half-day', nowNormal.getTime() - 13 * HOUR_MS);

      for (const rel of ['.cache/elanous-tsc-dts/sha1', '.cache/res-pregate-bun-cache/x', '.bun/install/cache/pkg', '.cache/google-chrome/Default']) {
        mkdirSync(join(pressureHome, rel), { recursive: true });
        writeFileSync(join(pressureHome, rel, 'blob.bin'), 'x', 'utf8');
      }

      const normalKeptHalfDay = runHandWtAge(
        { root: pressureHands, apply: true, policy, homeDir: pressureHome },
        makeAgeDeps({ now: nowNormal, freeMb: [50000, 50000], busyPaths: [] }),
      );
      if (normalKeptHalfDay.mode !== 'normal' || normalKeptHalfDay.removed.length !== 0 || normalKeptHalfDay.kept.recent !== 1 || !existsSync(halfDayTree)) {
        return {
          ok: false,
          reason: '13h worktree should be kept outside disk-pressure mode',
          diff: `normalKeptHalfDay=${JSON.stringify(normalKeptHalfDay)}`,
        };
      }

      const pressureReceipt = runHandWtAge(
        { root: pressureHands, apply: true, policy, homeDir: pressureHome },
        makeAgeDeps({ now: nowNormal, freeMb: [116, 9000], busyPaths: [] }),
      );
      ctx.recorder.event('phase-2-pressure-cleanup', { receipt: pressureReceipt });

      const expectedPrunedCaches = [
        join(pressureHome, '.cache', 'elanous-tsc-dts'),
        join(pressureHome, '.cache', 'res-pregate-bun-cache'),
        join(pressureHome, '.bun', 'install', 'cache'),
      ];
      if (
        pressureReceipt.mode !== 'pressure' ||
        pressureReceipt.removed.length !== 1 ||
        pressureReceipt.removed[0] !== halfDayTree ||
        existsSync(halfDayTree) ||
        pressureReceipt.caches.length !== 3 ||
        expectedPrunedCaches.some((c, i) => pressureReceipt.caches[i] !== c || existsSync(c)) ||
        !existsSync(join(pressureHome, '.cache', 'google-chrome', 'Default')) ||
        pressureReceipt.freeMbAfter !== 9000 ||
        pressureReceipt.freedBytes !== (9000 - 116) * 1024 * 1024
      ) {
        return {
          ok: false,
          reason: 'disk-pressure 12h threshold or build-cache pruning failed',
          diff: `pressureReceipt=${JSON.stringify(pressureReceipt)}`,
        };
      }

      // ── 3 & 4. Host hold/recovery across batch + pregate AND guardian/macrophage heartbeat ──
      const pulseRoot = join(base, 'pulse');
      const ledgerPath = join(base, 'world', 'events.jsonl');
      mkdirSync(pulseRoot, { recursive: true });
      mkdirSync(join(base, 'world'), { recursive: true });

      const SIM_HOSTS = new Set(['sim-hand-a', 'sim-hand-b', 'sim-hand-c']);
      const SIM_POLICY: NonNullable<Parameters<typeof resolveFacts>[0]['policy']> = {
        hosts: {
          'sim-hand-a': { roles: ['hand', 'gate', 'test'], priority: 1, ncpu: 16 },
          'sim-hand-b': { roles: ['hand', 'gate', 'test'], priority: 2, ncpu: 16 },
          'sim-hand-c': { roles: ['hand', 'gate', 'test'], priority: 3, ncpu: 16 },
        },
      };
      const probes: HostProbe[] = [
        { host: 'sim-hand-a', reachable: true, load1: 1.0, ncpu: 16 },
        { host: 'sim-hand-b', reachable: true, load1: 1.2, ncpu: 16 },
        { host: 'sim-hand-c', reachable: true, load1: 1.4, ncpu: 16 },
      ];
      const healthyDiskProbe: NonNullable<NonNullable<Parameters<typeof hostsFor>[1]>['probe']> = (h: string) => ({
        host: h,
        reachable: true,
        load1: 1.0,
        ncpu: 16,
        diskFreeMb: 40000,
      });

      const scheduledFor = (purpose: 'ta-launch' | 'hand-placement' | 'pregate', at: Date): string[] => {
        const actors = foldWorld(readResourceLedger(ledgerPath), at).actors;
        const facts = resolveFacts({ actors, policy: SIM_POLICY, now: at });
        return hostsFor(purpose, {
          facts,
          capacity: null,
          ...(purpose === 'pregate' ? { probe: healthyDiskProbe } : {}),
        })
          .filter((h) => SIM_HOSTS.has(h))
          .sort();
      };

      const memory = fileMemory(pulseRoot, {
        agent: GUARDIAN_ID,
        supervisor: GUARDIAN_SUPERVISOR,
        demoters: GUARDIAN_DEMOTERS,
      });
      const posts: Array<{ key: string; to: string; body: string }> = [];
      let diskAnswers: Record<string, HandWtAgeAnswer> = {};

      const ans = (host: string, freeMbNow: number, last: HandWtAgeAnswer['last'], started = false): HandWtAgeAnswer => ({
        schema: 'hand-wt-age-answer/1',
        root: join(base, 'remote', host, 'hands'),
        freeMbNow,
        last,
        running: false,
        started,
      });

      const makePulseDeps = (at: Date): PulseDeps => {
        const view: GuardianView = {
          now: at,
          probes,
          procs: new Map(),
          registry: new Map(),
          ready: { total: 4, p0: 0 },
          hands: [{ seat: 'HAND-1', host: 'sim-hand-b', state: 'idle', idleMs: 0 }],
        };
        const ports: GuardianPorts = {
          memory,
          kill: () => ({ killed: [], skipped: [] }),
          writeRoute: () => {},
          post: (key, to, body) => {
            posts.push({ key, to, body });
            return posts.length;
          },
          audit: () => {},
        };
        return {
          stateRoot: pulseRoot,
          now: at,
          memory,
          probes: () => probes,
          hostFacts: (p) => writeHostFacts(p, at, ledgerPath),
          handDisk: () =>
            sweepHandDisk(['sim-hand-a', 'sim-hand-b', 'sim-hand-c'], {
              isLocal: () => false,
              actorOf: (h) => ({ id: `host:${h}`, kind: 'host' }),
              now: at,
              path: ledgerPath,
              ask: (h) => diskAnswers[h] ?? ans(h, 80000, null),
            }),
          fuelSnapshot: () => null,
          credentials: () => [],
          scanSecrets: () => [],
          refreshFuel: () => {},
          supervisors: () => [],
          post: (key, to, body) => {
            posts.push({ key, to, body });
            return posts.length;
          },
          heavy: () => ({ view, ports, close: () => {} }),
          beat: () => {},
        };
      };

      const guardianHome = fileAgentMemory(pulseRoot, 'guardian', GUARDIAN_SUPERVISOR).root;

      // Pulse 1 (T0): pressure detected on sim-hand-a (116MB, no finished pass yet) -> NOT held on a guess
      const t0 = new Date('2026-12-05T10:15:00.000Z');
      diskAnswers = {
        'sim-hand-a': ans('sim-hand-a', 116, null, true),
        'sim-hand-b': ans('sim-hand-b', 80000, null),
        'sim-hand-c': ans('sim-hand-c', 80000, null),
      };
      const pulse1 = runResidentPulse(makePulseDeps(t0));
      const snap1 = readPulseSnapshot(pulseRoot);
      const mac1 = snap1?.kpi.find((k) => k.agent === 'macrophage');
      const actor1 = foldWorld(readResourceLedger(ledgerPath), t0).actors.find((a) => a.id === 'host:sim-hand-a');
      const diskGc1 = actor1?.meta?.diskGc as { status?: string; freeMbNow?: number; started?: boolean } | undefined;
      const batch1 = scheduledFor('ta-launch', t0);
      const place1 = scheduledFor('hand-placement', t0);
      const pregate1 = scheduledFor('pregate', t0);
      ctx.recorder.event('phase-3a-pressure-heartbeat', { mac1, diskGc1, batch1, pregate1 });

      if (
        !pulse1.spawned.some((s) => s.startsWith('macrophage(')) ||
        !mac1?.value.includes('손 트리 지움 0') ||
        !mac1?.value.includes('디스크 보류 0') ||
        diskGc1?.status !== 'pressure' ||
        diskGc1?.freeMbNow !== 116 ||
        diskGc1?.started !== true ||
        actor1?.meta?.diskHold != null ||
        batch1.join(',') !== 'sim-hand-a,sim-hand-b,sim-hand-c' ||
        place1.join(',') !== 'sim-hand-a,sim-hand-b,sim-hand-c' ||
        pregate1.join(',') !== 'sim-hand-a,sim-hand-b,sim-hand-c'
      ) {
        return {
          ok: false,
          reason: 'pulse 1 pressure reporting or no-guess scheduling check failed',
          diff: `mac1=${JSON.stringify(mac1)} diskGc1=${JSON.stringify(diskGc1)} batch1=${JSON.stringify(batch1)} pregate1=${JSON.stringify(pregate1)}`,
        };
      }

      // Pulse 2 (T1 = T0 + 16m): pass finishes with 9000MB (<20480MB), 4 removed, 1 salvaged -> held & excluded
      const t1 = new Date(t0.getTime() + 16 * MIN_MS);
      diskAnswers = {
        'sim-hand-a': ans('sim-hand-a', 9000, {
          schema: 'hand-wt-age-receipt/1',
          at: t1.toISOString(),
          root: join(base, 'remote', 'sim-hand-a', 'hands'),
          apply: true,
          mode: 'pressure',
          cutoff: new Date(t1.getTime() - 12 * HOUR_MS).toISOString(),
          freeMbBefore: 116,
          trees: 4,
          removed: ['/w/1', '/w/2', '/w/3', '/w/4'],
          salvaged: ['/w/4'],
          kept: {},
          caches: ['~/.bun/install/cache'],
          freeMbAfter: 9000,
          freedBytes: 8884 * 1024 * 1024,
        }),
        'sim-hand-b': ans('sim-hand-b', 80000, null),
        'sim-hand-c': ans('sim-hand-c', 80000, null),
      };
      runResidentPulse(makePulseDeps(t1));
      const snap2 = readPulseSnapshot(pulseRoot);
      const mac2 = snap2?.kpi.find((k) => k.agent === 'macrophage');
      const journal2 = readJournal(guardianHome, t0.getTime() - MIN_MS, t1.getTime() + MIN_MS).filter(
        (j) => j.action === 'hand-wt-age' && j.target === 'sim-hand-a',
      );
      const cases2 = readCases(pulseRoot, 'guardian-macrophage').filter((c) => c.subject === 'sim-hand-a');
      const batch2 = scheduledFor('ta-launch', t1);
      const place2 = scheduledFor('hand-placement', t1);
      const pregate2 = scheduledFor('pregate', t1);

      // Even after an interim hostFacts probe pulse while diskHold remains, sim-hand-a stays excluded
      const t1b = new Date(t1.getTime() + 5 * MIN_MS);
      writeHostFacts(probes, t1b, ledgerPath);
      const batch2b = scheduledFor('ta-launch', t1b);
      const pregate2b = scheduledFor('pregate', t1b);
      ctx.recorder.event('phase-3b-held-heartbeat', { mac2, journal2, batch2, pregate2, batch2b, pregate2b, cases2 });

      if (
        !mac2 ||
        mac2.ok !== true ||
        !mac2.value.includes('손 트리 지움 4') ||
        !mac2.value.includes('디스크 보류 1 (sim-hand-a)') ||
        journal2.length === 0 ||
        journal2[0]?.status !== 'failed' ||
        !journal2[0]?.what.includes('held') ||
        !journal2[0]?.what.includes('9000MB') ||
        !journal2[0]?.what.includes('removed 4') ||
        !journal2[0]?.what.includes('salvaged 1') ||
        cases2.length === 0 ||
        cases2[0]?.state === 'resolved' ||
        batch2.join(',') !== 'sim-hand-b,sim-hand-c' ||
        place2.join(',') !== 'sim-hand-b,sim-hand-c' ||
        pregate2.join(',') !== 'sim-hand-b,sim-hand-c' ||
        batch2b.join(',') !== 'sim-hand-b,sim-hand-c' ||
        pregate2b.join(',') !== 'sim-hand-b,sim-hand-c'
      ) {
        return {
          ok: false,
          reason: 'pulse 2 hold exclusion or macrophage cleanup/hold heartbeat failed',
          diff: `mac2=${JSON.stringify(mac2)} journal2=${JSON.stringify(journal2)} batch2=${JSON.stringify(batch2)} pregate2=${JSON.stringify(pregate2)} cases2=${JSON.stringify(cases2)}`,
        };
      }

      // Pulse 3 (T2 = T0 + 32m): disk health recovers (31000MB >= 30720MB) -> released, case resolved, host re-included
      const t2 = new Date(t0.getTime() + 32 * MIN_MS);
      diskAnswers = {
        'sim-hand-a': ans('sim-hand-a', 31000, {
          schema: 'hand-wt-age-receipt/1',
          at: t2.toISOString(),
          root: join(base, 'remote', 'sim-hand-a', 'hands'),
          apply: true,
          mode: 'normal',
          cutoff: new Date(t2.getTime() - 2 * DAY_MS).toISOString(),
          freeMbBefore: 9000,
          trees: 1,
          removed: ['/w/5'],
          salvaged: [],
          kept: {},
          caches: [],
          freeMbAfter: 31000,
          freedBytes: 22000 * 1024 * 1024,
        }),
        'sim-hand-b': ans('sim-hand-b', 80000, null),
        'sim-hand-c': ans('sim-hand-c', 80000, null),
      };
      runResidentPulse(makePulseDeps(t2));
      const snap3 = readPulseSnapshot(pulseRoot);
      const mac3 = snap3?.kpi.find((k) => k.agent === 'macrophage');
      const journal3 = readJournal(guardianHome, t2.getTime() - MIN_MS, t2.getTime() + MIN_MS).filter(
        (j) => j.action === 'hand-wt-age' && j.target === 'sim-hand-a',
      );
      const unnorm3 = unnormalizedCases(pulseRoot, t2);
      const cases3 = readCases(pulseRoot, 'guardian-macrophage').filter((c) => c.subject === 'sim-hand-a');

      // Next host-facts refresh clears reserved -> sim-hand-a returns to batch & pregate
      const t3 = new Date(t2.getTime() + 5 * MIN_MS);
      writeHostFacts(probes, t3, ledgerPath);
      const batch3 = scheduledFor('ta-launch', t3);
      const place3 = scheduledFor('hand-placement', t3);
      const pregate3 = scheduledFor('pregate', t3);
      ctx.recorder.event('phase-3c-recovery-heartbeat', { mac3, journal3, cases3, unnorm3, batch3, pregate3 });

      if (
        !mac3 ||
        mac3.ok !== true ||
        !mac3.value.includes('손 트리 지움 1') ||
        !mac3.value.includes('디스크 보류 0') ||
        journal3.length === 0 ||
        journal3[0]?.status !== 'acted' ||
        !journal3[0]?.what.includes('released') ||
        !journal3[0]?.what.includes('31000MB') ||
        cases3[0]?.state !== 'resolved' ||
        !unnorm3 ||
        unnorm3.ids.includes('hand-disk:sim-hand-a') ||
        batch3.join(',') !== 'sim-hand-a,sim-hand-b,sim-hand-c' ||
        place3.join(',') !== 'sim-hand-a,sim-hand-b,sim-hand-c' ||
        pregate3.join(',') !== 'sim-hand-a,sim-hand-b,sim-hand-c'
      ) {
        return {
          ok: false,
          reason: 'pulse 3 recovery heartbeat or host re-inclusion failed',
          diff: `mac3=${JSON.stringify(mac3)} journal3=${JSON.stringify(journal3)} cases3=${JSON.stringify(cases3)} batch3=${JSON.stringify(batch3)} pregate3=${JSON.stringify(pregate3)}`,
        };
      }

      ctx.recorder.event('simkit.metric', { name: 'normal_trees_removed', value: normalReceipt.removed.length, unit: 'count' });
      ctx.recorder.event('simkit.metric', { name: 'normal_dirty_salvaged', value: normalReceipt.salvaged.length, unit: 'count' });
      ctx.recorder.event('simkit.metric', { name: 'pressure_caches_pruned', value: pressureReceipt.caches.length, unit: 'count' });
      ctx.recorder.event('simkit.metric', { name: 'held_hosts_excluded', value: 3 - batch2.length, unit: 'count' });
      ctx.recorder.event('simkit.metric', { name: 'recovered_hosts_restored', value: batch3.length, unit: 'count' });

      return { ok: true };
    },
  },
];
