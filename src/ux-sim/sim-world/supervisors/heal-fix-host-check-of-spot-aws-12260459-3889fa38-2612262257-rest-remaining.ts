import { simWorldScenarios as original } from './heal-fix-host-check-of-spot-aws-12260459-3889fa38-2612262257.js';
import { replaySyncBlock } from './heal-fix-host-check-sync-replay.js';
import { replayDirectSync } from './heal-fix-host-check-direct-replay.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function seedWorld(root: string, names: readonly string[], now: Date) {
  const ledger = resourceLedgerPath(root);
  mkdirSync(dirname(ledger), { recursive: true });
  writeFileSync(ledger, names.map(host => JSON.stringify({
    event: 'world-actor',
    at: now.toISOString(),
    by: 'SIM',
    actor: {
      id: 'host:' + host,
      host,
      kind: 'host',
      mode: 'owner',
      registered: true,
      declaredState: 'off',
      meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
    },
  })).join('\n') + '\n');
  const dir = join(root, 'host-registry/reconcile');
  mkdirSync(dir, { recursive: true });
  const matches = names.map(host => ({ host, provider: 'aws', id: host + '-id', state: 'RUNNING' }));
  writeFileSync(join(dir, 'last.json'), JSON.stringify({
    at: now.toISOString(),
    measured: ['aws'],
    unavailable: [],
    matches,
    drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'aws' })),
  }));
  return ledger;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12260459-3889FA38-2612262257-REST-REMAINING',
  title: 'Synchronous blocking and process interruption on AWS host check leave the rest of the line working',
  async run(ctx) {
    try {
      const first = await original[0]!.run(ctx);
      if (!first.ok) return first;
      const evidence = await replaySyncBlock(join(ctx.universeRoot, 'synchronous-host-check'));
      ctx.recorder.event('aws-host-check.sync-block', evidence);
      const direct = await replayDirectSync(join(ctx.universeRoot, 'direct-synchronous-host-check'));
      ctx.recorder.event('aws-host-check.direct-sync', direct);
      const now = new Date();
      const names = ['spot-aws-12260459-3889fa38', 'spot-aws-other'] as const;
      const policy = loadIncidentPolicy().policy!;

      // 1. Synchronous blocking boundary: spot-aws-12260459-3889fa38 blocks the event loop
      //    synchronously past budgetMs, yet spot-aws-other still gets its turn and retires.
      const syncRoot = join(ctx.universeRoot, 'sync-block');
      const syncLedger = seedWorld(syncRoot, names, now);
      const syncRetired: string[] = [];
      const syncBudgetMs = 1000; // not-policy: synthetic budget allows setup under load; the block still exceeds it
      const syncResult = await sanityTick({
        root: syncRoot,
        ledger: syncLedger,
        now,
        apply: true,
        budgetMs: syncBudgetMs,
        io: { stateRoot: syncRoot, policy },
        panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(syncRoot, 'federation.yaml') }),
        retire: async host => {
          if (host === names[0]) {
            const until = Date.now() + syncBudgetMs + 40;
            while (Date.now() < until) { /* synchronous block */ }
            throw Error('sync-blocked-spot-aws');
          }
          await new Promise(resolve => setTimeout(resolve, 10));
          syncRetired.push(host);
        },
      });
      assert.deepEqual(syncRetired, ['spot-aws-other'], 'rest of the line retires after synchronous block');
      assert.deepEqual(syncResult.errors, ['spot-aws-12260459-3889fa38: Error: sync-blocked-spot-aws']);

      // 2. Process interruption boundary: a child process is SIGKILLed mid-retirement while
      //    holding both sanity.json.lock and sanity-retire-<hash>.lock. The next scheduled run
      //    recovers both locks without manual intervention and retires both hosts.
      const procRoot = join(ctx.universeRoot, 'proc-interrupt');
      const procLedger = seedWorld(procRoot, names, now);
      const marker = join(procRoot, 'entered-retire');
      const procBudgetMs = 5000; // not-policy: synthetic budget for interruption child
      const childScript = `
        import { writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        import { sanityTick } from ${JSON.stringify(join(process.cwd(), 'src/guardian/host-sanity.ts'))};
        import { loadIncidentPolicy } from ${JSON.stringify(join(process.cwd(), 'src/kit/incident/index.js'))};
        await sanityTick({
          root: ${JSON.stringify(procRoot)},
          ledger: ${JSON.stringify(procLedger)},
          now: new Date(${JSON.stringify(now.toISOString())}),
          apply: true,
          budgetMs: ${procBudgetMs},
          io: { stateRoot: ${JSON.stringify(procRoot)}, policy: loadIncidentPolicy().policy! },
          panes: () => [],
          federation: () => ({ hosts: [], seats: {}, path: ${JSON.stringify(join(procRoot, 'federation.yaml'))} }),
          retire: async host => {
            if (host === ${JSON.stringify(names[0])}) {
              writeFileSync(${JSON.stringify(marker)}, String(process.pid));
              await new Promise(() => {});
            }
          },
        });
      `;
      const child = spawn(process.execPath, ['-e', childScript], { cwd: process.cwd(), stdio: 'ignore' });
      const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
      const deadline = Date.now() + 10_000;
      while (!existsSync(marker) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.ok(existsSync(marker), 'child process entered retire for spot-aws-12260459-3889fa38');
      child.kill('SIGKILL');
      await exited;

      const recovered: string[] = [];
      const afterKill = await sanityTick({
        root: procRoot,
        ledger: procLedger,
        now,
        apply: true,
        scheduled: true,
        budgetMs: 2000,
        io: { stateRoot: procRoot, policy },
        panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(procRoot, 'federation.yaml') }),
        retire: async host => { recovered.push(host); },
      });
      assert.deepEqual(afterKill.errors, [], 'scheduled run after SIGKILL recovers without manual lock release');
      assert.deepEqual(recovered, ['spot-aws-12260459-3889fa38', 'spot-aws-other']);
      const journal = JSON.parse(readFileSync(join(procRoot, 'host-registry/sanity-retirements.json'), 'utf8'));
      assert.deepEqual(journal.pending, []);

      ctx.recorder.event('aws-host-check.remaining-replay', {
        syncRetired,
        syncErrors: syncResult.errors,
        recovered,
        afterKillErrors: afterKill.errors,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
