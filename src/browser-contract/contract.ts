// ELANOUS-BROWSER-ONE-CONTRACT — one browser contract over every body (desktop built-in · the person's browser through the
// Elanous extension · ego lite · Aside). The agent names the action and the need; the router picks the body.
// Policy (bodies · needs · numbers) = graphs/policies/browser-contract.yaml. The code keeps only the mapping.
// Three faces: observe = each result carries {body, why, tried} and a `[browser-contract]` debug line; failures go to
// <config dir>/browser-contract/friction.jsonl / judge = need order ⊕ demotion after repeated failures ⊕ sticky page body /
// repair & hand-off = the next body in order takes a failed step; when none can, the answer says what the person can do.

import { runBrowserEscalation, type BrowserTask, type BrowserTaskEffects } from '../browser-shared/browser-escalation.js';
import { dispatchWebFetch } from '../skills/tools/webfetch.js';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import policyPack from '../../graphs/policies/browser-contract.yaml';
import type { RelayDriveRequest } from '../browser-companion/relay-drive.js';
import { debug } from '../debug/log.js';
import { hostOf, type BrowserProfile, type ProfileBook, type SignInCard } from './profiles.js';

export type ContractAction = 'state' | 'tabs' | 'open' | 'back' | 'forward' | 'reload' | 'visit' | 'snapshot' | 'screenshot' | 'click' | 'type' | 'wait' | 'upload' | 'downloads' | 'recipe' | 'handoff' | 'takeover';
export const CONTRACT_ACTIONS: readonly ContractAction[] = ['state', 'tabs', 'open', 'back', 'forward', 'reload', 'visit', 'snapshot', 'screenshot', 'click', 'type', 'wait', 'upload', 'downloads', 'recipe', 'handoff', 'takeover'];

export interface ToolsBody { id: string; label: string; kind: 'tools'; session: string; actions: Record<string, string> }
export interface VisitBody { id: string; label: string; kind: 'visit'; session: string; provider: string; actions: string[] }
export type BodyDecl = ToolsBody | VisitBody;
export interface NeedDecl { id: string; help: string; order: string[]; desktopImportsSession: boolean }

export interface ContractPolicy {
  bodies: Record<string, BodyDecl>;
  needs: Record<string, NeedDecl>;
  defaultNeed: string;
  pageActions: string[];
  stickyIdleMs: number;
  demote: { failures: number; windowMs: number };
  /** CHAT-BROWSER-STEPS-IN-ONE-CALL — how many steps one browser_steps call may carry. */
  stepsMax: number;
  moveToDesktopImportsSession: boolean;
  visit: { timeoutMs: number; textMaxChars: number };
  ledger: { dir: string; friction: string };
}

function num(v: unknown, at: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`browser-contract policy: ${at} must be a number (graphs/policies/browser-contract.yaml)`);
  return v;
}
function str(v: unknown, at: string): string {
  if (typeof v !== 'string' || !v) throw new Error(`browser-contract policy: ${at} must be text (graphs/policies/browser-contract.yaml)`);
  return v;
}

export function parseContractPolicy(raw: unknown = policyPack): ContractPolicy {
  const p = raw as Record<string, any>;
  const bodies: Record<string, BodyDecl> = {};
  for (const [id, b] of Object.entries((p.bodies ?? {}) as Record<string, any>)) {
    if (b.kind === 'tools') {
      const actions: Record<string, string> = {};
      for (const [a, tool] of Object.entries(b.actions ?? {})) actions[a] = str(tool, `bodies.${id}.actions.${a}`);
      bodies[id] = { id, label: str(b.label, `bodies.${id}.label`), kind: 'tools', session: str(b.session, `bodies.${id}.session`), actions };
    } else if (b.kind === 'visit') {
      if (!Array.isArray(b.actions)) throw new Error(`browser-contract policy: bodies.${id}.actions must be a list`);
      bodies[id] = { id, label: str(b.label, `bodies.${id}.label`), kind: 'visit', session: str(b.session, `bodies.${id}.session`), provider: str(b.provider, `bodies.${id}.provider`), actions: b.actions.map(String) };
    } else {
      throw new Error(`browser-contract policy: bodies.${id}.kind must be tools or visit`);
    }
  }
  const needs: Record<string, NeedDecl> = {};
  for (const [id, n] of Object.entries((p.needs ?? {}) as Record<string, any>)) {
    if (!Array.isArray(n.order) || n.order.length === 0) throw new Error(`browser-contract policy: needs.${id}.order must be a non-empty list`);
    for (const b of n.order) if (!bodies[b]) throw new Error(`browser-contract policy: needs.${id}.order names unknown body ${b}`);
    needs[id] = { id, help: str(n.help, `needs.${id}.help`), order: n.order.map(String), desktopImportsSession: n.desktop_imports_session === true };
  }
  const defaultNeed = str(p.default_need, 'default_need');
  if (!needs[defaultNeed]) throw new Error(`browser-contract policy: default_need ${defaultNeed} is not a need`);
  return {
    bodies,
    needs,
    defaultNeed,
    pageActions: Array.isArray(p.page_actions) ? p.page_actions.map(String) : [],
    stickyIdleMs: num(p.sticky_idle_ms, 'sticky_idle_ms'),
    demote: { failures: num(p.demote?.failures, 'demote.failures'), windowMs: num(p.demote?.window_ms, 'demote.window_ms') },
    stepsMax: num(p.steps?.max_steps, 'steps.max_steps'),
    moveToDesktopImportsSession: p.move?.to_desktop_imports_session === true,
    visit: { timeoutMs: num(p.visit?.timeout_ms, 'visit.timeout_ms'), textMaxChars: num(p.visit?.text_max_chars, 'visit.text_max_chars') },
    ledger: { dir: str(p.ledger?.dir, 'ledger.dir'), friction: str(p.ledger?.friction, 'ledger.friction') },
  };
}

