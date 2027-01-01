// ONBOARD-FAILURE-ENDS-WHEN-READY — 12-29: a server failed its preparation once, was put right and measured ready every few minutes, and still
// took no body for 19 hours. Real: the world ledger, the guardian's record of its acts, the facts and the admission of a host. Synthetic: the rows.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { laneRequires } from '../../../kit/host-readiness/contract.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { spotOnboardFailuresFromActs } from '../../../kit/res-organs/world-rows-live.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONBOARD-FAILURE-ENDS-WHEN-READY', title: 'A failed preparation keeps a server out until its own later check finds it ready',
  async run(ctx) {
    const { contract } = liveReadinessGate(), passed = [...new Set([...contract!.lanes.keys()].flatMap(lane => [...laneRequires(contract!, lane)]))];
    const run = (name: string, measured: string, verdict: 'ready' | 'not-ready', failed: string[] = [], fails = at(-6)) => {
      const host = `spot-gcp-sim-${name}`, ledgerPath = join(ctx.universeRoot, name, 'world.jsonl'); mkdirSync(dirname(ledgerPath), { recursive: true });
      recordWorldEvents([{ event: 'world-actor', at: at(-120), by: 'SIM', actor: { id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live', ip: '100.64.0.9',
        meta: { registryState: 'active', registryHealth: 'ready', roles: ['hand'], tags: ['role:hand', 'billing:spot'], paid: true, paidApproved: true, readiness: { at: measured, verdict, passed: passed.filter(x => !failed.includes(x)), failed } } } }] as never, ledgerPath);
      const f = resourceFacts({ ledgerPath, policyFile: join(ctx.universeRoot, 'none.json'), fresh: true }).hosts.find(h => h.host === host)!;
      const acts = spotOnboardFailuresFromActs([{ action: 'spot-onboard', target: host, at: fails, ok: false, line: '[door] registry degraded' }] as never);
      const none = eligibility(f, 'ta-launch', undefined, undefined, undefined, { onboardFailures: new Map() }), row = eligibility(f, 'ta-launch', undefined, undefined, undefined, { onboardFailures: acts });
      return [none.ok, row.ok, row.why.replace(/^role.*/u, 'role')];
    };
    try {
      const seen = {
        later: run('later', at(-3), 'ready'),
        before: run('before', at(-10), 'ready'),           // the check is older than the failure
        again: run('again', at(-3), 'ready', [], at(-1)),  // it failed again after the check
        unread: run('unread', at(-3), 'ready', [], 'no time'),
      };
      ctx.recorder.event('onboard-failure', { seen });
      const no = [true, false, 'spot-onboard failed ([door] registry degraded)'];
      assert.deepEqual(seen, { later: [true, true, 'role'], before: no, again: no, unread: no });
      assert.equal(run('unfit', at(-3), 'not-ready', ['git_identity'])[1], false);
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'a failed preparation outlived the check that found the server ready, or ended without one', diff: String((e as Error).message).replace(/\s+/gu, ' ').slice(0, 1500) }; }
  },
}];
