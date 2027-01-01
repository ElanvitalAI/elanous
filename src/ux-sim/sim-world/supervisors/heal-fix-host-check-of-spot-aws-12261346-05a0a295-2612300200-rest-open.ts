import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { notToRetire, sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12261346-05A0A295-2612300200-REST-OPEN',
  title: 'A ready AWS spot host refusal leaves another host working',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'aws-host-check'), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-aws-12261346-05a0a295', 'spot-aws-other'];
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, names.map(host => JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
      } })).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile');
      mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'aws', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'aws' })) }));
      const fleet = names.map(host => ({ host, provider: 'aws', market: 'spot', instanceId: host + '-id', state: host === names[0] ? 'ready' : 'retired' }));
      const retired: string[] = [], goals: string[] = [];
      const run = () => sanityTick({ root, ledger, now, apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        goal: item => { goals.push(item); return 'CELL-1'; },
        retire: async (host, provider, instance) => {
          const why = notToRetire(fleet, ['ready'], host, provider, instance);
          if (why) throw Error(why);
          retired.push(host);
        },
      });
      const first = await run();
      assert.deepEqual(first.errors, ['spot-aws-12261346-05a0a295: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-aws-other']);
      const second = await run();
      assert.deepEqual(second.errors, ['spot-aws-12261346-05a0a295: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-aws-other']);
      assert.deepEqual(goals, ['spot-aws-12261346-05a0a295']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-aws-12261346-05a0a295'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
      // Replay a host that never answers on a separate census: its wait must end,
      // but the same external operation must not be launched a second time.
      const hungRoot = join(ctx.universeRoot, 'hung-host-check'), hungLedger = resourceLedgerPath(hungRoot);
      mkdirSync(dirname(hungLedger), { recursive: true });
      writeFileSync(hungLedger, readFileSync(ledger));
      const hungDir = join(hungRoot, 'host-registry/reconcile');
      mkdirSync(hungDir, { recursive: true });
      writeFileSync(join(hungDir, 'last.json'), readFileSync(join(dir, 'last.json')));
      let finish!: () => void, calls = 0;
      const gate = new Promise<void>(resolve => { finish = resolve; });
      const worked: string[] = [];
      const hungRun = () => sanityTick({ root: hungRoot, ledger: hungLedger, now, apply: true, budgetMs: 1200,
        io: { stateRoot: hungRoot, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(hungRoot, 'federation.yaml') }),
        retire: async host => { if (host === 'spot-aws-12261346-05a0a295') { calls++; await gate; } else worked.push(host); },
      });
      const started = performance.now(), timed = await hungRun();
      assert.ok(performance.now() - started < 3000, 'hung retirement releases the line within the limit');
      assert.deepEqual(timed.errors, ['spot-aws-12261346-05a0a295: Error: retire(over budget)']);
      assert.deepEqual(worked, ['spot-aws-other']);
      const held = await hungRun();
      assert.equal(calls, 1, 'a still-running retirement is never launched twice');
      assert.ok(held.errors.some(error => error.startsWith('spot-aws-12261346-05a0a295: ')));
      finish();
      await new Promise(resolve => setTimeout(resolve, 20));
      const after = await hungRun();
      assert.deepEqual(after.errors, []);
      assert.equal(calls, 1, 'a late success is consumed without launching again');
      assert.deepEqual(worked, ['spot-aws-other']);
      // Kill a real holder after it records pending work. The next tick must reclaim the dead
      // fence, retry that host, and still reach the following host without a manual unlock.
      const cutRoot = join(ctx.universeRoot, 'killed-host-check'), cutLedger = resourceLedgerPath(cutRoot);
      mkdirSync(dirname(cutLedger), { recursive: true });
      writeFileSync(cutLedger, readFileSync(ledger));
      const cutDir = join(cutRoot, 'host-registry/reconcile'); mkdirSync(cutDir, { recursive: true });
      writeFileSync(join(cutDir, 'last.json'), readFileSync(join(dir, 'last.json')));
      const marker = join(cutRoot, 'started');
      const script = `import { sanityTick } from ${JSON.stringify(new URL('../../../guardian/host-sanity.ts', import.meta.url).href)};
import { loadIncidentPolicy } from ${JSON.stringify(new URL('../../../kit/incident/index.ts', import.meta.url).href)};
import { writeFileSync } from 'node:fs';
await sanityTick({root:${JSON.stringify(cutRoot)},ledger:${JSON.stringify(cutLedger)},now:new Date(${JSON.stringify(now.toISOString())}),apply:true,
 io:{stateRoot:${JSON.stringify(cutRoot)},policy:loadIncidentPolicy().policy!},panes:()=>[],federation:()=>({hosts:[],seats:{},path:${JSON.stringify(cutRoot)}}),
 retire:async()=>{writeFileSync(${JSON.stringify(marker)},'started'); await new Promise(()=>{});}});`;
      const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
      try {
        const deadline = Date.now() + 20_000;
        while (!existsSync(marker) && Date.now() < deadline && child.exitCode === null) await new Promise(r => setTimeout(r, 25));
        assert.equal(existsSync(marker), true, 'child entered the real retirement path');
        child.kill('SIGKILL');
        await new Promise<void>(resolve => child.once('exit', () => resolve()));
        const afterCut: string[] = [];
        const recovered = await sanityTick({ root: cutRoot, ledger: cutLedger, now, apply: true, budgetMs: 10000,
          io: { stateRoot: cutRoot, policy: loadIncidentPolicy().policy! }, panes: () => [],
          federation: () => ({ hosts: [], seats: {}, path: join(cutRoot, 'federation.yaml') }),
          retire: async host => { afterCut.push(host); },
        });
        assert.deepEqual(recovered.errors, []);
        assert.deepEqual(afterCut, ['spot-aws-12261346-05a0a295', 'spot-aws-other']);
        const pending = JSON.parse(readFileSync(join(cutRoot, 'host-registry/sanity-retirements.json'), 'utf8'));
        assert.deepEqual(pending.pending, []);
        assert.equal(pending.done.length, 2);
        ctx.recorder.event('aws-host-check.killed-holder', { afterCut, errors: recovered.errors });
      } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
      ctx.recorder.event('aws-host-check.replay', { errors: first.errors, timed: timed.errors, retired, goals, calls });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];