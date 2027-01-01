// ONE-WRITER-LAYS-THE-MIRROR (1 January): a small copy that was cut at the headquarters went on writing on the standby for up to an hour, and the
// next one wrote into the same folder beside it. The real script with a played ssh, whose far side has a process group of its own as with sshd:
// while one run lays the mirror another one is refused, a run whose caller is killed ends by itself, the good mirror stays, and the next run finishes.
import { Database } from 'bun:sqlite';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function runTwoWriters(root: string, script = resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh')) {
  const home = join(root, 'hq-home'), far = join(root, 'far-home'), bin = join(root, 'bin'), src = join(home, '.elanous');
  const standby = join(far, 'elanous-hq-standby'), mirror = join(far, '.elanous-hqstate-mirror'), slow = join(root, 'slow'), slowPid = join(root, 'slow.pid');
  for (const dir of [src, far, bin, join(home, 'elanous-hq/seat-state')]) mkdirSync(dir, { recursive: true });
  const base = (tag: string) => {
    const dir = join(standby, 't2', tag, 'elanous');
    mkdirSync(join(dir, 'loops'), { recursive: true });
    writeFileSync(join(dir, 'loops/base.json'), tag);
    const db = new Database(join(dir, 'loops/run.db')); db.exec('CREATE TABLE t (v); INSERT INTO t VALUES (1)'); db.close();
    rmSync(join(standby, 't2/latest'), { force: true }); symlinkSync(tag, join(standby, 't2/latest'));
  };
  const tool = (name: string, text: string) => writeFileSync(join(bin, name), text, { mode: 0o755 });
  tool('eln', '#!/bin/sh\necho "[]"\n');
  const real = spawnSync('bash', ['-c', 'type -P rsync'], { encoding: 'utf8' }).stdout.trim();
  tool('ssh', `#!/bin/bash\nshift 5\nexport HOME='${far}'\ncd "$HOME" || exit 1\nperl -e 'setpgrp(0, 0); exec @ARGV' bash -c "$*" <&0 &\nwait $!\n`);
  tool('rsync', `#!/bin/sh\ncase "$*" in */t2/*/elanous/\\ *) if [ -e '${slow}' ]; then echo $$ > '${slowPid}'; exec sleep 120; fi ;; esac\nexec '${real}' "$@"\n`);
  const env = (work: string, tag: string) => ({ ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, NODE_ENV: 'test', HQ_BACKUP_SUPERVISED: '1',
    HQ_FORCE_APPLY_MIRROR: '1', HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(home, 'elanous-hq'), HQ_BACKUP_PEER: 'host-b', HQ_BACKUP_LOCAL_MODE: '0',
    HQ_BACKUP_STANDBY_SEAT_STATE: '', HQ_BACKUP_WORK: join(root, work), HQ_BACKUP_LEDGER: join(root, work, 'LEDGER.tsv'), HQ_BACKUP_TAG: tag, CALLER_CHECK_SEC: '1', MIRROR_WAIT_SEC: '1' });
  const declare = (name: string) => writeFileSync(join(src, 'federation.yaml'), `version: 1 # ${name}\n`);
  const run = (work: string, tag: string) => {
    declare(tag);
    const r = spawnSync('bash', [script, 't1', '--event', 'manual'], { cwd: home, encoding: 'utf8', timeout: 60_000, env: env(work, tag) });
    return /mirror=(?:applied dbs=\d+\/\d+|REFUSED\([^)]*\))/u.exec(r.stdout + r.stderr)?.[0] ?? (r.stdout + r.stderr).slice(-400);
  };
  const shown = () => ['federation.yaml', 'loops/base.json'].map(name => existsSync(join(mirror, name)) ? readFileSync(join(mirror, name), 'utf8').trim() : null);
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const until = async (done: () => boolean) => {
    for (let n = 0; n < 300; n++) { if (done()) return true; await Bun.sleep(100); } // wait-reason: real processes start and end here
    return false;
  };

  base('one');
  const first = { said: run('work-a', 'first'), shown: shown() };
  base('two'); writeFileSync(slow, ''); declare('second');
  const second = spawn('bash', [script, 't1', '--event', 'manual'], { cwd: home, detached: true, stdio: 'ignore', env: env('work-a', 'second') });
  const laying = await until(() => existsSync(slowPid) && readFileSync(slowPid, 'utf8').trim() !== '');
  const pid = laying ? Number(readFileSync(slowPid, 'utf8')) : 0;
  const beside = run('work-b', 'third'), stillLaying = pid > 0 && alive(pid);
  if (second.pid) process.kill(-second.pid, 'SIGKILL');
  const ended = pid > 0 && await until(() => !alive(pid));
  if (pid > 0 && !ended) process.kill(pid, 'SIGKILL');
  const meanwhile = shown();
  rmSync(slow);
  return { first, laying, beside, stillLaying, ended, meanwhile, next: { said: run('work-b', 'fourth'), shown: shown() } };
}

export const twoWritersWanted: Awaited<ReturnType<typeof runTwoWriters>> = {
  first: { said: 'mirror=applied dbs=1/1', shown: ['version: 1 # first', 'one'] }, laying: true,
  beside: 'mirror=REFUSED(another run is laying it)', stillLaying: true, ended: true, meanwhile: ['version: 1 # first', 'one'],
  next: { said: 'mirror=applied dbs=1/1', shown: ['version: 1 # fourth', 'two'] },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-WRITER-LAYS-THE-MIRROR',
  title: 'One run at a time lays the standby mirror, and it ends with the copy that asked for it',
  async run(ctx) {
    const seen = await runTwoWriters(join(ctx.universeRoot, 'two-writers'));
    ctx.recorder.event('mirror-writers', seen);
    return Bun.deepEquals(seen, twoWritersWanted) ? { ok: true } : simWorldFailure(JSON.stringify(seen), 'two runs laid the mirror, or the standby was left without one');
  },
}];
