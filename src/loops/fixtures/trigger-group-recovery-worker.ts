// Test fixture: separate registry tick process, with a shared fake process device.
import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickDeps } from '../trigger-cli.js';
import { loadRunTimeoutPolicy } from '../trigger-launch.js';
import { openTriggerRegistry, tickTriggers } from '../trigger-registry.js';

const [root, id, now] = process.argv.slice(2) as [string, string, string];
const repo = resolve(import.meta.dir, '../../..');
const marker = join(root, 'alive');
const db = openTriggerRegistry(root);
try {
  const deps = { ...tickDeps({ now: () => new Date(now), postCard: async () => 'card', launcher: {
    root: repo, timeouts: loadRunTimeoutPolicy(), alive: (pid: number) => pid === 10000 ? existsSync(marker) : true,
    stop: () => { rmSync(marker, { force: true }); return 'stopped'; },
    start: async () => { appendFileSync(join(root, 'starts'), `${id}\n`); return { pid: process.pid, pidStartedAt: now }; },
  } }, repo, root), tickLimit: 1, tickShort: undefined, tickStages: new Map() };
  await tickTriggers(db, deps, { only: id });
} finally { db.close(); }
