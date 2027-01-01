// DESKTOP-HITL-CARD — one Elan ask = one decision-ledger entry, shown by the same id on every surface and closed by the
// first answer anywhere (graphs/policies/desktop-hitl-card.yaml):
//   stamp   a `human.needed` organ line gets its decision before it is written (raise once per ask · decisionId · options
//           · default · dueAt · tier) — the Work board then keys its Needs you card by the decision id
//   sync    an ask whose decision was decided elsewhere (Work card · Rooms card · Telegram · phone) gets one
//           `human.replied` line on its organ: the board card closes and the Elan resumes (it reads its own organ lines)
//   tier    which louder surfaces a decision earns (rail badge · OS notification · phone push · Telegram)
// Three faces — observed: `work.hitl` debug lines (raised · replied · raise-failed); judged by: the decision id on the card
// and the ledger entry; repaired: a failed raise writes the ask without a decision (the board still shows it, keyed by
// node) and a failed sync retries on the next tick.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import type { DecisionEntry, DecisionLedger, RaiseInput } from '../decisions/decision-ledger.js';
import type { OrganEvent } from './organ-event.js';
import type { OrganEventStore } from './organ-event-store.js';
import type { ErrandAction, ErrandVerdict } from '../kit/errand-autonomy/index.js';
import { gateErrandAction, loadErrandPolicy } from '../kit/errand-autonomy/index.js';

export const HITL_TIERS = ['auto', 'delegated', 'first_class'] as const;
export type HitlTier = (typeof HITL_TIERS)[number];
export interface HitlSurfaces { readonly badge: boolean; readonly os: boolean; readonly push: boolean; readonly telegram: boolean }
export interface HitlOption { readonly key: string; readonly label: string; readonly consequence: string }

