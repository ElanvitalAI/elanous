// GOAL-ONE-48072-PROOF — run the world CLI against an isolated ledger.
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-48072-PROOF',
  title: 'World ledger writes and seeded actors survive a sweep',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(root, { recursive: true });
    const run = spawnElanousSync(['world', 'sweep', '--json'], {
      stateDir: root, env: { ...process.env, ELANOUS_CONFIG_DIR: join(ctx.universeRoot, 'config') },
      encoding: 'utf8', timeout: 60_000,
    });
    if (run.status !== 0) return { ok: false, diff: `world sweep failed: ${run.status} ${run.stderr}` };
    const path = join(root, 'resource-ledger', 'events.jsonl');
    let view;
    try {
      readFileSync(path, 'utf8');
      view = foldWorld(readResourceLedger(path), new Date());
    } catch (error) {
      return { ok: false, diff: `ledger read failed: ${String(error)}` };
    }
    const seeded = view.actors.find(actor => actor.id === 'supervisor:macrophage');
    if (!seeded || seeded.state !== 'zombie' || seeded.owner !== 'OP') {
      return { ok: false, diff: `seeded actor missing or invalid: ${JSON.stringify(seeded ?? null)}` };
    }
    const badPath = join(ctx.universeRoot, 'not-a-file');
    mkdirSync(badPath);
    let rejected = false;
    try { readResourceLedger(badPath); } catch { rejected = true; }
    if (!rejected) return { ok: false, diff: 'failed ledger read was treated as an empty ledger' };
    ctx.recorder.event('world.ledger', { file: 'present', seeded: seeded.state, failedRead: 'rejected' });
    return { ok: true };
  },
}];
