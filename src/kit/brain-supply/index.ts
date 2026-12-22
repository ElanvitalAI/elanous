// BRAIN-SUPPLY-RECEIPT (LAUNCH-ON-LIVE-SUPPLY · P0 · owner GUARDIAN · cell CAPSULE-CHILD-BRAIN-LEASE · 대표 12-09 10:1x «발사 전에
// 두뇌·몸을 책임지고 공급하는 역할 · 그 둘의 살아 있는 공급을 받고 출발»).
// S: a launch door (fleet batch · capsule child · TA · Pod · hand tab · subagent) starts a body and hopes its brain works.
// C: 12-09 — 89 capsule implement children on agy:claude-opus-5-5 started, answered text and died «tool calls 0» (agy 1.5.27 MCP
//    call shape, #44546); spot children ran on an exhausted codex account through the paid path. Nobody checked the brain could
//    call a tool before the launch, and nobody tried the next brain.
// Q: what ONE function says «this body may start, on this brain» — the same for every launch door?
// A: issueBrainReceipt(requisition, contract, port) — pure: the requisition's shape preset (graphs/policies/supply-contracts.yaml)
//    gives the brain ladder (the requisition's own brain first) → seed → ONE-tool ping → the first ping that reached a tool call is
//    a short-lived receipt. No receipt = refused, with every attempt and its reason (never «pod-died»). A non-subscription brain is
//    never tried (the paid path is not a fallback). The I/O (seed env · the live ping) is the port (live.ts).
// 세 얼굴: 관측 = the receipt / refusal (attempts with reasons) in the batch envelope ⊕ `brain-supply` log rows ·
//          판단 근거 = supply-contracts.yaml (shapes · ladders · ttl) — no literal here ·
//          수복과 인계 = a failed brain falls to the next on the ladder in the same launch; an empty ladder refuses the launch.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

/** The bill a launch door hands the quartermaster (대표 10:3x «청구서는 단순하게»). */
export interface Requisition {
  /** who asks (door ⊕ owner), e.g. `fleet-batch@msb1#1234` */
  readonly who: string;
  /** what the bodies work (goal / cell ids) */
  readonly what: string;
  /** the shape preset name (supply-contracts.yaml shapes) — unknown → default_shape */
  readonly shape: string;
  readonly how_many: number;
  readonly spot_ok?: boolean;
  /** the asked brain: a contract brain name or a model ref (`agy:claude-opus-5-5`) — it runs or the launch is refused with the reason */
  readonly brain?: string;
  readonly tierLadder?: readonly string[];
}

/** One brain as a launch rides it: the catalog route (or an ad-hoc ACP ref), the model ref the body gets, its billing. */
export interface BrainEntry { readonly name: string; readonly model: string; readonly poolKey?: string; readonly provider?: string; readonly billing: string; readonly account?: string }
export interface ShapePreset { readonly needs: readonly string[]; readonly ladder: readonly string[]; readonly receiptTtlMin: number }
export interface SupplyContract {
  readonly fleet?: { tiers: Partial<Record<'hard' | 'medium' | 'easy', string[]>> };
  readonly pingTimeoutS: number;
  readonly shapes: Readonly<Record<string, ShapePreset>>;
  readonly defaultShape: string;
}

export interface PingResult { readonly ok: boolean; readonly toolCalls: number; readonly reason?: string }
export interface BrainSupplyPort {
  /** a ladder / requisition brain name → the brain (an LLM catalog route · an ACP ref) — null when nothing by that name exists */
  resolve(name: string): BrainEntry | null;
  /** the env a body of this brain starts with (names only from the workdir allowlist: ELANOUS_LLM_MODEL · ELANOUS_LLM_PROVIDER) */
  seed(brain: BrainEntry): Readonly<Record<string, string>>;
  /** Recheck named requests and fallback rungs, which can bypass the weighted tier draw. */
  payerCurve?: (provider: string) => number;
  poolFactor?: (key: string) => number;
  /** ONE call that must reach a tool call on this brain, under the seeded env */
  ping(brain: BrainEntry, env: Readonly<Record<string, string>>, timeoutMs: number): Promise<PingResult>;
  now(): number;
}

export interface BrainAttempt { readonly brain: string; readonly model: string; readonly ok: boolean; readonly toolCalls: number; readonly reason: string }
export interface BrainReceipt {
  readonly id: string;
  readonly requisitionId: string;
  readonly shape: string;
  readonly brain: BrainEntry;
  readonly env: Readonly<Record<string, string>>;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly attempts: readonly BrainAttempt[];
}
export type BrainReceiptResult =
  | { readonly ok: true; readonly receipt: BrainReceipt }
  | { readonly ok: false; readonly requisitionId: string; readonly refused: string; readonly attempts: readonly BrainAttempt[] };

