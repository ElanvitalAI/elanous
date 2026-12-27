// Exercise concurrent shipped ledger views with an abandoned legacy breaker and a held kernel lock.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { loadRailPolicy, openRequest, readAllRailRows } from '../../../kit/stage-ledger/rail.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-KIT-STAGE-LEDGER',
  title: 'Concurrent dead rail request reconciliation',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadRailPolicy().policy;
    if (!policy) return simWorldFailure('rail policy unavailable', 'policy');
    const host = `sim-${ctx.seed}`;
    const child = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
    const req = openRequest({ stateRoot: root, policy, host, pid: child.pid }, { kind: 'install', door: 'rail update', actor: { actor: 'OP', basis: 'sim' } });
    child.kill('SIGKILL');
    await child.exited;
    if (!req.ok) return simWorldFailure(`open failed: ${req.reason}`, 'open');
    const dir = dirname(stageLedgerPath(root, 'rail'));
    writeFileSync(join(dir, 'rail-reconcile.lock'), String(child.pid));
    writeFileSync(join(dir, 'rail-reconcile.lock.break'), String(child.pid));
    const ready = join(root, 'guard-ready');
    const release = join(root, 'guard-release');
    const advisory = join(dirname(fileURLToPath(import.meta.url)), '../../../storage/advisory-file-lock.ts');
    const cli = join(dirname(fileURLToPath(import.meta.url)), '../../../cli/rail-ledger-cli.ts');
    const holder = Bun.spawn(['bun', '-e', `
      import { tryAdvisoryFileLock } from ${JSON.stringify(advisory)};
      import { existsSync, writeFileSync } from 'node:fs';
      const [path, ready, release] = process.argv.slice(1);
      const unlock = tryAdvisoryFileLock(path); if (!unlock) process.exit(2);
      writeFileSync(ready, 'yes');
      while (!existsSync(release)) await Bun.sleep(5);
      unlock();
    `, join(dir, 'rail-reconcile.guard'), ready, release], { stdout: 'ignore', stderr: 'ignore' });
    const workers: ReturnType<typeof Bun.spawn>[] = [];
    try {
      const deadline = Date.now() + 5000;
      while (!existsSync(ready) && Date.now() < deadline) await Bun.sleep(5);
      if (!existsSync(ready)) return simWorldFailure('guard holder did not start', 'holder');
      const go = join(root, 'go');
      for (let i = 0; i < 2; i++) {
        const started = join(root, `worker-${i}`);
        workers.push(Bun.spawn(['bun', '-e', `
          import { existsSync, writeFileSync } from 'node:fs';
          import { railLedgerView } from ${JSON.stringify(cli)};
          const [root, host, started, go] = process.argv.slice(1);
          writeFileSync(started, 'yes');
          while (!existsSync(go)) await Bun.sleep(5);
          process.exit(railLedgerView({ json: true }, { stateRoot: root, host, out: () => {} }));
        `, root, host, started, go], { stdout: 'ignore', stderr: 'ignore' }));
      }
      while ((!existsSync(join(root, 'worker-0')) || !existsSync(join(root, 'worker-1'))) && Date.now() < deadline) await Bun.sleep(5);
      if (!existsSync(join(root, 'worker-0')) || !existsSync(join(root, 'worker-1'))) return simWorldFailure('workers did not start', 'workers');
      writeFileSync(go, 'yes');
      await Bun.sleep(400);
      const before = readAllRailRows(root).filter(r => r.id === req.id && r.phase === 'result').map(r => r.outcome);
      writeFileSync(release, 'yes');
      const codes = await Promise.all(workers.map(w => w.exited));
      const holderCode = await holder.exited;
      const after = readAllRailRows(root).filter(r => r.id === req.id && r.phase === 'result').map(r => r.outcome);
      const actual = { before, codes, holderCode, after };
      const expected = { before: [], codes: [0, 0], holderCode: 0, after: ['lost'] };
      ctx.recorder.event('concurrent-reconciliation', actual);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`, 'atomic reconciliation');
      // Separately exercise concurrent views when the request claim itself is stale.
      const claimRoot = join(root, 'stale-claim-case');
      const dead = Bun.spawn(['bun', '-e', 'setInterval(() => {}, 1000)'], { stdout: 'ignore', stderr: 'ignore' });
      const claimReq = openRequest({ stateRoot: claimRoot, policy, host, pid: dead.pid }, { kind: 'install', door: 'rail update', actor: { actor: 'OP', basis: 'sim' } });
      dead.kill('SIGKILL');
      await dead.exited;
      if (!claimReq.ok) return simWorldFailure(`claim case open failed: ${claimReq.reason}`, 'claim open');
      const claims = join(dirname(stageLedgerPath(claimRoot, 'rail')), 'rail-claims');
      mkdirSync(claims, { recursive: true });
      writeFileSync(join(claims, `${encodeURIComponent(claimReq.id)}.claim`), String(dead.pid));
      const claimGo = join(root, 'claim-go');
      const claimWorkers: ReturnType<typeof Bun.spawn>[] = [];
      try {
        for (let i = 0; i < 2; i++) {
          const started = join(root, `claim-worker-${i}`);
          claimWorkers.push(Bun.spawn(['bun', '-e', `
            import { existsSync, writeFileSync } from 'node:fs';
            import { railLedgerView } from ${JSON.stringify(cli)};
            const [root, host, started, go] = process.argv.slice(1);
            writeFileSync(started, 'yes');
            while (!existsSync(go)) await Bun.sleep(5);
            process.exit(railLedgerView({ json: true }, { stateRoot: root, host, out: () => {} }));
          `, claimRoot, host, started, claimGo], { stdout: 'ignore', stderr: 'ignore' }));
        }
        const claimDeadline = Date.now() + 5000;
        while ((!existsSync(join(root, 'claim-worker-0')) || !existsSync(join(root, 'claim-worker-1'))) && Date.now() < claimDeadline) await Bun.sleep(5);
        if (!existsSync(join(root, 'claim-worker-0')) || !existsSync(join(root, 'claim-worker-1'))) return simWorldFailure('claim workers did not start', 'claim workers');
        writeFileSync(claimGo, 'yes');
        const claimCodes = await Promise.all(claimWorkers.map(w => w.exited));
        const results = readAllRailRows(claimRoot).filter(r => r.id === claimReq.id && r.phase === 'result').map(r => r.outcome);
        ctx.recorder.event('concurrent-stale-claim', { claimCodes, results });
        if (JSON.stringify(claimCodes) !== '[0,0]' || JSON.stringify(results) !== '["lost"]') return simWorldFailure(`expected codes [0,0] and exactly one lost result; observed codes ${JSON.stringify(claimCodes)} and results ${JSON.stringify(results)}`, 'concurrent stale claim');
      } finally {
        for (const worker of claimWorkers) worker.kill();
      }
      return { ok: true };
    } finally {
      writeFileSync(release, 'yes');
      for (const worker of workers) worker.kill();
      holder.kill();
    }
  },
}];
