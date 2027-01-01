// kit/brain-door/live — the live door: the facts the pure door reads, joined from the pieces that already exist (no new store):
//   ledger  = `brain-observed` lines of the resource ledger (receptor ⊕ probe) — kit/brain-door/ledger.ts
//   usage   = the status line's usage snapshot (<state>/status/llm-usage.json · llm-route/route-store readAccountFacts)
//   caps    = llm/accounts.yaml subscription_cap_percent (llm-mix livePacing caps) · default = the router's accountCap
//   pace    = llm/mix.yaml pacing over the snapshot (llm-mix livePacing rows)
//   veto    = the llm-accounts decision (credits budget · floor · skipped accounts · overrides — route-store accountPolicyVeto)
//   health  = the router's route health book (llm-route-state.json · routeHealthy)
//   chains  = brain-door.yaml roles → the router's use order (kit/resource-facts) or a uses.yaml loop-voice grade
// One in-memory view per process, rebuilt at most every facts.refresh_sec (the fleet pool asks synchronously every tick); a
// report() folds its fact into the view at once, so the very next ask on this process already routes around it.
import { hostname } from 'node:os';
import { debug } from '../../debug/log.js';
import { codexRefusedAccount } from '../resource-facts/codex-account-refusal.js';
import { capOf, brainCallError, brainFor, classifyBrainError, holdOf, holdsOf, paidSuspects, renamedPool, type PaidSuspect, type BrainAsk, type BrainCandidate, type BrainChoice, type BrainNeeds, type DoorFacts, type Tried } from './door.js';
import { loginBan } from './claude-logins.js';
import { foldBrainFacts, successRates, successSince, unreadFaults, tailBrainFacts, type BrainBook, type BrainFact, type TailState } from './ledger.js';
import { loadBrainDoorPolicy, signinOfUsage, type BrainDoorPolicy, type HoldClass, type PaceOrderState } from './policy.js';

/** More than this many reports of one route within the window that sound like a fault and hold no call answer: one line, for a person or an organ to read. */
const UNREAD = { many: 5, windowMs: 30 * 60_000 };

const short = (h: string) => h.split('.')[0]!.toLowerCase();
/** This machine's world host name (the HQ identity when set, else the short OS hostname). */
export function thisHost(): string {
  try { const me = (require('../../hq/hq.js') as typeof import('../../hq/hq.js')).hqLocalHostName(); if (me) return me; } catch { /* OS hostname */ }
  return short(hostname());
}

const log = (event: string, data: Record<string, unknown>, level: 'info' | 'warn' = 'info'): void => {
  try { debug.log('brain-door', event, data, { level }); } catch { /* logging never blocks */ }
};

/** Usage provider of a router / catalog provider name (brain-door.yaml providers.*.usage · identity otherwise). */
export function usageOf(policy: BrainDoorPolicy, provider: string): string {
  return policy.providers[provider]?.usage ?? provider;
}

/** A router route (llm-route · kit/resource-facts) as a door candidate. */
export function routerCandidate(policy: BrainDoorPolicy, id: string, def: { provider: string; accounts: readonly string[]; model: string; cost: string }): BrainCandidate {
  const provider = usageOf(policy, def.provider);
  return { id, provider, accounts: def.accounts, billing: def.cost === 'subscription' ? 'subscription' : 'credit', model: def.model, signin: signinOfUsage(policy, provider) };
}

/** An LLM catalog route as a door candidate (null = not a catalog route). */
export function catalogCandidate(policy: BrainDoorPolicy, id: string): BrainCandidate | null {
  try {
    const { catalogRoute, loadLlmCatalog } = require('../resource-facts/llm-catalog.js') as typeof import('../resource-facts/llm-catalog.js');
    const catalog = loadLlmCatalog();
    const r = catalogRoute(id, catalog);
    const provider = usageOf(policy, r.provider);
    const m = catalog.models.find(x => x.id === r.model);
    return { id, provider, accounts: r.account ? [r.account] : [], billing: r.billing === 'subscription' ? 'subscription' : 'credit', model: r.modelId, signin: policy.providers[r.provider]?.signin ?? null, ...(r.pool ? { pool: r.pool } : {}), ...(m ? { family: m.family, context: m.context } : {}) };
  } catch { return null; }
}

/** Every subscription / credit route a roles.yaml alias (hands.yaml models ⊕ aliases) stands for: one route per account when the model
 *  has account routes (accounts.yaml order), else the alias's own route · null = the alias names no catalog route. */
