// Real catalog → usage parser → mix → relay HTTP / supply entry points; only vendor I/O is synthetic.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { catalogRoute, loadLlmCatalog, parseLlmCatalog, routePayerKey } from '../../../kit/resource-facts/llm-catalog.js';
import { livePacing, livePoolFactor, livePayerCurve, recordRelayQuota, resetLivePacing, effectiveMix, paceRowsWithBudgets, payerFactors, parseMix, llmMixPath } from '../../../kit/resource-facts/llm-mix.js';
import { llmUsageCachePath, writeLlmUsageSnapshot, type LlmUsageAccount } from '../../../statusline/sources/llm-usage.js';
import { parseAgyUsage } from '../../../llm/acp-llm/backends.js';
import { loadRelayPolicy, relayRefOf, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import { issueBrainReceipt, type SupplyContract } from '../../../kit/brain-supply/index.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function replay(ctx: SimWorldScenarioContext, mode: string) {
  const catalog = loadLlmCatalog();
  const loaded = loadRelayPolicy(llmMixPath());
  assert.deepEqual(loaded.errors, []);
  const head = loaded.policy.order[0]!;
  const next = loaded.policy.order[1]!;
  const headRoute = catalogRoute(loaded.policy.backends[head]!.route, catalog);
  const gem = catalog.models.flatMap(m => m.routes).find(r => r.provider === headRoute.provider && r.pool && r.pool !== headRoute.pool)!;
  const key = routePayerKey(headRoute), gemKey = routePayerKey(gem);
  assert.notEqual(key, gemKey);
  if (mode === 'unmapped') {
    const raw = parse(readFileSync(catalog.path, 'utf8'));
    const family = catalog.models.find(m => m.id === headRoute.model)!.family;
    delete raw.pools[headRoute.provider][family];
    const result = parseLlmCatalog(raw);
    ctx.recorder.event('pool.policy-error', { problems: result.problems });
    assert.equal(result.catalog, null);
    assert.ok(result.problems.some(p => p.includes('.pool: no declared pool')));
    return;
  }
  const now = Date.parse('2026-12-22T00:00:00Z');
  const reset = new Date(now + 5 * 86400_000).toISOString();
  const mix = parseMix(parse(readFileSync(llmMixPath(), 'utf8'))).policy!;
  const snapshot = (missing = false) => parseAgyUsage([
    `${gem.pool}\tWeekly Limit Remaining\t${mode === 'both' || mode === 'legacy' ? 0 : 99}%\t${reset}`,
    ...(missing ? [] : [`${headRoute.pool}\tWeekly Limit Remaining\t${mode === 'quota' || mode === 'reset' || mode === 'legacy' ? 99 : 0}%\t${reset}`]),
  ].join('\n')).map(w => ({ provider: headRoute.provider as LlmUsageAccount['provider'], account: w.pool, status: 'ok' as const, usedPercent: 100 - w.remainingPct, resetsAt: Date.parse(w.resetAt!) }));
  let rows = paceRowsWithBudgets(snapshot(), {}, mix, now);
  let factors = payerFactors(rows, mix, null, now);
  const publish = (missing = false) => {
    assert.equal(llmUsageCachePath(), llmUsageCachePath(ctx.universeRoot));
    writeLlmUsageSnapshot(llmUsageCachePath(ctx.universeRoot), { ts: now, accounts: snapshot(missing) });
    resetLivePacing();
  };
  publish();
  const factor = (payer: string) => livePoolFactor(payer, now);
  if (mode === 'legacy' || mode === 'reset') {
    const limited = mode === 'legacy' ? gemKey : key, open = mode === 'legacy' ? key : gemKey;
    const parent = headRoute.payer ?? headRoute.provider;
    const path = llmUsageCachePath() + '.relay-quota', until = now + 60_000;
    if (mode === 'legacy') writeFileSync(path, JSON.stringify({ [parent]: until }));
    else recordRelayQuota(limited, until);
    assert.equal(factor(limited), 0);
    assert.ok(livePayerCurve(parent, now) > 0);
    assert.equal(livePacing(now)!.exhausted!.has(parent), false);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { [limited]: until });
    const migrated = readFileSync(path, 'utf8');
    livePacing(now + 31_000);
    assert.equal(readFileSync(path, 'utf8'), migrated); // Idempotent: one persisted row.
    recordRelayQuota(limited, until + 60_000);
    recordRelayQuota(limited, until - 1); // A stale reset cannot shorten the shared-pool deadline.
    writeLlmUsageSnapshot(llmUsageCachePath(), { ts: now, accounts: snapshot().map(r => ({ ...r, usedPercent: 1 })) });
    assert.equal(livePayerCurve(limited, until), 0);
    assert.ok(livePayerCurve(open, until) > 0);
    assert.ok(livePayerCurve(limited, until + 60_000) > 0);
    recordRelayQuota(limited, until + 120_000);
    recordRelayQuota(open, until + 120_000);
    assert.equal(livePayerCurve(parent, until + 60_000), 0);
    assert.equal(livePacing(until + 60_000)!.exhausted!.has(parent), true);
    ctx.recorder.event('pool.reset', { mode, parent, key, until });
    return;
  }
  assert.equal(livePayerCurve(headRoute.provider, now) > 0, mode !== 'both');
  assert.equal(livePayerCurve(gemKey, now) > 0, mode !== 'both');
  const policy: RelayPolicy = { ...loaded.policy, backends: { ...loaded.policy.backends,
    'pool-peer': { ...loaded.policy.backends[head]!, id: 'pool-peer' },
    'other-pool': { ...loaded.policy.backends[head]!, id: 'other-pool', route: gem.name, payer: gemKey },
  } };
  const reports: string[] = [];
  const admission = new RelayAdmission(policy, { now: () => now, payerFactor: factor,
    reportQuota: (payer, until) => { reports.push(payer); recordRelayQuota(payer, until); factors[payer] = 0; } });
  if (mode === 'partial') {
    assert.equal(admission.check(head)?.refusal, 'payer-at-cap');
    publish(true);
    rows = paceRowsWithBudgets(snapshot(true), {}, mix, now + 31_000);
    factors = payerFactors(rows, mix, null, now + 31_000);
    assert.equal(rows.some(r => r.id === key), false);
    assert.equal(factor(key), mix.pacing.unknownPoolFactor);
  }
  const called: string[] = [];
  const relay = makeBrainRelayHandler({ policy: () => policy, admission, token: () => 'synthetic-token',
    tailnetPeer: () => '100.64.0.7', now: () => now, endSession: () => 0,
    // The brain door's answer stands in here: the relay moves a turn only where the door says.
    next: tried => { const id = policy.order.find(x => !tried.some(y => y.id === x)); return id ? { id, why: 'door order' } : null; },
    refOf: backend => { const r = catalogRoute(policy.backends[backend]!.route, catalog); return { ref: relayRefOf(r), provider: r.provider }; },
    record: row => ctx.recorder.event('pool.relay', { ...row }),
    provider: ref => ({ name: 'synthetic', defaultModel: ref, available: () => true, async *chat() {}, async *streamChat() {
      called.push(ref);
      if (mode === 'quota' && ref === relayRefOf(headRoute)) throw new Error('usage_limit: quota exceeded');
      yield { type: 'text' as const, delta: 'served' };
      yield { type: 'finish' as const, reason: 'stop' as const };
    } }),
  });
  const response = await relay.handle(new Request('http://sim.invalid/v1/brain/relay', { method: 'POST',
    headers: { authorization: 'Bearer synthetic-token', 'content-type': 'application/json' },
    body: JSON.stringify({ capsule: 'pool-scene', backend: head, messages: [{ role: 'user', content: 'serve' }] }),
  }));
  const frames = await response.text();
  for (const timer of relay.idleTimers.values()) clearTimeout(timer);
  ctx.recorder.event('pool.snapshot', { mode, factors, called, frames });
  if (mode === 'quota') {
    assert.deepEqual(reports, [key]);
    assert.equal(factor(key), 0);
    assert.ok(factor(gemKey) > 0);
    assert.equal(admission.check('pool-peer')?.refusal, 'cooling-down');
    assert.equal(admission.check('other-pool'), null);
    const other = await admission.admit('other-pool', 'another');
    assert.equal(other.ok, true);
    if (other.ok) other.release();
    return;
  }
  assert.equal(admission.check(head)?.refusal, 'payer-at-cap');
  assert.ok(frames.includes(`"backend":"${next}"`));
  assert.deepEqual(called, [relayRefOf(catalogRoute(policy.backends[next]!.route, catalog))]);
  assert.equal(admission.check('other-pool')?.refusal ?? null, mode === 'both' ? 'payer-at-cap' : null);
  const weights = effectiveMix({ closed: 50, open: 50 }, { ...mix, payers: { closed: key, open: gemKey } }, factors);
  assert.equal(weights.closed, 0);
  assert.equal(weights.open, mode === 'both' ? 0 : 100);
  const ladder = [headRoute.name, gem.name, policy.backends[next]!.route];
  const contract: SupplyContract = { pingTimeoutS: 1, defaultShape: 'sim', shapes: {
    sim: { needs: ['tools'], ladder, receiptTtlMin: 1 },
  } };
  const pinged: string[] = [];
  const supply = await issueBrainReceipt({ who: 'sim', what: 'pool', shape: 'sim', how_many: 1 }, contract, {
    resolve: name => resolveBrain(name, catalog), seed: seedBrainEnv, poolFactor: factor, now: () => now,
    ping: async brain => { pinged.push(brain.name); return { ok: true, toolCalls: 1 }; },
  });
  assert.equal(supply.ok, true);
  assert.deepEqual(pinged, [mode === 'both' ? ladder[2] : gem.name]);
  if (supply.ok) assert.deepEqual(supply.receipt.attempts.filter(a => !a.ok).map(a => a.reason),
    mode === 'both' ? ['pool at cap', 'pool at cap'] : ['pool at cap']);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['V2-PROOF', 'legacy'], ['V2-RESET', 'reset'], ['PROOF', 'split'], ['QUOTA', 'quota'], ['PARTIAL', 'partial'], ['BOTH', 'both'], ['UNMAPPED', 'unmapped'],
].map(([id, mode]) => ({ id: `GOAL-AGY-POOL-PAYER-SPLIT-${id}`, title: `Vendor pool isolation: ${mode}`,
  async run(ctx) {
    const prior = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try { await replay(ctx, mode!); return { ok: true }; }
    catch (e) { return { ok: false, diff: String(e) }; }
    finally {
      if (prior === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prior;
      resetLivePacing();
    }
  },
}));
