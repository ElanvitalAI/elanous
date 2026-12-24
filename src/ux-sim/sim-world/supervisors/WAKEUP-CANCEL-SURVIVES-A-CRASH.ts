import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { listSessionTriggers } from '../../../loops/session-triggers.js';
import { buildScheduleWakeupHostTool, createFileWakeupPersistence, createWakeupScheduler } from '../../../skills/tools/schedule-wakeup.js';
import type { SimWorldScenario } from '../types.js';

const childSource = `
import { openTriggerRegistry } from '${join(import.meta.dir, '../../../loops/trigger-registry.ts')}';
import { buildScheduleWakeupHostTool, createFileWakeupPersistence, createWakeupScheduler } from '${join(import.meta.dir, '../../../skills/tools/schedule-wakeup.ts')}';
const [root, mode] = process.argv.slice(-2);
const db = openTriggerRegistry(root), disk = createFileWakeupPersistence(root + '/wakes.json');
let crash = false;
const scheduler = createWakeupScheduler({ now: () => 1000000, setTimer: () => 0, clearTimer: () => {}, log: () => {}, registryDb: db, sessionId: 's',
  startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }),
  persist: { load: () => disk.load(), save: entries => { disk.save(entries); if (crash && mode === 'nested') process.kill(process.pid, 'SIGKILL'); } } });
const tool = buildScheduleWakeupHostTool(scheduler);
for (const reason of ['one', 'two']) {
  const result = await tool.handler({ reason, delaySeconds: 120 }, {});
  if (!result.scheduled) throw new Error('schedule failed: ' + JSON.stringify(result));
}
if (mode === 'nested') db.exec('BEGIN');
crash = true;
const result = await tool.handler({ action: 'cancel-all' }, {});
await Bun.write(root + '/answer.json', JSON.stringify(result));
if (mode === 'nested') process.kill(process.pid, 'SIGKILL');
process.exit(0);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAKEUP-CANCEL-SURVIVES-A-CRASH',
  title: 'A cancel through the host tool survives an interrupted transaction',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, ok: boolean, expected: unknown, observed: unknown) => {
      if (!ok) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const script = join(ctx.universeRoot, 'wakeup-cancel-child.ts');
    await Bun.write(script, childSource);
    for (const mode of ['nested', 'normal']) {
      const root = join(ctx.universeRoot, `wake-${mode}`), file = join(root, 'wakes.json');
      const child = Bun.spawnSync([process.execPath, script, root, mode], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      const expectedExit = mode === 'nested' ? 'SIGKILL' : 0;
      const actualExit = mode === 'nested' ? child.signalCode : child.exitCode;
      check(mode === 'nested' ? 'U1' : 'E1', actualExit === expectedExit, expectedExit, { exit: actualExit, stderr: child.stderr.toString().slice(0, 500) });
      if (!existsSync(file)) { check(mode === 'nested' ? 'C1' : 'E1', false, 'wake file exists', 'missing'); continue; }
      const answer = existsSync(join(root, 'answer.json')) ? JSON.parse(readFileSync(join(root, 'answer.json'), 'utf8')) : null;
      const disk = createFileWakeupPersistence(file);
      const fileIds = disk.load().map(e => e.id).sort();
      const db = openTriggerRegistry(root);
      const live = () => listSessionTriggers(db, { sessionId: 's' }).map(r => r.triggerId).sort();
      const before = live();
      const restarted = createWakeupScheduler({ now: () => 1000000, setTimer: () => 0, clearTimer: () => {}, log: () => {}, registryDb: db, sessionId: 's', persist: disk, startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }) });
      const listTool = buildScheduleWakeupHostTool(restarted);
      const listed = await listTool.handler({ action: 'list' }, {} as never) as any;
      const after = live();
      const ids = restarted.list().map(e => e.id).sort();
      if (mode === 'nested') {
        check('C1', JSON.stringify(fileIds) === JSON.stringify(before) && JSON.stringify(ids) === JSON.stringify(after) && JSON.stringify(ids) === JSON.stringify(fileIds) && (ids.length === 0 || JSON.stringify(ids) === JSON.stringify(['w1', 'w2'])), 'both two original wakes or both empty before and after restart', { fileIds, before, ids, after });
        check('U1', typeof answer?.error === 'string' && ids.length === 2 && listed.wakeups?.length === 2, 'host cancel-all refuses nested transaction and host list finds two wakes', { answer, listed, ids });
      } else {
        check('E1', JSON.stringify(answer?.cancelled) === JSON.stringify(['w1', 'w2']) && fileIds.length === 0 && before.length === 0 && ids.length === 0 && after.length === 0 && listed.wakeups?.length === 0, 'host cancel-all returns exactly w1,w2 once and restart has none', { answer, fileIds, before, ids, after, listed });
      }
      restarted.dispose(); db.close();
    }
    if (failures.length) return { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') };
    ctx.recorder.event('wakeup-cancel-survives-crash', { nested: 'restored', normal: 'cancelled' });
    return { ok: true };
  },
}];