// --- ports: how a body is reached (tool runtimes · visit drivers) -------------------------------------------------------

export type Out = Record<string, unknown>;

export interface VisitDriverPort {
  probe(): Promise<{ ok: true } | { ok: false; code: string; reason: string }>;
  visit(req: { url: string; goal: string; screenshotPath: string; timeoutMs: number; textMaxChars: number }): Promise<{ url: string; title: string; text: string; screenshotPath: string | null; session: Record<string, unknown> }>;
}

export interface ContractPorts {
  /** Run one existing tool runtime (desktop_browser_* · companion_browser_*). Never throws: {ok:false, code, output}. */
  runTool(tool: string, args: Out, context?: { verifiedMember?: string }): Promise<Out>;
  /** Is a tools body reachable at all (bridge file · hub discovery) — cheap, no network. */
  present(body: string): boolean;
  /** The person stopped the hands of this computer: the words of the refusal. */
  held?(): string | null;
  /** Visit-body drivers (browser-workers.yaml providers), built lazily; `box` = the Aside sub-profile of a named profile. */
  visitDriver(provider: string, box?: VisitBox): Promise<VisitDriverPort | null>;
  /** ELANOUS-BROWSER-PROFILES: the profile book (null = profiles unavailable here). */
  profiles?(): ProfileBook | null;
  /** Person answered the existing chat/phone question road. */
  askAsideConsent?(profile: string, owner: string, boxes: readonly string[]): Promise<boolean>;
  /** Where visit screenshots go. */
  shotPath(body: string): string;
  /** <config dir> for the friction ledger (null = no ledger). */
  configDir(): string | null;
  now(): number;
}

export interface ActRequest {
  action: ContractAction;
  need?: string;
  body?: string;
  args?: Out;
  /** ELANOUS-BROWSER-PROFILES: work in this named box (created on first use, reused after). */
  profile?: string;
  /** The Elan (or member) that owns the profile — another owner's box is refused. */
  owner?: string;
  /** Host-verified member identity; never supplied by the model or CLI arguments. */
  verifiedOwner?: string;
}

/** Which Aside sub-profile/account a visit body uses for a named profile. */
export interface VisitBox { profile: string; account: string | null }

export interface Tried { body: string; code: string; detail: string }

export interface FrictionRow { at: string; body: string; action: string; code: string; detail: string; movedTo?: string }

/** Group job-movement entries with the same reason into one entry with its count, highest count first. */
export function groupJobMovements(rows: readonly Pick<FrictionRow, 'code' | 'detail' | 'movedTo'>[]): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.movedTo !== 'string' || !row.movedTo.trim()) continue;
    const reason = (typeof row.detail === 'string' ? row.detail.trim() : '') || (typeof row.code === 'string' ? row.code.trim() : '');
    if (!reason) continue;
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

/** What a body answers when it works but the step may not go on: never a reason to try the step in another body. */
const ANSWERED: ReadonlySet<string> = new Set(['no-page', 'refused', 'handed-off', 'bad-request', 'consent-required', 'consent-denied', 'consent-timeout', 'not-shared']);
/** Actions that submit a form or mutate page state: once sent to a ready body, never retry on another body. */
const MUTATING_ACTIONS: ReadonlySet<ContractAction> = new Set(['click', 'type']);

