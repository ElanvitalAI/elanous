import { browserFilesPolicy } from '../browser-shared/browser-files-policy.js';
import { BrowserActionError } from '../browser-shared/browser-action-error.js';
// ELANOUS-BROWSER-WORLD-BRIDGE — «one window = one world»: from the page the person is on (desktop built-in browser · the
// Elanous side panel in their own Chrome/Edge/Whale) a world verb calls Elanous back — memory recall, HWP/sheet documents, a
// command, «build this», an Elan — with the page as its input. The result comes back beside the page and into the chat, and the
// step leaves a receipt (ELANOUS-BROWSER-STEP-RECEIPTS) that can grow into a graph node.
//
// One engine, every surface: the desktop main process, the companion hub and the CLI each build a WorldBridge with their own
// ports (daemon MCP · elanous CLI · local argv · brain door) and their own way to ask the person; the rules live here and in
// graphs/policies/browser-world-bridge.yaml. No surface-specific code below.
//
// Three faces: observe = a receipt per verb (status · ms · brain · card) and a `[world] <verb> <status> <ms>ms` log line ·
// judge = consent mode per verb (none · once · each · card) + the daemon's own tool refusals · repair/hand-off = needs-input /
// needs-consent / a pending step card the person answers anywhere; an unavailable daemon says how to start it.

import { reportKrSiteFriction } from './kr-site-friction.js';
import { randomUUID } from 'node:crypto';
import type { BrowserPendingClick } from '../browser-shared/browser-pending-click.js';
import { browserApprovalWords, BROWSER_CHAT_APPROVAL_TIMEOUT_MS } from '../browser-shared/browser-approval-words.js';
import type { BrowserApprovalReply } from '../browser-shared/browser-approval-proof.js';
import type { CursorStatus, CursorTarget } from '../browser-shared/browser-agent-cursor.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  consentQuestion,
  contextValues,
  fillTemplate,
  hostOf,
  splitArgv,
  verbNeedsPage,
  type PageContext,
  type WorldPolicy,
  type WorldVerb,
} from './policy.js';
import { StepLedger, stepCardView, type BrainPick, type StepCard, type StepCardView, type StepReceipt, type StepSurface } from './receipts.js';
import { getTestStateRoot, nexusRootDir } from '../nexus/paths.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';

export interface ToolRun { ok: boolean; text: string; code?: string }

export interface MemberPublishRequest {
  handle: string;
  text: string;
}

export interface WorldPorts {
  /** Publish browser text through the member file publisher. */
  publishMemberPage?(request: MemberPublishRequest): Promise<ToolRun>;
  /** True when the person pressed Stop — every sharing action is paused until they resume (ELANOUS-BROWSER-EXT-ACCOUNT-8). */
  stopped?(): boolean;
  /** Live receipts required before member publishing (ELANOUS-BROWSER-EXT-ACCOUNT-8): account pairing and a vault fill for the handle.
   *  Absent = this surface does not track live receipts (no gate). */
  memberPublishReceipts?(handle: string): Promise<{ accountPairing: boolean; vaultFill: boolean }>;
  /** One daemon MCP tool (POST /v1/mcp tools/call). */
  callTool(tool: string, args: Record<string, unknown>): Promise<ToolRun>;
  /** The daemon's MCP tool names, or null when no daemon answers. */
  listTools(): Promise<string[] | null>;
  /** `elanous <argv>` (no shell). `detach` = start it and return at once. */
  runCli(argv: readonly string[], detach: boolean, limits?: { timeoutMs: number; outputChars: number }): Promise<ToolRun>;
  /** One local program (argv, no shell) from the person's home. */
  runLocal(argv: readonly string[]): Promise<ToolRun>;
  /** The brain door: which brain thinks for this role on this host now. Absent = the surface cannot ask (recorded as such). */
  chooseBrain?(role: string): Promise<BrainPick | { refused: string }>;
}

