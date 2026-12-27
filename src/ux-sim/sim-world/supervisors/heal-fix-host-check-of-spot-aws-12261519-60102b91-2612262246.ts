import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { notToRetire, sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12261519-60102B91-2612262246',
  title: 'A ready AWS spot host refusal leaves another host working and expires without holding other hosts',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'aws-host-check'), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-aws-12261519-60102b91', 'spot-aws-other'];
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
      assert.deepEqual(first.errors, ['spot-aws-12261519-60102b91: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-aws-other']);
      const second = await run();
      assert.deepEqual(second.errors, ['spot-aws-12261519-60102b91: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-aws-other']);
      assert.deepEqual(goals, ['spot-aws-12261519-60102b91']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-aws-12261519-60102b91'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
      // PR #59713: ready AWS spot host refusal does not hold other work and clears after interval.
      {
        const root = join(ctx.universeRoot, 'aws-host'), ledger = resourceLedgerPath(root);
        const names = ['spot-aws-12261519-60102b91', 'spot-good'];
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
        const retired: string[] = [], goals: string[] = [], calls: string[] = [];
        const run = (elapsed = 0) => sanityTick({ root, ledger, now: new Date(+now + elapsed), apply: true, budgetMs: 2000,
          io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
          federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
          goal: item => { goals.push(item); return 'CELL-1'; },
          retire: async (host, provider, instance) => {
            calls.push(host);
            const why = notToRetire(fleet, ['ready'], host, provider, instance);
            if (why) throw Error(why);
            retired.push(host);
          },
        });
        const first = await run();
        assert.deepEqual(first.errors, ['spot-aws-12261519-60102b91: Error: unknown: the fleet list still uses it (ready)']);
        assert.deepEqual(retired, ['spot-good']);
        const second = await run(299999);
        assert.deepEqual(second.errors, ['spot-aws-12261519-60102b91: Error: unknown: the fleet list still uses it (ready)']);
        assert.deepEqual(retired, ['spot-good']);
        assert.deepEqual(goals, ['spot-aws-12261519-60102b91']);
        const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
        assert.deepEqual(saved.failedItems['spot-aws-12261519-60102b91'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
        assert.deepEqual(calls, ['spot-aws-12261519-60102b91', 'spot-good']);
        fleet[0]!.state = 'retired';
        const third = await run(300000);
        assert.deepEqual(third.errors, []);
        assert.deepEqual(calls, ['spot-aws-12261519-60102b91', 'spot-good', 'spot-aws-12261519-60102b91']);
        assert.deepEqual(retired, ['spot-good', 'spot-aws-12261519-60102b91']);
        const journal = JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8'));
        assert.deepEqual(journal.pending, []);
        ctx.recorder.event('aws-host.replay', { errors: first.errors, retired, goals });
      }
      // Verify that a ready AWS spot refusal expires without holding other hosts.
      let calls: string[] = [];
      const ledgerCopy = readFileSync(ledger), lastCopy = readFileSync(join(dir, 'last.json'));
      {
        const root = join(ctx.universeRoot, 'host-check'), ledger = resourceLedgerPath(root);
        mkdirSync(dirname(ledger), { recursive: true });
        writeFileSync(ledger, ledgerCopy);
        const dir = join(root, 'host-registry/reconcile'); mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'last.json'), lastCopy);
        const fleet = names.map(host => ({ host, provider: 'aws', market: 'spot', instanceId: host + '-id', state: host === names[0] ? 'ready' : 'retired' }));
        const retired: string[] = [];
        const run = (elapsed: number) => sanityTick({ root, ledger, now: new Date(+now + elapsed), apply: true, budgetMs: 2000,
          io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
          federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
          retire: async (host, provider, instance) => {
            calls.push(host);
            const why = notToRetire(fleet, ['ready'], host, provider, instance);
            if (why) throw Error(why);
            retired.push(host);
          },
        });
        const first = await run(0);
        assert.deepEqual(first.errors, ['spot-aws-12261519-60102b91: Error: unknown: the fleet list still uses it (ready)']);
        assert.deepEqual(retired, ['spot-aws-other']);
        const second = await run(299999);
        assert.deepEqual(second.errors, ['spot-aws-12261519-60102b91: Error: unknown: the fleet list still uses it (ready)']);
        assert.deepEqual(calls, ['spot-aws-12261519-60102b91', 'spot-aws-other']);
        const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
        assert.equal(saved.failedItems['spot-aws-12261519-60102b91'].why, 'Error: unknown: the fleet list still uses it (ready)');
        fleet[0]!.state = 'retired';
        const third = await run(300000);
        assert.deepEqual(third.errors, []);
        assert.deepEqual(calls, ['spot-aws-12261519-60102b91', 'spot-aws-other', 'spot-aws-12261519-60102b91']);
        assert.deepEqual(retired, ['spot-aws-other', 'spot-aws-12261519-60102b91']);
        assert.deepEqual(JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8')).pending, []);
      }
      // Replay a host that never answers on a separate census: its wait must end,
      // but the same external operation must not be launched a second time.
      const hungRoot = join(ctx.universeRoot, 'hung-host-check'), hungLedger = resourceLedgerPath(hungRoot);
      mkdirSync(dirname(hungLedger), { recursive: true });
      writeFileSync(hungLedger, readFileSync(ledger));
      const hungDir = join(hungRoot, 'host-registry/reconcile');
      mkdirSync(hungDir, { recursive: true });
      writeFileSync(join(hungDir, 'last.json'), readFileSync(join(dir, 'last.json')));
      let timedErrors: string[] = [];
      {
        let finish!: () => void, calls = 0;
        const gate = new Promise<void>(resolve => { finish = resolve; });
        const worked: string[] = [];
        const hungRun = () => sanityTick({ root: hungRoot, ledger: hungLedger, now, apply: true, budgetMs: 1200,
          io: { stateRoot: hungRoot, policy: loadIncidentPolicy().policy! }, panes: () => [],
          federation: () => ({ hosts: [], seats: {}, path: join(hungRoot, 'federation.yaml') }),
          retire: async host => { if (host === 'spot-aws-12261519-60102b91') { calls++; await gate; } else worked.push(host); },
        });
        const started = performance.now(), timed = await hungRun();
        timedErrors = timed.errors;
        assert.ok(performance.now() - started < 3000, 'hung retirement releases the line within the limit');
        assert.deepEqual(timed.errors, ['spot-aws-12261519-60102b91: Error: retire(over budget)']);
        assert.deepEqual(worked, ['spot-aws-other']);
        const held = await hungRun();
        assert.equal(calls, 1, 'a still-running retirement is never launched twice');
        assert.ok(held.errors.some(error => error.startsWith('spot-aws-12261519-60102b91: ')));
        finish();
        await new Promise(resolve => setTimeout(resolve, 20));
        const after = await hungRun();
        assert.deepEqual(after.errors, []);
        assert.equal(calls, 1, 'a late success is consumed without launching again');
        assert.deepEqual(worked, ['spot-aws-other']);
      }
      // Two actual processes contend, then the first is cut while its provider call is pending.
      const crossRoot = join(ctx.universeRoot, 'cross-process'), crossLedger = resourceLedgerPath(crossRoot);
      const crossNames = ['spot-aws-12261519-60102b91', 'spot-aws-other', 'spot-aws-cut'];
      mkdirSync(dirname(crossLedger), { recursive: true });
      writeFileSync(crossLedger, crossNames.map(host => JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
      } })).join('\n') + '\n');
      const crossDir = join(crossRoot, 'host-registry/reconcile'); mkdirSync(crossDir, { recursive: true });
      const crossMatches = crossNames.map(host => ({ host, provider: 'aws', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(crossDir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [], matches: crossMatches,
        drift: crossMatches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'aws' })) }));
      const helper = fileURLToPath(new URL('./fixtures/host-check-process.ts', import.meta.url));
      const launch = (label: string) => spawn(process.execPath, [helper, crossRoot, now.toISOString(), label], { stdio: 'ignore' });
      const waitFor = async (path: string) => {
        const deadline = Date.now() + 10000;
        while (!existsSync(path) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        assert.ok(existsSync(path), `timed out waiting for ${path}`);
      };
      const p1 = launch('first'); let p2: ReturnType<typeof spawn> | undefined, p3: ReturnType<typeof spawn> | undefined;
      try {
        await waitFor(join(crossRoot, 'in-flight'));
        const pending = JSON.parse(readFileSync(join(crossRoot, 'host-registry/sanity-retirements.json'), 'utf8'));
        assert.ok(pending.pending.some((row: { host: string }) => row.host === 'spot-aws-cut'));
        p2 = launch('second');
        await waitFor(join(crossRoot, 'first.json'));
        await waitFor(join(crossRoot, 'second.json'));
        const beforeCut = JSON.parse(readFileSync(join(crossRoot, 'first.json'), 'utf8'));
        assert.ok(beforeCut.errors.includes('spot-aws-12261519-60102b91: Error: unknown: the fleet list still uses it (ready)'));
        assert.ok(beforeCut.errors.includes('spot-aws-cut: Error: retire(over budget)'));
        assert.deepEqual(readFileSync(join(crossRoot, 'provider-calls'), 'utf8').trim().split('\n').sort(), ['first:spot-aws-cut', 'first:spot-aws-other']);
        const stopped = new Promise(resolve => p1.once('exit', resolve));
        p1.kill('SIGKILL'); await stopped;
        p3 = launch('recovered'); await waitFor(join(crossRoot, 'recovered.json'));
        const recovery = JSON.parse(readFileSync(join(crossRoot, 'recovered.json'), 'utf8'));
        assert.deepEqual(recovery.errors, ['spot-aws-12261519-60102b91: Error: unknown: the fleet list still uses it (ready)']);
        assert.deepEqual(readFileSync(join(crossRoot, 'provider-calls'), 'utf8').trim().split('\n').sort(), ['first:spot-aws-cut', 'first:spot-aws-other', 'recovered:spot-aws-cut']);
        const journal = JSON.parse(readFileSync(join(crossRoot, 'host-registry/sanity-retirements.json'), 'utf8'));
        assert.ok(!journal.pending.some((row: { host: string }) => row.host === 'spot-aws-cut'));
        assert.equal(journal.done.length, 2);
        const report = JSON.parse(readFileSync(join(crossRoot, 'host-registry/sanity.json'), 'utf8'));
        assert.equal(report.failedItems['spot-aws-12261519-60102b91'].why, 'Error: unknown: the fleet list still uses it (ready)');
      } finally { p1.kill('SIGKILL'); p2?.kill('SIGKILL'); p3?.kill('SIGKILL'); }
      ctx.recorder.event('aws-host-check.replay', { errors: first.errors, timed: timedErrors, retired, goals, calls, crossProcessRecovery: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error).replaceAll('\n', ' | ')); }
  },
}];