/** The one browser contract. One instance per process (sticky page body + recent failures live here). */
export class BrowserContract {
  /** Actor/graph task door. Effects bind the validated recipe and the agent to the same task/session. */
  async task(request: BrowserTask, effects: BrowserTaskEffects, target: Omit<ActRequest, 'action' | 'args'> = {}) {
    const url = new URL(request.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !request.goal.trim() || typeof request.readOnly !== 'boolean') throw new Error('Invalid browser task.');
    return runBrowserEscalation(request, {
      ...effects,
      fetch: async task => {
        try {
          const value = await dispatchWebFetch({ url: task.url, prompt: task.goal });
          return { status: 'done', value: { ...value, trust: 'untrusted' } };
        } catch { return { status: 'retryable' }; } // Read-only fetch has no browser actions to repeat.
      },
      handoff: (task, rows, ask) => this.act({ ...target, action: 'handoff', args: {
        reason: 'agent-request', prompt: ask ?? [task.goal, ...rows.map(row => row.reason)].join(' '),
      } }),
    });
  }

  private sticky: { body: string; at: number; signedIn?: true; tabId?: number; profile?: string; host?: string } | null = null;
  private failures: Array<{ body: string; at: number }> = [];
  private inMemoryMovements: Array<Pick<FrictionRow, 'code' | 'detail' | 'movedTo'>> = [];

  constructor(readonly policy: ContractPolicy, private readonly ports: ContractPorts) {}

  /** Bodies in the order this need would try them now (recent failures moved to the end) + why. */
  order(needId: string): { need: NeedDecl; order: string[]; demoted: string[] } {
    const need = this.policy.needs[needId];
    if (!need) throw new Error(`unknown need ${needId}`);
    const since = this.ports.now() - this.policy.demote.windowMs;
    this.failures = this.failures.filter((f) => f.at >= since);
    const count = (b: string) => this.failures.filter((f) => f.body === b).length;
    const demoted = need.order.filter((b) => this.policy.demote.failures > 0 && count(b) >= this.policy.demote.failures);
    return { need, order: [...need.order.filter((b) => !demoted.includes(b)), ...demoted], demoted };
  }

  supports(bodyId: string, action: string): boolean {
    const b = this.policy.bodies[bodyId];
    if (!b) return false;
    return b.kind === 'tools' ? action in b.actions : b.actions.includes(action);
  }

  /** Can this body take a step right now? Tools bodies: present + (companion) paired with a shared tab. Visit: probe. */
  async ready(bodyId: string, box?: VisitBox): Promise<{ ok: true } | { ok: false; code: string; detail: string }> {
    const b = this.policy.bodies[bodyId];
    if (!b) return { ok: false, code: 'no-body', detail: `no body called ${bodyId}` };
    if (b.kind === 'visit') {
      const d = await this.ports.visitDriver(b.provider, box);
      if (!d) return { ok: false, code: 'no-driver', detail: `${b.label} has no driver on this machine` };
      const p = await d.probe();
      return p.ok ? p : { ok: false, code: p.code, detail: p.reason };
    }
    if (!this.ports.present(bodyId)) {
      return { ok: false, code: 'not-running', detail: bodyId === 'companion' ? 'the Elanous extension hub is not running' : `${b.label} is not running` };
    }
    if (b.session === 'human' && b.actions.tabs) {
      // The person's browser counts only when the extension is paired and at least one tab is shared.
      const s = await this.ports.runTool(b.actions.state!, {});
      if (s.ok !== true) return { ok: false, code: String(s.code ?? 'failed'), detail: String(s.output ?? s.error ?? 'state failed') };
      if (!s.paired) return { ok: false, code: 'not-paired', detail: 'the Elanous extension is not paired' };
      if (!Array.isArray(s.shared) || s.shared.length === 0) return { ok: false, code: 'not-shared', detail: 'no tab is shared from the person\'s browser' };
    }
    return { ok: true };
  }