export interface HitlPolicy {
  readonly tiers: Readonly<Record<HitlTier, HitlSurfaces>>;
  readonly untaggedTier: HitlTier;
  readonly askDefaultTier: HitlTier;
  readonly firstClassCategories: readonly string[];
  readonly ask: {
    readonly defaultOptions: readonly HitlOption[];
    readonly defaultChoice: string;
    readonly dueMin: Readonly<Partial<Record<HitlTier, number>>>;
    readonly category: string;
    readonly labelMaxChars: number;
    readonly optionsMax: number;
  };
  readonly sync: { readonly everyMs: number; readonly organsMax: number };
  readonly page: { readonly pollVisibleMs: number; readonly pollHiddenMs: number; readonly pulseMs: number };
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const HITL_POLICY_PATH = resolve(repoRoot, 'graphs', 'policies', 'desktop-hitl-card.yaml');

const fail = (where: string, what: string): never => { throw new Error(`desktop-hitl-card policy: ${where} ${what}`); };
const map = (v: unknown, where: string): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(where, 'must be a map');
const posInt = (o: Record<string, unknown>, key: string, where: string): number => {
  const v = o[key];
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : fail(`${where}.${key}`, 'must be a positive integer');
};
const tierWord = (v: unknown, where: string): HitlTier =>
  typeof v === 'string' && (HITL_TIERS as readonly string[]).includes(v) ? (v as HitlTier) : fail(where, `must be one of ${HITL_TIERS.join(', ')}`);
const bool = (o: Record<string, unknown>, key: string, where: string): boolean =>
  typeof o[key] === 'boolean' ? (o[key] as boolean) : fail(`${where}.${key}`, 'must be true or false');
const word = (v: unknown, where: string): string => (typeof v === 'string' && v.trim() ? v.trim() : fail(where, 'must be a word'));

export function parseHitlPolicy(text: string): HitlPolicy {
  const doc = map(parseYaml(text), 'file');
  if (doc.version !== 1) fail('version', 'must be 1');
  const t = map(doc.tiers, 'tiers');
  const tiers = {} as Record<HitlTier, HitlSurfaces>;
  for (const tier of HITL_TIERS) {
    const row = map(t[tier], `tiers.${tier}`);
    tiers[tier] = { badge: bool(row, 'badge', `tiers.${tier}`), os: bool(row, 'os', `tiers.${tier}`), push: bool(row, 'push', `tiers.${tier}`), telegram: bool(row, 'telegram', `tiers.${tier}`) };
  }
  const a = map(doc.ask, 'ask');
  const labelMaxChars = posInt(a, 'label_max_chars', 'ask');
  const optionsMax = posInt(a, 'options_max', 'ask');
  if (!Array.isArray(a.default_options) || a.default_options.length < 2 || a.default_options.length > optionsMax) fail('ask.default_options', `must list 2 to ${optionsMax} options`);
  const defaultOptions = (a.default_options as unknown[]).map((raw, i) => {
    const o = map(raw, `ask.default_options[${i}]`);
    const key = word(o.key, `ask.default_options[${i}].key`);
    if (!/^[a-z]$/.test(key)) fail(`ask.default_options[${i}].key`, 'must be one lowercase letter');
    const label = word(o.label, `ask.default_options[${i}].label`);
    if (label.length > labelMaxChars) fail(`ask.default_options[${i}].label`, `must be at most ${labelMaxChars} characters`);
    return { key, label, consequence: word(o.consequence, `ask.default_options[${i}].consequence`) };
  });
  const defaultChoice = word(a.default_choice, 'ask.default_choice');
  if (!defaultOptions.some((o) => o.key === defaultChoice)) fail('ask.default_choice', 'must be one of the default option keys');
  const dueRaw = map(a.due_min, 'ask.due_min');
  const dueMin: Partial<Record<HitlTier, number>> = {};
  for (const key of Object.keys(dueRaw)) dueMin[tierWord(key, `ask.due_min.${key}`)] = posInt(dueRaw, key, 'ask.due_min');
  const s = map(doc.sync, 'sync');
  const p = map(doc.page, 'page');
  const cats = doc.first_class_categories;
  if (!Array.isArray(cats) || !cats.every((c) => typeof c === 'string' && c)) fail('first_class_categories', 'must be a list of words');
  return {
    tiers,
    untaggedTier: tierWord(doc.untagged_tier, 'untagged_tier'),
    askDefaultTier: tierWord(doc.ask_default_tier, 'ask_default_tier'),
    firstClassCategories: cats as string[],
    ask: { defaultOptions, defaultChoice, dueMin, category: word(a.category, 'ask.category'), labelMaxChars, optionsMax },
    sync: { everyMs: posInt(s, 'every_ms', 'sync'), organsMax: posInt(s, 'organs_max', 'sync') },
    page: { pollVisibleMs: posInt(p, 'poll_visible_ms', 'page'), pollHiddenMs: posInt(p, 'poll_hidden_ms', 'page'), pulseMs: posInt(p, 'pulse_ms', 'page') },
  };
}

let cached: HitlPolicy | null = null;
export function hitlPolicy(): HitlPolicy {
  cached ??= parseHitlPolicy(readFileSync(HITL_POLICY_PATH, 'utf8'));
  return cached;
}

/** The ledger ref that marks a decision's tier (`tier:delegated`). */
export const tierRef = (tier: HitlTier): string => `tier:${tier}`;
/** The ledger ref that marks a decision raised to the owner themself. The tier alone does not say so: first class is also OP's own. */
export const TO_OWNER_REF = 'to:owner';

/** A decision's tier: a crown category is always first class · else its `tier:<name>` ref · else the untagged tier. */
export function decisionTier(entry: Pick<DecisionEntry, 'category' | 'refs'>, policy: HitlPolicy = hitlPolicy()): HitlTier {
  if (policy.firstClassCategories.includes(entry.category)) return 'first_class';
  for (const ref of entry.refs ?? []) {
    if (!ref.startsWith('tier:')) continue;
    const t = ref.slice('tier:'.length);
    if ((HITL_TIERS as readonly string[]).includes(t)) return t as HitlTier;
  }
  return policy.untaggedTier;
}

/** Which louder surfaces a decision earns (the Work card and the inline tile card always show an open decision). */
export function decisionSurfaces(entry: Pick<DecisionEntry, 'category' | 'refs'>, policy: HitlPolicy = hitlPolicy()): HitlSurfaces {
  return policy.tiers[decisionTier(entry, policy)];
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const oneLine = (v: string, max: number): string => { const flat = v.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };

/** The ask's own options when it brings 2..options_max of them (`options: [{key?, label, consequence?}]` or `['Ship', 'Wait']`),
 *  re-keyed a, b, c for the ledger · else the policy defaults. */
export function askOptions(event: OrganEvent, policy: HitlPolicy): HitlOption[] {
  const raw = Array.isArray(event.options) ? (event.options as unknown[]) : [];
  const labels = raw.map((o) => (typeof o === 'string' ? { label: o } : o && typeof o === 'object' ? (o as { label?: unknown; consequence?: unknown }) : null))
    .filter((o): o is { label?: unknown; consequence?: unknown } => o !== null && text(o.label) !== null);
  if (labels.length < 2 || labels.length > policy.ask.optionsMax) return policy.ask.defaultOptions.map((o) => ({ ...o }));
  return labels.map((o, i) => ({
    key: String.fromCharCode(97 + i),
    label: oneLine(text(o.label)!, policy.ask.labelMaxChars),
    consequence: oneLine(text(o.consequence) ?? text(o.label)!, 200),
  }));
}

export interface StampDeps {
  readonly ledger: Pick<DecisionLedger, 'raiseOnce'> & Partial<Pick<DecisionLedger, 'list'>>;
  readonly policy?: HitlPolicy;
  readonly now?: () => Date;
}

/** The organ unit an Elan ask waits on (refs `organ:<id>` · `node:<id>`, written below), when there is one. */
export function askOf(refs: readonly string[] | undefined): { ask?: { organ: string; node: string } } {
  const organ = refs?.find(r => r.startsWith('organ:'))?.slice('organ:'.length);
  const node = refs?.find(r => r.startsWith('node:'))?.slice('node:'.length);
  return organ && node ? { ask: { organ, node } } : {};
}

/** The store's `stampAsk`: raise the ask's decision once and return the fields to write on the line. Auto-tier asks are
 *  not decisions for a person (null — written as is). A failed raise is observed and the line is written without one. */
export function askStamper(deps: StampDeps): (event: OrganEvent) => Record<string, unknown> | null {
  return (event) => {
    const policy = deps.policy ?? hitlPolicy();
    const node = text(event.node);
    if (!node) return null;
    const asked = text(event.tier);
    const tier: HitlTier = asked && (HITL_TIERS as readonly string[]).includes(asked) ? (asked as HitlTier) : policy.askDefaultTier;
    if (tier === 'auto') return null;
    const options = askOptions(event, policy);
    const named = text(event.default);
    const byLabel = named ? options.find((o) => o.key === named || o.label.toLowerCase() === named.toLowerCase()) : undefined;
    const choice = byLabel?.key ?? (options.some((o) => o.key === policy.ask.defaultChoice) ? policy.ask.defaultChoice : options[0]!.key);
    const now = (deps.now ?? (() => new Date()))();
    const dueRaw = text(event.dueAt);
    const dueAt = dueRaw && Number.isFinite(Date.parse(dueRaw))
      ? new Date(Date.parse(dueRaw)).toISOString()
      : new Date(now.getTime() + (policy.ask.dueMin[tier] ?? 0) * 60_000).toISOString();
    const ask = text(event.ask) ?? text(event.say) ?? 'Waiting for you';
    const who = text(event.elan) ?? text(event.from) ?? (text(event.dept) ? `${event.organ}/${event.dept}` : event.organ);
    const category = text(event.category) ?? policy.ask.category;
    const ref = `organ-ask:${event.organ}:${event.gen}:${node}:${event.seq}:${now.getTime()}`;
    const input: RaiseInput = {
      title: oneLine(ask, 120),
      category: category as RaiseInput['category'],
      scqa: { s: oneLine(`${who} is working on ${node} in ${event.organ}`, 200), c: 'The Elan waits for your answer' },
      options: options.map((o) => ({ ...o })),
      recommendation: { option: choice, why: oneLine(text(event.why) ?? 'The Elan\'s default', 200) },
      raisedBy: { agent: oneLine(`elan:${who}`, 80) },
      refs: [ref, tierRef(tier), `organ:${event.organ}`, `node:${node}`],
      dueAt,
    };
    try {
      // The same question of the same part that is still open is that card, not a new one.
      const said = text(event.decision);
      const same = deps.ledger.list?.({ status: 'open' }).find((e) => e.id === said
        || (e.title === input.title && !!e.refs?.includes(`organ:${event.organ}`) && !!e.refs.includes(`node:${node}`)));
      const entry = same ?? deps.ledger.raiseOnce(input, ref);
      const stampTier = decisionTier(entry, policy);
      debug.log('work.hitl', 'raised', { organ: event.organ, node, decision: entry.id, tier: stampTier });
      return { decisionId: entry.id, options: entry.options.map((o) => ({ key: o.key, label: o.label })), default: same && !('option' in same.recommendation) ? null : same && 'option' in same.recommendation ? same.recommendation.option : choice, dueAt: entry.dueAt ?? dueAt, tier: stampTier };
    } catch (error) {
      debug.log('work.hitl', 'raise-failed', { organ: event.organ, node, reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' }, { level: 'warn' });
      return null;
    }
  };
}

/** Open asks of one organ's latest generation: the last `human.needed` with a decision per node, not yet replied/done. */
export function openAsks(events: readonly OrganEvent[]): { node: string; dept: string | null; decisionId: string; gen: number }[] {
  const gen = events.reduce((g, e) => Math.max(g, e.gen ?? 1), 0) || 1;
  const open = new Map<string, { node: string; dept: string | null; decisionId: string; gen: number }>();
  for (const e of [...events].filter((x) => (x.gen ?? 1) === gen).sort((a, b) => a.seq - b.seq)) {
    const node = text(e.node);
    if (!node) continue;
    if (e.type === 'human.needed' && typeof e.decisionId === 'string') open.set(node, { node, dept: text(e.dept), decisionId: e.decisionId, gen });
    else if (e.type === 'human.replied' || e.type === 'node.done' || e.type === 'node.failed') open.delete(node);
  }
  return [...open.values()];
}

export interface SyncDeps {
  readonly store: Pick<OrganEventStore, 'list' | 'all' | 'append'>;
  readonly ledger: Pick<DecisionLedger, 'list'>;
  readonly policy?: HitlPolicy;
}

/** One sync pass: every open ask whose decision is closed gets its `human.replied` (the choice's label, who and where). */
export function syncAskAnswers(deps: SyncDeps): { replied: number } {
  const policy = deps.policy ?? hitlPolicy();
  let closed: Map<string, DecisionEntry> | null = null;
  let replied = 0;
  for (const organ of deps.store.list().slice(0, policy.sync.organsMax)) {
    const asks = openAsks(deps.store.all(organ.organ) ?? []);
    if (!asks.length) continue;
    closed ??= new Map(deps.ledger.list({ status: 'all' }).filter((e) => e.status !== 'open').map((e) => [e.id, e]));
    const lines = asks.flatMap((a) => {
      const entry = closed!.get(a.decisionId);
      if (!entry) return [];
      const label = entry.status === 'decided' ? entry.options.find((o) => o.key === entry.choice)?.label ?? entry.choice ?? 'answered' : 'Withdrawn';
      const by = entry.decidedBy?.kind === 'human' ? `you${entry.decidedBy.via ? ` (${entry.decidedBy.via})` : ''}` : entry.decidedBy?.kind === 'auto' ? entry.decidedBy.agent : 'you';
      return [{ type: 'human.replied', gen: a.gen, node: a.node, ...(a.dept ? { dept: a.dept } : {}), decisionId: a.decisionId, choice: entry.choice ?? null, who: by, text: label }];
    });
    if (!lines.length) continue;
    const r = deps.store.append(organ.organ, lines);
    if ('error' in r) { debug.log('work.hitl', 'reply-failed', { organ: organ.organ, reason: r.error.slice(0, 120) }, { level: 'warn' }); continue; }
    replied += lines.length;
    for (const l of lines) debug.log('work.hitl', 'replied', { organ: organ.organ, node: l.node, decision: l.decisionId, choice: l.choice });
  }
  return { replied };
}

/** One decision id per errand action; only a timely human approval releases the waiting action. */
export async function gateErrandWithCard(
  action: ErrandAction & { id: string; title: string },
  deps: { ledger: Pick<DecisionLedger, 'raiseOnce' | 'show'>; policy?: ReturnType<typeof loadErrandPolicy>; now?: () => Date; wait?: (ms: number) => Promise<void> },
): Promise<{ verdict: ErrandVerdict; allowed: boolean; decisionId?: string; reason?: string }> {
  const policy = deps.policy === undefined ? loadErrandPolicy() : deps.policy;
  const verdict = gateErrandAction(action, policy);
  debug.log('errand-autonomy', 'gate', { dial: action.dial ?? policy?.defaultDial ?? 'ask', kind: action.actionKind, verdict });
  if (verdict === 'proceed') return { verdict, allowed: true };
  const now = deps.now ?? (() => new Date());
  const dueMin = hitlPolicy().ask.dueMin[verdict === 'card' ? 'first_class' : 'delegated'];
  if (!dueMin) return { verdict, allowed: false, reason: 'card-policy-failed' };
  const dueAt = new Date(now().getTime() + dueMin * 60_000).toISOString();
  const ref = `errand-action:${action.id}`;
  const category = verdict === 'card' || !policy || !action.reversible ? 'irreversible' : 'other';
  let entry: DecisionEntry;
  try {
    entry = deps.ledger.raiseOnce({
      title: action.title,
      category,
      scqa: { s: `The errand is ready to ${action.actionKind}.`, c: 'The action is waiting for your decision.', q: 'Should it continue?', a: 'Approve to continue or stop the action.' },
      options: [{ key: 'a', label: 'Approve', consequence: 'Continue this action' }, { key: 'b', label: 'Stop', consequence: 'Do not perform this action' }],
      recommendation: { option: 'b', why: 'Wait for explicit approval' },
      raisedBy: { agent: 'errand-autonomy' }, refs: [ref, tierRef(verdict === 'card' ? 'first_class' : 'delegated')], dueAt,
    }, ref);
  } catch (error) {
    debug.log('errand-autonomy', 'card-failed', { id: action.id, reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return { verdict, allowed: false, reason: 'card-failed' };
  }
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (;;) {
    const current = deps.ledger.show(entry.id);
    const deadline = Date.parse(current.dueAt ?? dueAt);
    if (now().getTime() >= deadline) return { verdict, allowed: false, decisionId: entry.id, reason: 'expired' };
    if (current.status !== 'open') {
      const allowed = current.status === 'decided' && current.choice === 'a' && current.decidedBy?.kind === 'human'
        && !!current.decidedAt && Date.parse(current.decidedAt) < deadline;
      return { verdict, allowed, decisionId: entry.id, ...(allowed ? {} : { reason: 'rejected' }) };
    }
    await wait(Math.min(1000, Math.max(1, deadline - now().getTime())));
  }
}