export const supplyContractsPath = (repoRoot = resolve(import.meta.dir, '../../..')): string =>
  join(repoRoot, 'graphs', 'policies', 'supply-contracts.yaml');

/** Parse the contract — every missing or bad key is listed; a launch never runs on a guessed ladder. */
export function parseSupplyContract(text: string): { contract: SupplyContract | null; errors: string[] } {
  const errors: string[] = [];
  let doc: Record<string, unknown> = {};
  try { const d = parseYaml(text) as unknown; if (d && typeof d === 'object') doc = d as Record<string, unknown>; else errors.push('a mapping is required'); }
  catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
  const shapes: Record<string, ShapePreset> = {};
  for (const [name, raw] of Object.entries(obj(doc.shapes))) {
    const s = obj(raw); const brain = obj(s.brain);
    const ladder = Array.isArray(brain.ladder) ? brain.ladder.filter((x): x is string => typeof x === 'string') : [];
    if (!ladder.length) errors.push(`shapes.${name}.brain.ladder: a non-empty list of LLM catalog route names is required`);
    const ttl = typeof s.receipt_ttl_min === 'number' && s.receipt_ttl_min > 0 ? s.receipt_ttl_min : null;
    if (ttl === null) errors.push(`shapes.${name}.receipt_ttl_min: a number > 0 is required`);
    shapes[name] = { needs: Array.isArray(brain.needs) ? brain.needs.filter((x): x is string => typeof x === 'string') : [], ladder, receiptTtlMin: ttl ?? 0 };
  }
  const pingTimeoutS = typeof doc.ping_timeout_s === 'number' && doc.ping_timeout_s > 0 ? doc.ping_timeout_s : 0;
  if (!pingTimeoutS) errors.push('ping_timeout_s: a number > 0 is required');
  const defaultShape = typeof doc.default_shape === 'string' ? doc.default_shape : '';
  if (!shapes[defaultShape]) errors.push(`default_shape: must name a shape (${defaultShape || 'unset'})`);
  const fleet = obj(doc.fleet);
  const tiers: NonNullable<SupplyContract['fleet']>['tiers'] = {};
  for (const [tier, tokens] of Object.entries(obj(fleet.tier_rules))) {
    if ((tier === 'hard' || tier === 'medium' || tier === 'easy') && Array.isArray(tokens)
      && tokens.every(t => typeof t === 'string' && t.trim())) tiers[tier] = tokens.map(t => t.toLowerCase());
    else errors.push('fleet.tier_rules: expected a difficulty tier and a list of words');
  }
  return errors.length ? { contract: null, errors } : { contract: { pingTimeoutS, shapes, defaultShape, ...(doc.fleet ? { fleet: { tiers } } : {}) }, errors };
}

export function loadSupplyContract(path = supplyContractsPath()): SupplyContract {
  const { contract, errors } = parseSupplyContract(readFileSync(path, 'utf8'));
  if (!contract) throw new Error(`supply contract ${path}: ${errors.join(' · ')}`);
  return contract;
}