  /** What answers now, and which body each need would pick (read-only). */
  async bodies(): Promise<Out> {
    const ready: Record<string, { ok: boolean; code?: string; detail?: string }> = {};
    for (const id of Object.keys(this.policy.bodies)) {
      const r = await this.ready(id);
      ready[id] = r.ok ? { ok: true } : { ok: false, code: r.code, detail: r.detail };
    }
    const picks: Record<string, { body: string | null; why: string }> = {};
    for (const needId of Object.keys(this.policy.needs)) {
      const { need, order, demoted } = this.order(needId);
      const first = order.find((b) => ready[b]?.ok) ?? null;
      const skipped = order.filter((b) => b !== first && order.indexOf(b) < (first ? order.indexOf(first) : order.length)).map((b) => `${b}: ${ready[b]?.detail ?? 'unknown'}`);
      picks[needId] = { body: first, why: first ? `${need.help} → ${this.policy.bodies[first]!.label}${skipped.length ? ` (skipped ${skipped.join('; ')})` : ''}${demoted.length ? ` · demoted after failures: ${demoted.join(', ')}` : ''}` : `no body can take it (${order.map((b) => `${b}: ${ready[b]?.detail}`).join('; ')})` };
    }
    const lines = [
      ...Object.entries(ready).map(([id, r]) => `- ${id} (${this.policy.bodies[id]!.label}): ${r.ok ? 'ready' : `not ready — ${r.detail}`}`),
      ...Object.entries(picks).map(([n, p]) => `need ${n}: ${p.body ?? 'none'} — ${p.why}`),
      ...(this.sticky ? [`current page body: ${this.sticky.body}${this.sticky.profile ? ` (profile ${this.sticky.profile})` : ''}`] : []),
    ];
    const book = this.ports.profiles?.() ?? null;
    const profiles = book ? book.list().map((p) => ({ name: p.name, owner: p.owner, asideProfile: p.aside.profile, partition: p.partition })) : [];
    if (profiles.length) lines.push(`profiles: ${profiles.map((p) => `${p.name} (owner ${p.owner} · Aside ${p.asideProfile})`).join(', ')}`);
    const movements = this.readMovements();
    if (movements.length) lines.push(...movements.map((m) => `moved: ${m.reason} (${m.count})`));
    return { ok: true, bodies: ready, picks, sticky: this.sticky?.body ?? null, profiles, movements, output: lines.join('\n') };
  }

  /** One action; the router picks the body. */
  async act(req: ActRequest): Promise<Out> {
    const action = req.action;
    if (!CONTRACT_ACTIONS.includes(action)) return fail('bad-request', `unknown action ${String(action)} — use one of ${CONTRACT_ACTIONS.join(', ')}`);
    const pageAction = this.policy.pageActions.includes(action);
    const now = this.ports.now();
    if (this.sticky && now - this.sticky.at > this.policy.stickyIdleMs) this.sticky = null;
    const continuing = pageAction && req.profile === undefined && this.sticky?.signedIn && !req.body && req.need === undefined;
    const needId = req.need ?? (continuing ? 'signed-in' : this.policy.defaultNeed);
    if (!this.policy.needs[needId]) return fail('bad-request', `unknown need ${needId} — use one of ${Object.keys(this.policy.needs).join(', ')}`);
    const args = continuing && this.sticky?.tabId !== undefined
      ? { tabId: this.sticky.tabId, ...req.args }
      : req.args ?? {};
    if (req.profile !== undefined) return this.actInProfile(req, action, needId, args);

    let candidates: string[];
    let why: string;
    if (needId === 'signed-in' && (typeof args.tabId === 'number' || typeof args.consentCardId === 'string') && (!req.body || req.body === 'companion')) {
      candidates = ['companion'];
      why = continuing ? `the current page is in ${this.policy.bodies.companion!.label}` : 'the operation targets a shared tab';
    } else if (req.body) {
      if (!this.policy.bodies[req.body]) return fail('bad-request', `unknown body ${req.body} — use one of ${Object.keys(this.policy.bodies).join(', ')}`);
      candidates = [req.body];
      why = 'asked for by name';
    } else if (pageAction && this.sticky && !this.sticky.profile && (needId !== 'signed-in' || this.sticky.body === 'companion')) {
      // The page the agent is working on lives in one body: stay there.
      candidates = [this.sticky.body];
      why = `the current page is in ${this.policy.bodies[this.sticky.body]!.label}`;
    } else {
      const { need, order, demoted } = this.order(needId);
      candidates = order;
      why = `${need.help}${demoted.length ? ` · demoted after failures: ${demoted.join(', ')}` : ''}`;
    }

    const tried: Tried[] = [];
    for (const bodyId of candidates) {
      if (needId === 'apart' && this.policy.bodies[bodyId]?.session === 'human') {
        return fail('isolation-conflict', 'This page uses the person’s browser; apart work cannot use that session. Open a separate page instead.');
      }
      if (!this.supports(bodyId, action)) { tried.push({ body: bodyId, code: 'missing-feature', detail: `${this.policy.bodies[bodyId]!.label} cannot ${action}` }); continue; }
      const ready = await this.ready(bodyId);
      if (!ready.ok) { tried.push({ body: bodyId, code: ready.code, detail: ready.detail }); continue; }
      const out = await this.runOn(bodyId, action, args, needId, req.verifiedOwner);
      if (out.ok === true || out.code === 'login-required') {
        if (action === 'open' || action === 'visit') {
          this.sticky = { body: bodyId, at: this.ports.now() };
          if (needId === 'signed-in' && bodyId === 'companion') {
            this.sticky.signedIn = true;
            if (typeof out.tabId === 'number') this.sticky.tabId = out.tabId;
          }
        }
        else if (this.sticky?.body === bodyId) this.sticky.at = this.ports.now();
        const skipped = tried.length ? ` (after ${tried.map((t) => `${t.body}: ${t.detail}`).join('; ')})` : '';
        const whyFull = `${why} → ${this.policy.bodies[bodyId]!.label}${skipped}`;
        this.flush(tried, action, bodyId);
        debug.log('browser-contract', 'act', { action, body: bodyId, need: needId, tried: tried.length });
        return { ...out, body: bodyId, why: whyFull, tried, output: `[${this.policy.bodies[bodyId]!.label}] ${String(out.output ?? 'ok')}` };
      }
      const code = String(out.code ?? 'failed');
      tried.push({ body: bodyId, code, detail: String(out.output ?? out.error ?? code) });
      // A handed-off tab, a refused step, or a mutating action already sent to a ready body: never retry on another body.
      if (ANSWERED.has(code) || MUTATING_ACTIONS.has(action)) {
        if (!ANSWERED.has(code)) this.noteFailure(bodyId, code);
        this.flush(tried, action);
        return { ...out, body: bodyId, why, tried };
      }
      this.noteFailure(bodyId, code);
    }
    this.flush(tried, action);
    debug.log('browser-contract', 'no-body', { action, need: needId, tried: tried.map((t) => `${t.body}:${t.code}`).join(' ') });
    return { ok: false, code: 'no-body', why, tried, error: noBodySentence(this.policy, tried), output: noBodySentence(this.policy, tried) };
  }

