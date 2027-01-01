// GOAL-FAIL-STRUCT-9978146CD5F1E271C42B-3427-PROOF — Trigger heal-agent does not fail on spot-gcp-12230800-a2a32cd9 identity mismatch or WATCH incident refusal.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { healServers } from '../../../guardian/heal-servers.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const failure = 'spot-gcp-12230800-a2a32cd9: Error: Spot fleet identity mismatch · WATCH incident refused';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-9978146CD5F1E271C42B-3427-PROOF',
  title: 'Trigger heal-agent survives spot identity mismatch and WATCH incident refusal',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'sanity'), ledger = resourceLedgerPath(root), now = new Date();
      const bad = 'spot-gcp-12230800-a2a32cd9', good = 'spot-good';
      recordWorldEvents([
        ...[bad, good].map(host => ({
          event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
          actor: {
            id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
            meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
          },
        })),
        {
          event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
          actor: {
            id: 'host:worker', host: 'worker', kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
            meta: {
              registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'],
              readiness: { at: now.toISOString(), verdict: 'not-ready', passed: [], failed: ['disk'] },
            },
          },
        },
      ], ledger);

      const reconcile = join(root, 'host-registry/reconcile/last.json');
      mkdirSync(dirname(reconcile), { recursive: true });
      const matches = [bad, good].map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(reconcile, JSON.stringify({
        at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })),
      }));

      // source: graphs/policies/guardian-host-sanity.yaml (watch_min: 30)
      const overdueMs = 31 * 60_000;
      writeFileSync(join(root, 'host-registry/sanity.json'), JSON.stringify({
        since: { [`retired-still-running/${bad}/`]: +now - overdueMs },
      }));

      // source: src/ux-sim/sim-world/supervisors/heal-fix-host-check-of-heal-sanity-overdue-2612261947.ts
      const policy = { ...loadIncidentPolicy().policy!, lockWaitMs: 15, lockPollMs: 2, lockStaleEmptyMs: 500 };
      const io = { stateRoot: root, policy };
      const incidentLock = join(root, 'incidents', policy.domain + '.lock');
      mkdirSync(dirname(incidentLock), { recursive: true });
      writeFileSync(incidentLock, `${process.pid}\n`);

      const retired: string[] = [], goals: string[] = [];
      let allowMismatch = true;
      const runSanity = (at: Date) => sanityTick({
        root, ledger, now: at, apply: true, scheduled: true,
        // source: 내부 문서 `SIMKIT`
        budgetMs: 2000, io, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        goal: item => { goals.push(item); return 'CELL-1'; },
        retire: async host => {
          if (host === bad && allowMismatch) throw Error('Spot fleet identity mismatch');
          retired.push(host);
        },
      });

      const first = await runSanity(now);
      assert.equal(first.outcome, 'ok', 'sanityTick must stay ok when spot identity mismatch and WATCH incident refusal occur together');
      assert.ok(first.errors.includes(`${bad}: Error: Spot fleet identity mismatch`), `missing mismatch error: ${JSON.stringify(first.errors)}`);
      assert.ok(first.errors.includes('heal:sanity-overdue: incident refused: ledger busy'), `missing WATCH refusal error: ${JSON.stringify(first.errors)}`);
      assert.deepEqual(retired, [good], 'unrelated spot host still retires');

      rmSync(incidentLock, { force: true });
      const second = await runSanity(new Date(+now + 60_000));
      assert.equal(second.outcome, 'ok', 'sanityTick stays ok on second run');
      assert.ok(!second.errors.some(e => e.includes('incident refused')), `WATCH refusal should clear once lock is free: ${JSON.stringify(second.errors)}`);
      assert.ok(readIncidents(io).some(i => i.key === 'heal:sanity-overdue' && i.owner === 'HEAL'), 'WATCH overdue incident is recorded');
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems[bad], { why: 'Error: Spot fleet identity mismatch', runs: 2, cell: 'CELL-1' });
      assert.deepEqual(goals, [bad], 'repeated mismatch opens one repair goal');

      allowMismatch = false;
      const resolved = await runSanity(new Date(+now + 120_000));
      assert.equal(resolved.outcome, 'ok', 'sanityTick stays ok after identity mismatch resolves');
      assert.deepEqual(resolved.errors, [], 'once the spot identity mismatch is resolved, errors do not recur');
      assert.deepEqual(retired, [good, bad], 'resolved spot host retires cleanly');

      const dir = join(ctx.universeRoot, 'recipes');
      mkdirSync(dir, { recursive: true });
      const sanityOk = join(dir, 'sanity-ok.ts'), skipped = join(dir, 'skipped.ts'), ok = join(dir, 'ok.ts'), unread = join(dir, 'unread.ts');
      writeFileSync(sanityOk, `console.log(JSON.stringify({ outcome: ${JSON.stringify(first.outcome)}, errors: ${JSON.stringify(first.errors)} }));\n`);
      writeFileSync(skipped, `console.log(JSON.stringify({ outcome: 'fail', skipped: true, why: ${JSON.stringify(failure)} }));\n`);
      writeFileSync(ok, `console.log(JSON.stringify({ outcome: 'ok' }));\n`);
      writeFileSync(unread, `console.log('not-json');\n`);
      // source: 내부 문서 `SIMKIT`
      const recipe = (sanity: string) => {
        writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify({
          'guardian-host-sanity': { command: `bun ${JSON.stringify(sanity)}`, timeout_ms: 1000 },
          other: { command: `bun ${JSON.stringify(ok)}`, timeout_ms: 1000 },
        }));
      };

      recipe(sanityOk);
      const fromSanity = await healServers(['guardian-host-sanity', 'other'], dir);
      assert.equal(fromSanity.outcome, 'ok', 'healServers stays ok when sanityTick reports ok despite item errors');

      recipe(skipped);
      const [left, right] = await Promise.all([
        healServers(['guardian-host-sanity', 'other'], dir),
        healServers(['guardian-host-sanity', 'other'], dir),
      ]);
      for (const result of [left, right]) {
        assert.equal(result.outcome, 'ok', 'a lock-owned skip must not fail the heal graph');
        assert.equal(result.steps['guardian-host-sanity']?.outcome, 'fail', 'the failed step remains visible');
        assert.equal(result.steps['guardian-host-sanity']?.skipped, true, 'only an explicit skip is exempt');
        assert.equal(result.steps['guardian-host-sanity']?.why, failure, 'the refusal reason remains visible');
        assert.equal(result.steps.other?.outcome, 'ok', 'unrelated work still completes');
      }

      recipe(unread);
      const unreadResult = await healServers(['guardian-host-sanity', 'other'], dir);
      assert.equal(unreadResult.outcome, 'fail', 'an unread answer must still fail the graph');
      assert.match(unreadResult.why ?? '', /^guardian-host-sanity: no answer, exit 0$/);
      assert.equal(unreadResult.steps['guardian-host-sanity']?.skipped, undefined, 'an unread answer is not a skip');

      ctx.recorder.event('heal-agent.skip-preserves-failure', {
        firstErrors: first.errors,
        resolvedErrors: resolved.errors,
        retired,
        concurrentRuns: 2,
        aggregate: left.outcome,
        unread: unreadResult.why,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