export interface WorldBridgeOptions {
  policy: WorldPolicy;
  configDir: string;
  home: string;
  surface: StepSurface;
  ports: WorldPorts;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface VerbInfo { id: string; label: string; help: string; needsInput: boolean; consent: string; needsPage: boolean; available: boolean }

export interface WorldRequest {
  verb: string;
  ctx: PageContext;
  /** The person already said yes to this run (the surface showed the consent question). */
  confirmed?: boolean;
  /** «Always for this site» (consent: once). */
  remember?: boolean;
}

export type WorldOutcome =
  | { status: 'ok' | 'failed' | 'refused'; text: string; receipt: StepReceipt }
  | { status: 'needs-input'; text: string }
  | { status: 'needs-consent'; text: string; question: { message: string; detail: string; always: boolean } }
  | { status: 'waiting'; text: string; card: StepCard; view: StepCardView; receipt: StepReceipt };

export type BrowserConfirmation = {
  cardId: string;
  text: string;
  buttons?: StepCardView['buttons'];
  transport?: { ticket: string; expiresAt: string; locale: string; digest: string; browserConfirmation: BrowserPendingClick['summary'] };
};

export class WorldBridge {
  private readonly browserPending = new Map<string, { cardId: string; pending: BrowserPendingClick; locale: string; timer: ReturnType<typeof setTimeout>; used: boolean; controller: AbortController;
    verify: (reply: BrowserApprovalReply, proof: string) => boolean | Promise<boolean> }>();
  readonly ledger: StepLedger;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  private watchFailure: string | null = null;
  private toolCache: { at: number; names: string[] | null } | null = null;

  constructor(private readonly o: WorldBridgeOptions) {
    this.now = o.now ?? (() => new Date());
    this.log = o.log ?? ((l) => console.log(l));
    this.ledger = new StepLedger(o.configDir, o.policy, this.now, {
      appendEvent: (event) => {
        // The step has happened and its receipt is saved: a log that cannot be written must not turn it into an error. The desktop app
        // has no bun:sqlite, so there every step would have failed (12-26).
        try {
          // Load the registry only when recording: its dependency graph reads policies at module initialization.
          const { WorkerRegistryStore } = require('../nexus/worker-registry/store.js') as typeof import('../nexus/worker-registry/store.js');
          const store = new WorkerRegistryStore(join(nexusRootDir(), 'worker-registry.sqlite'), this.now, { worldLedgerPath: resourceLedgerPath(getTestStateRoot()) });
          try { return store.appendEvent(event); } finally { store.close(); }
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          if (why !== this.watchFailure) this.log(`[world] the worker event log did not take this step: ${why}`);
          this.watchFailure = why;
          return undefined;
        }
      },
    });
  }

  get policy(): WorldPolicy { return this.o.policy; }

  private verb(id: string): WorldVerb | null { return this.o.policy.verbs.find((v) => v.id === id) ?? null; }

  /** The daemon's tools, cached for a minute (a verb whose tool the daemon lacks shows as unavailable, not as a failure later). */
  private async daemonTools(): Promise<string[] | null> {
    const nowMs = this.now().getTime();
    if (this.toolCache && nowMs - this.toolCache.at < 60_000) return this.toolCache.names;
    const names = await this.o.ports.listTools().catch(() => null);
    this.toolCache = { at: nowMs, names };
    return names;
  }

  /** The verbs a surface shows (in policy order). `available` = the daemon has the tool (mcp) — cli/local verbs are always on. */
  async verbs(): Promise<VerbInfo[]> {
    const tools = await this.daemonTools();
    return this.o.policy.verbs.map((v) => ({
      id: v.id, label: v.label, help: v.help, needsInput: v.needsInput, consent: v.consent, needsPage: verbNeedsPage(v),
      available: v.via === 'member-publish' ? !!this.o.ports.publishMemberPage : v.via !== 'mcp' || listedName(tools, v.tool) !== null,
    }));
  }

  /* ── consent grants («Always for this site») ── */

  private grantsPath(): string { return join(this.o.configDir, this.o.policy.consent.grantsFile); }
  private grants(): Record<string, string> {
    try { return JSON.parse(readFileSync(this.grantsPath(), 'utf8')) as Record<string, string>; } catch { return {}; }
  }
  private granted(host: string, verb: string): boolean { return Boolean(this.grants()[`${host}|${verb}`]); }
  private grant(host: string, verb: string): void {
    const g = this.grants();
    g[`${host}|${verb}`] = this.now().toISOString();
    mkdirSync(dirname(this.grantsPath()), { recursive: true });
    writeFileSync(this.grantsPath(), JSON.stringify(g, null, 2), { mode: 0o600 });
  }
  /** Forget «Always for this site» (all verbs of a host, or one). */
  revoke(host: string, verb?: string): number {
    const g = this.grants();
    let n = 0;
    for (const k of Object.keys(g)) if (k.startsWith(`${host}|`) && (!verb || k === `${host}|${verb}`)) { delete g[k]; n++; }
    if (n && existsSync(this.grantsPath())) writeFileSync(this.grantsPath(), JSON.stringify(g, null, 2), { mode: 0o600 });
    return n;
  }