  /** Move the current task between bodies: «Continue in Elanous» (to desktop) · «Do this step in my browser» (to companion). */
  async move(to: 'desktop' | 'companion', url?: string): Promise<Out> {
    let target = url;
    if (!target && this.sticky) {
      const st = await this.runOn(this.sticky.body, 'state', {}, this.policy.defaultNeed);
      target = typeof st.url === 'string' ? st.url : undefined;
      if (!target && Array.isArray(st.shared)) target = (st.shared as Array<{ url?: string; active?: boolean }>).find((t) => t.active)?.url ?? (st.shared as Array<{ url?: string }>)[0]?.url;
    }
    if (!target) return fail('bad-request', 'no page to move — pass url, or open a page first');
    if (to === 'desktop') {
      const r = await this.act({ action: 'open', body: 'desktop', args: { url: target }, need: this.policy.moveToDesktopImportsSession ? 'signed-in' : this.policy.defaultNeed });
      return r.ok === true ? { ...r, moved: 'desktop', output: `Continued in Elanous: ${String(r.output)}` } : r;
    }
    const r = await this.act({ action: 'open', body: 'companion', args: { url: target } });
    return r.ok === true ? { ...r, moved: 'companion', output: `Moved to your browser: ${String(r.output)}` } : r;
  }

  /** ELANOUS-BROWSER-PROFILES: one action in a named box, on the bodies of browser-profiles.yaml `order`.
   * A sign-in wall raises one card per profile · site; a clean step marks the site signed in. */
  private async actInProfile(req: ActRequest, action: ContractAction, needId: string, args: Out): Promise<Out> {
    const book = this.ports.profiles?.() ?? null;
    if (!book) return fail('missing-feature', 'browser profiles are not available here');
    try {
      return await this.actInBook(book, req, action, needId, args);
    } catch (err) {
      return fail('failed', err instanceof Error ? err.message : String(err));
    }
  }

