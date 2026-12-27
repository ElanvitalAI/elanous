import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { compactForLog } from '../../../debug/log.js';
import type { SimWorldScenario } from '../types.js';
import { measureSessionLockTurn } from './session-lock-turn-proof.js';

// The OS unlink boundary fails once with EACCES; the real lock and recovery
// run in a child process, which isolates the injected fault and log observation.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SESSION-LOCK-OWN-LEAK',
  title: 'A failed removal is logged and the next save recovers without stealing a worker lock',
  async run(ctx) {
    const errors: string[] = [];
    const root = join(ctx.universeRoot, 'own-leak');
    mkdirSync(root, { recursive: true });
    const arm = join(root, 'arm-unlink-fault');
    const preload = join(root, 'os-fault.cjs');
    writeFileSync(preload, `const fs = require('node:fs'); const original = fs.unlinkSync; let failed = false; fs.unlinkSync = function(path, ...args) { if (!failed && typeof path === 'string' && path.endsWith('.jsonl.lock') && fs.existsSync(${JSON.stringify(arm)})) { failed = true; throw Object.assign(new Error('simulated unlink EACCES'), {code:'EACCES'}); } return original.call(fs, path, ...args); }; require('node:module').syncBuiltinESMExports();`);
    const sessionModule = resolve(import.meta.dir, '../../../session/index.ts');
    const lockModule = resolve(import.meta.dir, '../../../session/session-lock.ts');
    const debugModule = resolve(import.meta.dir, '../../../debug/log.ts');
    const worker = `import { parentPort, workerData } from 'node:worker_threads'; import { acquireSessionLock } from ${JSON.stringify(lockModule)}; const h = acquireSessionLock(workerData.id, workerData.root); parentPort.postMessage('held'); parentPort.once('message', () => { h.release(); parentPort.postMessage('released'); });`;
    const script = `
      import { existsSync, readFileSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { Worker } from 'node:worker_threads';
      import { createSession, appendMessage, loadSession, withSessionLockDefaults } from ${JSON.stringify(sessionModule)};
      import { acquireSessionLock, sessionLockPath, SessionLockTimeoutError } from ${JSON.stringify(lockModule)};
      import { debug } from ${JSON.stringify(debugModule)};
      const root = ${JSON.stringify(root)};
      const s = createSession({ title:'own leak' }, root), path = sessionLockPath(s.id, root);
      const original = debug.log.bind(debug), logs = [];
      debug.log = (...args) => { logs.push(args); return original(...args); };
      const h = acquireSessionLock(s.id, root);
      writeFileSync(${JSON.stringify(arm)}, '');
      h.release();
      const leaked = existsSync(path);
      withSessionLockDefaults({timeoutMs:500,retryMs:10}, () => appendMessage(s.id, {role:'user',content:'next save',ts:new Date().toISOString()}, root));
      const saved = loadSession(s.id, root)?.messages.find(m => m.content === 'next save')?.content;
      const logged = logs.some(a => a[0] === 'session.lock' && a[1] === 'remove-failed' && a[2]?.path === path && a[2]?.stage === 'release' && a[2]?.code === 'EACCES');
      const workerPath = join(root, 'holder.ts'); writeFileSync(workerPath, ${JSON.stringify(worker)});
      const w = new Worker(workerPath, {workerData:{id:s.id, root}});
      await new Promise((ok, fail) => { w.once('message', ok); w.once('error', fail); });
      const before = readFileSync(path, 'utf8');
      let refused = false;
      try { acquireSessionLock(s.id, root, {timeoutMs:100,retryMs:10}); } catch(e) { refused = e instanceof SessionLockTimeoutError; }
      const unchanged = readFileSync(path, 'utf8') === before;
      w.postMessage('release'); await new Promise((ok, fail) => { w.once('message', ok); w.once('error', fail); }); await w.terminate();
      console.log(JSON.stringify({leaked,saved,logged,refused,unchanged}));
    `;
    // E1: the shipped session-fork CLI must copy the second message even when
    // removing its own lock after the first message failed. The messages below
    // are input to the parent session; only the CLI can create the fork.
    const state = join(root, 'cli-state');
    const cliEnv = { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const seedScript = `import { createSession, appendMessage } from ${JSON.stringify(sessionModule)};
      const s = createSession({ title: 'fork input' });
      appendMessage(s.id, {role:'user',content:'first input',ts:'2026-01-01T00:00:00Z'});
      appendMessage(s.id, {role:'assistant',content:'second input',ts:'2026-01-01T00:00:01Z'});
      console.log(s.id);`;
    const seeded = Bun.spawnSync([process.execPath, '-e', seedScript], { env: cliEnv, timeout: 15_000 });
    if (seeded.exitCode !== 0) return { ok: false, diff: `E1 seed: expected exit 0, observed ${seeded.exitCode}: ${seeded.stderr.toString().replaceAll('\n', ' | ')}` };
    const sourceId = seeded.stdout.toString().trim();
    const cliFault = join(root, 'cli-fault.cjs');
    const faultHit = join(root, 'cli-fault-hit');
    writeFileSync(cliFault, `const fs = require('node:fs'); const original = fs.unlinkSync; let failed = false; fs.unlinkSync = function(path, ...args) { if (!failed && typeof path === 'string' && path.endsWith('.jsonl.lock')) { failed = true; fs.writeFileSync(${JSON.stringify(faultHit)}, path); throw Object.assign(new Error('simulated unlink EACCES'), {code:'EACCES'}); } return original.call(fs, path, ...args); }; require('node:module').syncBuiltinESMExports();`);
    const fork = spawnElanousSync(['session', 'fork', sourceId], { stateDir: state, env: { ...cliEnv, BUN_OPTIONS: `--preload ${cliFault}` }, timeout: 20_000 });
    if (fork.status !== 0) {
      const stderr = fork.stderr.toString();
      errors.push(`whole result: expected fork exit 0, observed ${fork.status}: ${stderr.match(/timed out after[^\n]*/)?.[0] ?? stderr.replaceAll('\n', ' | ')}`);
    }
    const inspectScript = `import { listSessions, loadSession } from ${JSON.stringify(sessionModule)};
      const fork = listSessions().find(s => s.forkedFromId === ${JSON.stringify(sourceId)});
      console.log(JSON.stringify(fork ? loadSession(fork.id)?.messages.map(m => [m.role,m.content]) : null));`;
    const inspected = Bun.spawnSync([process.execPath, '-e', inspectScript], { env: cliEnv, timeout: 15_000 });
    const expected = JSON.stringify([['user', 'first input'], ['assistant', 'second input']]);
    if (inspected.exitCode !== 0 || inspected.stdout.toString().trim() !== expected || !existsSync(faultHit)) {
      errors.push(`whole result: expected fork messages ${expected} and one unlink fault, observed ${inspected.stdout.toString().trim()} and fault=${existsSync(faultHit)}: ${inspected.stderr.toString()}`);
    }
    // U1: a separate CLI fork performs recovery and then encounters a real
    // worker-owned lock in the same process. The preload only models the OS
    // failure and schedules the worker; the worker uses the product lock API.
    const uState = join(root, 'cli-worker-state');
    const uEnv = { ...process.env, ELANOUS_STATE_DIR: uState, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const uSeed = seedScript.replace('console.log(s.id);', `appendMessage(s.id, {role:'user',content:'third input',ts:'2026-01-01T00:00:02Z'}); console.log(s.id);`);
    const uSeeded = Bun.spawnSync([process.execPath, '-e', uSeed], { env: uEnv, timeout: 15_000 });
    if (uSeeded.exitCode !== 0) return { ok: false, diff: `U1 seed: expected exit 0, observed ${uSeeded.exitCode}: ${uSeeded.stderr.toString().replaceAll('\n', ' | ')}` };
    const uSource = uSeeded.stdout.toString().trim();
    const uLog = join(root, 'cli-log.json');
    const uObservation = join(root, 'worker-observation.json');
    const uWorker = join(root, 'cli-holder.ts');
    writeFileSync(uWorker, `
      import { workerData } from 'node:worker_threads';
      import { acquireSessionLock } from ${JSON.stringify(lockModule)};
      const sync = new Int32Array(workerData.sync);
      const h = acquireSessionLock(workerData.id, workerData.root);
      Atomics.store(sync, 0, 1); Atomics.notify(sync, 0);
      Atomics.wait(sync, 0, 1, 30000);
      h.release();
    `);
    const uPreload = join(root, 'cli-worker-preload.ts');
    writeFileSync(uPreload, `
      import fs from 'node:fs';
      import { dirname, basename } from 'node:path';
      import { Worker } from 'node:worker_threads';
      import { syncBuiltinESMExports } from 'node:module';
      import { debug } from ${JSON.stringify(debugModule)};
      debug.registerSink({ name:'scene-observer', emit(rec) { if (rec.category === 'session.lock' && rec.event === 'remove-failed') fs.writeFileSync(${JSON.stringify(uLog)}, JSON.stringify(rec)); } });
      const original = fs.unlinkSync; let failed = false, target = '', removed = 0;
      fs.unlinkSync = function(path, ...args) {
        if (!failed && typeof path === 'string' && path.endsWith('.jsonl.lock')) {
          failed = true; target = path;
          throw Object.assign(new Error('simulated unlink EACCES'), {code:'EACCES'});
        }
        const result = original.call(fs, path, ...args);
        if (path === target && ++removed === 2) {
          const sync = new SharedArrayBuffer(4), signal = new Int32Array(sync);
          const holder = new Worker(${JSON.stringify(uWorker)}, {workerData:{sync, id:basename(target).replace(/\\.jsonl\\.lock$/, ''), root:dirname(target)}, env:{...process.env, BUN_OPTIONS:''}});
          holder.unref();
          if (Atomics.wait(signal, 0, 0, 5000) === 'timed-out') throw new Error('worker did not acquire lock');
          const before = fs.readFileSync(target, 'utf8');
          process.on('exit', () => { let after = null; try { after = fs.readFileSync(target, 'utf8'); } catch {} fs.writeFileSync(${JSON.stringify(uObservation)}, JSON.stringify({path:target, before, after})); });
        }
        return result;
      };
      syncBuiltinESMExports();
    `);
    const uFork = spawnElanousSync(['session', 'fork', uSource], { stateDir: uState, env: { ...uEnv, BUN_OPTIONS: `--preload ${uPreload}` }, timeout: 25_000 });
    const uStderr = uFork.stderr.toString();
    if (uFork.status === 0 || !uStderr.includes('timed out after 10000ms acquiring session lock')) errors.push(`whole result: expected nonzero CLI exit and lock timeout, observed exit ${uFork.status}: ${uStderr.replaceAll('\n', ' | ')}`);
    let uObserved: { path: string; before: string; after: string | null } | null = null;
    try { uObserved = JSON.parse(readFileSync(uObservation, 'utf8')); } catch {}
    if (!uObserved?.before || uObserved.before !== uObserved.after) errors.push(`U1 lock contents during the CLI timeout: expected unchanged lock during CLI timeout, observed ${JSON.stringify(uObserved)}`);
    let uLogged: any = null;
    try { uLogged = JSON.parse(readFileSync(uLog, 'utf8')); } catch {}
    if (uLogged?.category !== 'session.lock' || uLogged?.event !== 'remove-failed' || uLogged?.data?.path !== compactForLog(uObserved?.path ?? '') || uLogged?.data?.stage !== 'release' || uLogged?.data?.code !== 'EACCES') errors.push(`${!uLogged || (uObserved?.path && uLogged?.data?.path !== compactForLog(uObserved.path)) || uLogged?.category !== 'session.lock' || uLogged?.event !== 'remove-failed' || uLogged?.data?.stage !== 'release' || uLogged?.data?.code !== 'EACCES' ? 'U1 release log fields during the CLI fork' : 'whole result'}: expected release EACCES log for ${uObserved?.path ?? 'the lock'}, observed ${JSON.stringify(uLogged)}`);
    const uInspect = inspectScript.replaceAll(sourceId, uSource);
    const uInspected = Bun.spawnSync([process.execPath, '-e', uInspect], { env: uEnv, timeout: 15_000 });
    if (uInspected.exitCode !== 0 || uInspected.stdout.toString().trim() !== expected) errors.push(`whole result: expected ${expected} and no third, observed ${uInspected.stdout.toString().trim()}: ${uInspected.stderr.toString().replaceAll('\n', ' | ')}`);
    const child = Bun.spawnSync([process.execPath, '-e', script], { env: { ...process.env, BUN_OPTIONS: `--preload ${preload}` }, timeout: 10_000 });
    if (child.exitCode !== 0) {
      const stderr = child.stderr.toString();
      const timeout = stderr.match(/timed out after[^\n]*/)?.[0];
      errors.push(`${timeout ? 'C1 child exit after the next save' : 'whole result'}: expected next save completed, observed ${timeout ?? `child exit ${child.exitCode}: ${stderr.replaceAll('\n', ' | ')}`}`);
    }
    let seen: Record<string, boolean | string> = {};
    try { seen = JSON.parse(child.stdout.toString()); } catch { errors.push(`whole result: expected JSON observations, observed ${JSON.stringify(child.stdout.toString())}: ${child.stderr.toString().replaceAll('\n', ' | ')}`); }
    for (const key of ['leaked', 'saved', 'logged', 'refused', 'unchanged']) {
      const expectedValue = key === 'saved' ? 'next save' : true;
      if (seen[key] !== expectedValue) errors.push(`C1 child ${key} observation: expected ${JSON.stringify(expectedValue)}, observed ${JSON.stringify(seen[key]) ?? 'undefined'}`);
    }
    const turnFailure = measureSessionLockTurn(root);
    if (turnFailure) errors.push(turnFailure);
    ctx.recorder.event('session-lock-own-leak', seen);
    const report = [...errors.filter(e => e.startsWith('C1 child exit after the next save:') || e.startsWith('U1 release log match after the first turn') || e.startsWith('U1 second turn output and saved messages')), ...errors.filter(e => !e.startsWith('C1 child exit after the next save:') && !e.startsWith('U1 release log match after the first turn') || e.startsWith('U1 second turn output and saved messages'))].join('\u2028');
    return report ? { ok: false, diff: report } : { ok: true };
  },
}];