  /** Run one verb on the page context. Consent and cards decide whether it runs now. */
  async run(req: WorldRequest): Promise<WorldOutcome> {
    const verb = this.verb(req.verb);
    if (!verb) return this.refuse(req, `there is no Elanous action «${req.verb}»`, 'unknown-verb');
    if (verb.via === 'kr-site-handoff') return reportKrSiteFriction(this.ledger, this.o.surface, req.ctx);
    const host = hostOf(req.ctx.url);
    const values = contextValues(req.ctx, this.o.policy, this.now(), this.o.home);
    if (verb.via === 'member-publish') {
      if (!req.ctx.input?.trim()) return { status: 'needs-input', text: 'Enter the test member handle in the request field.' };
      if (!values.selection && !values.page) return { status: 'needs-input', text: 'Select text or open a page with text to publish.' };
    }
    if (verb.needsInput && !values.input) return { status: 'needs-input', text: `Select the text on the page first — it becomes the request for «${verb.label}».` };
    if (verb.consent === 'card') return this.raiseCard(verb, req.ctx, values.input);
    if (verb.consent === 'once' && !req.confirmed && !this.granted(host, verb.id)) {
      const question = consentQuestion(verb, host, values.input);
      return { status: 'needs-consent', text: question.message, question };
    }
    if (verb.consent === 'each' && !req.confirmed) {
      const question = consentQuestion(verb, host, values.input);
      return { status: 'needs-consent', text: question.message, question };
    }
    if (verb.consent === 'once' && req.confirmed && req.remember && host) this.grant(host, verb.id);
    return this.execute(verb, req.ctx);
  }

  /** Answer a step card from any surface: approve runs the step here; decline records it. */
  async decide(cardId: string, answer: 'approve' | 'decline', via: string): Promise<WorldOutcome> {
    // A ledger write, model call or other surface cannot turn a chat card into a click.
    const held = this.ledger.card(cardId);
    if (held?.chatBrowserAction) return this.refuse({ verb: held.verb, ctx: held.ctx }, browserApprovalWords('An approval button in the chat is required. Nothing was clicked.', held.approvalLocale), 'chat-approval-required');
    const res = this.ledger.answerCard(cardId, answer, via);
    const card = this.ledger.card(cardId);
    const ctx = card?.ctx ?? { url: '', title: '' };
    if (!res.ok) return this.refuse({ verb: card?.verb ?? 'card', ctx }, res.reason, 'card-closed');
    if (res.card.manualBrowserAction) {
      const text = answer === 'approve' ? 'Approved. Complete this action in the browser tab.' : 'Declined. The browser action was canceled.';
      const receipt = this.ledger.record({
        surface: this.o.surface, kind: 'decide', action: res.card.verb, url: ctx.url, title: ctx.title,
        input: ctx.input ?? '', status: answer === 'approve' ? 'ok' : 'declined', result: text, ms: 0, card: cardId,
      });
      this.ledger.linkCardReceipt(cardId, receipt.id);
      return { status: answer === 'approve' ? 'ok' : 'refused', text, receipt };
    }
    const verb = this.verb(res.card.verb);
    if (!verb) return this.refuse({ verb: res.card.verb, ctx }, `the action «${res.card.verb}» is no longer declared`, 'unknown-verb');
    let out: WorldOutcome;
    if (answer === 'decline') {
      const receipt = this.ledger.record({ surface: this.o.surface, kind: verb.step, action: verb.id, tool: toolName(verb), url: ctx.url, title: ctx.title, input: ctx.input ?? ctx.selection ?? '', status: 'declined', result: `declined via ${via}`, ms: 0, card: cardId });
      this.log(`[world] ${verb.id} declined card=${cardId} via=${via}`);
      out = { status: 'refused', text: `Declined — ${verb.label} did not run.`, receipt };
    } else {
      out = await this.execute(verb, ctx, cardId);
    }
    if ('receipt' in out) this.ledger.linkCardReceipt(cardId, out.receipt.id);
    return out;
  }