  private async actInBook(book: ProfileBook, req: ActRequest, action: ContractAction, needId: string, args: Out): Promise<Out> {
    const order = book.policy.order.filter((b, i, all) => this.policy.bodies[b] && all.indexOf(b) === i);
    // Refuse a bad request before the book is touched: a refused step never creates a box (or spends the machine limit).
    if (req.body && !order.includes(req.body)) return fail('bad-request', `profile work runs on ${order.join(' or ')}, not ${req.body}`);
    const got = book.ensure({ name: String(req.profile ?? ''), owner: req.owner ?? '', asideProfile: typeof args.asideProfile === 'string' ? args.asideProfile : undefined, asideAccount: typeof args.asideAccount === 'string' ? args.asideAccount : undefined });
    if (!got.ok) return { ...fail(got.code === 'bad-name' ? 'bad-request' : 'refused', got.detail), reason: got.code };
    const profile = got.profile;
    const box: VisitBox = { profile: profile.aside.profile, account: profile.aside.account };
    let candidates: string[];
    let why: string;
    if (req.body) {
      candidates = [req.body];
      why = 'asked for by name';
    } else if (this.policy.pageActions.includes(action) && this.sticky?.profile === profile.name) {
      candidates = [this.sticky.body];
      why = `the current page of profile ${profile.name} is in ${this.policy.bodies[this.sticky.body]!.label}`;
    } else if (book.asideResident(profile.name)) {
      candidates = ['aside', ...order.filter((body) => body !== 'aside')];
      why = `profile ${profile.name} already lives in Aside`;
    } else {
      candidates = order;
      why = `profile ${profile.name}`;
    }
    const tried: Tried[] = [];
    for (const bodyId of candidates) {
      const label = this.policy.bodies[bodyId]!.label;
      if (!this.supports(bodyId, action)) { tried.push({ body: bodyId, code: 'missing-feature', detail: `${label} cannot ${action}` }); continue; }
      const ready = await this.ready(bodyId, box);
      if (!ready.ok) { tried.push({ body: bodyId, code: ready.code, detail: ready.detail }); this.noteFailure(bodyId, ready.code); continue; }
      let asideConsentGranted = false;
      if (bodyId === 'aside' && !book.asideAllowed(profile.name)) {
        const agreed = await this.ports.askAsideConsent?.(profile.name, req.verifiedOwner ?? req.owner ?? 'agent', book.list().filter((p) => p.owner === (req.verifiedOwner ?? req.owner ?? 'agent')).map((p) => p.name)) ?? false;
        if (!agreed) {
          const detail = `Aside cannot run profile ${profile.name} until the person agrees. Ask the person to allow Aside for this box, then retry.`;
          tried.push({ body: bodyId, code: 'consent-required', detail });
          this.flush(tried, action);
          return { ...fail('consent-required', detail), profile: profile.name, created: got.created, tried };
        }
        book.markAsideAllowed(profile.name);
        asideConsentGranted = true;
      }
      const bodyArgs = bodyId === 'desktop' ? { ...args, browserProfile: profile.name } : args;
      const out = await this.runOn(bodyId, action, bodyArgs, needId, req.verifiedOwner, box);
      const host = hostOf(out.url) || hostOf(args.url) || (this.sticky?.profile === profile.name ? this.sticky.host ?? '' : '');
      // Structured wall facts only: the desktop pane's handoff reason, or a visit body's password-field count. A visit that
      // could not count fields says nothing about the sign-in: the recorded state stays as it is.
      const fields = (out.session as { passwordFields?: unknown } | undefined)?.passwordFields;
      const measured = this.policy.bodies[bodyId]!.kind === 'tools' || typeof fields === 'number';
      const wall = (out.handoff as { reason?: unknown } | undefined)?.reason ?? (out.code === 'login-required' || (typeof fields === 'number' && fields > 0) ? 'login' : undefined);
      let card: SignInCard | null = null;
      if ((wall === 'login' || wall === '2fa') && host) card = book.signInNeeded(profile.name, bodyId, host, label);
      else if (out.ok === true && host && measured) book.markSignedIn(profile.name, bodyId, host);
      const state = book.siteState(profile.name, bodyId, host);
      // Unmeasured and never seen → unknown (null), not «no sign-in needed».
      const needs: boolean | null = state === 'needs-sign-in' ? true : state === 'signed-in' ? false : measured ? false : null;
      const facts = profileFacts(profile, got.created, card, bodyId, host, needs, book);
      // «A sign-in is needed» is the box's answer: the person signs in here, the step does not move to another browser.
      if (out.ok === true || out.code === 'login-required') {
        if (bodyId === 'aside' && asideConsentGranted) book.markAsideUsed(profile.name);
        if (action === 'open' || action === 'visit' || this.sticky?.profile !== profile.name || this.sticky.body !== bodyId) this.sticky = { body: bodyId, at: this.ports.now(), profile: profile.name, host };
        else { this.sticky.at = this.ports.now(); if (host) this.sticky.host = host; }
        const skipped = tried.length ? ` (after ${tried.map((t) => `${t.body}: ${t.detail}`).join('; ')})` : '';
        this.flush(tried, action, bodyId);
        debug.log('browser-contract', 'act', { action, body: bodyId, need: needId, profile: profile.name, tried: tried.length });
        return { ...out, body: bodyId, why: `${why} → ${label}${skipped}`, tried, ...facts, output: `[${label} · ${profile.name}] ${String(out.output ?? 'ok')}${card ? `\n${card.text}` : ''}` };
      }
      const code = String(out.code ?? 'failed');
      tried.push({ body: bodyId, code, detail: String(out.output ?? out.error ?? code) });
      this.noteFailure(bodyId, code);
      if (ANSWERED.has(code) || MUTATING_ACTIONS.has(action)) {
        this.flush(tried, action);
        return { ...out, body: bodyId, why, tried, ...facts };
      }
    }
    this.flush(tried, action);
    debug.log('browser-contract', 'no-body', { action, need: needId, profile: profile.name, tried: tried.map((t) => `${t.body}:${t.code}`).join(' ') });
    const sentence = `${noBodySentence(this.policy, tried)} Profile ${profile.name} runs only in its own box: open the Elanous desktop app or start Aside, then retry.`;
    return { ok: false, code: 'no-body', why, tried, profile: profile.name, created: got.created, partition: profile.partition, error: sentence, output: sentence };
  }

