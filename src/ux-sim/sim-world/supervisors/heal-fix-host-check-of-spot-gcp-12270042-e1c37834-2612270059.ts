import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanityTick, notToRetire } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { createRun, loadRun, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12270042-E1C37834-2612270059',
  title: 'Host check refusal stays local and expires',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'host-check-'));
      const ledger = resourceLedgerPath(root), start = new Date(), bad = 'spot-gcp-12270042-e1c37834', good = 'spot-good';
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
      const failure = 'spot-gcp-12270042-e1c37834: Error: unknown: the fleet list still uses it (ready)';
      const first = await run(0);
      assert.equal(first.outcome, 'ok');
      assert.deepEqual(first.errors, [failure], 'failure must remain visible');
      assert.deepEqual(calls, ['spot-gcp-12270042-e1c37834', 'spot-good'], 'unrelated host proceeds');
      const held = await run(299999);
      assert.deepEqual(held.errors, [failure], 'failure remains visible while held');
      assert.deepEqual(calls, ['spot-gcp-12270042-e1c37834', 'spot-good'], 'no retry before five minutes');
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
      assert.deepEqual(calls, ['spot-gcp-12270042-e1c37834', 'spot-good', 'spot-gcp-12270042-e1c37834']);
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8')).pending, []);
      ctx.recorder.event('host-check.replay', { failure, calls, retryMs: 300000 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
