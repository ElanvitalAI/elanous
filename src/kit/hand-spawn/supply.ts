import { appendFileSync } from 'node:fs';
import { parse } from 'yaml';
import { readLlmAllocationLedger } from '../llm-allocation/index.js';
import { resolveOpsValues } from '../ops-values/reader.js';
import { rowLive } from '../ops-values/index.js';
import { activePoolStatePath, latestHandSupply, writeActivePoolRecord, type ActivePoolRecord } from '../resource-facts/active-pool-dynamic.js';
import { llmAccountDecision, type LlmAccountDecision } from '../resource-facts/llm-decide.js';
import { catalogRoute, loadLlmCatalog, routePayerKey } from '../resource-facts/llm-catalog.js';
import { agyGroupOf } from '../resource-facts/llm-pack-lint.js';
import { livePacing, MixLoadError, payerFactors, seedUnit, type LivePacing } from '../resource-facts/llm-mix.js';
import { loadLlmPack, llmActivePool, resolveHandModelAlias } from '../resource-facts/llm-pack.js';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { CODEX_PROVIDER } from './policy.js';

export interface SupplyFacts {
  pace: LivePacing | null;
  decision: LlmAccountDecision;
  handAccount: string | null;
}

function liveFacts(root: string, now: number): SupplyFacts {
  const fuel = loadClaudeHandsPolicy();
  const allocation = readLlmAllocationLedger(root, { now: new Date(now), maxAgeMin: fuel.fuel.sampleMaxAgeMin });
  return { pace: livePacing(now), decision: llmAccountDecision(undefined, new Date(now)),
    handAccount: allocation.ok ? allocation.snapshot.activeClaudeHandAccount : null };
}

function computeSupply(root: string, words: readonly string[], desired: number, panes: readonly { seat: string }[] | null,
  now: number, { pace, decision, handAccount } = liveFacts(root, now)) {
  const pool = llmActivePool();
  if (!pool?.paced || !pool.ttlMs || !pace) throw new Error('Missing hand supply policy');
  const catalog = loadLlmCatalog();
  const config = loadLlmPack().raw!;
  const why = resolveOpsValues(root).rows.filter(r => r.key.startsWith('llm/hands.yaml#active_pool.') && rowLive(r, now))
    .map(r => `${r.key} override by ${r.by} rev ${r.rev}: ${r.why}`);
  const accounts: Record<string, string> = {};
  const models: Record<string, number> = Object.fromEntries(words.map(w => [w, 0]));
  const target = Math.min(pool.size, desired < 0 ? panes?.length ?? 0 : Math.round(desired));
  const candidates = words.map(word => {
    const route = catalogRoute(word, catalog);
    if (!pool.modelSpecs[word]) throw new Error(`Missing hand route ${word}`);
    const payer = route.payer ?? route.provider;
    const poolKey = routePayerKey(route);
    const paid = route.billing === 'credit';
    const ordered = (decision.route[payer] ?? []).map(name => decision.accounts.find(a => a.provider === payer && a.account === name)!)
      .filter(a => a.uses.implementation && (paid ? decision.creditRoute[payer]?.accounts.includes(a.account) : a.subscriptionRoutable));
    const group = route.channel === 'acp' ? agyGroupOf(config, route.modelId) : null;
    const rows = pace?.rows.filter(r => r.provider === payer) ?? [];
    const matching = group ? rows.filter(r => r.id.toLowerCase().includes(group)) : [];
    // Prefer the first open login in the router's order. An unmeasured login precedes an exhausted one.
    const account = ordered.find(a => rows.some(r => r.id === a.id && r.factor > 0)) ?? ordered.find(a => !rows.some(r => r.id === a.id)) ?? ordered[0];
    const windows = payer === CODEX_PROVIDER ? rows.filter(r => r.id === account?.id) : matching.length ? matching : rows;
    // All windows on one plan constrain it together.
    const limiting = windows.slice().sort((a, b) => a.factor - b.factor)[0];
    let factor = pace && !pace.exhausted?.has(payer) && !pace.exhausted?.has(poolKey) && decision.revision
      ? route.pool ? pace.factors[poolKey] ?? pace.policy.pacing.unknownPoolFactor ?? 0
        : payerFactors(limiting ? [limiting] : [], pace.policy, pace.opPhase, now)[payer] ?? 0 : 0;
    if (route.channel !== 'acp' && !account) { factor = 0; why.push(`${word} no eligible account`); }
    if (payer === CODEX_PROVIDER && account) accounts[word] = account.account;
    if (route.channel === 'acp' && (config.accounts[payer] as { accounts?: unknown })?.accounts) {
      if (handAccount && loadClaudeHandsPolicy().accounts[handAccount]?.hands) accounts[word] = handAccount;
      else { factor = 0; why.push(`${word} no eligible ACP login`); }
    }
    const unverifiedBudget = !limiting || limiting.usedPercent === null || decision.stateStale;
    if (route.channel === 'acp' && (!limiting || limiting.state === 'unknown')) factor = 0;
    if (paid && unverifiedBudget) factor = 0;
    const burn = windows.length ? Math.max(...windows.map(r => r.pace ?? Infinity)) : Infinity;
    const cap = Math.max(0, Math.min(target, Math.ceil(target * factor)));
    why.push(`${word} ×${factor} cap ${cap} ${accounts[word] ?? ''} ${windows.map(r => r.id + ' ' + r.why).join(', ') || 'pace unknown'}`);
    return { word, payer: poolKey, paid, factor, burn, cap, tie: seedUnit(`${now}:${word}`) };
  });
  const subscriptions = candidates.some(c => !c.paid && c.factor > 0);
  const open = candidates.filter(c => c.factor > 0 && (subscriptions ? !c.paid : c.paid && pool.paid === 'allow'));
  why.push(subscriptions ? 'Subscription first' : `No open subscription · paid ${pool.paid}`);
  const assigned: Record<string, number> = {};
  const order: string[] = [];
  // Weighted fair allocation per payer. Aliases on one subscription share the same entitlement.
  const score = (c: typeof open[number]) => ((assigned[c.payer] ?? 0) + 1) / c.factor;
  let size = 0;
  for (; size < target; size++) {
    const next = open.filter(c => (assigned[c.payer] ?? 0) < c.cap && models[c.word]! < (pool.models[c.word] ?? 0))
      .sort((a, b) => score(a) - score(b) || a.burn - b.burn || models[a.word]! - models[b.word]! || a.tie - b.tie)[0];
    if (!next) break;
    assigned[next.payer] = (assigned[next.payer] ?? 0) + 1;
    models[next.word]!++; order.push(next.word);
  }
  return { expiresAt: new Date(now + pool.ttlMs).toISOString(), supply: { pool, accounts, order },
    v: 1 as const, by: 'GUARDIAN', at: new Date(now).toISOString(), size, models, why,
    facts: { liveHands: panes?.length ?? null, maxSeats: pool.size, openCaps: size } };
}

