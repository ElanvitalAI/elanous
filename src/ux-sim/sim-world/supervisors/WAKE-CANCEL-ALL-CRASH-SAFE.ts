import { join } from 'node:path';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { listSessionTriggers } from '../../../loops/session-triggers.js';
import { createFileWakeupPersistence } from '../../../skills/tools/schedule-wakeup.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'WAKE-CANCEL-ALL-CRASH-SAFE';
const SESSION = 'session-a';
const WAKES = 5;

// A real child process schedules five wakes and calls cancel-all. It is killed (SIGKILL, nothing runs afterwards) at one write.
const CHILD = `
import { openTriggerRegistry } from '${join(import.meta.dir, '../../../loops/trigger-registry.ts')}';
import { createFileWakeupPersistence, createWakeupScheduler } from '${join(import.meta.dir, '../../../skills/tools/schedule-wakeup.ts')}';
const [root, file, point] = process.argv.slice(-3);
const real = openTriggerRegistry(root), disk = createFileWakeupPersistence(file);
let armed = false;
const die = at => { if (armed && at === point) { process.kill(process.pid, 'SIGKILL'); for (;;) {} } };
const db = new Proxy(real, { get(target, key) {
  if (key === 'exec') return sql => { if (sql.startsWith('RELEASE')) die('before-registry-commit'); const r = target.exec(sql); if (sql.startsWith('RELEASE')) die('after-registry-commit'); return r; };
  const value = Reflect.get(target, key, target);
  return typeof value === 'function' ? value.bind(target) : value;
} });
const s = createWakeupScheduler({ now: () => 1_000_000, setTimer: () => 0, clearTimer: () => {}, log: () => {}, notify: () => {}, turnLifeLog: () => {},
  startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }), registryDb: db, sessionId: '${SESSION}',
  persist: { load: () => disk.load(), save: e => { die('before-file'); disk.save(e); die('after-file'); } } });
for (let i = 0; i < ${WAKES}; i++) if (!s.schedule({ delaySeconds: 120 + i, reason: 'wake ' + i }).ok) process.exit(9);
armed = true;
process.exit(s.cancelAll().ok ? 0 : 8);
`;

const scenario: SimWorldScenario = {
  id: ID,
  title: 'a kill at any write of cancel-all leaves every wake or none after the restart',
  async run(ctx) {
    const script = join(ctx.universeRoot, 'cancel-all-child.ts');
    await Bun.write(script, CHILD);
    const seen: Record<string, unknown> = {};
    for (const point of ['before-registry-commit', 'after-registry-commit', 'before-file', 'after-file', 'none']) {
      const root = join(ctx.universeRoot, point), file = join(root, 'wakes.json');
      const child = Bun.spawnSync([process.execPath, script, root, file, point], { stderr: 'pipe', stdout: 'pipe' });
      if (point === 'none' ? child.exitCode !== 0 : child.signalCode !== 'SIGKILL')
        return { ok: false, reason: `the child did not end at ${point}`, diff: `${child.exitCode} ${child.signalCode} ${child.stderr.toString().slice(0, 500)}` };
      const { createWakeupScheduler } = await import('../../../skills/tools/schedule-wakeup.js');
      const db = openTriggerRegistry(root);
      const again = createWakeupScheduler({
        now: () => 1_000_000, setTimer: () => 0, clearTimer: () => {}, log: () => {}, notify: () => {}, turnLifeLog: () => {},
        startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }),
        registryDb: db, sessionId: SESSION, persist: createFileWakeupPersistence(file),
      });
      const wakes = again.list().map(e => e.id).sort();
      const rows = listSessionTriggers(db, { sessionId: SESSION }).map(r => r.triggerId).sort();
      seen[point] = { wakes: wakes.length, rows: rows.length };
      again.dispose();
      db.close();
      const want = point === 'after-file' || point === 'none' ? 0 : WAKES;
      if (wakes.length !== want || JSON.stringify(rows) !== JSON.stringify(wakes))
        return { ok: false, reason: `after a kill at ${point} the restart found ${wakes.length} wakes and ${rows.length} live rows, not ${want}`, diff: JSON.stringify(seen) };
    }
    ctx.recorder.event('wake-cancel-all-crash-safe', seen);
    return { ok: true };
  },
};
export const simWorldScenarios = [scenario] as const;
