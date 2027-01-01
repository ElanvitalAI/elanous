// Child process for the locked-wait scene: real registry and lock door, fake clock and runner.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openTriggerRegistry, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { Database } from 'bun:sqlite';
import { triggerRegistryPath } from '../../../loops/trigger-ledger-read.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { agentHome } from '../../../loop-agent/memory.js';

const [mode, root, marker, start] = process.argv.slice(2);
if (!root || !marker || !start) throw new Error('missing simulation arguments');
if (mode === 'holder') {
  await runLockedTick(agentHome(root, 'sim-old'), async () => {
    writeFileSync(`${marker}.ready`, 'ready');
    while (!existsSync(`${marker}.release`)) await Bun.sleep(10);
    return { at: new Date().toISOString() };
  });
} else if (mode === 'tick') {
  const db = openTriggerRegistry(root);
  const deps: TriggerTickDeps = {
    tickLimit: 1, now: () => new Date(start), vars: { stateRoot: root, seatState: root },
    postCard: async () => 'card', scheduleAction: async () => {},
    runGraph: async () => { throw new Error('locked run must not dispatch'); },
  };
  try {
    writeFileSync(`${marker}.ready`, 'ready');
    while (!existsSync(`${marker}.go`)) await Bun.sleep(10);
    await tickTriggers(db, deps);
  } finally { db.close(); }
} else if (mode === 'cut') {
  // Start a real SQLite write and die before commit: recovery must roll back.
  const db = new Database(triggerRegistryPath(root));
  db.exec('BEGIN IMMEDIATE');
  db.query('DELETE FROM tick_waits WHERE graph = ?').run('sim-old-agent');
  writeFileSync(`${marker}.ready`, 'ready');
  while (true) await Bun.sleep(100);
} else throw new Error('unknown simulation mode');
