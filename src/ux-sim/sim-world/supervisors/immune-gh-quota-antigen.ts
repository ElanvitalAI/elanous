import { strict as assert } from 'node:assert';
import { governGhRun, liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { readRateWindowFile, writeRateWindowFile } from '../../../kit/gh-governor/rate-window.js';
import { readMemory } from '../../../kit/immune/memory-ledger.js';
import type { SimWorldScenario } from '../types.js';

const query = ['api', 'graphql', '-f', 'query={viewer{login}}'];
const mutation = ['api', 'graphql', '-f', 'query=mutation { synthetic }'];
const rest = ['api', 'user'];

function scene(id: string, title: string, mode: 'response' | 'counter' | 'stale'): SimWorldScenario {
  return { id, title, async run(ctx) {
    try {
      const stateRoot = ctx.universeRoot;
      let now = Date.UTC(2026, 11, 22);
      const reset = now / 1000 + 120;
      const deps = { stateRoot, seat: '', policy: liveGhGovernorPolicy()!, now: () => now,
        rateWindow: () => readRateWindowFile(stateRoot) };
      let calls = 0;
      const run = (args: string[], error?: object) => governGhRun(deps, args, () => {
        calls++;
        return { status: error ? 1 : 0, stdout: Buffer.from(error ? JSON.stringify(error) : ''), stderr: Buffer.alloc(0) };
      });
      const memory = () => readMemory(stateRoot).filter(r => r.key === 'pr:gh.graphql-quota:exhausted');
      const empty = (until: number) => writeRateWindowFile(stateRoot, {
        at: now, core: null, graphql: { limit: 100, remaining: 0, reset: until },
      });
      if (mode === 'response') {
        run(query, { errors: [{ type: 'RATE_LIMITED' }] });
        assert.equal(memory().length, 1);
      } else {
        if (mode === 'stale') {
          empty(now / 1000);
          assert.equal(run(query).status, 0);
          run(query, { data: { body: 'RATE_LIMITED' } });
          assert.equal(memory().length, 0);
          assert.equal(run(query).status, 0);
        }
        empty(reset);
      }
      const before = calls;
      assert.equal(run(query).refused, 'cooldown');
      assert.equal(run(mutation).refused, 'cooldown');
      assert.equal(calls, before);
      assert.equal(run(rest).status, 0);
      const until = deps.rateWindow()!.graphql!.reset;
      assert.equal(until, mode === 'response' ? now / 1000 + 3600 : reset);
      assert.deepEqual(memory().map(r => r.body.eventId), [`gh.graphql-quota:${until}`]);
      now = until * 1000;
      assert.equal(run(query).status, 0);
      assert.equal(calls, before + 2);
      ctx.recorder.event('sup:graphql-hold', { until, receipts: memory().length });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'graphql-hold-mismatch', diff: String(error) }; }
  } };
}

export const simWorldScenarios = [
  scene('GOAL-IMMUNE-GH-QUOTA-ANTIGEN-PROOF', 'Structured GraphQL limit defers calls until reset', 'response'),
  scene('IMMUNE-GH-QUOTA-COUNTER', 'Repeated read and mutation holds share one receipt and spare REST', 'counter'),
  scene('IMMUNE-GH-QUOTA-STALE', 'Ignore expired counters and content before a fresh exhaustion', 'stale'),
];