  requestBrowserConfirmation(action: 'click' | 'type' | 'site-open', selector: string, target: CursorTarget, page: Pick<PageContext, 'url' | 'title'>, reason?: string,
    continuation?: { pending: BrowserPendingClick; locale: string; verify: (reply: BrowserApprovalReply, proof: string) => boolean | Promise<boolean> }): BrowserConfirmation {
    const verb = action === 'click' ? 'click' : action === 'site-open' ? 'open' : 'submit';
    const card = this.ledger.raiseCard({
      surface: this.o.surface, verb, ...(continuation ? { chatBrowserAction: true as const, approvalLocale: continuation.locale } : { manualBrowserAction: true as const }),
      question: continuation?.pending.summary.kind === 'box-choice'
        ? browserApprovalWords('Which browser box should sign in to {host}?', continuation.locale).replace('{host}', () => continuation.pending.summary.site)
        : continuation?.pending.summary.kind === 'account-choice'
          ? browserApprovalWords('Which saved sign-in should Elanous use for {host}?', continuation.locale).replace('{host}', () => continuation.pending.summary.site)
        : continuation?.pending.summary.kind === 'tab-choice' ? browserApprovalWords(continuation.pending.summary.button, continuation.locale)
        : continuation ? browserApprovalWords('Run this action?', continuation.locale) : reason ? `Do you want to complete this action in the browser?\n${reason}` : 'Do you want to complete this action in the browser?',
      detail: continuation ? `${continuation.pending.summary.site} · ${continuation.pending.summary.button}${continuation.pending.summary.credit ? ` · ${continuation.pending.summary.credit.price ?? browserApprovalWords('The price is not shown', continuation.locale)}` : ''}` : `${verb} · ${target.label || selector}`.slice(0, this.o.policy.receipts.inputChars),
      ...page, ctx: { ...page, input: selector },
    }, continuation?.pending.summary.kind?.startsWith('file-') ? browserFilesPolicy.approvalTimeoutMs : continuation?.pending.summary.kind === 'saved-sign-in' ? BROWSER_CHAT_APPROVAL_TIMEOUT_MS : undefined);
    if (continuation) {
      const ticket = randomUUID();
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
        this.browserPending.delete(ticket);
        void continuation.pending.dispose();
      }, Math.max(0, Date.parse(card.expiresAt) - this.now().getTime()));
      timer.unref?.();
      this.browserPending.set(ticket, { ...continuation, cardId: card.id, timer, controller, used: false });
      return { cardId: card.id, text: browserApprovalWords('The approval card is in this chat. Use its button to continue.', continuation.locale),
        // Consumed by the daemon runtime, removed before any model-visible result.
        transport: { ticket, expiresAt: card.expiresAt, locale: continuation.locale, digest: continuation.pending.digest, browserConfirmation: continuation.pending.summary } };
    }
    return { cardId: card.id, ...stepCardView(card) };
  }

  /** Internal reply transport; deliberately absent from world verbs and the model tool catalog. */
  async answerBrowserConfirmation(ticket: string, decision: string, proof = '', trusted = false): Promise<Record<string, unknown>> {
    const held = this.browserPending.get(ticket);
    if (!held) return { ok: false, code: 'card-closed', output: 'This approval is closed. Nothing was clicked.' };
    const choice = decision.startsWith('choice:') ? decision.slice('choice:'.length) : '';
    const offeredChoice = held.pending.summary.kind?.endsWith('-choice') === true && !!choice && held.pending.summary.choices?.some((item) => item.id === choice);
    if (held.used && decision !== 'cancelled') return { ok: false, code: 'card-closed', output: 'This approval is closed. Nothing was clicked.' };
    if (!trusted && (decision === 'allow-once' || decision.startsWith('choice:') || (decision === 'allow-always' && (held.pending.summary.kind === 'saved-sign-in' || held.pending.summary.kind === 'site-open'))) && !await Promise.resolve().then(() => held.verify({ ticket, decision, digest: held.pending.digest,
      expiresAt: this.ledger.card(held.cardId)?.expiresAt ?? '' }, proof)).catch(() => false)) {
      return { ok: false, code: 'approval-unverified', output: browserApprovalWords('The approval reply could not be verified. Nothing was clicked. Ask again.', held.locale) };
    }
    if (decision === 'cancelled' || (decision !== 'allow-once' && !offeredChoice && !(decision === 'allow-always' && (held.pending.summary.kind === 'saved-sign-in' || held.pending.summary.kind === 'site-open')))) held.controller.abort();
    if (held.used) return { ok: false, code: 'card-closed', output: browserApprovalWords('This approval is closed. Nothing was clicked.', held.locale) };
    held.used = true; // consume before the first await, but let Stop abort an in-flight recheck
    const words = (s: string) => browserApprovalWords(s, held.locale);
    const fileTransfer = held.pending.summary.kind?.startsWith('file-') === true;
    const closed = (code: string, text: string) => ({ ok: false, code, output: words(fileTransfer ? 'No file was transferred.' : text) });
    const card = this.ledger.card(held.cardId);
    try {
      if (!card || card.status !== 'pending' || Date.parse(card.expiresAt) <= this.now().getTime()) return closed('approval-expired', 'The approval expired. Nothing was clicked.');
      const allowed = decision === 'allow-once' || offeredChoice || (decision === 'allow-always' && (held.pending.summary.kind === 'saved-sign-in' || held.pending.summary.kind === 'site-open'));
      const answered = this.ledger.answerCard(card.id, allowed ? 'approve' : 'decline', 'chat-permission');
      if (!answered.ok) return closed('card-closed', 'This approval is closed. Nothing was clicked.');
      if (!allowed) return closed(decision === 'timeout' ? 'approval-expired' : 'approval-denied', decision === 'timeout'
          ? 'The approval expired. Nothing was clicked.' : decision === 'cancelled' ? 'The action was stopped. Nothing was clicked.' : 'The action was declined. Nothing was clicked.');
      if (fileTransfer) clearTimeout(held.timer); // Approval expiry ends the question; an approved file has its separate transfer deadline.
      const result = await held.pending.run(held.controller.signal, decision);
      if (result.ok !== true) {
        if (result.code === 'login-required') return result;
        if (fileTransfer) return { ...result, output: words(typeof result.output === 'string' ? result.output : result.change === 'page' ? 'The page changed while the question was open. No file was given.' : 'No file was transferred.') };
        const text = result.code === 'approval-result-unknown' ? 'The click result could not be received. Check the page before asking again; do not repeat this click.'
          // It was pressed: only what came after it stopped. «Nothing was clicked» would make the AI press again.
          : result.clicked && result.handoff ? 'The button was pressed, and the page then needed the person, who has it now. Do not press it again.'
          : result.clicked ? 'The button was pressed, but what came after it is not known. Look at the page; do not press it again.'
          : result.handoff ? 'The person has this page now. Nothing was clicked.'
          : result.change === 'page' ? 'The page changed. Nothing was clicked. Ask again.'
          : result.change === 'button' ? 'The button changed. Nothing was clicked. Ask again.'
          : result.change === 'covered' ? 'Something else on the page lies over the button. Nothing was clicked. Close that first.'
          : result.change === 'fields' ? 'The fields changed. Nothing was clicked. Ask again.'
          : 'The page, button or fields changed. Nothing was clicked. Ask again.';
        return { ...result, output: result.clicked && result.blockedSite && typeof result.error === 'string' ? result.error : words(text) };
      }
      try {
        this.recordAction({ action: card.verb, url: held.pending.summary.kind === 'site-open' ? card.url : String(result.url ?? card.url), title: String(result.title ?? card.title), approvalLocale: held.locale,
          input: '', ok: true, result: words('Completed through chat permission'), ms: 0 });
      } catch { result.auditFailed = true; } // the click already happened; never claim it did not
      return result;
    } catch (error) {
      // The person said yes and the file still did not go in: say why, in our own words. Anything else stays unnamed.
      if (fileTransfer && error instanceof BrowserActionError) return { ok: false, code: 'file-not-transferred', output: words(error.message) };
      return closed('approval-cancelled', 'The action could not be verified. Nothing was clicked.');
    } finally {
      clearTimeout(held.timer);
      this.browserPending.delete(ticket);
      await held.pending.dispose();
    }
  }

  /** A plain browser action (open · click · type · snapshot · screenshot · navigate · …) → one receipt. */
  recordAction(a: { action: string; url: string; title: string; input?: string; ok: boolean; code?: string; result: string; ms: number; shotPng?: string; cursorPoint?: { x: number; y: number }; cursor?: CursorStatus; card?: string; run?: string; actorId?: string; approvalLocale?: string }): StepReceipt {
    const kind = a.action === 'snapshot' || a.action === 'screenshot' || a.action === 'tabs' || a.action === 'state' ? 'read' : 'act';
    return this.ledger.record({
      surface: this.o.surface, kind, action: a.action, url: a.url, title: a.title, input: a.input ?? '',
      ...(a.approvalLocale ? { approvalLocale: a.approvalLocale } : {}),
      ...(a.actorId && a.run ? { actorId: a.actorId, run: a.run } : {}),
      status: a.card ? 'waiting' : a.ok ? 'ok' : a.code === 'refused' || a.code === 'not-shared' || a.code === 'human-space' ? 'refused' : 'failed',
      result: a.result, cursorPoint: a.cursorPoint, ...(a.cursor ? { cursor: a.cursor } : {}), ...(a.card ? { card: a.card } : {}), ...(a.code ? { code: a.code } : {}), ms: a.ms, ...(a.shotPng ? { shotPng: a.shotPng } : {}),
    });
  }

  /* ── internals ── */

  private refuse(req: WorldRequest, text: string, code: string): WorldOutcome {
    const receipt = this.ledger.record({ surface: this.o.surface, kind: 'act', action: req.verb, url: req.ctx.url, title: req.ctx.title, input: req.ctx.input ?? '', status: 'refused', result: text, code, ms: 0 });
    this.log(`[world] ${req.verb} refused code=${code}`);
    return { status: 'refused', text, receipt };
  }

  private raiseCard(verb: WorldVerb, ctx: PageContext, input: string): WorldOutcome {
    const q = consentQuestion(verb, hostOf(ctx.url), input);
    const card = this.ledger.raiseCard({
      surface: this.o.surface, verb: verb.id, question: q.message, detail: q.detail, url: ctx.url, title: ctx.title,
      ctx: { url: ctx.url, title: ctx.title, ...(ctx.selection ? { selection: ctx.selection } : {}), ...(ctx.page ? { page: ctx.page } : {}), ...(ctx.input ? { input: ctx.input } : {}) },
    });
    const receipt = this.ledger.record({ surface: this.o.surface, kind: 'decide', action: verb.id, tool: toolName(verb), url: ctx.url, title: ctx.title, input, status: 'waiting', result: `waiting for a decision (card ${card.id})`, ms: 0, card: card.id });
    this.log(`[world] ${verb.id} waiting card=${card.id}`);
    return { status: 'waiting', text: `Waiting for your decision — approve «${verb.label}» here, in the Elanous side panel, the app or Telegram (card ${card.id}).`, card, view: stepCardView(card), receipt };
  }

  private async execute(verb: WorldVerb, ctx: PageContext, cardId?: string): Promise<WorldOutcome> {
    const started = this.now().getTime();
    const values = contextValues(ctx, this.o.policy, this.now(), this.o.home);
    const role = this.o.policy.brainRoles[verb.step];
    let brain: BrainPick | { refused: string } | undefined;
    if (role) brain = this.o.ports.chooseBrain ? await this.o.ports.chooseBrain(role).catch((e: unknown) => ({ refused: e instanceof Error ? e.message : String(e) })) : { refused: 'this surface cannot ask the brain door' };
    let run: ToolRun;
    let handoff = false;
    try {
      if (verb.via === 'mcp') {
        const tools = await this.daemonTools();
        if (tools === null) run = { ok: false, code: 'daemon-down', text: 'Elanous is not running on this computer — start it (`elanous nexus start`) and try again.' };
        else {
          const name = listedName(tools, verb.tool);
          if (name === null) run = { ok: false, code: 'tool-missing', text: `This Elanous has no «${verb.tool}» tool — update Elanous or turn the tool on.` };
          else {
            const args = Object.fromEntries(Object.entries(verb.args).map(([k, t]) => [k, fillTemplate(t, values)]));
            run = await this.o.ports.callTool(name, args);
          }
        }
      } else if (verb.via === 'cli') {
        run = await this.o.ports.runCli(verb.argv.map((a) => fillTemplate(a, values)), verb.detach);
      } else if (verb.via === 'kr-docs') {
        const policy = this.o.policy.krDocs!;
        const attachment = (ctx.input && /^https?:\/\//i.test(ctx.input.trim()) ? ctx.input.trim() : ctx.attachmentUrl) ?? ctx.url;
        const command = await this.o.ports.runCli(
          ['--config-dir', this.o.configDir, 'work', 'browser', 'world', 'kr-docs-run', '--', ctx.url, attachment, values.page],
          false, { timeoutMs: policy.runTimeoutMs, outputChars: policy.maxReportChars },
        );
        run = command;
        if (command.ok) {
          const result = JSON.parse(command.text.split('\n').find(line => line.startsWith('{"krDocs":')) ?? 'null')?.krDocs;
          if (typeof result?.ok !== 'boolean' || typeof result.text !== 'string') throw new Error('The RFP graph returned no readable result.');
          run = result;
          handoff = result.ok && result.handoff === true && /^https?:\/\//i.test(ctx.url);
        }
      } else if (verb.via === 'member-publish') {
        if (this.o.ports.stopped?.()) {
          run = { ok: false, code: 'stopped', text: 'Stop is active — page sharing is paused. Press Stop again to resume.' };
        } else {
          const handle = ctx.input?.trim() ?? '';
          const receipts = this.o.ports.memberPublishReceipts ? await this.o.ports.memberPublishReceipts(handle) : null;
          if (receipts && (!receipts.accountPairing || !receipts.vaultFill)) {
            const missing = [!receipts.accountPairing ? 'account pairing' : '', !receipts.vaultFill ? 'vault fill' : ''].filter(Boolean).join(' and ');
            run = { ok: false, code: 'missing-receipt', text: `Cannot publish — no live ${missing} receipt for «${handle}».` };
          } else {
            run = this.o.ports.publishMemberPage
              ? await this.o.ports.publishMemberPage({ handle, text: values.selection || values.page })
              : { ok: false, code: 'publisher-unavailable', text: 'Member file publishing is unavailable on this surface.' };
          }
        }
      } else {
        const argv = splitArgv(values.input);
        run = argv.length === 0 ? { ok: false, code: 'bad-request', text: 'Nothing to run — select a command first.' } : await this.o.ports.runLocal(argv);
      }
    } catch (err) {
      run = { ok: false, code: 'error', text: err instanceof Error ? err.message : String(err) };
    }
    const ms = this.now().getTime() - started;
    const card = handoff ? this.ledger.raiseCard({
      surface: this.o.surface, verb: verb.id, manualBrowserAction: true, browserTarget: 'person-browser',
      question: 'Check certificate requirements in your browser',
      detail: 'Open the RFP page in your own browser and complete any required verification.',
      url: ctx.url, title: ctx.title, ctx: { url: ctx.url, title: ctx.title },
    }) : undefined;
    const receipt = this.ledger.record({
      surface: this.o.surface, kind: verb.step, action: verb.id, tool: toolName(verb), url: ctx.url, title: ctx.title, input: values.input,
      status: card ? 'waiting' : run.ok ? 'ok' : 'failed', result: run.text, ...(run.code ? { code: run.code } : {}), ms,
      ...(brain ? { brain } : {}), ...((card?.id ?? cardId) ? { card: card?.id ?? cardId } : {}),
    });
    this.log(`[world] ${verb.id} ${run.ok ? 'ok' : `failed code=${run.code ?? 'error'}`} ${ms}ms${brain && 'id' in brain ? ` brain=${brain.id}` : ''}`);
    if (card) return { status: 'waiting', text: run.text, card, view: stepCardView(card), receipt };
    return { status: run.ok ? 'ok' : 'failed', text: run.text, receipt };
  }
}

