import { existsSync, fstatSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { actsPath, runActDoor } from '../../../kit/elan-organ/act-doors.js';
import { tryAdvisoryFileLock, type WindowsLockKernel } from '../../../storage/advisory-file-lock.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const door = { id: 'close', door: 'close', perHourMax: 20, undo: 'reopen', verify: 'probe:door-ran:close#<cell>' };
const now = new Date('2026-12-23T12:00:00Z');
const lines = (p: string) => existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).length : 0;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-ACT-DOORS-ALWAYS-BUSY',
  title: 'Windows kernel lock and real process death protect the act door',
  async run(ctx) {
    const root = join(ctx.universeRoot, `win-${ctx.seed}`);
    let held = false, forced = 0, nextHandle = 0n, calls = 0;
    const count = (): number => calls;
    const handles = new Set<bigint>();
    const kernel: WindowsLockKernel = {
      create() {
        if (forced) return { error: forced };
        if (held) return { error: 32 };
        held = true; const handle = ++nextHandle; handles.add(handle); return { handle };
      },
      close(handle) { if (handles.delete(handle)) held = false; },
    };
    const lockOptions = { platform: 'win32' as const, kernel };
    const base = { stateRoot: root, organ: 'tc', door, now, lockOptions };
    const item = (id: string) => [{ id, why: 'simulation', version: '0.4.26' }];
    let busy = false;
    const first = runActDoor({ ...base, items: item('one'), port: { run() {
      calls++;
      busy = !!runActDoor({ ...base, items: item('contender'), port: { run() { calls++; return true; } } }).busy;
      return true;
    } } });
    if (first.acted.length !== 1 || !busy || count() !== 1 || lines(actsPath(root, 'tc')) !== 1) return simWorldFailure('played Windows first act, contention, or ledger failed');
    const file = join(root, 'elan', 'organs', 'tc', '.close.lock');
    const dead = tryAdvisoryFileLock(file, lockOptions);
    if (!dead || fstatSync(dead.fd).ino !== statSync(file).ino) return simWorldFailure('holder or real lock-file descriptor missing');
    const blocked = runActDoor({ ...base, items: item('blocked'), port: { run() { calls++; return true; } } });
    if (!blocked.busy) return simWorldFailure('live holder did not block the door');
    for (const handle of [...handles]) kernel.close(handle); // the kernel closes the dead process's handle
    const after = runActDoor({ ...base, items: item('after-death'), port: { run() { calls++; return true; } } });
    dead();
    if (after.acted.length !== 1 || count() !== 2 || lines(actsPath(root, 'tc')) !== 2) return simWorldFailure('door did not recover after kernel closed holder');
    forced = 33;
    if (!runActDoor({ ...base, items: item('locked'), port: { run() { calls++; return true; } } }).busy) return simWorldFailure('lock violation 33 was not busy');
    forced = 12345;
    const error = runActDoor({ ...base, items: item('error'), port: { run() { calls++; return true; } } });
    if (!error.busy || !error.lockError?.includes('12345') || count() !== 2 || lines(actsPath(root, 'tc')) !== 2) return simWorldFailure('unknown kernel error did not fail closed with its number');

    const realRoot = join(ctx.universeRoot, `real-${ctx.seed}`);
    const module = resolve(import.meta.dir, '../../../kit/elan-organ/act-doors.ts');
    const script = `import {runActDoor} from ${JSON.stringify(module)};
      const [root,mode]=process.argv.slice(1);
      const result=runActDoor({stateRoot:root,organ:'tc',door:${JSON.stringify(door)},now:new Date(${JSON.stringify(now.toISOString())}),items:[{id:mode,why:'scene',version:'0.4.26'}],port:{run(){if(mode==='holder'){console.log('HELD'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000)} return true}}});
      console.log(JSON.stringify({busy:!!result.busy,acted:result.acted.length}));`;
    const spawn = (mode: string) => Bun.spawn([process.execPath, '-e', script, realRoot, mode], { stdout: 'pipe', stderr: 'pipe' });
    const holder = spawn('holder');
    try {
      const reader = holder.stdout.getReader();
      const ready = await Promise.race([reader.read(), Bun.sleep(10000).then(() => { throw new Error('holder timed out'); })]);
      if (!new TextDecoder().decode(ready.value).includes('HELD')) return simWorldFailure('real holder did not enter its act');
      const competitor = spawn('competitor');
      const out = await new Response(competitor.stdout).text();
      if (await competitor.exited !== 0 || !out.includes('"busy":true')) return simWorldFailure(`real contender not busy: ${out} ${await new Response(competitor.stderr).text()}`);
      // The former implementation uses flock on this exact inode; it must see the new holder too.
      const oldScript = `import {openSync} from 'node:fs'; import {dlopen,FFIType} from 'bun:ffi';
        const lib=dlopen(process.platform==='darwin'?'/usr/lib/libSystem.B.dylib':'libc.so.6',{flock:{args:[FFIType.i32,FFIType.i32],returns:FFIType.i32}});
        console.log(lib.symbols.flock(openSync(process.argv[1],'a'),6));`;
      const old = Bun.spawn([process.execPath, '-e', oldScript, join(realRoot, 'elan', 'organs', 'tc', '.close.lock')], { stdout: 'pipe', stderr: 'pipe' });
      const oldOut = (await new Response(old.stdout).text()).trim();
      if (await old.exited !== 0 || oldOut !== '-1') return simWorldFailure(`old flock did not see new holder: ${oldOut} ${await new Response(old.stderr).text()}`);
      holder.kill('SIGKILL'); await holder.exited;
      const successor = spawn('successor');
      const next = await new Response(successor.stdout).text();
      if (await successor.exited !== 0 || !next.includes('"acted":1') || lines(actsPath(realRoot, 'tc')) !== 1) return simWorldFailure(`real successor failed: ${next} ${await new Response(successor.stderr).text()}`);
    } finally { holder.kill(); }
    ctx.recorder.event('windows-act-lock', { played: 'green', realProcesses: 'green', unknownError: 12345 });
    return { ok: true };
  },
}];
