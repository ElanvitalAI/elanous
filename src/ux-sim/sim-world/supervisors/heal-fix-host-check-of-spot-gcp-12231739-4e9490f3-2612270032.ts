import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminateTree } from '../../../shell-primitive/terminate-tree.js';
import { notToRetire, sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { createRun, loadRun, markDone, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { flipBoardAfterPublish, readBoardRecord } from '../../../release-loop/current-board.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12231739-4E9490F3-2612270032',
  title: 'A ready GCP spot refusal leaves another host moving',
  async run(ctx) {
    try {
      {
      const root = join(ctx.universeRoot, 'ready-host'), ledger = resourceLedgerPath(root);
      let now = new Date();
      const names = ['spot-gcp-12231739-4e9490f3', 'spot-good'];
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, names.map(host => JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } })).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile');
      mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const fleet = names.map(host => ({ host, provider: 'gcp', market: 'spot', instanceId: host + '-id', state: host === names[0] ? 'ready' : 'retired' }));
      const retired: string[] = [], goals: string[] = [];
      let slow = false, hostFinished = false, entered!: () => void;
      const checking = new Promise<void>(resolve => { entered = resolve; });
      const run = () => sanityTick({ root, ledger, now, apply: true, budgetMs: 12000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        goal: item => { goals.push(item); return 'CELL-1'; },
        retire: async (host, provider, instance) => {
          const why = notToRetire(fleet, ['ready'], host, provider, instance);
          if (why) {
            if (slow) { entered(); await new Promise(resolve => setTimeout(resolve, 1500)); hostFinished = true; }
            throw Error(why);
          }
          retired.push(host);
        },
      });
      const start = performance.now(), first = await run();
      assert.ok(performance.now() - start < 10000, 'host check did not return within ten seconds');
      assert.deepEqual(first.errors, ['spot-gcp-12231739-4e9490f3: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-good']);
      // Exercise an actual release graph step while the affected host check is in flight.
      // The external publication is synthetic; tickRelease and the board ledger writer are real.
      const releaseRoot = join(ctx.universeRoot, 'release'), version = '0.4.29';
      mkdirSync(releaseRoot, { recursive: true });
      const releaseNow = new Date('2026-12-27T04:00:00Z');
      const plan = { instanceRoot: releaseRoot, repo: releaseRoot, seatState: releaseRoot };
      createRun(releaseRoot, { version, quick: true, clock: { rehearsalAt: '2026-12-26T06:00:00Z', cutAt: '2026-12-26T12:00:00Z', publishAt: releaseNow.toISOString() } }, releaseNow, plan);
      markDone(releaseRoot, version, 'publish', 'OP', 'synthetic publish-complete', releaseNow, plan);
      const deps: ExecDeps = { stateRoot: releaseRoot, planOptions: plan, now: () => releaseNow, mode: () => 'live', probes: {} as ExecDeps['probes'],
        detect: async () => null, start: () => 1, alive: () => false, post: () => 'sim',
        flipBoard: (published, input) => {
          const r = flipBoardAfterPublish({ published, by: input.by, cause: input.cause, now: input.now, ledgerRoot: releaseRoot });
          return { kind: r.kind, current: r.record.current, previous: r.record.previous };
        }, boardCells: () => [] };
      // Main holds a refusal for five minutes before calling the host again.
      now = new Date(+now + 300000);
      slow = true;
      const pending = run();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([checking, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('host check did not start')), 10000); })]); }
      finally { clearTimeout(timer); }
      await tickRelease(version, deps);
      assert.equal(hostFinished, false, 'release step must finish while host check is still in flight');
      assert.equal(readBoardRecord(releaseRoot)?.current, '0.4.30');
      assert.equal(readBoardRecord(releaseRoot)?.previous, '0.4.29');
      assert.equal(loadRun(releaseRoot, version)?.steps['board-flip']?.status, 'done');
      const second = await pending;
      assert.equal(hostFinished, true);
      assert.deepEqual(second.errors, ['spot-gcp-12231739-4e9490f3: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-good']);
      assert.deepEqual(goals, ['spot-gcp-12231739-4e9490f3']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-gcp-12231739-4e9490f3'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
      // A separate job enters the real sanity tick and uses the production retirement process boundary.
      // Only the outside worker is fake: it never answers and keeps an OS process alive.
      now = new Date(+now + 300000);
      const worker = join(root, 'hung-retire.js'), job = join(root, 'hung-job.ts'), pidFile = join(root, 'hung-worker.pid');
      writeFileSync(worker, `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); const parent=process.ppid; setInterval(() => { if (process.ppid !== parent) process.exit(2); }, 1000);`);
      const modulePath = (name: string) => fileURLToPath(new URL(`../../../${name}.ts`, import.meta.url));
      writeFileSync(job, `import { sanityTick } from ${JSON.stringify(modulePath('guardian/host-sanity'))};\n`
        + `import { loadIncidentPolicy } from ${JSON.stringify(modulePath('kit/incident/index'))};\n`
        + `const root=${JSON.stringify(root)}, ledger=${JSON.stringify(ledger)}, now=new Date(${JSON.stringify(now.toISOString())});\n`
        + `const r=await sanityTick({root,ledger,now,apply:true,budgetMs:4000,io:{stateRoot:root,policy:loadIncidentPolicy().policy!},panes:()=>[],federation:()=>({hosts:[],seats:{},path:root}),retireWorker:${JSON.stringify(worker)}});\n`
        + `console.log('REPLAY '+JSON.stringify(r.errors));\n`);
      const child = spawn(process.execPath, [job], { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '', stderr = '', timedOut = false;
      child.stdout.on('data', data => { output += String(data); });
      child.stderr.on('data', data => { stderr += String(data); });
      let stopping: ReturnType<typeof terminateTree> | undefined;
      const limit = setTimeout(() => { timedOut = true; stopping = terminateTree(child, { group: process.platform !== 'win32', descendants: process.platform === 'win32', firstSignal: 'SIGKILL' }); }, 15000);
      let status: number | null;
      try { status = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); }); }
      finally { clearTimeout(limit); if (stopping) await stopping; }
      assert.equal(timedOut, false, 'hung host job must exit without manual intervention');
      assert.equal(status, 0, stderr);
      assert.ok(output.includes('REPLAY ["spot-gcp-12231739-4e9490f3: Error: retire(over budget)"]'), output);
      const pid = Number(readFileSync(pidFile, 'utf8'));
      assert.ok(Number.isInteger(pid) && pid > 1);
      assert.throws(() => process.kill(pid, 0), 'the hung worker must have exited');
      const hungSaved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.equal(hungSaved.failedItems[names[0]!].why, 'Error: retire(over budget)');
      const pendingJournal = JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8'));
      assert.equal(pendingJournal.pending.some((row: { host: string }) => row.host === names[0]), true);
      ctx.recorder.event('ready-host.replay', { errors: first.errors, retired, goals, hung: 'retire(over budget)', release: { previous: '0.4.29', current: readBoardRecord(releaseRoot)?.current } });
      }
      {
      const root = mkdtempSync(join(ctx.universeRoot, 'host-check-'));
      const ledger = resourceLedgerPath(root), start = new Date(), bad = 'spot-gcp-12231739-4e9490f3', good = 'spot-good';
      const names = [bad, good], calls: string[] = [];
      recordWorldEvents(names.map(host => ({ event: 'world-actor' as const, at: start.toISOString(), by: 'SIM',
        actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true,
          declaredState: 'live' as const, meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] } } })), ledger);
      const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      mkdirSync(join(root, 'host-registry/reconcile'), { recursive: true });
      writeFileSync(join(root, 'host-registry/reconcile/last.json'), JSON.stringify({ at: start.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      let state = 'ready';
      const run = (elapsed: number) => sanityTick({ root, ledger, now: new Date(+start + elapsed), apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        retire: async (host, provider, instance) => {
          calls.push(host);
          if (host === bad) {
            const reason = notToRetire([{ host, provider, instanceId: instance, market: 'spot', state }], ['ready'], host, provider, instance);
            if (reason) throw Error(reason);
          }
        } });
      const failure = 'spot-gcp-12231739-4e9490f3: Error: unknown: the fleet list still uses it (ready)';
      const first = await run(0);
      assert.equal(first.outcome, 'ok');
      assert.deepEqual(first.errors, [failure], 'failure must remain visible');
      assert.deepEqual(calls, ['spot-gcp-12231739-4e9490f3', 'spot-good'], 'unrelated host proceeds');
      const held = await run(299999);
      assert.deepEqual(held.errors, [failure], 'failure remains visible while held');
      assert.deepEqual(calls, ['spot-gcp-12231739-4e9490f3', 'spot-good'], 'no retry before five minutes');
      // The guardian and release executor share the same isolated instance root. External command execution alone is faked.
      const version = '0.4.30', releaseNow = new Date(+start + 299999);
      const clock = { rehearsalAt: new Date(+start - 3600000).toISOString(), cutAt: new Date(+start - 1800000).toISOString(), publishAt: new Date(+start + 3600000).toISOString() };
      const opts = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
      const release = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep'), notesFile: join(root, 'notes') }, releaseNow, opts);
      for (const step of Object.values(release.steps)) { step.status = 'done'; step.by = 'fixture-receipt'; }
      release.steps['dev-bump'] = { status: 'pending' };
      release.steps.publish = { status: 'pending' };
      saveRun(root, release);
      const starts: string[] = [];
      const deps: ExecDeps = {
        stateRoot: root, now: () => releaseNow, mode: () => 'live', planOptions: opts,
        probes: { now: () => releaseNow, readJson: () => null, readLines: () => [], mtimeMs: () => null, watch: async () => null,
          cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
          publishedVersions: async () => [], installedVersion: async () => null },
        detect: async () => null, alive: () => false, post: () => 'fixture-mail',
        start: (step, _cmd, log, rc) => { starts.push(step.id); writeFileSync(log, 'completed\n'); writeFileSync(rc, '0'); return 12345; },
      };
      await tickRelease(version, deps);
      await tickRelease(version, deps);
      assert.deepEqual(starts, ['dev-bump'], 'unrelated release step starts while host remains held');
      assert.equal(loadRun(root, version)!.steps['dev-bump']!.status, 'done', 'release step finishes while refusal remains');
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8')).errors, [failure]);
      state = 'drained';
      const after = await run(300000);
      assert.deepEqual(after.errors, [], 'retry completes at five minutes');
      assert.deepEqual(calls, ['spot-gcp-12231739-4e9490f3', 'spot-good', 'spot-gcp-12231739-4e9490f3']);
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8')).pending, []);
      ctx.recorder.event('host-check.replay', { failure, calls, retryMs: 300000 });
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}, {
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12231739-4E9490F3-2612270032',
  title: 'A ready spot refusal does not stop another host',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'host-check'), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-gcp-12231739-4e9490f3', 'spot-good'];
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, names.map(host => JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } })).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile'); mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const fleet = names.map(host => ({ host, provider: 'gcp', market: 'spot', instanceId: host + '-id', state: host === names[0] ? 'ready' : 'retired' }));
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
      assert.deepEqual(first.errors, ['spot-gcp-12231739-4e9490f3: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-good']);
      const second = await run(299999);
      assert.deepEqual(second.errors, ['spot-gcp-12231739-4e9490f3: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-good']);
      assert.deepEqual(goals, ['spot-gcp-12231739-4e9490f3']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-gcp-12231739-4e9490f3'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
      assert.deepEqual(calls, ['spot-gcp-12231739-4e9490f3', 'spot-good']);
      fleet[0]!.state = 'retired';
      const third = await run(300000);
      assert.deepEqual(third.errors, []);
      assert.deepEqual(calls, ['spot-gcp-12231739-4e9490f3', 'spot-good', 'spot-gcp-12231739-4e9490f3']);
      assert.deepEqual(retired, ['spot-good', 'spot-gcp-12231739-4e9490f3']);
      const journal = JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8'));
      assert.deepEqual(journal.pending, []);
      ctx.recorder.event('ready-host.replay', { errors: first.errors, retired, goals });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