/** The daemon lists a tool by id (`skill_exec`) or display name (`SkillExec`) — match either way; null = not offered. */
export function listedName(tools: readonly string[] | null, tool: string): string | null {
  if (!tools) return null;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  return tools.find((t) => t === tool) ?? tools.find((t) => norm(t) === norm(tool)) ?? null;
}

function toolName(verb: WorldVerb): string {
  if (verb.via === 'member-publish') return 'member file publish';
  if (verb.via === 'kr-docs') return 'Korean RFP graph';
  return verb.via === 'mcp' ? verb.tool : verb.via === 'cli' ? `elanous ${verb.argv.slice(0, 2).join(' ')}` : 'local argv';
}

/* ── daemon MCP over HTTP (loopback · JSON or SSE) ── */

/** The JSON-RPC message for `id` out of a JSON body or a text/event-stream body (the daemon streams progress for long tools). */
export function rpcFromBody(body: string, contentType: string, id: number): Record<string, unknown> | null {
  if (!/event-stream/i.test(contentType)) {
    try { return JSON.parse(body) as Record<string, unknown>; } catch { return null; }
  }
  let found: Record<string, unknown> | null = null;
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (!data) continue;
    try {
      const m = JSON.parse(data) as Record<string, unknown>;
      if (m.id === id && ('result' in m || 'error' in m)) found = m;
    } catch { /* progress line */ }
  }
  return found;
}

