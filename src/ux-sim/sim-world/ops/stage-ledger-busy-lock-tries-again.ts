import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { loadRailPolicy, openRequest, readAllRailRows, reconcileDeadRailRequests } from '../../../kit/stage-ledger/rail.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-LEDGER-BUSY-LOCK-TRIES-AGAIN',
  title: 'Busy ledger lock is reported and retried',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadRailPolicy().policy;
    if (!policy) return simWorldFailure('rail policy unavailable', 'policy');
    const host = 'sim-host';
    const dead = Bun.spawn(['bun', '-e', ''], { stdout: 'ignore', stderr: 'ignore' });
    const req = openRequest({ stateRoot: root, policy, host, pid: dead.pid }, { kind: 'install', door: 'rail update', actor: { actor: 'OP', basis: 'sim' } });
    await dead.exited;
    if (!req.ok) return simWorldFailure('install request could not be opened', 'open');
    const ready = join(root, 'holder-ready');
    const release = join(root, 'holder-release');
    const lock = join(dirname(stageLedgerPath(root, 'rail')), 'rail-reconcile.guard');
    const module = join(dirname(fileURLToPath(import.meta.url)), '../../../storage/advisory-file-lock.ts');
    const holder = Bun.spawn(['bun', '-e', `
      import { existsSync, writeFileSync } from 'node:fs';
      import { tryAdvisoryFileLock } from ${JSON.stringify(module)};
      const [lock, ready, release] = process.argv.slice(1);
      const unlock = tryAdvisoryFileLock(lock); if (!unlock) process.exit(2);
      writeFileSync(ready, 'yes');
      // Wait for the scene to finish both busy observations before releasing the lock.
      while (!existsSync(release)) await Bun.sleep(5);
      unlock();
    `, lock, ready, release], { stdout: 'ignore', stderr: 'pipe' });
    try {
      // source: src/ux-sim/sim-world/ops/core-findings-kit-stage-ledger.ts
      const deadline = Date.now() + 5000;
      // Wait for the other process to acquire the kernel lock, not merely start.
      while (!existsSync(ready) && Date.now() < deadline) await Bun.sleep(5);
      if (!existsSync(ready)) return simWorldFailure('lock holder did not start', 'holder');
      const lines: string[] = [];
      const original = console.error;
      try {
        console.error = (...args: unknown[]) => { lines.push(args.join(' ')); };
        const first = reconcileDeadRailRequests(root, { policy, localHost: host });
        const second = reconcileDeadRailRequests(root, { policy, localHost: host });
        const results = readAllRailRows(root).filter(r => r.id === req.id && r.phase === 'result');
        if (first !== 0 || second !== 0 || results.length !== 0) return simWorldFailure('busy looks must leave the request open without an end row', 'busy');
        if (JSON.stringify(lines) !== JSON.stringify(['rail ledger: another program holds the reconcile lock; will retry', 'rail ledger: another program holds the reconcile lock; will retry'])) return simWorldFailure(`expected one lock message per look; got ${JSON.stringify(lines)}`, 'message');
      } finally { console.error = original; }
      writeFileSync(release, 'yes');
      if (await holder.exited !== 0) return simWorldFailure('lock holder failed', 'holder');
      const next = reconcileDeadRailRequests(root, { policy, localHost: host });
      const again = reconcileDeadRailRequests(root, { policy, localHost: host });
      const results = readAllRailRows(root).filter(r => r.id === req.id && r.phase === 'result').map(r => r.outcome);
      if (next !== 1 || again !== 0 || JSON.stringify(results) !== '["lost"]') return simWorldFailure(`retry must close exactly once; got ${next}, ${again}, ${JSON.stringify(results)}`, 'retry');
      return { ok: true };
    } finally {
      writeFileSync(release, 'yes');
      holder.kill();
    }
  },
}];
