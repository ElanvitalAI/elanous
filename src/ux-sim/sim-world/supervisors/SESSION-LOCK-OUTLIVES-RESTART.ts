import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// A real execve replaces the Bun image without changing PID. The preceding image
// creates the session and takes its lock; the new image saves through appendMessage.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SESSION-LOCK-OUTLIVES-RESTART',
  title: 'A replaced process resumes its session without stealing a live process lock',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'restart');
    const sessionModule = resolve(import.meta.dir, '../../../session/index.ts');
    const lockModule = resolve(import.meta.dir, '../../../session/session-lock.ts');
    const code = `
      import { createSession, appendMessage, loadSession, withSessionLockDefaults } from ${JSON.stringify(sessionModule)};
      import { acquireSessionLock } from ${JSON.stringify(lockModule)};
      const root = ${JSON.stringify(root)};
      if (!process.env.LOCK_RESTART_ID) {
        const session = createSession({ title: 'restart' }, root);
        acquireSessionLock(session.id, root);
        process.execve(process.execPath, [process.execPath, '-e', process.env.LOCK_SCRIPT], { ...process.env, LOCK_RESTART_ID: session.id, LOCK_RESTART_PID: String(process.pid) });
      }
      const started = Date.now();
      withSessionLockDefaults({timeoutMs: 1000, retryMs: 10}, () => appendMessage(process.env.LOCK_RESTART_ID, {role:'user', content:'continue', ts:new Date().toISOString()}, root));
      console.log(JSON.stringify({samePid: process.env.LOCK_RESTART_PID === String(process.pid), elapsed: Date.now()-started, saved: loadSession(process.env.LOCK_RESTART_ID, root)?.messages.some(m => m.content === 'continue')}));
    `;
    // Pass the same script to the replacement image without embedding itself.
    const script = code;
    const child = Bun.spawnSync([process.execPath, '-e', script], { env: { ...process.env, LOCK_SCRIPT: script }, timeout: 10_000 });
    if (child.exitCode !== 0) {
      const stderr = child.stderr.toString();
      return { ok: false, diff: `restart save failed: ${stderr.match(/timed out after[^\n]*/)?.[0] ?? stderr.replaceAll('\n', ' | ')}` };
    }
    let restart: { samePid: boolean; elapsed: number; saved: boolean };
    try { restart = JSON.parse(child.stdout.toString()); } catch { return { ok: false, diff: `invalid restart output: ${child.stdout.toString()} ${child.stderr.toString()}` }; }
    if (!restart.samePid || !restart.saved || restart.elapsed >= 300_000) return { ok: false, diff: `restart did not resume: ${JSON.stringify(restart)}` };

    const holderCode = `import {acquireSessionLock} from ${JSON.stringify(lockModule)}; acquireSessionLock('live', ${JSON.stringify(root)}); console.log('held'); await new Promise(r => process.stdin.once('data', r));`;
    const holder = Bun.spawn([process.execPath, '-e', holderCode], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    const reader = holder.stdout.getReader();
    try {
      const ready = await reader.read();
      if (!new TextDecoder().decode(ready.value).includes('held')) return { ok: false, diff: 'live holder did not acquire' };
      const contender = `import {acquireSessionLock, SessionLockTimeoutError} from ${JSON.stringify(lockModule)}; try { acquireSessionLock('live', ${JSON.stringify(root)}, {timeoutMs:100,retryMs:10}); console.log('stolen'); } catch(e) { console.log(e instanceof SessionLockTimeoutError ? 'busy' : String(e)); }`;
      const attempted = Bun.spawnSync([process.execPath, '-e', contender], { timeout: 5000 });
      if (attempted.exitCode !== 0 || attempted.stdout.toString().trim() !== 'busy') return { ok: false, diff: `live process lock not protected: ${attempted.stdout} ${attempted.stderr}` };
    } finally { holder.stdin.write('release'); holder.stdin.end(); await holder.exited; reader.releaseLock(); }
    ctx.recorder.event('session-lock-restart', { samePid: restart.samePid, saved: restart.saved, underFiveMinutes: restart.elapsed < 300_000, liveHolderProtected: true, msb1AfterInstall: 'not measured: live host' });
    return { ok: true };
  },
}];