export function requisitionId(req: Requisition): string {
  const key = [req.who, req.what, req.shape, req.how_many, req.spot_ok ? 'spot' : '', req.brain ?? '', ...(req.tierLadder ?? [])].join('\0');
  return `req-${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
}

/** The brain names to try, in order. A brain the requisition names is the only one, unless the brain door sent its own order along
 *  (12-22: a batch asked for `hq:grok`, the spot could not reach the relay, and the ladder ran it on codex without a word). */
export function brainLadder(req: Requisition, contract: SupplyContract): { shape: string; preset: ShapePreset; names: string[] } {
  const shape = contract.shapes[req.shape] ? req.shape : contract.defaultShape;
  const preset = contract.shapes[shape]!;
  return { shape, preset, names: [...new Set([...(req.brain ? [req.brain] : []), ...(req.tierLadder ?? (req.brain ? [] : preset.ladder))])] };
}

/** The one brain-receipt function. Pure over the port (seed · ping · clock). */
export async function issueBrainReceipt(req: Requisition, contract: SupplyContract, port: BrainSupplyPort): Promise<BrainReceiptResult> {
  const rid = requisitionId(req);
  const { shape, preset, names } = brainLadder(req, contract);
  // FLEET-REPAIR-NO-COMMIT: a brain the requisition names but nobody knows is refused, never silently replaced by the ladder
  // (12-19: `--brain gpt-6.1-terra` → 12/12 capsules on the ladder head, the operator saw no refusal).
  if (req.brain && !port.resolve(req.brain)) {
    const reason = 'unknown brain (not an LLM catalog model, route or ACP ref) — the requested brain is not replaced by the ladder';
    return { ok: false, requisitionId: rid, refused: `no brain supplied for ${shape} (${req.who} · ${req.what}): ${req.brain} — ${reason}`,
      attempts: [{ brain: req.brain, model: req.brain, ok: false, toolCalls: 0, reason }] };
  }
  const attempts: BrainAttempt[] = [];
  const tried = new Set<string>();
  for (const name of names) {
    const brain = port.resolve(name);
    if (!brain) { attempts.push({ brain: name, model: name, ok: false, toolCalls: 0, reason: 'unknown brain (not an LLM catalog route or an ACP ref)' }); continue; }
    const key = `${brain.model}\0${brain.provider ?? ''}\0${brain.account ?? ''}`;
    if (tried.has(key)) continue;
    tried.add(key);
    if (brain.billing !== 'subscription') {
      attempts.push({ brain: brain.name, model: brain.model, ok: false, toolCalls: 0, reason: `billing ${brain.billing} — only a subscription brain is supplied (the paid path is never a fallback)` });
      continue;
    }
    if (brain.poolKey && (port.poolFactor?.(brain.poolKey) ?? 0) <= 0) {
      attempts.push({ brain: brain.name, model: brain.model, ok: false, toolCalls: 0, reason: 'pool at cap' });
      continue;
    }
    if (brain.provider === 'grok' && (port.payerCurve?.(brain.provider) ?? 1) <= 0) {
      attempts.push({ brain: brain.name, model: brain.model, ok: false, toolCalls: 0, reason: 'Grok usage curve is closed' });
      continue;
    }
    const env = port.seed(brain);
    let ping: PingResult;
    try { ping = await port.ping(brain, env, contract.pingTimeoutS * 1000); } catch (e) { ping = { ok: false, toolCalls: 0, reason: `ping threw: ${e instanceof Error ? e.message : String(e)}` }; }
    const needsTools = preset.needs.includes('tools');
    const ok = ping.ok && (!needsTools || ping.toolCalls > 0);
    const reason = ok ? 'ping reached a tool call' : ping.reason ?? (ping.ok ? 'tool calls 0 — the brain answered but never called a tool' : 'ping failed');
    attempts.push({ brain: brain.name, model: brain.model, ok, toolCalls: ping.toolCalls, reason });
    if (!ok) continue;
    const now = port.now();
    return { ok: true, receipt: {
      id: `brain-${rid.slice(4)}-${createHash('sha256').update(`${brain.model}\0${now}`).digest('hex').slice(0, 8)}`,
      requisitionId: rid, shape, brain, env,
      issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + preset.receiptTtlMin * 60_000).toISOString(), attempts,
    } };
  }
  return { ok: false, requisitionId: rid, refused: `no brain supplied for ${shape} (${req.who} · ${req.what}): ${attempts.map((a) => `${a.model} — ${a.reason}`).join(' · ') || 'empty ladder'}`, attempts };
}

/** A receipt is a launch ticket only until it expires. */
export function receiptLive(receipt: BrainReceipt, now: number): boolean {
  return Date.parse(receipt.expiresAt) > now;
}

/** An HQ relay pin the launch door was started with (body-door inheritedRelayPin): the hq ref ⊕ relay URL ⊕ fallback env, and why. */
export interface InheritedRelayPin { readonly env: Readonly<Record<string, string>>; readonly backend: string; readonly why: string }

/** FLEET-CHILD-RELAY-PIN-LOST (pure): the brain check for a launch whose door already holds an HQ relay pin. A requisition that
 *  names no brain of its own gets the pin as its receipt — the relayed brain is HQ's session (pinged by HQ's relay, not here) and a
 *  refused / failed relayed turn ends on the pin's fallback brain (client ladder) — so the ladder is not walked and no local codex
 *  brain replaces the pin (12-11 spot: terra → `ELANOUS_LLM_PROVIDER=openai-codex` · `relayed:false`). No pin, or a requisition
 *  naming another brain = the ladder as before (issueBrainReceipt). */
export async function brainReceiptFor(req: Requisition, contract: SupplyContract, port: BrainSupplyPort, pin: InheritedRelayPin | null): Promise<BrainReceiptResult> {
  if (!pin || req.brain && req.brain !== pin.env.ELANOUS_LLM_MODEL) return issueBrainReceipt(req, contract, port);
  const rid = requisitionId(req);
  const { shape, preset } = brainLadder(req, contract);
  const model = pin.env.ELANOUS_LLM_MODEL ?? `hq:${pin.backend}`;
  const brain: BrainEntry = { name: `hq-relay:${pin.backend}`, model, billing: 'subscription' };
  const now = port.now();
  return { ok: true, receipt: {
    id: `brain-${rid.slice(4)}-${createHash('sha256').update(`${model}\0${now}`).digest('hex').slice(0, 8)}`,
    requisitionId: rid, shape, brain, env: { ...pin.env },
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + preset.receiptTtlMin * 60_000).toISOString(),
    attempts: [{ brain: brain.name, model, ok: true, toolCalls: 0, reason: `inherited HQ relay pin — ${pin.why}` }],
  } };
}