  private async runOn(bodyId: string, action: string, args: Out, needId: string, verifiedMember?: string, box?: VisitBox): Promise<Out> {
    const b = this.policy.bodies[bodyId]!;
    if (b.kind === 'visit') {
      const url = typeof args.url === 'string' ? args.url : '';
      if (!/^https?:\/\//i.test(url)) return { ok: false, code: 'bad-request', output: `${action} needs an http(s) url` };
      const held = this.ports.held?.();
      if (held) return { ok: false, code: 'refused', output: held };
      const d = await this.ports.visitDriver(b.provider, box);
      if (!d) return { ok: false, code: 'no-driver', output: `${b.label} has no driver` };
      try {
        const v = await d.visit({ url, goal: typeof args.goal === 'string' ? args.goal : `read ${url}`, screenshotPath: this.ports.shotPath(bodyId), timeoutMs: this.policy.visit.timeoutMs, textMaxChars: this.policy.visit.textMaxChars });
        return { ok: true, url: v.url, title: v.title, text: v.text, path: v.screenshotPath, session: v.session, output: `opened ${v.url}${v.title ? ` «${v.title}»` : ''}${v.screenshotPath ? ` · screenshot ${v.screenshotPath}` : ''}\n${v.text}` };
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        return { ok: false, code: typeof code === 'string' ? code : 'failed', output: err instanceof Error ? err.message : String(err) };
      }
    }
    const tool = b.actions[action === 'visit' ? 'open' : action];
    if (!tool) return { ok: false, code: 'missing-feature', output: `${b.label} cannot ${action}` };
    if ((action === 'open' || action === 'visit') && bodyId === 'desktop' && typeof args.browserProfile !== 'string' && this.policy.needs[needId]?.desktopImportsSession && b.actions.import_session && typeof args.url === 'string') {
      // Signed-in work on the built-in browser: bring that one site's sign-in over first (the person consents in the app).
      const imp = await this.ports.runTool(b.actions.import_session, { url: args.url }, { verifiedMember });
      const opened = await this.ports.runTool(tool, {
        url: args.url,
        ...(typeof args.browserProfile === 'string' ? { browserProfile: args.browserProfile } : {}),
        ...(args.runId && args.actorId ? { runId: args.runId, actorId: args.actorId } : {}),
      }, { verifiedMember });
      if (opened.ok !== true) return opened;
      return { ...opened, sessionImport: { ok: imp.ok === true, imported: imp.imported ?? 0, code: imp.code ?? null }, output: `${String(opened.output ?? '')}${imp.ok === true ? `\n(sign-in: ${String(imp.output ?? '')})` : `\n(sign-in not brought over: ${String(imp.output ?? imp.code ?? '')} — the page may ask the person to sign in; use handoff)`}` };
    }
    if (bodyId === 'companion' && needId === 'signed-in' && action !== 'state' && action !== 'tabs') {
      const relay: RelayDriveRequest = {
        relayDrive: true,
        ...(typeof args.consentCardId === 'string' ? { consentCardId: args.consentCardId } : {}),
      };
      return this.ports.runTool(tool, { ...args, ...relay }, { verifiedMember });
    }
    const toolArgs = action === 'wait' && args.condition === undefined && args.selector === undefined && args.text === undefined && args.ref === undefined
      ? { ...args, condition: 'stable' }
      : args;
    return this.ports.runTool(tool, action === 'visit' ? {
      url: args.url,
      ...(typeof args.browserProfile === 'string' ? { browserProfile: args.browserProfile } : {}),
      ...(args.runId && args.actorId ? { runId: args.runId, actorId: args.actorId } : {}),
    } : toolArgs, { verifiedMember });
  }

  private noteFailure(body: string, code: string): void {
    this.failures.push({ body, at: this.ports.now() });
    if (this.sticky?.body === body && (code === 'desktop-not-running' || code === 'hub-not-running')) this.sticky = null;
  }

  /** Every body that could not take the step (not «cannot do this action») is a friction row — the co-evolution feed. */
  private flush(tried: Tried[], action: string, movedTo?: string): void {
    const nonMissing = movedTo ? tried.findIndex((t) => t.code !== 'missing-feature') : -1;
    const moveIndex = movedTo && tried.length > 0 ? (nonMissing >= 0 ? nonMissing : 0) : -1;
    if (movedTo && moveIndex >= 0 && !this.ports.configDir()) {
      const t = tried[moveIndex]!;
      this.inMemoryMovements.push({ code: t.code, detail: t.detail, movedTo });
    }
    for (let i = 0; i < tried.length; i++) {
      const t = tried[i]!;
      const isMovedEntry = Boolean(movedTo) && i === moveIndex;
      if (t.code === 'missing-feature' && !isMovedEntry) continue;
      this.ledger({ body: t.body, action, code: t.code, detail: t.detail, ...(isMovedEntry ? { movedTo } : {}) });
    }
  }

  private readMovements(): Array<{ reason: string; count: number }> {
    const dir = this.ports.configDir();
    if (!dir) return groupJobMovements(this.inMemoryMovements);
    const file = join(dir, this.policy.ledger.dir, this.policy.ledger.friction);
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      debug.log('browser-contract', 'friction-read-failed', { error: err instanceof Error ? err.message : String(err) });
      return [];
    }
    const rows: FrictionRow[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) rows.push(parsed as FrictionRow);
      } catch (err) {
        debug.log('browser-contract', 'friction-malformed-line', { error: err instanceof Error ? err.message : String(err) });
      }
    }
    return groupJobMovements(rows);
  }

  private ledger(row: Omit<FrictionRow, 'at'>): void {
    const dir = this.ports.configDir();
    if (!dir) return;
    try {
      const folder = join(dir, this.policy.ledger.dir);
      mkdirSync(folder, { recursive: true });
      appendFileSync(join(folder, this.policy.ledger.friction), `${JSON.stringify({ at: new Date(this.ports.now()).toISOString(), ...row })}\n`);
    } catch (err) {
      debug.log('browser-contract', 'friction-write-failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }
}

function fail(code: string, output: string): Out { return { ok: false, code, error: output, output }; }

/** What every profile result carries: the box, whether it was just made, and the sign-in state (names only, values 0). */
function profileFacts(p: BrowserProfile, created: boolean, card: SignInCard | null, body: string, host: string, needsSignIn: boolean | null, book: ProfileBook): Out {
  return {
    profile: p.name,
    created,
    partition: p.partition,
    ...(body === 'aside' ? { asideProfile: p.aside.profile } : {}),
    ...(host ? { vaultRef: book.vaultRef(p.name, host) } : {}),
    // The card is raised once; `needed` stays true for as long as the wall does. `false` only means no sign-in wall was
    // seen on the last step (not proof of an account) · null = not measured.
    signIn: card ? { needed: true, card } : host ? { needed: needsSignIn, ...(needsSignIn ? { cardAlreadyRaised: true } : needsSignIn === false ? { basis: 'no sign-in wall on the last step' } : {}) } : undefined,
  };
}

function noBodySentence(policy: ContractPolicy, tried: Tried[]): string {
  const asks: string[] = [];
  const codes = new Map(tried.map((t) => [t.body, t.code]));
  if (codes.has('desktop')) asks.push('open the Elanous desktop app');
  const c = codes.get('companion');
  if (c === 'not-running' || c === 'hub-not-running') asks.push('run `elanous work browser companion serve` and pair the Elanous extension');
  if (c === 'not-paired') asks.push('pair the Elanous extension (side panel → type the code)');
  if (c === 'not-shared') asks.push('press «Share this tab» in the Elanous side panel');
  const list = tried.map((t) => `${policy.bodies[t.body]?.label ?? t.body}: ${t.detail}`).join('; ');
  return `No browser can take this step right now (${list}).${asks.length ? ` Ask the person to ${asks.join(', or ')}, then retry.` : ''}`;
}

/** Default visit-screenshot path. */
export function defaultShotPath(body: string, now: number): string {
  return join(tmpdir(), 'elanous-browser-contract', `${body}-${new Date(now).toISOString().replace(/[:.]/g, '-')}.png`);
}
