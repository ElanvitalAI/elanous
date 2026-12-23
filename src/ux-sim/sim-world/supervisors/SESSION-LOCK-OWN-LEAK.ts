import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

// The OS unlink boundary fails once with EACCES; the real lock and recovery
// run in a child process, which isolates the injected fault and log observation.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SESSION-LOCK-OWN-LEAK',
  title: 'A failed removal is logged and the next save recovers without stealing a worker lock',
  async run(ctx) {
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
      const saved = loadSession(s.id, root)?.messages.some(m => m.content === 'next save');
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
    const child = Bun.spawnSync([process.execPath, '-e', script], { env: { ...process.env, BUN_OPTIONS: `--preload ${preload}` }, timeout: 10_000 });
    if (child.exitCode !== 0) {
      const stderr = child.stderr.toString();
      return { ok: false, diff: `own-leak execution failed: ${stderr.match(/timed out after[^\n]*/)?.[0] ?? stderr.replaceAll('\n', ' | ')}` };
    }
    let seen: Record<string, boolean>;
    try { seen = JSON.parse(child.stdout.toString()); } catch { return { ok: false, diff: `invalid own-leak output: ${child.stdout.toString()} ${child.stderr.toString()}` }; }
    for (const key of ['leaked', 'saved', 'logged', 'refused', 'unchanged']) {
      if (seen[key] !== true) return { ok: false, diff: `own-leak ${key}: ${JSON.stringify(seen)}` };
    }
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
    if (seeded.exitCode !== 0) return { ok: false, diff: `E1 seed failed: ${seeded.stderr.toString()}` };
    const sourceId = seeded.stdout.toString().trim();
    const cliFault = join(root, 'cli-fault.cjs');
    const faultHit = join(root, 'cli-fault-hit');
    writeFileSync(cliFault, `const fs = require('node:fs'); const original = fs.unlinkSync; let failed = false; fs.unlinkSync = function(path, ...args) { if (!failed && typeof path === 'string' && path.endsWith('.jsonl.lock')) { failed = true; fs.writeFileSync(${JSON.stringify(faultHit)}, path); throw Object.assign(new Error('simulated unlink EACCES'), {code:'EACCES'}); } return original.call(fs, path, ...args); }; require('node:module').syncBuiltinESMExports();`);
    const fork = spawnElanousSync(['session', 'fork', sourceId], { stateDir: state, env: { ...cliEnv, BUN_OPTIONS: `--preload ${cliFault}` }, timeout: 20_000 });
    if (fork.status !== 0) {
      const stderr = fork.stderr.toString();
      return { ok: false, diff: `E1 fork failed: ${stderr.match(/timed out after[^\n]*/)?.[0] ?? stderr.replaceAll('\n', ' | ')}` };
    }
    const inspectScript = `import { listSessions, loadSession } from ${JSON.stringify(sessionModule)};
      const fork = listSessions().find(s => s.forkedFromId === ${JSON.stringify(sourceId)});
      console.log(JSON.stringify(fork ? loadSession(fork.id)?.messages.map(m => [m.role,m.content]) : null));`;
    const inspected = Bun.spawnSync([process.execPath, '-e', inspectScript], { env: cliEnv, timeout: 15_000 });
    const expected = JSON.stringify([['user', 'first input'], ['assistant', 'second input']]);
    if (inspected.exitCode !== 0 || inspected.stdout.toString().trim() !== expected || !existsSync(faultHit)) {
      return { ok: false, diff: `E1 fork recovery: ${inspected.stdout.toString().trim()} ${inspected.stderr.toString()}` };
    }
    ctx.recorder.event('session-lock-own-leak', seen);
    return { ok: true };
  },
}];
