import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh');
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51573',
  title: 'T2 recovers a reaper killed before publishing its PID',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'corefix-51573');
    rmSync(root, { recursive: true, force: true });
    const src = join(root, 'src'), work = join(root, 'work'), state = join(work, 'state');
    const lock = join(state, 'copy.lock'), reap = join(state, 'copy.reap'), bin = join(root, 'bin');
    mkdirSync(src, { recursive: true }); mkdirSync(lock, { recursive: true }); mkdirSync(bin, { recursive: true });
    writeFileSync(join(src, 'data'), 'fixture data\n');
    const graph = join(root, 'graph.json');
    writeFileSync(graph, JSON.stringify([{ host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] }]));
    const env = { ...process.env, HOME: root, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work, HQ_BACKUP_STANDBY_ROOT: join(root, 'standby') };
    const failures: string[] = [];
    // U1: kill the actual shell precisely after mkdir returns, before its PID write.
    const dead = spawn('/bin/sleep', ['30']);
    const deadClosed = new Promise<void>(r => dead.on('close', () => r()));
    writeFileSync(join(lock, 'pid'), String(dead.pid)); dead.kill('SIGKILL'); await deadClosed;
    const marker = join(root, 'killed');
    writeFileSync(join(bin, 'mkdir'), `#!/bin/bash\n/bin/mkdir "$@" || exit $?\ncase "$*" in */copy.reap) touch '${marker}'; kill -KILL "$PPID";; esac\n`);
    chmodSync(join(bin, 'mkdir'), 0o755);
    const killed = spawnSync('/bin/bash', [script, 't2'], { env: { ...env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 10000 });
    const interrupted = existsSync(marker) && existsSync(reap) && !existsSync(join(reap, 'pid')) && killed.status !== 0;
    // Accelerate only the script's wall-clock deadline so broken main fails promptly.
    const clock = join(root, 'clock');
    writeFileSync(join(bin, 'date'), `#!/bin/bash\nif [ "$1" = +%s ]; then if [ -e '${clock}' ]; then echo 601; else touch '${clock}'; echo 0; fi; else exec /bin/date "$@"; fi\n`);
    chmodSync(join(bin, 'date'), 0o755);
    const timedEnv = { ...env, PATH: `${bin}:${process.env.PATH}` };
    // Do not kill the second reaper.
    rmSync(join(bin, 'mkdir'));
    const recovered = spawnSync('/bin/bash', [script, 't2'], { env: timedEnv, encoding: 'utf8', timeout: 10000 });
    const data = join(root, 'standby/t2/latest/elanous/data');
    const recoveredOK = recovered.status === 0 && !existsSync(reap) && existsSync(data) && readFileSync(data, 'utf8') === 'fixture data\n';
    if (!interrupted || !recoveredOK) failures.push(`U1: expected killed before PID and next real t2 copies data; observed interrupted=${interrupted} exit=${recovered.status} reap=${existsSync(reap)}`);
    // Keep an expected recovery failure from contaminating the independent cases.
    if (!recoveredOK) rmSync(reap, { recursive: true, force: true });
    // C1: live T1 holds the legacy copy lock as T2 starts; release it inside the window.
    rmSync(lock, { recursive: true, force: true }); mkdirSync(lock, { recursive: true });
    rmSync(data, { force: true });
    writeFileSync(join(lock, 'pid'), String(process.pid)); // Legacy T1 does not write a tier.
    const waiting = spawn('/bin/bash', [script, 't2'], { env, stdio: 'ignore' });
    const exit = new Promise<number | null>(r => waiting.on('close', r));
    await pause(1200);
    const waited = waiting.exitCode === null && existsSync(lock);
    rmSync(lock, { recursive: true, force: true });
    const waitedCode = await Promise.race([exit, pause(10000).then(() => { waiting.kill('SIGKILL'); return null; })]);
    const waitedCopy = existsSync(data) && readFileSync(data, 'utf8') === 'fixture data\n';
    if (!waited || waitedCode !== 0 || !waitedCopy || !recoveredOK) failures.push(`C1: expected wait then copy and recover interrupted reaper; observed waited=${waited} exit=${waitedCode} copied=${waitedCopy} recovery=${recovered.status}`);
    // A live reaper must remain protected even if its Python supervisor dies.
    mkdirSync(lock, { recursive: true });
    const owner = spawn('/bin/sleep', ['30']);
    const ownerClosed = new Promise<void>(r => owner.on('close', () => r()));
    writeFileSync(join(lock, 'pid'), String(owner.pid)); owner.kill('SIGKILL'); await ownerClosed;
    const stoppedMarker = join(root, 'stopped');
    writeFileSync(join(bin, 'mkdir'), `#!/bin/bash\n/bin/mkdir "$@" || exit $?\ncase "$*" in */copy.reap) echo "$PPID" > '${stoppedMarker}'; kill -STOP "$PPID";; esac\n`);
    chmodSync(join(bin, 'mkdir'), 0o755);
    const supervisor = spawn('/bin/bash', [script, 't1'], { env: { ...env, HQ_BACKUP_SUPERVISED: '1', PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
    const supervisorExit = new Promise<void>(r => supervisor.on('close', () => r()));
    const limit = Date.now() + 10000;
    while (!existsSync(stoppedMarker) && Date.now() < limit) await pause(50);
    const shellPid = existsSync(stoppedMarker) ? Number(readFileSync(stoppedMarker, 'utf8')) : 0;
    supervisor.kill('SIGKILL'); await supervisorExit;
    rmSync(join(bin, 'mkdir'));
    const contender = spawn('/bin/bash', [script, 't2'], { env, stdio: 'ignore' });
    const contenderExit = new Promise<number | null>(r => contender.on('close', r));
    await pause(1200);
    const protectedReaper = shellPid > 0 && contender.exitCode === null && existsSync(reap) && !existsSync(join(reap, 'pid'));
    if (shellPid) { try { process.kill(shellPid, 'SIGCONT'); } catch {} }
    const contenderCode = await Promise.race([contenderExit, pause(10000).then(() => { contender.kill('SIGKILL'); return null; })]);
    if (!protectedReaper || contenderCode !== 0) failures.push(`E1: expected live unpublished reaper protected after supervisor death and contender exit 0; observed protected=${protectedReaper} exit=${contenderCode}`);
    // E1: a live owner remains intact at the deadline, then ordinary T2 succeeds.
    mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, 'pid'), String(process.pid));
    rmSync(clock, { force: true });
    const timeout = spawnSync('/bin/bash', [script, 't2'], { env: timedEnv, encoding: 'utf8', timeout: 5000 });
    const intact = existsSync(join(lock, 'pid')) && readFileSync(join(lock, 'pid'), 'utf8') === String(process.pid);
    rmSync(lock, { recursive: true, force: true });
    const ordinary = spawnSync('/bin/bash', [script, 't2'], { env, encoding: 'utf8', timeout: 10000 });
    if (timeout.status !== 75 || !timeout.stderr.includes('copy lock wait timed out') || !intact || ordinary.status !== 0) failures.push(`E1: expected timeout 75 with live lock intact and ordinary exit 0; observed timeout=${timeout.status} reason=${timeout.stderr.includes('copy lock wait timed out')} intact=${intact} ordinary=${ordinary.status}`);
    ctx.recorder.event('backup.corefix-51573', { interrupted, recovery: recovered.status, waited, waitedCode, timeout: timeout.status, intact, ordinary: ordinary.status });
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