export function planHandSupply(root: string, words: readonly string[], desired: number, panes: readonly { seat: string }[] | null,
  federation: string | null, now: number, facts?: SupplyFacts) {
  const path = activePoolStatePath(root);
  let record: ActivePoolRecord | null;
  let reason: string | undefined;
  try { record = computeSupply(root, words, desired, panes, now, facts); }
  catch (e) {
    if (e instanceof MixLoadError) throw e;
    record = latestHandSupply(root, now);
    reason = record?.supply ? 'Hand policy unavailable, using fresh paced mix' : 'Hand policy unavailable, no fresh mix, refusing new seats';
  }
  if (!reason && record && !writeActivePoolRecord(path, record)) throw new Error('Cannot publish hand supply');
  // Refusals live in the convergence snapshot. Never re-publish a cached allocation or slide its expiry.
  if (!reason) appendFileSync(path.replace(/\.json$/, '.jsonl'), JSON.stringify(record) + '\n');
  const queue: string[] = [];
  const accounts: Record<string, string> = record?.supply?.accounts ?? {};
  if (!record?.supply) return { accounts, queue, reason };
  const { pool, order } = record.supply;
  const existing: Record<string, number> = {};
  let seats: Record<string, { model?: string }> | undefined;
  try { seats = parse(federation ?? '')?.seats; } catch { /* inventory unavailable */ }
  for (const p of panes ?? []) {
    const alias = resolveHandModelAlias(seats?.[p.seat] ?? {}, pool);
    if (alias) existing[alias] = (existing[alias] ?? 0) + 1;
  }
  for (const word of order) {
    if (existing[word]) existing[word]--;
    else if (words.includes(word)) queue.push(word);
  }
  return { accounts, reason, expires: Date.parse(record.expiresAt!), queue: queue.slice(0, Math.max(0, record.size - (panes?.length ?? 0))) };
}
