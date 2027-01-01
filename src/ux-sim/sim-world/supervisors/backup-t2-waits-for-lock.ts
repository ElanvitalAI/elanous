// Exercise the actual backup entry point with a synthetic local standby and copy-lock owner.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { waitWithScene } from '../wait-with-scene.js';

const script = resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh');
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BACKUP-T2-WAITS-FOR-LOCK',
  title: 'T2 waits for a live copy lock and reports its deadline',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'backup-lock');
    rmSync(root, { recursive: true, force: true });
    const src = join(root, 'source'); const work = join(root, 'work');
    const lock = join(work, 'state/copy.lock'); const graph = join(root, 'graph.json');
    mkdirSync(src, { recursive: true }); mkdirSync(lock, { recursive: true });
    writeFileSync(join(src, 'data'), 'fixture data\n');
    writeFileSync(graph, JSON.stringify([{ host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] }]));
    const env = { ...process.env, HOME: root, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work, HQ_BACKUP_STANDBY_ROOT: join(root, 'standby') };
    const holder = spawn('/bin/sleep', ['30']);
    writeFileSync(join(lock, 'pid'), String(holder.pid));
    const child = spawn('/bin/bash', [script, 't2'], { env });
    let stderr = ''; child.stderr.on('data', b => { stderr += String(b); });
    const exit = new Promise<number | null>(resolve => child.on('close', resolve));
    try {
      await pause(1000);
      const waited = child.exitCode === null && existsSync(join(lock, 'pid'));
      holder.kill();
      rmSync(lock, { recursive: true, force: true });
      const code = await Promise.race([exit, pause(15000).then(() => { child.kill('SIGKILL'); return null; })]);
      const dataPath = join(root, 'standby/t2/latest/elanous/data');
      const copied = existsSync(dataPath) ? readFileSync(dataPath, 'utf8') : '';
      const repeated = spawnSync('/bin/bash', [script, 't2'], { env, encoding: 'utf8', timeout: 15000 });
      // Simulate an interrupted owner leaving its lock, then race two real T2 processes.
      const interrupted = spawn('/bin/sleep', ['30']);
      mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, 'pid'), String(interrupted.pid));
      const stopped = new Promise<void>(resolve => interrupted.on('close', () => resolve()));
      interrupted.kill('SIGKILL'); await stopped;
      const racers = [0, 1].map(() => spawn('/bin/bash', [script, 't2'], { env, stdio: 'ignore' }));
      const raceCodes = await Promise.all(racers.map(p => new Promise<number | null>(resolve => {
        const timer = setTimeout(() => { p.kill('SIGKILL'); resolve(null); }, 15000);
        p.on('close', code => { clearTimeout(timer); resolve(code); });
      })));
      const ledger = existsSync(join(work, 'LEDGER.tsv')) ? readFileSync(join(work, 'LEDGER.tsv'), 'utf8') : '';
      const successes = ledger.split('\n').filter(line => line.includes('\tt2\tOK\t')).length;
      // A fake clock advances past the 10-minute window; the lock remains live throughout.
      mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, 'pid'), String(process.pid));
      const bin = join(root, 'bin'); mkdirSync(bin);
      const clock = join(bin, 'date');
      writeFileSync(clock, `#!/bin/bash\nif [ "$1" = +%s ]; then\n  f='${join(root, 'clock')}'; if [ -e "$f" ]; then echo 601; else touch "$f"; echo 0; fi\nelse exec /bin/date "$@"; fi\n`); chmodSync(clock, 0o755);
      const timedEnv = { ...env, PATH: `${bin}:${process.env.PATH}` };
      const timed = spawnSync('/bin/bash', [script, 't2'], { env: timedEnv, encoding: 'utf8', timeout: 5000 });
      const liveLockIntact = existsSync(join(lock, 'pid')) && readFileSync(join(lock, 'pid'), 'utf8') === String(process.pid);
      const invalidOwners = ['', 'unknown', '0', '12broken'].map(owner => {
        rmSync(join(root, 'clock'), { force: true });
        mkdirSync(lock, { recursive: true });
        writeFileSync(join(lock, 'pid'), owner);
        const result = spawnSync('/bin/bash', [script, 't2'], { env: timedEnv, encoding: 'utf8', timeout: 5000 });
        return result.status === 75 && result.stderr.includes('copy lock wait timed out') && existsSync(join(lock, 'pid')) && readFileSync(join(lock, 'pid'), 'utf8') === owner;
      });
      writeFileSync(clock, '#!/bin/bash\nif [ "$1" = +%s ]; then echo unknown; else exec /bin/date "$@"; fi\n');
      const badClock = spawnSync('/bin/bash', [script, 't2'], { env: timedEnv, encoding: 'utf8', timeout: 5000 });
      // Force-kill a reaper holding copy.reap before rmdir, then verify subsequent T2 recovers cleanly.
      const reapOwner = spawn('/bin/sleep', ['30']);
      mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, 'pid'), String(reapOwner.pid));
      const reapOwnerStopped = new Promise<void>(resolve => reapOwner.on('close', () => resolve()));
      reapOwner.kill('SIGKILL'); await reapOwnerStopped;
      const reaperBin = join(root, 'reaper-bin'); mkdirSync(reaperBin, { recursive: true });
      const pausedFile = join(root, 'reaper-paused');
      const rmShim = join(reaperBin, 'rm');
      writeFileSync(rmShim, `#!/bin/bash\nfor arg in "$@"; do\n  case "$arg" in\n    */copy.lock) touch '${pausedFile}'; exec /bin/sleep 30 ;;\n  esac\ndone\nexec /bin/rm "$@"\n`);
      chmodSync(rmShim, 0o755);
      const reaper = spawn('/bin/bash', [script, 't2'], { env: { ...env, PATH: `${reaperBin}:${process.env.PATH}` }, detached: true, stdio: 'ignore' });
      const reaperClosed = new Promise<void>(resolve => reaper.on('close', () => resolve()));
      const deadline = Date.now() + 10000;
      while (!existsSync(pausedFile) && Date.now() < deadline) await pause(50);
      const reapDir = join(work, 'state/copy.reap');
      const reaperLeftDir = existsSync(pausedFile) && existsSync(reapDir);
      if (reaper.pid) { try { process.kill(-reaper.pid, 'SIGKILL'); } catch {} }
      await reaperClosed;
      const afterReaper = spawnSync('/bin/bash', [script, 't2'], { env, encoding: 'utf8', timeout: 10000 });
      const reapRecovered = afterReaper.status === 0 && !existsSync(reapDir);
      // Real T1 holds copy.lock with tier=t1 while T2 starts; T2 must wait and copy only after T1 releases.
      const t1Root = join(root, 'real-t1');
      const t1Src = join(t1Root, 'source'); const t1Work = join(t1Root, 'work');
      const t1Graph = join(t1Root, 'graph.json'); const t1Bin = join(t1Root, 'bin');
      mkdirSync(t1Src, { recursive: true }); mkdirSync(t1Bin, { recursive: true });
      writeFileSync(join(t1Src, 'small'), 'small data\n');
      writeFileSync(join(t1Src, 'data'), 'fixture data\n');
      writeFileSync(t1Graph, JSON.stringify([
        { host: 'fixture', path: 'small', tags: ['backup', 't1', 'path'] },
        { host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] },
      ]));
      const realRsync = spawnSync('bash', ['-c', 'type -P rsync'], { encoding: 'utf8' }).stdout.trim();
      const t1Copying = join(t1Root, 't1-copying');
      const t1Release = join(t1Root, 't1-release');
      const t2Copying = join(t1Root, 't2-copying');
      const t1Rsync = join(t1Bin, 'rsync');
      writeFileSync(t1Rsync, `#!/bin/bash\ncase "$*" in\n  *"/t1/.incoming/"*) touch '${t1Copying}'; ${waitWithScene(`'${t1Release}'`)} ;;\n  *"/t2/.incoming/"*) touch '${t2Copying}' ;;\nesac\nexec '${realRsync}' "$@"\n`);
      chmodSync(t1Rsync, 0o755);
      const t1Env = { ...env, HOME: t1Root, PATH: `${t1Bin}:${process.env.PATH}`, HQ_BACKUP_SRC: t1Src, HQ_BACKUP_HQ: join(t1Root, 'hq'), HQ_BACKUP_GRAPH_FILE: t1Graph, HQ_BACKUP_WORK: t1Work, HQ_BACKUP_STANDBY_ROOT: join(t1Root, 'standby'), HQ_BACKUP_MIRROR: join(t1Root, 'mirror') };
      const t1Proc = spawn('/bin/bash', [script, 't1'], { env: t1Env, detached: true, stdio: 'ignore' });
      const t1Exit = new Promise<number | null>(resolve => t1Proc.on('close', resolve));
      let t2Proc: ReturnType<typeof spawn> | undefined;
      let t2WaitedForT1 = false;
      let t2CopiedAfterT1 = false;
      try {
        const t1ReadyDeadline = Date.now() + 10000;
        while (!existsSync(t1Copying) && Date.now() < t1ReadyDeadline && t1Proc.exitCode === null) await pause(50);
        const t1HeldLock = existsSync(t1Copying) && existsSync(join(t1Work, 'state/copy.lock/tier')) && readFileSync(join(t1Work, 'state/copy.lock/tier'), 'utf8').trim() === 't1';
        t2Proc = spawn('/bin/bash', [script, 't2'], { env: t1Env, detached: true, stdio: 'ignore' });
        const t2Exit = new Promise<number | null>(resolve => t2Proc!.on('close', resolve));
        await pause(1500);
        t2WaitedForT1 = t1HeldLock && t2Proc.exitCode === null && !existsSync(t2Copying) && existsSync(join(t1Work, 'state/copy.lock/pid'));
        writeFileSync(t1Release, 'go');
        const [t1Code, t2Code] = await Promise.race([
          Promise.all([t1Exit, t2Exit]),
          pause(15000).then(() => [null, null]),
        ]);
        const t2StandbyData = join(t1Root, 'standby/t2/latest/elanous/data');
        t2CopiedAfterT1 = t1Code === 0 && t2Code === 0 && existsSync(t2Copying) && existsSync(t2StandbyData) && readFileSync(t2StandbyData, 'utf8') === 'fixture data\n';
      } finally {
        if (t1Proc.exitCode === null && t1Proc.pid) { try { process.kill(-t1Proc.pid, 'SIGKILL'); } catch {} }
        if (t2Proc?.exitCode === null && t2Proc.pid) { try { process.kill(-t2Proc.pid, 'SIGKILL'); } catch {} }
      }
      const seen = { waited, code, copied, repeated: repeated.status, raceCodes, successes, timeout: timed.status, reason: timed.stderr.includes('copy lock wait timed out'), liveLockIntact, invalidOwners, badClock: badClock.status, clockReason: badClock.stderr.includes('backup clock unavailable'), reaperLeftDir, reapRecovered, t2WaitedForT1, t2CopiedAfterT1 };
      const expected = { waited: true, code: 0, copied: 'fixture data\n', repeated: 0, raceCodes: [0, 0], successes: 4, timeout: 75, reason: true, liveLockIntact: true, invalidOwners: [true, true, true, true], badClock: 1, clockReason: true, reaperLeftDir: true, reapRecovered: true, t2WaitedForT1: true, t2CopiedAfterT1: true };
      ctx.recorder.event('backup.lock.evidence', { ...seen, stderr });
      return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'copy lock evidence', diff: JSON.stringify({ seen, expected, stderr }) };
    } finally { holder.kill(); child.kill(); }
  },
}, {
  id: 'GOAL-LAND-REPAIR-51573-PROOF',
  title: 'A stopped recovery owner cannot be displaced',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'backup-stopped-reaper');
    const src = join(root, 'source'); const work = join(root, 'work');
    const state = join(work, 'state'); const graph = join(root, 'graph.json');
    mkdirSync(src, { recursive: true }); mkdirSync(state, { recursive: true });
    writeFileSync(join(src, 'data'), 'fixture data\n');
    writeFileSync(graph, JSON.stringify([{ host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] }]));
    const env = { ...process.env, HOME: root, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work, HQ_BACKUP_STANDBY_ROOT: join(root, 'standby') };
    const bin = join(root, 'bin'); mkdirSync(bin);
    const marker = join(root, 'paused');
    const results: boolean[] = [];
    for (const target of ['before-owner-record', 'after-owner-record']) {
      const lock = join(state, 'copy.lock'); const reap = join(state, 'copy.reap');
      rmSync(lock, { recursive: true, force: true }); rmSync(reap, { recursive: true, force: true });
      rmSync(join(state, 'copy.reap.gc'), { recursive: true, force: true }); rmSync(marker, { force: true });
      const dead = spawn('/bin/sleep', ['30']);
      const deadClosed = new Promise<void>(resolve => dead.on('close', () => resolve()));
      dead.kill('SIGKILL'); await deadClosed;
      mkdirSync(lock); writeFileSync(join(lock, 'pid'), String(dead.pid));
      const shim = join(bin, target === 'before-owner-record' ? 'mkdir' : 'cat');
      if (target === 'before-owner-record') {
        writeFileSync(shim, `#!/bin/bash\n/bin/mkdir "$@" || exit $?\ncase "$*" in *'/copy.reap') echo "$PPID" > '${marker}'; kill -STOP "$PPID" ;; esac\n`);
      } else {
        writeFileSync(shim, `#!/bin/bash\ncase "$*" in *'/copy.lock/pid') if [ -f '${reap}/pid' ] && [ ! -f '${marker}' ]; then echo "$PPID" > '${marker}'; kill -STOP "$PPID"; fi ;; esac\nexec /bin/cat "$@"\n`);
      }
      chmodSync(shim, 0o755);
      const holder = spawn('/bin/bash', [script, 't2'], { env: { ...env, PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
      const holderExit = new Promise<number | null>(resolve => holder.on('close', resolve));
      let contender: ReturnType<typeof spawn> | undefined;
      try {
        const deadline = Date.now() + 10000;
        while (!existsSync(marker) && Date.now() < deadline && holder.exitCode === null) await pause(50);
        const paused = existsSync(marker);
        await pause(3100);
        contender = spawn('/bin/bash', [script, 't2'], { env, stdio: 'ignore' });
        const contenderExit = new Promise<number | null>(resolve => contender!.on('close', resolve));
        await pause(3100);
        const protectedOwner = paused && holder.exitCode === null && contender.exitCode === null && existsSync(reap) && (target !== 'after-owner-record' || existsSync(join(reap, 'pid')));
        if (paused) process.kill(Number(readFileSync(marker, 'utf8')), 'SIGCONT');
        const completed = await Promise.race([Promise.all([holderExit, contenderExit]), pause(15000).then(() => [null, null])]);
        results.push(protectedOwner && completed[0] === 0 && completed[1] === 0);
      } finally {
        if (existsSync(marker)) { try { process.kill(Number(readFileSync(marker, 'utf8')), 'SIGCONT'); } catch {} }
        holder.kill('SIGCONT'); holder.kill('SIGKILL'); contender?.kill('SIGKILL');
        rmSync(shim, { force: true });
      }
    }
    const blockedWork = join(root, 'unreadable-work');
    mkdirSync(join(blockedWork, 'state/copy.advisory.lock'), { recursive: true });
    const blocked = spawnSync('/bin/bash', [script, 't2'], { env: { ...env, HQ_BACKUP_WORK: blockedWork }, encoding: 'utf8', timeout: 10000 });
    const lockError = blocked.status === 1 && blocked.stderr.includes('copy lock unavailable') && !existsSync(join(blockedWork, 'LEDGER.tsv'));
    ctx.recorder.event('backup.stopped-reaper.evidence', { results, lockError });
    return results.every(Boolean) && lockError ? { ok: true } : { ok: false, reason: 'stopped recovery owner displaced or lock error ignored', diff: JSON.stringify({ results, lockError, status: blocked.status, stderr: blocked.stderr }) };
  },
}];