/** tools/call result → text (MCP content blocks) and whether the tool said it failed. */
export function toolRunFromRpc(rpc: Record<string, unknown> | null, status: number): ToolRun {
  if (!rpc) return { ok: false, code: 'bad-response', text: `the daemon answered HTTP ${status} without a result` };
  if (rpc.error) {
    const e = rpc.error as { message?: string; code?: number };
    return { ok: false, code: 'rpc-error', text: e.message ?? `error ${String(e.code)}` };
  }
  const result = (rpc.result ?? {}) as { content?: Array<{ type?: string; text?: string }>; isError?: boolean };
  const text = (result.content ?? []).filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n').trim();
  return result.isError ? { ok: false, code: 'tool-error', text: text || 'the tool failed' } : { ok: true, text: text || '(done — no text)' };
}

let rpcSeq = 1;
/** MCP ports over a daemon base URL (`http://127.0.0.1:<port>`). `baseUrl()` = null → the daemon is not running. `token()` = the
 *  daemon's local ACP token (the same file `elanous mcp call` sends — src/cli/mcp-call.ts readLocalAcpToken). */
export function daemonMcpPorts(baseUrl: () => string | null, policy: Pick<WorldPolicy, 'daemon'>, fetchImpl: typeof fetch = fetch, token: () => string | null = () => null): Pick<WorldPorts, 'callTool' | 'listTools'> {
  const bearer = (base: string): string | null => {
    try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname) ? token() : null; } catch { return null; }
  };
  const post = async (method: string, params: Record<string, unknown> | undefined, timeoutMs: number): Promise<{ rpc: Record<string, unknown> | null; status: number }> => {
    const base = baseUrl();
    if (!base) throw Object.assign(new Error('Elanous is not running on this computer'), { code: 'daemon-down' });
    const id = rpcSeq++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(new URL('/v1/mcp', base).toString(), {
        method: 'POST',
        // The daemon's local ACP token (<config dir>/acp-token) — sent only to a loopback daemon.
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(bearer(base) ? { authorization: `Bearer ${bearer(base)}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
        signal: controller.signal,
      });
      const body = await res.text();
      return { rpc: rpcFromBody(body, res.headers.get('content-type') ?? '', id), status: res.status };
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async listTools() {
      try {
        const { rpc } = await post('tools/list', undefined, policy.daemon.listTimeoutMs);
        const tools = ((rpc?.result as { tools?: Array<{ name?: string }> } | undefined)?.tools ?? []).map((t) => t.name).filter((n): n is string => typeof n === 'string');
        return rpc ? tools : null;
      } catch { return null; }
    },
    async callTool(tool, args) {
      try {
        const { rpc, status } = await post('tools/call', { name: tool, arguments: args }, policy.daemon.callTimeoutMs);
        if (status === 401 || status === 403) return { ok: false, code: 'unauthorized', text: 'The Elanous daemon refused the call (it only takes local calls without a token).' };
        return toolRunFromRpc(rpc, status);
      } catch (err) {
        const aborted = err instanceof Error && err.name === 'AbortError';
        return { ok: false, code: aborted ? 'timeout' : 'daemon-down', text: aborted ? `${tool} did not finish within ${policy.daemon.callTimeoutMs} ms` : 'Elanous is not running on this computer — start it and try again.' };
      }
    },
  };
}
