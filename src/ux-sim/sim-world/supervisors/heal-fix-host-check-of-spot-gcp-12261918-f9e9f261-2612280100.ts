import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { parse } from 'yaml';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { createRun, loadRun, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12261918-F9E9F261-2612280100',
  title: 'A mismatched spot registry row holds only its host',
  async run(ctx) {
    try {
      {
      const root = join(ctx.universeRoot, 'mismatched-spot'), ledger = resourceLedgerPath(root), now = new Date();
      const bad = 'spot-gcp-12261918-f9e9f261', good = 'spot-gcp-unrelated';
      recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'off' as const,
        meta: { registryState: 'retired', tags: ['billing:spot', host === bad ? 'cloud:aws' : 'cloud:gcp'] },
      } })), ledger);
      const dir = join(root, 'host-registry/reconcile'); mkdirSync(dir, { recursive: true });
      const matches = [bad, good].map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const calls: string[] = [];
      const run = () => sanityTick({ root, ledger, now, apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        retire: async host => { calls.push(host); },
      });
      const started = performance.now(), first = await run();
      const failure = 'spot-gcp-12261918-f9e9f261: Error: Retirement requires a matching spot registry row';
      assert.deepEqual(first.errors, [failure], 'the original refusal remains visible');
      assert.deepEqual(calls, ['spot-gcp-unrelated'], 'the unrelated host proceeds and the mismatched one is not retired');
      assert.ok(performance.now() - started < 5000, 'the check releases the line within five seconds');
      const second = await run();
      assert.deepEqual(second.errors, [failure], 'the refusal remains visible on the next automatic check');
      assert.deepEqual(calls, ['spot-gcp-unrelated'], 'the completed host is not retired twice');
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.errors, [failure], 'the persisted report retains the original failure');
      // Use the shipped HEAL cron, graph runner and server fan-out. Only host inputs and
      // outside devices are synthetic. Advancing the clock never manually requests a fire.
      const repo = resolve(import.meta.dir, '../../../..'), scheduledRoot = join(ctx.universeRoot, 'scheduled');
      const scheduledLedger = resourceLedgerPath(scheduledRoot);
      let clock = new Date(Math.floor(Date.now() / 300000) * 300000);
      recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: clock.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'off' as const,
        meta: { registryState: 'retired', tags: ['billing:spot', host === bad ? 'cloud:aws' : 'cloud:gcp'] },
      } })), scheduledLedger);
      const censusDir = join(scheduledRoot, 'host-registry/reconcile'); mkdirSync(censusDir, { recursive: true });
      writeFileSync(join(censusDir, 'last.json'), JSON.stringify({ at: clock.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const graphDir = join(scheduledRoot, 'graph'); mkdirSync(graphDir, { recursive: true });
      const graphSource = join(repo, 'graphs/triggers/heal-agent.yaml');
      writeFileSync(join(graphDir, 'heal-agent.yaml'), oldFormText(readFileSync(graphSource, 'utf8'), graphSource));
      const script = join(graphDir, 'host.ts'), timeFile = join(graphDir, 'clock'), resultsFile = join(graphDir, 'results.jsonl');
      writeFileSync(script, `import { sanityTick } from ${JSON.stringify(new URL('../../../guardian/host-sanity.ts', import.meta.url).href)};
import { loadIncidentPolicy } from ${JSON.stringify(new URL('../../../kit/incident/index.ts', import.meta.url).href)};
import { readFileSync, appendFileSync } from 'node:fs';
const root=${JSON.stringify(scheduledRoot)}, now=new Date(readFileSync(${JSON.stringify(timeFile)},'utf8'));
const r=await sanityTick({root,ledger:${JSON.stringify(scheduledLedger)},now,apply:true,scheduled:true,budgetMs:2000,
 io:{stateRoot:root,policy:loadIncidentPolicy().policy!},panes:()=>[],federation:()=>({hosts:[],seats:{},path:root}),
 retire:async host=>appendFileSync(${JSON.stringify(join(graphDir, 'calls'))},host+'\\n')});
appendFileSync(${JSON.stringify(resultsFile)},JSON.stringify(r)+'\\n'); console.log(JSON.stringify({outcome:r.outcome,errors:r.errors}));`);
      const recipes = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string; timeout_ms: number }>;
      assert.ok(recipes['heal-servers']!.command.includes('guardian-host-sanity'));
      writeFileSync(join(graphDir, 'recipes.yaml'), JSON.stringify({
        'heal-tick': { command: `echo '{"outcome":"ok"}'`, timeout_ms: 20000 },
        'heal-servers': { command: recipes['heal-servers']!.command.replace('$ELANOUS_GRAPH_DIR/../..', repo), timeout_ms: 60000 },
        'guardian-host-sanity': { command: `bun ${JSON.stringify(script)}`, timeout_ms: 20000 },
        'host-room': { command: `echo '{"outcome":"ok"}'`, timeout_ms: 20000 },
        'host-room-list': { command: `echo '{"outcome":"ok"}'`, timeout_ms: 20000 },
        'disk-grow': { command: `echo '{"outcome":"ok"}'`, timeout_ms: 20000 },
      }));
      const db = openTriggerRegistry(join(scheduledRoot, 'registry'));
      try {
        const decl = readTriggerDecl('graphs/triggers/heal-agent.yaml', repo);
        assert.equal(decl.cron, '*/5 * * * *');
        registerTrigger(db, decl, { now: clock, packageRoot: repo });
        const graphRuns: string[] = [];
        const deps = { now: () => clock, vars: { seatState: scheduledRoot, stateRoot: scheduledRoot },
          runGraph: async (_row: unknown, _input: unknown, runId: string) => {
            writeFileSync(timeFile, clock.toISOString());
            const graph = await runGraph(join(graphDir, 'heal-agent.yaml'), { deps: { root: join(graphDir, 'state') }, quiet: true });
            graphRuns.push(graph.status);
            return { status: graph.status === 'done' ? 'done' as const : 'failed' as const, runId };
          }, postCard: async () => 'card', scheduleAction: async () => {} };
        await tickTriggers(db, deps, { only: 'heal-agent' });
        clock = new Date(+clock + 300000);
        await tickTriggers(db, deps, { only: 'heal-agent' });
        assert.deepEqual(graphRuns, ['done', 'done'], 'both cron windows reached the real HEAL graph');
        const reports = readFileSync(resultsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.equal(reports.length, 2, 'the scheduler launched the next check after five minutes');
        assert.deepEqual(reports.map(r => r.errors), [[failure], [failure]], 'the original refusal survives the scheduled retry');
        assert.equal(readFileSync(join(graphDir, 'calls'), 'utf8'), 'spot-gcp-unrelated\n', 'unrelated work completes only once');
      } finally { db.close(); }
      ctx.recorder.event('host-check.mismatched-registry', { errors: saved.errors, calls, scheduledRetryMs: 300000 });
      }
      {
      const root = join(ctx.universeRoot, 'registry-refusal'), ledger = resourceLedgerPath(root);
      const start = new Date(), bad = 'spot-gcp-12261918-f9e9f261', good = 'spot-good';
      recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: start.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'off' as const,
        meta: { registryState: 'retired', tags: host === bad ? ['billing:spot', 'cloud:aws'] : ['billing:spot', 'cloud:gcp'] },
      } })), ledger);
      const matches = [bad, good].map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      mkdirSync(join(root, 'host-registry/reconcile'), { recursive: true });
      writeFileSync(join(root, 'host-registry/reconcile/last.json'), JSON.stringify({ at: start.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const calls: string[] = [];
      const tick = (ms: number) => sanityTick({ root, ledger, now: new Date(+start + ms), apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: root }), retire: async host => { calls.push(host); } });
      const failure = 'spot-gcp-12261918-f9e9f261: Error: Retirement requires a matching spot registry row';
      const first = await tick(0);
      assert.deepEqual(first.errors, [failure], 'real registry refusal stays visible');
      assert.deepEqual(calls, ['spot-good'], 'the other host proceeds');
      const journal = () => JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8'));
      assert.equal(journal().pending[0]?.retryAt, +start + 300000, 'the affected hold has a five-minute deadline');
      assert.deepEqual((await tick(299999)).errors, [failure], 'the held refusal stays visible');
      assert.deepEqual(calls, ['spot-good'], 'no duplicate call while held');
      const version = '0.4.30', releaseNow = new Date(+start + 299999);
      const clock = { rehearsalAt: new Date(+start - 3600000).toISOString(), cutAt: new Date(+start - 1800000).toISOString(), publishAt: new Date(+start + 3600000).toISOString() };
      const opts = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
      const release = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep'), notesFile: join(root, 'notes') }, releaseNow, opts);
      for (const step of Object.values(release.steps)) { step.status = 'done'; step.by = 'fixture-receipt'; }
      release.steps['dev-bump'] = { status: 'pending' }; release.steps.publish = { status: 'pending' }; saveRun(root, release);
      const starts: string[] = [];
      const deps: ExecDeps = { stateRoot: root, now: () => releaseNow, mode: () => 'live', planOptions: opts,
        probes: { now: () => releaseNow, readJson: () => null, readLines: () => [], mtimeMs: () => null, watch: async () => null,
          cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
        detect: async () => null, alive: () => false, post: () => 'fixture-mail',
        start: (step, _cmd, log, rc) => { starts.push(step.id); writeFileSync(log, 'completed\n'); writeFileSync(rc, '0'); return 12345; } };
      await tickRelease(version, deps); await tickRelease(version, deps);
      assert.deepEqual(starts, ['dev-bump'], 'unrelated release work starts');
      assert.equal(loadRun(root, version)!.steps['dev-bump']!.status, 'done', 'unrelated release work finishes');
      const expired = await tick(300000);
      assert.deepEqual(expired.errors, [failure], 'persistent mismatch remains visible at expiry');
      assert.deepEqual(journal().pending, [], 'persistent mismatch hold expires without intervention');
      assert.deepEqual(calls, ['spot-good'], 'unsafe retirement is still refused at expiry');
      const later = await tick(600000);
      assert.deepEqual(later.errors, [failure], 'persistent mismatch remains visible on later checks');
      assert.deepEqual(journal().pending, [], 'persistent mismatch does not recreate the hold');
      assert.deepEqual(calls, ['spot-good'], 'persistent mismatch never reaches the provider');
      recordWorldEvents([{ event: 'world-actor', at: new Date(+start + 900000).toISOString(), by: 'SIM', actor: {
        id: 'host:' + bad, host: bad, kind: 'host', mode: 'owner', registered: true,
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] } } }], ledger);
      const after = await tick(900000);
      assert.deepEqual(after.errors, [], 'retirement can proceed after the registry recovers');
      assert.deepEqual(calls, ['spot-good', 'spot-gcp-12261918-f9e9f261'], 'the affected host is retried');
      assert.deepEqual(journal().pending, [], 'no hold remains');
      ctx.recorder.event('host-check.replay', { failure, calls, retryMs: 300000 });
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
