import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { listSessionTriggers } from '../../../loops/session-triggers.js';
import { createFileWakeupPersistence, createWakeupScheduler } from '../../../skills/tools/schedule-wakeup.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'GREEN-SELF-WAKE-CANCEL-SURVIVES-A-STOP';
const SESSION = 'stop-test';
// The child uses the shipped host tool. SIGKILL deliberately prevents compensation or SQLite cleanup.
const childSource = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openTriggerRegistry } from ${JSON.stringify(join(import.meta.dir, '../../../loops/trigger-registry.ts'))};
import { buildScheduleWakeupHostTool, createFileWakeupPersistence, createWakeupScheduler } from ${JSON.stringify(join(import.meta.dir, '../../../skills/tools/schedule-wakeup.ts'))};
const [root, mode] = process.argv.slice(-2);
const db = openTriggerRegistry(root), file = join(root, 'wakes.json'), disk = createFileWakeupPersistence(file);
let armed = false, emptySaves = 0, cancelledLogs = 0;
const marker = x => writeFileSync(join(root, 'marker.json'), JSON.stringify(x));
const kill = () => { process.kill(process.pid, 'SIGKILL'); for (;;) {} };
const scheduler = createWakeupScheduler({ now: () => 1000000, registryDb: db, sessionId: '${SESSION}',
  setTimer: () => 0, clearTimer: () => {}, notify: () => {}, turnLifeLog: () => {},
  log: (_, event) => { if (armed && event === 'cancelled') cancelledLogs++; },
  startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }),
  persist: { load: () => disk.load(), save: entries => {
    disk.save(entries);
    if (armed && entries.length === 0) { emptySaves++; if (mode !== 'normal') { marker({ point: 'after-empty-file', inTransaction: db.inTransaction }); kill(); } }
  } },
});
const call = args => buildScheduleWakeupHostTool(scheduler).handler(args, {});
for (let i = 0; i < 2; i++) { const r = await call({ action: 'schedule', reason: 'wake ' + i, delaySeconds: 120 + i }); if (!r.scheduled) throw Error('schedule failed: ' + JSON.stringify(r)); }
const ids = scheduler.list().map(e => e.id);
db.exec("CREATE TABLE cancel_audit (id TEXT); CREATE TRIGGER audit_cancel AFTER UPDATE ON session_trigger_payloads WHEN NEW.retired_reason = 'wakeup-cancelled' BEGIN INSERT INTO cancel_audit VALUES (NEW.trigger_id); END");
if (mode === 'nested') db.exec('BEGIN');
armed = true;
const result = await call({ action: 'cancel-all' });
marker({ point: 'returned', result, ids, emptySaves, cancelledLogs, audit: db.query('SELECT id FROM cancel_audit').all() });
if (mode === 'nested') kill();
db.close();
`;

const scenario: SimWorldScenario = {
  id: ID,
  title: 'A stopped bulk wake cancellation never loses its wakes',
  async run(ctx) {
    const script = join(ctx.universeRoot, 'stop-child.ts');
    await Bun.write(script, childSource);
    const failures: string[] = [];
    const evidence: Record<string, unknown> = {};
    for (const mode of ['nested', 'after-file', 'normal']) {
      const part = mode === 'nested' ? 'U1' : mode === 'after-file' ? 'C1' : 'E1';
      try {
        const root = join(ctx.universeRoot, mode), file = join(root, 'wakes.json');
        const child = Bun.spawnSync([process.execPath, script, root, mode], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
        const marker = JSON.parse(readFileSync(join(root, 'marker.json'), 'utf8'));
        const disk = JSON.parse(readFileSync(file, 'utf8')) as { id: string }[];
        const db = openTriggerRegistry(root);
        const before = listSessionTriggers(db, { sessionId: SESSION }).map(r => r.triggerId).sort();
        const again = createWakeupScheduler({ now: () => 1000000, registryDb: db, sessionId: SESSION,
          setTimer: () => 0, clearTimer: () => {}, log: () => {}, notify: () => {}, turnLifeLog: () => {},
          startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }), persist: createFileWakeupPersistence(file) });
        const wakes = again.list().map(e => e.id).sort();
        const rows = listSessionTriggers(db, { sessionId: SESSION }).map(r => r.triggerId).sort();
        const observed = { signal: child.signalCode, exit: child.exitCode, marker, disk: disk.map(e => e.id), before, wakes, rows };
        evidence[mode] = observed;
        const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
        if (mode === 'nested') {
          if (child.signalCode !== 'SIGKILL' || marker.point !== 'returned' || !marker.result.error || disk.length !== 2)
            failures.push(`${part}: expected a refused nested cancel before emptying the file and SIGKILL, observed ${JSON.stringify(observed)}`);
          if (wakes.length !== 2 || !same(wakes, rows))
            failures.push(`C1: expected 2 restored wakes and matching live rows after the interrupted nested cancel, observed ${JSON.stringify(observed)}`);
        } else if (mode === 'after-file') {
          if (child.signalCode !== 'SIGKILL' || marker.point !== 'after-empty-file' || marker.inTransaction !== false || disk.length !== 0 || before.length !== 0 || wakes.length !== 0 || rows.length !== 0)
            failures.push(`${part}: expected a stop after the committed registry and empty file with 0 wakes and 0 live rows, observed ${JSON.stringify(observed)}`);
        } else {
          const ids = [...marker.ids].sort();
          const audit = marker.audit.map((r: { id: string }) => r.id).sort();
          if (child.exitCode !== 0 || ids.length !== 2 || !same([...marker.result.cancelled].sort(), ids) || marker.emptySaves !== 1 || marker.cancelledLogs !== 2 || !same(audit, ids) || disk.length !== 0 || before.length !== 0 || wakes.length !== 0 || rows.length !== 0)
            failures.push(`${part}: expected 2 distinct wakes each retired once and one empty file save, observed ${JSON.stringify(observed)}`);
        }
        again.dispose(); db.close();
      } catch (error) { failures.push(`${part}: expected the real cancel and restart to complete, observed ${String(error).replaceAll('\n', ' ')}`); }
    }
    ctx.recorder.event('self-wake-cancel-survives-stop', evidence);
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
};
export const simWorldScenarios = [scenario] as const;
