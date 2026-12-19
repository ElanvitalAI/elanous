import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, tickTriggers } from '../../../loops/trigger-registry.js';

const [stateRoot, root, clockArg, barrierArg] = process.argv.slice(2);
const clock = Number(clockArg);
const policy = parseRunTimeoutPolicy(readFileSync(join(resolve(import.meta.dir, '../../../..'), 'graphs/policies/trigger-registry.yaml'), 'utf8'));
const db = openTriggerRegistry(stateRoot!);
let pid = process.pid * 100; // not-policy: fake pids distinct per child
await Bun.sleep(Math.max(0, Number(barrierArg) - Date.now()));
const events = await tickTriggers(db, {
  now: () => new Date(clock), vars: { stateRoot: stateRoot!, seatState: stateRoot! },
  runGraph: async () => { throw new Error('expected detached launch'); },
  postCard: async () => 'card', scheduleAction: async () => {},
  launcher: {
    root: root!, timeouts: policy, alive: () => true, stop: () => 'stopped',
    load: () => ({ load1: 0, ncpu: 18 }),
    start: async () => ({ pid: pid++, pidStartedAt: new Date(clock).toISOString() }),
  },
});
db.close();
console.log(JSON.stringify(events.filter(e => e.event === 'launched').map(e => e.graphId)));
