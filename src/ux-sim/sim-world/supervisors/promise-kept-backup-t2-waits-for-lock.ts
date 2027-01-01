// PROMISE-KEPT-BACKUP-T2-WAITS-FOR-LOCK — The code does what BACKUP-T2-WAITS-FOR-LOCK promised
// Drives the shipped scripts/hq-survival-backup.sh entry point with a real T1 holding copy.lock (tier=t1)
// and verifies C1 (T2 waits inside its window and runs after release), E1 (existing BACKUP-T2-WAITS-FOR-LOCK
// checks hold and a live T1 lock is never removed on timeout), and U1 (T2 does not bypass copy.lock marked t1).
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as baseScenarios } from './backup-t2-waits-for-lock.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { waitWithScene } from '../wait-with-scene.js';

const script = resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh');
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-BACKUP-T2-WAITS-FOR-LOCK',
    title: 'The code does what BACKUP-T2-WAITS-FOR-LOCK promised',
    async run(ctx) {
      // E1: Everything that supervisors/BACKUP-T2-WAITS-FOR-LOCK checks today still holds.
      const baseScenario = baseScenarios.find(s => s.id === 'BACKUP-T2-WAITS-FOR-LOCK');
      if (!baseScenario) {
        return simWorldFailure('missing base scenario BACKUP-T2-WAITS-FOR-LOCK', 'missing BACKUP-T2-WAITS-FOR-LOCK');
      }
      const baseResult = await baseScenario.run(ctx);
      if (!baseResult.ok) return baseResult;

      // C1 + U1: Real T1 holds copy.lock (tier=t1) when T2 starts; T2 waits and copies only after T1 releases.
      const root = join(ctx.universeRoot, 'promise-kept-t2-waits-for-t1');
      rmSync(root, { recursive: true, force: true });
      const src = join(root, 'source');
      const work = join(root, 'work');
      const bin = join(root, 'bin');
      const graph = join(root, 'graph.json');
      mkdirSync(src, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(src, 'small'), 'small data\n');
      writeFileSync(join(src, 'large'), 'large data\n');
      writeFileSync(graph, JSON.stringify([
        { host: 'fixture', path: 'small', tags: ['backup', 't1', 'path'] },
        { host: 'fixture', path: 'large', tags: ['backup', 't2', 'path'] },
      ]));

      const realRsync = spawnSync('bash', ['-c', 'type -P rsync'], { encoding: 'utf8' }).stdout.trim();
      const t1Copying = join(root, 't1-copying');
      const t1Release = join(root, 't1-release');
      const t2Copying = join(root, 't2-copying');
      const rsyncShim = join(bin, 'rsync');
      writeFileSync(
        rsyncShim,
        `#!/bin/bash\ncase "$*" in\n  *"/t1/.incoming/"*) touch '${t1Copying}'; ${waitWithScene(`'${t1Release}'`)} ;;\n  *"/t2/.incoming/"*) touch '${t2Copying}' ;;\nesac\nexec '${realRsync}' "$@"\n`,
      );
      chmodSync(rsyncShim, 0o755);

      const env = {
        ...process.env,
        HOME: root,
        PATH: `${bin}:${process.env.PATH}`,
        HQ_BACKUP_SRC: src,
        HQ_BACKUP_HQ: join(root, 'hq'),
        HQ_BACKUP_GRAPH_FILE: graph,
        HQ_BACKUP_LOCAL_MODE: '1',
        HQ_BACKUP_WORK: work,
        HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'),
        HQ_BACKUP_MIRROR: join(root, 'mirror'),
      };

      const lockDir = join(work, 'state/copy.lock');
      const t1Proc = spawn('/bin/bash', [script, 't1'], { env, detached: true, stdio: 'ignore' });
      const t1Exit = new Promise<number | null>(resolve => t1Proc.on('close', resolve));
      let t2Proc: ReturnType<typeof spawn> | undefined;

      let t1HeldLock = false;
      let t2Waited = false;
      let t2SkippedConcurrentCopy = false;
      let liveT1LockPreserved = false;
      let timedOutOnT1 = false;
      let timeoutReportedReason = false;
      let timeoutPreservedLiveT1Lock = false;
      let t1ExitedZero = false;
      let t2ExitedZero = false;
      let t2CopiedAfterRelease = false;

      try {
        const readyDeadline = Date.now() + 10000;
        while (!existsSync(t1Copying) && Date.now() < readyDeadline && t1Proc.exitCode === null) await pause(50);

        const lockTier = existsSync(join(lockDir, 'tier')) ? readFileSync(join(lockDir, 'tier'), 'utf8').trim() : '';
        const lockPid = existsSync(join(lockDir, 'pid')) ? readFileSync(join(lockDir, 'pid'), 'utf8').trim() : '';
        t1HeldLock = existsSync(t1Copying) && lockTier === 't1' && /^[1-9][0-9]*$/.test(lockPid);

        // While T1 holds copy.lock (tier=t1) and no other T2 is running, a T2 whose waiting window expires exits 75 with a reason and leaves the live T1 lock intact.
        const clockBin = join(root, 'clock-bin');
        mkdirSync(clockBin, { recursive: true });
        const clockShim = join(clockBin, 'date');
        const clockMarker = join(root, 'clock-tick');
        writeFileSync(
          clockShim,
          `#!/bin/bash\nif [ "$1" = +%s ]; then\n  if [ -e '${clockMarker}' ]; then echo 601; else touch '${clockMarker}'; echo 0; fi\nelse exec /bin/date "$@"; fi\n`,
        );
        chmodSync(clockShim, 0o755);
        const timedT2 = spawnSync('/bin/bash', [script, 't2'], {
          env: { ...env, PATH: `${clockBin}:${env.PATH}` },
          encoding: 'utf8',
          timeout: 10000,
        });
        timedOutOnT1 = timedT2.status === 75;
        timeoutReportedReason = timedT2.stderr.includes('copy lock wait timed out after 600 seconds');
        timeoutPreservedLiveT1Lock =
          existsSync(join(lockDir, 'pid')) &&
          readFileSync(join(lockDir, 'pid'), 'utf8').trim() === lockPid &&
          readFileSync(join(lockDir, 'tier'), 'utf8').trim() === 't1' &&
          !existsSync(t2Copying);

        // Start real T2 while T1 holds copy.lock (tier=t1).
        t2Proc = spawn('/bin/bash', [script, 't2'], { env, detached: true, stdio: 'ignore' });
        const t2Exit = new Promise<number | null>(resolve => t2Proc!.on('close', resolve));
        await pause(1500);

        t2Waited = t2Proc.exitCode === null;
        t2SkippedConcurrentCopy = !existsSync(t2Copying) && !existsSync(join(root, 'standby/t2/latest/elanous/large'));
        liveT1LockPreserved = existsSync(join(lockDir, 'pid')) && readFileSync(join(lockDir, 'pid'), 'utf8').trim() === lockPid;

        // Release T1; T2 must now finish and copy.
        writeFileSync(t1Release, 'go');
        const [t1Code, t2Code] = await Promise.race([
          Promise.all([t1Exit, t2Exit]),
          pause(15000).then(() => [null, null]),
        ]);
        t1ExitedZero = t1Code === 0;
        t2ExitedZero = t2Code === 0;
        const standbyLarge = join(root, 'standby/t2/latest/elanous/large');
        t2CopiedAfterRelease =
          existsSync(t2Copying) &&
          existsSync(standbyLarge) &&
          readFileSync(standbyLarge, 'utf8') === 'large data\n';
      } finally {
        if (t1Proc.exitCode === null && t1Proc.pid) { try { process.kill(-t1Proc.pid, 'SIGKILL'); } catch {} }
        if (t2Proc?.exitCode === null && t2Proc.pid) { try { process.kill(-t2Proc.pid, 'SIGKILL'); } catch {} }
      }

      const seen = {
        t1HeldLock,
        t2Waited,
        t2SkippedConcurrentCopy,
        liveT1LockPreserved,
        timedOutOnT1,
        timeoutReportedReason,
        timeoutPreservedLiveT1Lock,
        t1ExitedZero,
        t2ExitedZero,
        t2CopiedAfterRelease,
      };
      const expected = {
        t1HeldLock: true,
        t2Waited: true,
        t2SkippedConcurrentCopy: true,
        liveT1LockPreserved: true,
        timedOutOnT1: true,
        timeoutReportedReason: true,
        timeoutPreservedLiveT1Lock: true,
        t1ExitedZero: true,
        t2ExitedZero: true,
        t2CopiedAfterRelease: true,
      };

      ctx.recorder.event('promise-kept.backup-t2-waits-for-lock', seen);
      return JSON.stringify(seen) === JSON.stringify(expected)
        ? { ok: true }
        : simWorldFailure('T2 did not wait for live T1 copy lock', JSON.stringify({ seen, expected }));
    },
  },
];
