import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHandWtAge, sweepHandDisk, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { guardianProcPaths } from '../../../kit/reap/hygiene.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

/** Every folder here holds one commit, and origin has it. */
const SAVED = 'a'.repeat(40);
const gitSays = (args: readonly string[]) => args[0] === 'ls-remote' ? `${SAVED}\trefs/heads/main\n` : args[0] === 'remote' || args[0] === 'rev-parse' ? `${SAVED}\n` : '';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-HOST-HYGIENE-CONTINUOUS',
  title: 'Reclaim idle completed work and release a disk reservation in the same sweep',
  async run(ctx) {
    const home = realpathSync(ctx.universeRoot);
    const root = join(home, 'hands');
    const stateRoot = join(home, 'state');
    const store = join(stateRoot, 'agent-missions');
    const batch = join(home, 'fleet-work', 'batch');
    const tree = (name: string) => join(batch, name);
    mkdirSync(store, { recursive: true });
    for (const name of ['done', 'running', 'unknown']) mkdirSync(join(tree(name), '.git'), { recursive: true });
    const now = new Date(Date.now() + 24 * 3600_000);
    for (const name of ['done', 'running']) writeFileSync(join(store, name + '.json'), JSON.stringify({
      cwd: tree(name), status: name === 'done' ? 'completed' : 'running', updatedAt: new Date(Date.now() + 1000).toISOString(),
    }));
    let free = 16 * 1024;
    const deps: HandWtAgeDeps = {
      now: () => now, freeMb: () => free, busyPaths: () => [],
      git: args => ({ status: 0, stdout: gitSays(args) }),
      removeDir: dir => { rmSync(dir, { recursive: true }); free += 15 * 1024; return true; },
    };
    // The runner's TMPDIR can itself be under the production state root, where the
    // ledger write guard correctly refuses test writes. Keep this ledger outside it.
    const ledgerDir = mkdtempSync('/tmp/guardian-scene-ledger-');
    try {
    const path = join(ledgerDir, 'ledger.jsonl');
    const actor = { id: 'vm:worker', kind: 'vm' as const };
    const options = { path, actorOf: () => actor, isLocal: () => false };
    const prior = runHandWtAge({ root, homeDir: home, stateRoot, apply: true }, { ...deps, busyPaths: () => [batch, tree('done'), tree('running'), tree('unknown')] });
    sweepHandDisk(['worker'], { ...options, now: new Date(now.getTime() - 1000), ask: () => ({
      schema: 'hand-wt-age-answer/1', root, last: prior, freeMbNow: free, running: false, started: true,
    }) });
    const initial = foldWorld(readResourceLedger(path), now).actors.find(a => a.id === actor.id)?.meta;
    let deniedCwd = 0;
    const last = runHandWtAge({ root, homeDir: home, stateRoot, apply: true }, {
      ...deps,
      busyPaths: () => guardianProcPaths({
        list: dir => dir === '/proc' ? ['1', '2'] : [],
        link: file => {
          if (file === '/proc/1/cwd') {
            deniedCwd++;
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          }
          return file === '/proc/2/cwd' ? join(home, 'outside') : '/';
        },
      }),
    });
    if (!deniedCwd || last.refused || last.removed.length !== 1 || existsSync(tree('done')) || !existsSync(tree('running'))) {
      return { ok: false, diff: `EACCES sweep expected one completed tree removed, observed ${last.removed.length} (refused: ${last.refused ?? 'no'}; denied cwd: ${deniedCwd}; done exists: ${existsSync(tree('done'))}; running exists: ${existsSync(tree('running'))}).` };
    }
    const result = sweepHandDisk(['worker'], { ...options, now, ask: () => ({
      schema: 'hand-wt-age-answer/1', root, last, freeMbNow: free, running: false, started: true,
    }) })?.[0];
    const after = foldWorld(readResourceLedger(path), now).actors.find(a => a.id === actor.id)?.meta;
    const observed = { initial, result, after, kept: last.kept, removed: last.removed.length,
      done: existsSync(tree('done')), running: existsSync(tree('running')), unknown: existsSync(tree('unknown')) };
    ctx.recorder.event('hygiene-sweep', observed);
    if (initial?.health !== 'reserved' || result?.change !== 'released' || after?.health !== 'healthy' || after.diskHold !== null
      || observed.done || !observed.running || !observed.unknown || last.kept['mission-running'] !== 1
      || last.kept['mission-status-unreadable'] !== 1 || last.removed.length !== 1) {
      return { ok: false, reason: 'hygiene-sweep', diff: `Expected a reserved host to release after one removal; observed initial health ${initial?.health ?? 'missing'}, change ${result?.change ?? 'missing'}, and ${last.removed.length} removals.\n${JSON.stringify(observed)}` };
    }
    return { ok: true };
    } finally { rmSync(ledgerDir, { recursive: true, force: true }); }
  },
}];