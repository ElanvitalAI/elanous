import { simCli } from '../../in-process-cli.js';
import { lstatSync, readFileSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const tracked = join(root, 'src/ux-sim/sim-world/supervisors/goal-one-48613-link.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51928-PROOF',
  title: 'Concurrent proof scenes leave the checkout untouched',
  async run(ctx) {
    const before = lstatSync(tracked);
    const content = readFileSync(tracked, 'utf8');
    const changes: string[] = [];
    const watcher = watch(dirname(tracked), (_event, name) => {
      if (name?.toString() === 'goal-one-48613-link.ts') changes.push(name.toString());
    });
    try {
      const runs = [1, 2, 3].map(seed => simCli(['sim', 'world', 'run', 'supervisors', '--only', 'GOAL-ONE-48613-PROOF', '--seed', String(seed), '--engine', 'both'], {
        mode: 'spawn', allowPaths: [['sim', 'world', 'run']], stateRoot: join(ctx.universeRoot, `child-${seed}`), cwd: root, timeoutMs: 90_000,
      }));
      const results = await Promise.all(runs);
      const after = lstatSync(tracked);
      ctx.recorder.event('concurrent-checkout', { results, changes, beforeInode: before.ino, afterInode: after.ino });
      if (!before.isFile() || before.isSymbolicLink() || !after.isFile() || after.isSymbolicLink() || before.ino !== after.ino || readFileSync(tracked, 'utf8') !== content || changes.length || results.some(r => r.exitCode !== 0 || !r.stdout.includes('"pass":2'))) {
        return simWorldFailure(JSON.stringify({ results, changes }), 'Concurrent scenes must pass without touching checkout sources');
      }
      return { ok: true };
    } finally { watcher.close(); }
  },
}];
