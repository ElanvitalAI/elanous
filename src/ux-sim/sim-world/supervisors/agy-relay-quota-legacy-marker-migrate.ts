import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { debug } from '../../../debug/log.js';
import { catalogRoute, loadLlmCatalog, routePayerKey } from '../../../kit/resource-facts/llm-catalog.js';
import { livePacing, livePayerCurve, livePoolFactor, llmMixPath, recordRelayQuota, resetLivePacing } from '../../../kit/resource-facts/llm-mix.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { llmUsageCachePath, writeLlmUsageSnapshot, type LlmUsageAccount } from '../../../statusline/sources/llm-usage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = ['PROOF', 'EMPTY', 'REPLAY', 'WRITE'].map(mode => ({
  id: `GOAL-AGY-RELAY-QUOTA-LEGACY-MARKER-MIGRATE-${mode}`, title: `Legacy quota migration: ${mode}`,
  async run(ctx) {
    const prior = process.env.ELANOUS_STATE_DIR;
    const log = debug.log;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    const migrations: Record<string, unknown>[] = [];
    debug.log = (category, event, data) => {
      if (category === 'llm-mix' && event === 'relay-quota-migrated') migrations.push(data as Record<string, unknown>);
    };
    try {
      resetLivePacing();
      const catalog = loadLlmCatalog();
      const relay = loadRelayPolicy(llmMixPath()).policy;
      const route = catalogRoute(relay.backends[relay.order[0]!]!.route, catalog);
      const peer = catalog.models.flatMap(m => m.routes).find(r => r.provider === route.provider && r.pool && r.pool !== route.pool)!;
      const parent = route.payer ?? route.provider;
      const closed = routePayerKey(route), open = routePayerKey(peer);
      const now = Date.now(), until = now + 86400_000, longer = until + 86400_000;
      const path = llmUsageCachePath();
      assert.equal(path, llmUsageCachePath(ctx.universeRoot));
      writeLlmUsageSnapshot(path, { ts: now, accounts: mode === 'EMPTY' ? [] : [route, peer].map((r, i) => ({
        provider: r.provider as LlmUsageAccount['provider'], account: r.pool!, status: 'ok',
        usedPercent: i ? 1 : 100, resetsAt: until,
      })) });
      const quota = path + '.relay-quota';
      writeFileSync(quota, JSON.stringify({ [parent]: new Date(until).toISOString(), ...(mode === 'WRITE' ? { [closed]: longer } : {}) }));
      if (mode === 'WRITE') recordRelayQuota(open, until);
      const pacing = livePacing(now)!;
      const saved = JSON.parse(readFileSync(quota, 'utf8'));
      assert.equal(saved[parent], undefined);
      assert.equal(saved[closed], mode === 'WRITE' ? longer : until);
      assert.equal(pacing.exhausted?.has(closed), true);
      assert.equal(livePoolFactor(closed, now), 0);
      const all = mode === 'EMPTY' || mode === 'WRITE';
      assert.equal(livePoolFactor(open, now) > 0, !all);
      assert.equal(pacing.factors[parent]! > 0, !all);
      assert.equal(livePayerCurve(parent, now) > 0, !all);
      assert.equal(migrations.length, 1);
      assert.equal(migrations[0]!.reason, mode === 'EMPTY' ? 'no-limit-evidence-all-pools' : 'usage-at-limit');
      if (mode === 'REPLAY') {
        const bytes = readFileSync(quota, 'utf8');
        resetLivePacing();
        livePacing(now);
        assert.equal(readFileSync(quota, 'utf8'), bytes);
        assert.equal(migrations.length, 1);
      }
      ctx.recorder.event('quota.migration', { mode, saved, migrations, parentFactor: pacing.factors[parent] });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally {
      debug.log = log;
      if (prior === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prior;
      resetLivePacing();
    }
  },
}));