export function roleAliasRoutes(alias: { readonly alias: string; readonly provider: string; readonly model: string; readonly pays: string }): string[] | null {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const cat = require('../resource-facts/llm-catalog.js') as typeof import('../resource-facts/llm-catalog.js');
  const { loadLlmAccountPack } = require('../resource-facts/llm-accounts.js') as typeof import('../resource-facts/llm-accounts.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const catalog = cat.loadLlmCatalog();
  const pays = alias.pays === 'subscription' ? 'subscription' : 'credit';
  const all = catalog.models.flatMap(m => m.routes);
  const named = all.find(r => r.name === alias.alias.replace(/^route:/u, '').split('@')[0]);
  const same = all.filter(r => (r.provider === (named?.provider ?? alias.provider) || r.payer === alias.provider) && r.modelId === (named?.modelId ?? alias.model) && r.billing === pays);
  const order = loadLlmAccountPack().pack?.providers[named?.provider ?? alias.provider]?.order ?? [];
  const at = (account: string): number => { const i = order.indexOf(account); return i < 0 ? order.length : i; };
  const perAccount = named?.account ? [] : same.filter(r => r.account).sort((a, b) => at(a.account!) - at(b.account!));
  if (perAccount.length) return perAccount.map(r => r.name);
  const one = named && named.billing === pays ? named : same[0];
  return one ? [one.name] : null;
}

interface View { builtAt: number; facts: Omit<DoorFacts, 'book'>; routerUses: Readonly<Record<string, readonly string[]>>; routerRoutes: Readonly<Record<string, { provider: string; accounts: readonly string[]; model: string; cost: string }>> }

export interface DoorIo {
  /** One line for `eln logs` · absent = written there */
  warn?(event: string, data: Record<string, unknown>): void;
  readonly ledgerPath: string;
  now(): number;
  /** Build the non-ledger facts (usage · caps · pace · veto · health · router chains). */
  buildFacts(policy: BrainDoorPolicy, nowMs: number): View['facts'] & { routerUses: View['routerUses']; routerRoutes: View['routerRoutes'] };
  /** uses.yaml loop-voice grade → its route steps. */
  gradeSteps(grade: string): readonly string[];
  /** The roles.yaml chain of a use: route ids in order, or the reason a step names no route · absent / null = the router's own use order. */
  roleSteps?(use: string): readonly (string | { readonly id: string; readonly unresolved: string })[] | null;
  append(fact: BrainFact): void;
  card?(key: string, owner: string, detail: string): void;
  /** REMOTE-CODEX-ACCOUNT-ROWS: the account a host's live OAuth lease gives this provider (the owner pushes ONE access mirror per
   *  host) · null = no live lease (the host's own sign-in = default). */
  leasedAccount?(host: string, provider: string, nowMs: number): string | null;
}

/** REMOTE-CODEX-ACCOUNT-ROWS (12-09 21:3x P0): the newest live lease of `provider` to `host` names the account that host thinks
 *  with · null = none. Pure over the lease ledger rows (revoked / expired rows are not live). */
export function liveLeaseAccount(rows: ReadonlyArray<{ provider: string; account: string; target: { kind: string; host?: string }; issuedAt: number; expiresAt: number; revokedAt?: number }>,
  host: string, provider: string, nowMs: number): string | null {
  const live = rows.filter(r => r.provider === provider && r.target.kind === 'host' && r.target.host === host && r.revokedAt === undefined && nowMs < r.expiresAt);
  return live.sort((a, b) => b.issuedAt - a.issuedAt)[0]?.account ?? null;
}

export interface ReportIn {
  readonly host?: string;
  readonly candidate: Pick<BrainCandidate, 'id' | 'provider'> & { readonly account?: string | null };
  readonly result: { readonly ok: true } | { readonly ok: false; readonly error: string };
  readonly consumer: string;
  readonly loginHash?: string | null;
  /** The error is what a finished body wrote about its whole work: only the part its brain call answered may hold the account. */
  readonly fromBody?: true;
}

export class BrainDoor {
  private tail: TailState | null = null;
  private view: View | null = null;
  private lastCard = 0;
  private readonly renamed = new Set<string>();
  constructor(private readonly io: DoorIo) {}

  policy(): { policy: BrainDoorPolicy | null; errors: string[] } { return loadBrainDoorPolicy(); }

  private ensure(policy: BrainDoorPolicy, force = false): View & { book: BrainBook } {
    const nowMs = this.io.now();
    if (force || !this.view || nowMs - this.view.builtAt >= policy.refreshSec * 1000) {
      this.tail = tailBrainFacts(this.io.ledgerPath, this.tail);
      const f = this.io.buildFacts(policy, nowMs);
      const { routerUses, routerRoutes, ...facts } = f;
      this.view = { builtAt: nowMs, facts, routerUses, routerRoutes };
    }
    return { ...this.view, book: this.tail?.book ?? new Map() };
  }

  /** The consumer's chain for a role when it passes none (brain-door.yaml roles). */
  candidatesFor(role: string): BrainCandidate[] {
    const { policy } = this.policy();
    if (!policy) return [];
    const v = this.ensure(policy);
    const r = policy.roles[role];
    if (!r) return [];
    const route = (step: string | { readonly id: string; readonly unresolved: string }): BrainCandidate => {
      if (typeof step !== 'string') return { id: step.id, provider: '?', accounts: [], billing: 'subscription', model: '?', signin: null, unresolved: step.unresolved };
      const known = catalogCandidate(policy, step);
      const d = known ? undefined : v.routerRoutes[step];
      return known ?? (d ? routerCandidate(policy, step, d) : { id: step, provider: '?', accounts: [], billing: 'subscription', model: '?', signin: null, unresolved: `«${step}» names no route in llm/catalog.yaml` });
    };
    if (r.order) return r.order.map(id => r.relayOnly?.includes(id) ? { ...route(id), relayOnly: true } : route(id));
    const steps = r.use ? this.io.roleSteps?.(r.use) : null;
    if (steps) return steps.map(route);
    if (r.use) return (v.routerUses[r.use] ?? []).map(id => { const d = v.routerRoutes[id]; return d ? routerCandidate(policy, id, d) : route(id); });
    const seen = new Set<string>();
    return this.io.gradeSteps(r.grade!).flatMap(step => {
      const id = step.replace(/^route:/u, '').split('@')[0]!.trim();
      if (!id || seen.has(id)) return [];
      seen.add(id);
      const c = catalogCandidate(policy, id);
      return c ? [c] : [];
    });
  }

  /** brainFor over the live facts. Synchronous · memory only between refreshes. */
  ask(input: { role: string; host?: string; candidates?: readonly BrainCandidate[]; tried?: readonly Tried[]; needs?: BrainNeeds; running?: BrainAsk['running']; inBody?: BrainAsk['inBody']; admit?: BrainAsk['admit'];
    /** a refusal here is not a supply outage (some brains are only busy) — no all-out card */ quiet?: boolean }): BrainChoice {
    const { policy, errors } = this.policy();
    const host = input.host ?? thisHost();
    if (!policy) return { ok: false, role: input.role, host, refused: `brain-door.yaml invalid: ${errors.join(' · ')}`, skipped: [], allOut: false };
    const v = this.ensure(policy);
    const ask: BrainAsk = { role: input.role, host, candidates: input.candidates ?? this.candidatesFor(input.role), ...(input.tried ? { tried: input.tried } : {}), ...(input.needs ? { needs: input.needs } : {}), ...(input.running ? { running: input.running } : {}), ...(input.inBody ? { inBody: input.inBody } : {}), ...(input.admit ? { admit: input.admit } : {}), nowMs: this.io.now() };
    const choice = brainFor(ask, {
      ...v.facts,
      book: v.book,
      ...(this.io.leasedAccount ? { leasedAccount: (h: string, p: string) => this.io.leasedAccount!(h, p, ask.nowMs) } : {}),
    }, policy);
    for (const c of ask.candidates) {
      const gone = renamedPool(c, v.facts.usage);
      if (gone && !this.renamed.has(`${gone.provider}:${gone.pool}`)) { this.renamed.add(`${gone.provider}:${gone.pool}`); log('usage-pool-renamed', gone, 'warn'); }
    }
    if (choice.ok) log('pick', { role: choice.role, host, id: choice.id, account: choice.account, why: choice.why, skipped: choice.skipped.length, tried: ask.tried?.length ?? 0, ...(ask.needs ? { needs: ask.needs } : {}) });
    else {
      log('refused', { role: choice.role, host, refused: choice.refused.slice(0, 400), allOut: choice.allOut }, 'warn');
      // all out: one first-class card per hour per process (kit/incident merges the same key across processes)
      if (choice.allOut && !input.quiet && this.io.card && this.io.now() - this.lastCard >= 3_600_000) {
        this.lastCard = this.io.now();
        try { this.io.card(policy.allOut.cardKey, policy.allOut.cardOwner, `[수호자 · 두뇌 공급] ${host} 에서 ${input.role} 에 쓸 두뇌가 없음 — ${choice.refused.slice(0, 600)}`); } catch { /* the refusal stands */ }
      }
    }
    return choice;
  }

  /** Resolve a catalog route using accounts evidenced on this execution host. */
  /** `accounts` (optional) = the only accounts the consumer may think with (REVIEW-CLAUDE-THIRD-1213: the Claude review pool). */
  forHostRoute(host: string, route: string, rows: readonly StatusRow[], requireMeasuredWindow = false, accounts?: readonly string[]): BrainChoice {
    const { policy } = this.policy();
    const candidate = policy && catalogCandidate(policy, route);
    // LOGIN-NAMED-BY-WHO-MAY-USE-IT (12-23): a host-wide sign-in was read as the login of `default`. Where `default` may not think (its
    // login stays on the owner host) the pool's other accounts are what the host can have; every server was refused with «no account».
    const veto = candidate?.provider === 'codex' && policy ? this.ensure(policy).facts.veto : undefined; // only codex logins are lent from the owner host
    const defaultAway = !!candidate && !!veto?.({ ...candidate, accounts: ['default'] }, host);
    const candidates = candidate ? rows.flatMap(row => {
      if (row.host !== host || row.provider !== candidate.provider || row.factAccount !== row.account ||
          (row.signedIn !== true && !row.lastOkAt)) return [];
      if (row.account === '*' && !defaultAway && rows.some(r => r.host === host && r.provider === row.provider &&
          r.account === 'default' && r.factAccount === r.account)) return [];
      // REMOTE-CODEX-ACCOUNT-ROWS (12-09 21:3x P0 · msb1/minim5 carried only the host `*` fact → «default» → codex:default 100%
      // → no terra on any remote host while their live lease was `third` at 25%): a host-level fact thinks with the account its
      // live lease names, not «default».
      const leased = row.account === '*' ? this.io.leasedAccount?.(host, row.provider, this.io.now()) : null;
      const names = row.account !== '*' ? [row.account] : leased ? [leased] : !defaultAway ? ['default']
        // an account with a sign-in or a success of its own comes by its own row · one that only failed is judged by its hold, not dropped
        : rows.filter(r => r.host === host && r.provider === row.provider && r.account !== '*' && r.account !== 'default' &&
          (r.factAccount === '*' || r.signedIn === null && !r.lastOkAt)).map(r => r.account);
      return names.flatMap(account => {
        if (candidate.accounts.length && !candidate.accounts.includes(account)) return [];
        if (accounts && !accounts.includes(account)) return [];
        // a restricted consumer: the account's own «not signed in» newer than its last success takes it out (logged-out home)
        if (accounts && row.account !== '*' && row.signedIn === false && (!row.lastOkAt || Date.parse(row.signinAt ?? '') >= Date.parse(row.lastOkAt))) return [];
        const window = rows.find(r => r.host === host && r.provider === row.provider && r.account === account) ?? row;
        if (requireMeasuredWindow && window.usedPercent === null) return [];
        return [{ ...candidate, accounts: [account] }];
      });
    }) : [];
    return this.ask({ role: 'review', host, candidates });
  }

  /** The receptor: a consumer's call result becomes a brain-observed fact (ledger ⊕ this process's view at once). */
  report(r: ReportIn): { class: HoldClass | 'ok'; resetAt: string | null } {
    const { policy } = this.policy();
    const host = r.host ?? thisHost();
    const at = new Date(this.io.now()).toISOString();
    const said = r.result.ok ? null : r.fromBody ? brainCallError(r.result.error) : r.result.error;
    // A refusal names its account. That one is held: not the vendor, and not the account that was asked for when another was refused.
    const account = (said ? codexRefusedAccount(said) : null) ?? r.candidate.account;
    const base = { at, by: 'brain-door', host, provider: r.candidate.provider, route: r.candidate.id, consumer: r.consumer.slice(0, 120), ...(r.loginHash !== undefined ? { loginHash: r.loginHash } : {}), ...(account ? { account } : {}) };
    let fact: BrainFact; let out: { class: HoldClass | 'ok'; resetAt: string | null };
    if (r.result.ok) { fact = { event: 'brain-observed', ...base, fact: 'ok' }; out = { class: 'ok', resetAt: null }; }
    else {
      const c = policy && said !== null ? classifyBrainError(said, policy, new Date(this.io.now())) : { class: 'unknown' as HoldClass, resetAt: null };
      let error = said ?? r.result.error.slice(-300);
      try { error = (require('../../debug/secret-redaction.js') as typeof import('../../debug/secret-redaction.js')).redactSecretText(error); } catch { /* keep */ }
      // Words of a fault without a call's answer: mostly a test name. Many of them for one route can also be a vendor's new wording, so they are counted.
      const looks = said === null && policy ? classifyBrainError(r.result.error, policy, new Date(this.io.now())).class : 'unknown';
      fact = { event: 'brain-observed', ...base, fact: 'fail', class: c.class, error: error.slice(0, 300), resetAt: c.resetAt, ...(looks === 'unknown' ? {} : { looksLike: looks }) };
      out = c;
    }
    try { this.io.append(fact); } catch (e) { log('append-failed', { error: String(e).slice(0, 160) }, 'warn'); }
    if (this.tail) foldBrainFacts([fact], this.tail.book);
    else this.tail = { path: this.io.ledgerPath, offset: 0, ino: -1, book: foldBrainFacts([fact]) };
    if (fact.looksLike) {
      this.tail = tailBrainFacts(this.io.ledgerPath, this.tail);   // other processes harvest too
      const n = unreadFaults(this.tail.book, r.candidate.provider, r.candidate.id, this.io.now() - UNREAD.windowMs);
      if (n === UNREAD.many + 1) (this.io.warn ?? ((event, data) => log(event, data, 'warn')))('unread-faults', { id: r.candidate.id, provider: r.candidate.provider, count: n, minutes: UNREAD.windowMs / 60_000, looksLike: fact.looksLike, sample: fact.error });
    }
    log(r.result.ok ? 'ok' : 'fail', { host, id: r.candidate.id, provider: r.candidate.provider, class: out.class, resetAt: out.resetAt, consumer: r.consumer });
    return out;
  }

  private heldBy(policy: BrainDoorPolicy, host: string, provider: string, account: string): { cls: string; reason: string; cell: string }[] {
    const v = this.ensure(policy);
    return holdsOf(v.book, policy, host, provider, account, this.io.now(), { ...v.facts, book: v.book });
  }

  /** One finished piece of work: did this brain get it done? Counts in its success rate only. A failure that is the supply's (signed out ·
   *  at its limit · unreachable) says nothing about how well the brain works and is not counted. */
  worked(r: { readonly host?: string; readonly candidate: ReportIn['candidate']; readonly work: NonNullable<BrainNeeds['work']>; readonly result: ReportIn['result']; /** why it failed, as the harvest named it */ readonly cause?: string; readonly consumer: string }): boolean {
    const { policy } = this.policy();
    if (!policy) return false;
    let fault = false;
    if (!r.result.ok) {
      if (r.cause && policy.fit?.success.notTheBrain.includes(r.cause)) return false;
      const cls = classifyBrainError(r.result.error, policy, new Date(this.io.now())).class;
      if (cls !== 'unknown' && cls !== 'unusable') return false;
      fault = cls === 'unusable' || (!!r.cause && policy.fit?.success.brainFaults.includes(r.cause) === true);
    }
    const fact: BrainFact = { event: 'brain-observed', at: new Date(this.io.now()).toISOString(), by: 'brain-door', host: r.host ?? thisHost(), provider: r.candidate.provider, route: r.candidate.id,
      consumer: r.consumer.slice(0, 120), ...(r.candidate.account ? { account: r.candidate.account } : {}), fact: 'work', work: r.work, done: r.result.ok, ...(fault ? { fault: true } : {}) };
    try { this.io.append(fact); } catch (e) { log('append-failed', { error: String(e).slice(0, 160) }, 'warn'); }
    if (this.tail) foldBrainFacts([fact], this.tail.book);
    return true;
  }

  /** The measured success rate per provider for one kind of work, over the policy's window. */
  success(work: string): { provider: string; ok: number; runs: number; counts: boolean }[] {
    const { policy } = this.policy();
    const fit = policy?.fit;
    if (!policy || !fit) return [];
    const v = this.ensure(policy);
    return [...successRates(v.book, work, successSince(fit.success.windowDays, this.io.now(), v.facts.installedAtMs))]
      .map(([provider, s]) => ({ provider, ...s, counts: s.runs >= fit.success.minRuns })).sort((a, b) => b.runs - a.runs);
  }

  /** Every live hold of (provider, account) on this host now, newest first, with its class. Memory only. */
  holdsNow(host: string, provider: string, account: string): { cls: string; reason: string; cell: string }[] {
    const { policy } = this.policy();
    if (!policy) return [];
    return this.heldBy(policy, host, provider, account);
  }

  /** Is (provider, account) held on this host now — the reason, or null. Memory only. */
  holdNow(host: string, provider: string, account: string): string | null {
    const { policy } = this.policy();
    if (!policy) return null;
    return this.heldBy(policy, host, provider, account)[0]?.reason ?? null;
  }

  /** The hold written for this account itself. A hold of the whole provider holds every account alike and says nothing about one of them. */
  ownHoldNow(host: string, provider: string, account: string): string | null {
    return this.holdsNow(host, provider, account).find(h => h.cell === account)?.reason ?? null;
  }

  /** Record a sign-in check (probe). `account` = one named account of the provider on this host (REVIEW-TERRA-LOCAL-SLOT) ·
   *  absent = the provider as a whole ('*'). */
  signin(host: string, provider: string, signedIn: boolean, by: string, account?: string, login?: string | null, loginHash?: string | null): string | null {
    const fact: BrainFact = { event: 'brain-observed', at: new Date(this.io.now()).toISOString(), by, host, provider, fact: 'signin', signedIn, ...(account ? { account } : {}), ...(login ? { login } : {}), ...(loginHash ? { loginHash } : {}) };
    let error: string | null = null;
    try { this.io.append(fact); } catch (e) { error = String(e).slice(0, 160); log('append-failed', { error }, 'warn'); }
    if (this.tail) foldBrainFacts([fact], this.tail.book);
    return error;
  }

  /** Accounts that answered while measured full — one card each (kit/incident keeps one per key). */
  alarmPaidSuspects(): PaidSuspect[] {
    const { policy } = this.policy();
    if (!policy) return [];
    const v = this.ensure(policy, true);
    const found = paidSuspects({ ...v.facts, book: v.book }, policy, this.io.now());
    for (const s of found) {
      log('paid-suspect', { ...s }, 'warn');
      if (policy.paidSuspectCardKey) try { this.io.card?.(`${policy.paidSuspectCardKey}:${s.provider}:${s.account}`, policy.allOut.cardOwner, `[수호자 · 두뇌 공급] 유료 추가 사용 의심 — ${s.provider}:${s.account} · ${s.hosts.join(', ')} · 구독 창이 100% 인데 답이 온다 · 창이 다시 열릴 때까지 자동 배정에서 뺐음 (${s.why})`); } catch { /* the exclusion stands */ }
    }
    return found;
  }

  /** Failover in one call: report the failure of `failed`, then ask again with it tried. */
  failover(input: { role: string; host?: string; candidates?: readonly BrainCandidate[]; tried: readonly Tried[]; failed: BrainChoice & { ok: true }; error: string; consumer: string }): BrainChoice {
    this.report({ ...(input.host ? { host: input.host } : {}), candidate: { id: input.failed.id, provider: input.failed.provider, account: input.failed.account }, result: { ok: false, error: input.error }, consumer: input.consumer });
    return this.ask({ role: input.role, ...(input.host ? { host: input.host } : {}), ...(input.candidates ? { candidates: input.candidates } : {}), tried: [...input.tried, { id: input.failed.id, error: input.error }] });
  }

  /** The ledger table: one row per host × provider × account the book knows ⊕ the usage windows. */
  status(opts: { host?: string } = {}): StatusRow[] {
    const { policy } = this.policy();
    if (!policy) return [];
    const v = this.ensure(policy, true);
    const nowMs = this.io.now();
    const rows: StatusRow[] = [];
    const hosts = new Set<string>([thisHost(), ...[...v.book.values()].map(c => c.host)]);
    const providers = new Set<string>([...Object.values(policy.providers).map(p => p.usage), ...v.facts.usage.map(u => u.provider), ...[...v.book.values()].map(c => c.provider)]);
    for (const host of [...hosts].sort()) {
      if (opts.host && host !== opts.host) continue;
      for (const provider of [...providers].sort()) {
        const cells = [...v.book.values()].filter(c => c.host === host && c.provider === provider);
        const usageRows = v.facts.usage.filter(u => u.provider === provider);
        const accounts = new Set<string>([...cells.map(c => c.account), ...usageRows.map(u => u.account)]);
        if (!accounts.size) accounts.add('*');
        for (const account of [...accounts].sort()) {
          const cell = v.book.get(`${host}\u0000${provider}\u0000${account}`) ?? v.book.get(`${host}\u0000${provider}\u0000*`);
          const u = usageRows.find(x => x.account === account);
          const key = `${provider}:${account}`;
          const cap = u && typeof u.leftUsd === 'number' && !(key in v.facts.caps) ? null : capOf(v.facts, provider, account);
          const last = cell?.failures[cell.failures.length - 1] ?? null;
          rows.push({
            host, provider, account, factAccount: cell?.account ?? null,
            signedIn: cell?.signin ? cell.signin.signedIn : null, signinAt: cell?.signin?.at ?? null,
            lastOkAt: cell?.lastOkAt ?? null, lastFail: last ? { at: last.at, class: last.class } : null,
            ...(cell?.loginRefusedAt ? { loginRefusedAt: cell.loginRefusedAt } : {}),
            hold: holdsOf(v.book, policy, host, provider, account, nowMs, { ...v.facts, book: v.book })[0]?.reason ?? null,
            usedPercent: u?.status === 'ok' ? u.usedPercent : null, capPercent: cap,
            resetsAt: typeof u?.resetsAt === 'number' ? new Date(u.resetsAt).toISOString() : null,
            leftUsd: typeof u?.leftUsd === 'number' ? u.leftUsd : null,
            pace: v.facts.pace[key]?.state ?? null,
            cost: u && typeof u.leftUsd === 'number' ? 'credit' : 'subscription',
          });
        }
      }
    }
    return rows;
  }
}

export interface StatusRow {
  readonly host: string; readonly provider: string; readonly account: string;
  readonly factAccount?: string | null;
  readonly signedIn: boolean | null; readonly signinAt: string | null;
  readonly lastOkAt: string | null; readonly lastFail: { readonly at: string; readonly class: string } | null;
  /** a turn was refused for its login and none was answered since */ readonly loginRefusedAt?: string;
  readonly hold: string | null;
  readonly usedPercent: number | null; readonly capPercent: number | null; readonly resetsAt: string | null; readonly leftUsd: number | null;
  readonly pace: PaceOrderState | null; readonly cost: 'subscription' | 'credit';
}

/** The same availability predicate used by the status table. */
export function statusCanThink(row: StatusRow): boolean {
  return !row.hold && (row.capPercent === null || row.usedPercent === null || row.usedPercent < row.capPercent);
}

/** When the newest install on this host ended (the rail's stage ledger) · undefined = none on file or unreadable. */
function newestInstallMs(): number | undefined {
  try {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const at = (require('../fleet-conductor/body-record-live.js') as typeof import('../fleet-conductor/body-record-live.js')).liveInstall()?.at;
    const ms = at ? Date.parse(at) : NaN;
    return Number.isFinite(ms) ? ms : undefined;
  } catch { return undefined; }
}

/** The live io: every fact source wired to what exists. */
export function liveDoorIo(stateRoot?: string, readRoot?: string): DoorIo {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const readLedgerPath = readRoot ? rl.resourceLedgerPath(readRoot) : (stateRoot ? rl.resourceLedgerPath(stateRoot) : rl.resourceLedgerPath());
  const writeLedgerPath = stateRoot ? rl.resourceLedgerPath(stateRoot) : rl.resourceLedgerPath();
  return {
    ledgerPath: readLedgerPath,
    now: () => Date.now(),
    buildFacts(policy, nowMs) {
      const rs = require('../../llm-route/route-store.js') as typeof import('../../llm-route/route-store.js');
      const router = require('../../llm-route/router.js') as typeof import('../../llm-route/router.js');
      const mix = require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js');
      let routePolicy: import('../../llm-route/router.js').RoutePolicy | null = null;
      try { routePolicy = rs.loadRoutePolicy().policy; } catch { routePolicy = null; }
      const snap = (() => { try { return rs.readAccountFacts(readRoot); } catch { return null; } })();
      const usage = (snap?.accounts ?? []).map(a => {
        const told = (a as { quotaObservations?: readonly { observedAtMs?: number; window?: string | null; remainingPercent?: number; resetsAtMs?: number }[] }).quotaObservations ?? [];
        const seen = told.flatMap(q => typeof q.observedAtMs === 'number' ? [q.observedAtMs] : []);
        const short = told.find(q => q.window === 'five_hour' && typeof q.remainingPercent === 'number' && (q.resetsAtMs ?? Infinity) > nowMs);
        return { ...a, observedAtMs: seen.length ? Math.min(...seen) : snap!.ts, ...(short ? { shortPercent: 100 - short.remainingPercent! } : {}) };
      }) as DoorFacts['usage'];
      const caps: Record<string, number | null> = {};
      const pace: Record<string, { state: PaceOrderState; endMs: number | null; ratio: number | null }> = {};
      const toUsage = (payerId: string): string => { const [p, ...rest] = payerId.split(':'); return `${usageOf(policy, p!)}:${rest.join(':')}`; };
      try {
        const { loadLlmAccountPack } = require('../resource-facts/llm-accounts.js') as typeof import('../resource-facts/llm-accounts.js');
        const pack = loadLlmAccountPack().pack;
        // The ACP brains' stop lines (Claude 80 % = hands.yaml fuel.stop_at): the door read none and went on to the 95 % default (12-22).
        for (const [brain, w] of Object.entries(pack?.acpWindows ?? {})) caps[`${usageOf(policy, brain)}:*`] = w.capPercent;
        for (const [p, pp] of Object.entries(pack?.providers ?? {})) for (const [a, ap] of Object.entries(pp.accounts)) caps[toUsage(`${p}:${a}`)] = ap.capPercent;
      } catch { /* the default cap */ }
      try { for (const r of mix.livePacing(nowMs)?.rows ?? []) pace[toUsage(r.id)] = { state: r.state, endMs: r.endMs, ratio: r.pace }; }
      catch (e) { if (e instanceof mix.MixLoadError) throw e; /* unknown pace */ }
      const state = (() => { try { return rs.readRouterState(readRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot()); } catch { return { health: {}, alarms: {} }; } })();
      const installedAtMs = newestInstallMs();
      return {
        usage, ...(installedAtMs !== undefined ? { installedAtMs } : {}), ...(snap?.logins ? { logins: snap.logins } : {}), usageHost: thisHost(), caps, pace, defaultCapPct: routePolicy?.capPct ?? 100,
        veto: (c: BrainCandidate, host: string) => {
          const reverse = Object.entries(policy.providers).find(([, r]) => r.usage === c.provider)?.[0];
          const routeProvider = c.provider === 'codex' || reverse === 'openai-codex' ? 'codex' : c.provider;
          if (routeProvider === 'codex') {
            const { codexOwnerOnlyRefusal } = require('../resource-facts/codex-account-refusal.js') as typeof import('../resource-facts/codex-account-refusal.js');
            const away = (c.accounts.length ? c.accounts : ['default']).map(a => codexOwnerOnlyRefusal(a, host));
            if (away.every(Boolean)) return away[0]!;
          }
          return rs.accountPolicyVeto({ provider: routeProvider, accounts: c.accounts.length ? c.accounts : ['default'], engine: c.id, model: c.model, cost: c.billing === 'subscription' ? 'subscription' : 'credits' });
        },
        demoted: (c: BrainCandidate) => rs.accountDemoted({ provider: c.provider, accounts: c.accounts }),
        loginBan: (provider, login) => loginBan(provider, login, nowMs),
        routeDown: (id: string) => {
          if (!routePolicy?.routes[id]) return null;
          const h = router.routeHealthy(state.health[id], nowMs, { probeError: false });
          return h.healthy ? null : h.why;
        },
        routerUses: Object.fromEntries(Object.entries(routePolicy?.uses ?? {}).map(([k, u]) => [k, u.order])),
        routerRoutes: routePolicy?.routes ?? {},
      };
    },
    gradeSteps(grade) {
      try { return (require('../../loop-agent/role-llm.js') as typeof import('../../loop-agent/role-llm.js')).loopVoicePolicy().grades[grade] ?? []; } catch { return []; }
    },
    roleSteps(use) {
      const m = (require('../resource-facts/llm-roles.js') as typeof import('../resource-facts/llm-roles.js')).modelFor(`use:${use}`);
      if (!m) return null;
      const ids = [...m.order, ...m.fallback].flatMap((a): (string | { id: string; unresolved: string })[] => {
        let routes: string[] | null = null;
        try { routes = roleAliasRoutes(a); } catch { routes = null; }
        return routes ?? [{ id: a.alias, unresolved: `alias «${a.alias}» (llm/roles.yaml ${m.tier}) names no route in llm/catalog.yaml` }];
      });
      return ids.filter((x, i) => typeof x !== 'string' || ids.indexOf(x) === i);
    },
    append: (fact) => rl.recordBrainObservation(fact, writeLedgerPath),
    leasedAccount(host, provider, nowMs) {
      try {
        const ls = require('../../secret/lease-store.js') as typeof import('../../secret/lease-store.js');
        const root = stateRoot ?? readRoot ?? (require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js')).elanousStateRoot();
        return liveLeaseAccount(ls.readLeaseRecords(ls.secretLeaseStorePath(root)), host, provider, nowMs);
      } catch { return null; }
    },
    card(key, owner, detail) {
      const root = stateRoot ?? (require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js')).elanousStateRoot();
      (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).raiseCard(root, key, owner, 'GUARDIAN', detail, new Date());
    },
  };
  /* eslint-enable @typescript-eslint/no-require-imports */
}

let shared: BrainDoor | null = null;
/** The process's one door (live io). */
export function liveBrainDoor(): BrainDoor {
  if (!shared) shared = new BrainDoor(liveDoorIo());
  return shared;
}
