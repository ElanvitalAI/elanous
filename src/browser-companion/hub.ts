// ELANOUS-BROWSER-EXT-COMPANION — the hub: one loopback server between the companion extension in the person's own browser
// and Elanous. The extension dials ws://127.0.0.1:<port>/ext and pairs with a short code the hub prints; the companion_browser_*
// tools call POST /v1/companion/<action> with the hub token from ~/.elanous/companion/<discovery_file> (0600).
// The hub is the brain side of a thin bridge: snapshot / click / type / screenshot run here (the same CDP routines the desktop
// browser uses — src/browser-shared/browser-agent-actions.ts) and only single CDP commands cross to the extension, which relays
// them to tabs the person shared (tab group «Elanous»). Denied CDP and refused pages are checked here AND in the extension.
// Three faces: observe = `[companion]` log lines (pair · share · action code ms) and `state` · judge = typed CompanionError codes
// (not-paired · not-shared · refused · timeout · bad-request · extension-error) · repair/hand-off = a refused or unpaired call
// returns a sentence telling the agent what the person must do (pair, share the tab, or take the step themselves).
// ELANOUS-BROWSER-EXT-ACCOUNT — `fill`: «sign in here» on a shared tab. The hub reads site:<host>:username/password from the
// `eln secret` vault in this process after the person allowed it in the side panel (once · always · no), and sets the values
// from an isolated world through the CDP relay. Results, log lines and receipts carry the host and field names only.

import { companionReadiness } from './edge-readiness.js';
import { permitsNavigation, handoffRequired, webOrigin } from '../browser-shared/page-trust.js';
import { browserCursor, trimDecided, type CursorStatus } from '../browser-shared/browser-agent-cursor.js';
import { browserRunContext, receiptCursorPoint } from '../browser-world/receipts.js';
import { krDocsAttachmentExpression } from '../browser-shared/kr-docs-page.js';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import {
  BrowserActionError,
  clickAction,
  scrollAction,
  screenshotAction,
  snapshotAction,
  typeAction,
  type Cdp,
} from '../browser-shared/browser-agent-actions.js';
import { credentialHostFor, siteAccountTag, fillSavedSignIn, savedSignInWhat, SiteConsent, type ConsentAnswer, type SiteVault } from '../browser-shared/site-credentials.js';
import { verifyCompanionMemberAccount } from './member-account.js';
import { rotatePassword, settlePasswordRotation } from './password-rotation.js';
import { liveSiteVault } from './site-vault.js';
import { pendingPrompt, type PendingRotation } from './rotation-prompt.js';
import {
  checkPairingCode,
  deniedCdp,
  newPairingCode,
  newToken,
  originAllowed,
  parseCompanionPolicy,
  parseExtMessage,
  refusedNavigation,
  signInQuestion,
  type AccountPairingDecision,
  type AccountPairingReceipt,
  type AccountPairingResult,
  type CompanionPolicy,
  type ExtMessage,
  type HubMessage,
  type PairingState,
  type SharedTab,
} from './protocol.js';
import { companionDir } from './discovery.js';
import type { WorldAsk } from './protocol.js';
import { WorldBridge } from '../browser-world/bridge.js';
import { parseWorldPolicy, verbNeedsPage, PROMOTE_KINDS, type PageContext, type PromoteKind } from '../browser-world/policy.js';
import { liveWorldPorts } from '../browser-world/live-ports.js';
import { validateGraphYaml } from '../browser-world/validate-graph.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { RelayDriveConsent, type RelayDriveLedger } from './relay-drive.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';

export { companionDir, readHubDiscovery } from './discovery.js';

export type CompanionErrorCode = 'not-paired' | 'not-shared' | 'refused' | 'timeout' | 'bad-request' | 'extension-error' | 'not-found' | 'no-credential' | 'consent-denied' | 'consent-timeout' | 'consent-required';

export class CompanionError extends Error {
  constructor(readonly code: CompanionErrorCode, message: string) { super(message); this.name = 'CompanionError'; }
}

export const COMPANION_ACTIONS = ['state', 'tabs', 'snapshot', 'screenshot', 'click', 'type', 'scroll', 'navigate', 'fill'] as const;
export type CompanionAction = (typeof COMPANION_ACTIONS)[number];

const STATUS: Record<CompanionErrorCode, number> = {
  'not-paired': 409, 'not-shared': 403, refused: 403, timeout: 504, 'bad-request': 400, 'extension-error': 502, 'not-found': 404,
  'no-credential': 404, 'consent-denied': 403, 'consent-timeout': 403, 'consent-required': 409,
};


interface Socket { send(text: string): unknown; close(code?: number, reason?: string): unknown; data: { authed: boolean; token?: string; browser: string; browserVersion?: string; relayDrive?: true } }

export interface HubOptions {
  policy?: CompanionPolicy;
  home?: string;
  /** 0 = any free port (tests). Default: the policy port. */
  port?: number;
  now?: () => number;
  log?: (line: string) => void;
  /** ELANOUS-BROWSER-WORLD-BRIDGE ⊕ STEP-RECEIPTS — the world bridge (tests inject one with fake ports). Default: live ports,
   *  receipts under <home>/.elanous when `home` is given, else the config dir of this universe. */
  world?: WorldBridge;
  /** ELANOUS-BROWSER-EXT-ACCOUNT — where saved sign-ins come from (tests inject a fake). Default: the `eln secret` vault. */
  vault?: SiteVault;
  verifyMemberAccount?: () => Promise<boolean>;
  relayDecisions?: RelayDriveLedger;
}

/** A hub→extension request without its id (distributive: Omit on the union would drop the op-specific fields). */
type HubRequest = Extract<HubMessage, { type: 'request' }>;
type HubRequestBody = HubRequest extends infer R ? (R extends HubRequest ? Omit<R, 'id'> : never) : never;

export class CompanionHub {
  readonly policy: CompanionPolicy;
  private readonly home: string;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private server: ReturnType<typeof Bun.serve> | null = null;
  private pairing: PairingState;
  private readonly hubToken = newToken();
  private ext: Socket | null = null;
  private accountRequest: { id: string; socket: Socket; timer: ReturnType<typeof setTimeout>; deciding: boolean } | null = null;
  private accountPairingReceipt: AccountPairingReceipt | null = null;
  private shared: SharedTab[] = [];
  /** AGENT-CURSOR: one cursor per shared tab · tokens of stop markers waiting for a decision. */
  private readonly cursors = new Map<number, ReturnType<typeof browserCursor>>();
  private readonly pausedMarkers = new Map<string, { tabId: number; token: number }>();
  /** Stop cards decided before their step registered a marker. */
  private readonly decidedCards = new Set<string>();
  private nextId = 1;
  private driveGeneration = 0;
  private relayConsent?: RelayDriveConsent;
  private worldBridge: WorldBridge | null = null;
  private readonly vault: SiteVault;
  private readonly siteConsent: SiteConsent;
  private readonly rotationShown = new Set<string>();
  private rotationQueue: Promise<void> = Promise.resolve();
  private readonly pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly opts: HubOptions = {}) {
    this.policy = opts.policy ?? parseCompanionPolicy();
    this.home = opts.home ?? homedir();
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((l) => console.log(l));
    this.pairing = newPairingCode(this.policy.pairing.codeDigits, this.now());
    this.vault = opts.vault ?? liveSiteVault(this.policy.credentials);
    this.siteConsent = new SiteConsent(join(companionDir(this.home), this.policy.credentials.consentFile));
  }

  /** The code the person types into the extension now (a dead code is replaced first). */
  pairingCode(): string {
    const p = this.policy.pairing;
    if (this.pairing.attempts >= p.maxAttempts || this.now() - this.pairing.issuedAt > p.codeTtlMs) {
      this.pairing = newPairingCode(p.codeDigits, this.now());
      this.log(`[companion] new pairing code: ${this.pairing.code}`);
    }
    return this.pairing.code;
  }

  /** The live code and when it dies — `companion status` shows it so the person need not read the serve log. */
  pairingInfo(): { code: string; expiresAt: string } {
    const code = this.pairingCode();
    return { code, expiresAt: new Date(this.pairing.issuedAt + this.policy.pairing.codeTtlMs).toISOString() };
  }

  get port(): number { return this.server?.port ?? 0; }
  get paired(): boolean { return this.ext !== null; }

  /* ── tokens of paired extensions (persisted so a restarted hub keeps the pairing) ── */

  private tokensPath(): string { return join(companionDir(this.home), 'paired.json'); }
  private readTokens(): Record<string, number> {
    try { return JSON.parse(readFileSync(this.tokensPath(), 'utf8')) as Record<string, number>; } catch { return {}; }
  }
  private writeTokens(tokens: Record<string, number>): void {
    mkdirSync(companionDir(this.home), { recursive: true });
    writeFileSync(this.tokensPath(), JSON.stringify(tokens), { mode: 0o600 });
    chmodSync(this.tokensPath(), 0o600);
  }
  private tokenValid(token: unknown): boolean {
    if (typeof token !== 'string' || token === '') return false;
    const until = this.readTokens()[token];
    return typeof until === 'number' && until > this.now();
  }
  private issueToken(): string {
    const token = newToken();
    const tokens = Object.fromEntries(Object.entries(this.readTokens()).filter(([, until]) => until > this.now()));
    tokens[token] = this.now() + this.policy.pairing.tokenTtlMs;
    this.writeTokens(tokens);
    return token;
  }

  /* ── server ── */

  start(): { port: number; code: string } {
    const hub = this;
    this.server = Bun.serve<{ authed: boolean; token?: string; browser: string; browserVersion?: string; relayDrive?: true }, never>({
      hostname: '127.0.0.1',
      port: this.opts.port ?? this.policy.hub.port,
      async fetch(req, server) {
        const url = new URL(req.url);
        if (url.pathname === '/ext') {
          if (!originAllowed(req.headers.get('origin'), hub.policy)) return new Response('forbidden', { status: 403 });
          return server.upgrade(req, { data: { authed: false, browser: '' } }) ? undefined : new Response('upgrade failed', { status: 400 });
        }
        const account = /^\/v1\/companion\/account-pairing\/([A-Za-z0-9_-]{43})\/(approve|deny)$/.exec(url.pathname);
        const m = /^\/v1\/companion\/([a-z]+)$/.exec(url.pathname);
        if ((!m && !account) || req.method !== 'POST') return Response.json({ ok: false, code: 'not-found', error: 'no such route' }, { status: 404 });
        if (req.headers.get('authorization') !== `Bearer ${hub.hubToken}`) return Response.json({ ok: false, code: 'unauthorized', error: 'bad token' }, { status: 401 });
        // Browser pages cannot call the tools: no Origin header is sent by the daemon's fetch.
        if (req.headers.get('origin')) return Response.json({ ok: false, code: 'forbidden', error: 'not from a page' }, { status: 403 });
        if (account) {
          const result = await hub.decideAccountPairing(account[1]!, account[2] as AccountPairingDecision);
          return Response.json({ result });
        }
        const action = m![1] as CompanionAction;
        if (!COMPANION_ACTIONS.includes(action)) return Response.json({ ok: false, code: 'not-found', error: `unknown action ${action}` }, { status: 404 });
        let args: Record<string, unknown> = {};
        try { args = (await req.json()) as Record<string, unknown>; } catch { args = {}; }
        const started = hub.now();
        let cursor: CursorStatus | undefined;
        try {
          const result = await hub.action(action, args, (status) => { cursor = status; });
          if (result.code === 'consent-required') {
            hub.receipt(action, args, { ok: true, result }, hub.now() - started);
            return Response.json({ ok: false, ...result }, { status: STATUS['consent-required'] });
          }
          hub.log(`[companion] ${action} ok ${hub.now() - started}ms`);
          hub.receipt(action, args, { ok: true, result }, hub.now() - started);
          return Response.json({ ok: true, ...result });
        } catch (err) {
          const e = toCompanionError(err);
          hub.log(`[companion] ${action} ${e.code} ${hub.now() - started}ms`);
          hub.receipt(action, args, { ok: false, code: e.code, error: e.message, ...(cursor ? { cursor } : {}) }, hub.now() - started);
          return Response.json({ ok: false, code: e.code, error: e.message }, { status: STATUS[e.code] });
        }
      },
      websocket: {
        message(ws, raw) { hub.onExtMessage(ws as unknown as Socket, typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')); },
        close(ws) { hub.onExtClose(ws as unknown as Socket); },
      },
    });
    this.writeDiscovery();
    this.log(`[companion] hub listening 127.0.0.1:${this.server.port}`);
    return { port: this.server.port ?? 0, code: this.pairingCode() };
  }

  stop(): void {
    this.clearAccountRequest();
    this.revokeDrive();
    this.server?.stop(true);
    this.server = null;
    try { rmSync(join(companionDir(this.home), this.policy.hub.discoveryFile)); } catch { /* gone */ }
  }

  private writeDiscovery(): void {
    const path = join(companionDir(this.home), this.policy.hub.discoveryFile);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ port: this.port, token: this.hubToken, pid: process.pid }), { mode: 0o600 });
    chmodSync(path, 0o600);
  }

  /* ── extension side ── */

  private send(ws: Socket, msg: HubMessage): void { ws.send(JSON.stringify(msg)); }

  private onExtMessage(ws: Socket, text: string): void {
    const msg = parseExtMessage(text);
    if (!msg) return;
    if (msg.type === 'account-pairing') {
      this.requestAccountPairing(ws, msg);
      return;
    }
    if (msg.type === 'hello') {
      if (this.accountRequest?.socket === ws) return;
      let token = this.tokenValid(msg.token) ? (msg.token as string) : null;
      if (!token) {
        const verdict = checkPairingCode(this.pairing, msg.code, this.now(), this.policy);
        if (!verdict.ok) {
          this.log(`[companion] pairing refused reason=${verdict.reason}`);
          this.send(ws, { type: 'denied', reason: verdict.reason });
          ws.close(4001, verdict.reason);
          if (verdict.reason !== 'wrong-code') this.pairingCode();
          return;
        }
        token = this.issueToken();
        this.pairing = newPairingCode(this.policy.pairing.codeDigits, this.now()); // a code pairs once
        this.log('[companion] paired a new extension');
      }
      // A profile that reconnects by itself never takes over from another one the person connected; its own stale socket is replaced.
      if (msg.resume === true && this.ext && this.ext !== ws && this.ext.data.token !== token) {
        this.log('[companion] kept the connected profile; another one tried to reconnect by itself');
        ws.close(4002, 'another profile is connected');
        return;
      }
      this.welcome(ws, token, msg);
      return;
    }
    if (!ws.data.authed || this.ext !== ws) return;
    if (msg.type === 'shared') {
      this.shared = msg.tabs.filter((t) => t && typeof t.id === 'number');
      this.log(`[companion] shared tabs=${this.shared.length}`);
      for (const tab of this.shared) {
        const target = credentialHostFor(tab.url, this.policy.credentials);
        if ('host' in target) void this.promptRotations({ kind: 'visit', site: target.host });
      }
      return;
    }
    if (msg.type === 'stopped') {
      this.revokeDrive();
      this.log('[companion] the person pressed Stop');
      return;
    }
    if (msg.type === 'world') {
      void this.world(msg).then(
        (result) => this.send(ws, { type: 'world-result', id: msg.id, ok: true, result }),
        (err: unknown) => this.send(ws, { type: 'world-result', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
      return;
    }
    if (msg.type === 'result') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result ?? {});
      else p.reject(new CompanionError(msg.code === 'not-shared' || msg.code === 'refused' ? msg.code : 'extension-error', msg.error));
    }
  }

  private welcome(ws: Socket, token: string, connection: { browser?: unknown; browserVersion?: unknown; relayDrive?: unknown }, receipt: AccountPairingReceipt | null = null): void {
    ws.data.authed = true;
    ws.data.token = token;
    ws.data.relayDrive = connection.relayDrive === true ? true : undefined;
    ws.data.browser = typeof connection.browser === 'string' ? connection.browser.slice(0, 60) : 'browser';
    ws.data.browserVersion = typeof connection.browserVersion === 'string' ? connection.browserVersion.slice(0, 60) : undefined;
    if (this.ext && this.ext !== ws) {
      this.revokeDrive();
      this.ext.close(4002, 'replaced by a newer connection');
    }
    this.ext = ws;
    this.accountPairingReceipt = receipt;
    this.send(ws, { type: 'welcome', token, browser: ws.data.browser });
    this.log(`[companion] extension connected browser=${ws.data.browser}`);
    void this.promptRotations({ kind: 'app-start' });
  }

  private requestAccountPairing(ws: Socket, connection: Extract<ExtMessage, { type: 'account-pairing' }>): void {
    if (ws.data.authed) return;
    if (this.accountRequest?.socket === ws) return;
    if (this.ext || this.accountRequest) {
      this.denyAccountPairing(ws, 'unavailable');
      return;
    }
    ws.data.relayDrive = connection.relayDrive === true ? true : undefined;
    ws.data.browser = typeof connection.browser === 'string' ? connection.browser.slice(0, 60) : 'browser';
    ws.data.browserVersion = typeof connection.browserVersion === 'string' ? connection.browserVersion.slice(0, 60) : undefined;
    const id = newToken();
    const timer = setTimeout(() => {
      this.clearAccountRequest();
      this.denyAccountPairing(ws, 'expired');
    }, this.policy.pairing.codeTtlMs);
    this.accountRequest = { id, socket: ws, timer, deciding: false };
    this.send(ws, { type: 'account-pairing-pending', requestId: id });
  }

  private clearAccountRequest(): void {
    if (this.accountRequest) clearTimeout(this.accountRequest.timer);
    this.accountRequest = null;
  }

  private denyAccountPairing(ws: Socket, reason: Exclude<AccountPairingResult, 'paired'>): void {
    this.log(`[companion] account pairing ${reason}`);
    this.send(ws, { type: 'denied', reason: `account-${reason}` });
    ws.close(4001, reason);
  }

  async decideAccountPairing(requestId: string, decision: AccountPairingDecision): Promise<AccountPairingResult> {
    const request = this.accountRequest;
    if (!request || request.id !== requestId || request.deciding) return 'expired';
    request.deciding = true;
    const configDir = this.opts.home ? join(this.home, '.elanous') : getElanousConfigDir();
    const verify = this.opts.verifyMemberAccount ?? (() => verifyCompanionMemberAccount(configDir));
    const verified = decision === 'approve' && await Promise.resolve().then(verify).catch(() => false);
    if (this.accountRequest !== request) return 'expired';
    this.clearAccountRequest();
    if (!verified || this.ext) {
      const reason = decision === 'deny' ? 'denied' : 'unavailable';
      this.denyAccountPairing(request.socket, reason);
      return reason;
    }
    const receipt: AccountPairingReceipt = { method: 'account-approval', accountVerified: true, codeUsed: false };
    this.welcome(request.socket, this.issueToken(), request.socket.data, receipt);
    this.log(`[companion] account pairing ${JSON.stringify(receipt)}`);
    return 'paired';
  }

  private onExtClose(ws: Socket): void {
    if (this.accountRequest?.socket === ws) this.clearAccountRequest();
    if (this.ext !== ws) return;
    this.ext = null;
    this.revokeDrive();
    this.log('[companion] extension disconnected');
  }

  private revokeDrive(): void {
    this.driveGeneration++;
    this.shared = [];
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new CompanionError('refused', 'The shared browser stopped driving.'));
    }
    this.pending.clear();
    this.relayConsent?.stop();
  }

  private request(msg: HubRequestBody): Promise<Record<string, unknown>> {
    const ext = this.ext;
    if (!ext) return Promise.reject(new CompanionError('not-paired', 'the Elanous extension is not connected — ask the person to open the Elanous side panel in their browser and pair it (code from `elanous work browser companion serve`)'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CompanionError('timeout', `the browser did not answer within ${this.policy.hub.requestTimeoutMs} ms`));
      }, this.policy.hub.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send(ext, { ...msg, id } as HubMessage);
    });
  }

  /** CDP for one shared tab. Denied commands never leave the hub. */
  cdpFor(tabId: number, drive?: { generation: number; url: string }): Cdp {
    return async (method, params) => {
      if (drive && drive.generation !== this.driveGeneration) {
        throw new CompanionError('refused', 'The shared browser stopped driving.');
      }
      const denied = deniedCdp(method, this.policy);
      if (denied) throw new CompanionError('refused', denied);
      return this.request({ type: 'request', op: 'cdp', tabId, method, ...(drive ? { expectedUrl: drive.url } : {}), ...(params ? { params } : {}) });
    };
  }

  /** The tab an action targets: the given id (must be shared), else the only shared tab. */
  private async targetTab(args: Record<string, unknown>): Promise<SharedTab> {
    const listed = await this.request({ type: 'request', op: 'tabs' });
    this.shared = Array.isArray(listed.tabs) ? (listed.tabs as SharedTab[]) : [];
    if (typeof args.tabId === 'number') {
      const hit = this.shared.find((t) => t.id === args.tabId);
      if (!hit) throw new CompanionError('not-shared', `tab ${args.tabId} is not shared with Elanous — the person shares it from the Elanous side panel («Share this tab»)`);
      return hit;
    }
    if (this.shared.length === 1) return this.shared[0]!;
    if (this.shared.length === 0) throw new CompanionError('not-shared', 'no tab is shared with Elanous yet — ask the person to press «Share this tab» in the Elanous side panel');
    throw new CompanionError('bad-request', `several tabs are shared; pass tabId (one of ${this.shared.map((t) => t.id).join(', ')})`);
  }

  private publicTabs(): SharedTab[] {
    return this.shared.map(({ id, url, title, active }) => ({ id, url, title, active }));
  }

  async action(action: CompanionAction, args: Record<string, unknown>, recordCursor?: (status: CursorStatus) => void): Promise<Record<string, unknown>> {
    const readiness = companionReadiness(this.ext?.data ?? null, this.policy.edge);
    if (action === 'state') {
      // The pairing code only while nothing is paired (a code pairs once; after that there is nothing to type).
      return { readiness, paired: this.paired, browser: this.ext?.data.browser ?? null, shared: this.publicTabs(), port: this.port, ...(this.accountPairingReceipt && this.paired ? { accountPairingReceipt: this.accountPairingReceipt } : {}), ...(this.paired ? {} : { pairing: this.pairingInfo() }) };
    }
    if (this.ext && !readiness.ready) throw new CompanionError('refused', JSON.stringify(readiness));
    const limits = { actionTimeoutMs: this.policy.hub.elementWaitMs, snapshotMaxLines: this.policy.hub.snapshotMaxLines, snapshotLineChars: this.policy.hub.snapshotLineChars };
    if (action === 'tabs') {
      const listed = await this.request({ type: 'request', op: 'tabs' });
      this.shared = Array.isArray(listed.tabs) ? (listed.tabs as SharedTab[]) : [];
      return { tabs: this.publicTabs(), unsharedTabs: typeof listed.unsharedTabs === 'number' ? listed.unsharedTabs : null };
    }
    const relay = args.relayDrive === true;
    const generation = this.driveGeneration;
    const tab = await this.targetTab(args);
    if (args.recipeOrigin !== undefined && (!webOrigin(tab.url) || args.recipeOrigin !== webOrigin(tab.url))) {
      throw new CompanionError('refused', 'The recipe site changed. Open the original site and retry.');
    }
    const where = { tabId: tab.id, url: tab.url, title: tab.title };
    if (!relay && action === 'navigate' && !permitsNavigation(tab.url, args.url)) {
      throw new CompanionError('refused', handoffRequired);
    }
    if (relay) {
      if (!this.ext?.data.relayDrive) throw new CompanionError('refused', 'Update the Elanous extension to approve signed-in browser steps on your phone.');
      if (generation !== this.driveGeneration) throw new CompanionError('refused', 'The shared browser stopped driving.');
      if (action !== 'navigate' && action !== 'click' && action !== 'snapshot') {
        throw new CompanionError('refused', 'Signed-in relay supports navigation, snapshots and clicks. Complete this step in the browser tab.');
      }
      if (action === 'navigate') {
        if (typeof args.url !== 'string' || !URL.canParse(args.url)) throw new CompanionError('bad-request', 'Pass a valid URL.');
        const refused = refusedNavigation(args.url, this.policy);
        if (refused) throw new CompanionError('refused', refused);
        const destination = new URL(args.url);
        if (destination.username || destination.password) throw new CompanionError('refused', 'Use a URL without credentials.');
      }
      this.relayConsent ??= new RelayDriveConsent(
        this.opts.relayDecisions ?? new DecisionLedger(this.opts.home ? { stateDir: join(this.home, '.elanous') } : {}),
        parseWorldPolicy().consent.cardTtlMs, this.now, this.log,
      );
      const gate = this.relayConsent.check(
        { action, tabId: tab.id, currentUrl: tab.url, target: action === 'navigate' ? args.url : action === 'click' ? args.selector : null },
        typeof args.consentCardId === 'string' ? args.consentCardId : undefined,
      );
      if (gate.refused) throw new CompanionError('consent-denied', gate.refused);
      if (gate.card) return { code: 'consent-required', tabId: tab.id, confirmation: gate.card, output: gate.card.text };
    }
    const cdp = this.cdpFor(tab.id, { generation, url: tab.url });
    switch (action) {
      case 'snapshot': return { ...where, ...(await snapshotAction(cdp, limits, args)) };
      case 'screenshot': return { ...where, ...(await screenshotAction(cdp)) };
      case 'click':
      case 'scroll':
      case 'type': {
        // One cursor per shared tab (its token guards), so a step's receipt or a decision only takes down its own marker.
        let cursor = relay ? undefined : this.cursors.get(tab.id);
        if (!cursor) {
          cursor = browserCursor(cdp);
          if (!relay) this.cursors.set(tab.id, cursor);
        }
        const drawn = cursor;
        let token: number | undefined;
        const perform = action === 'click' ? clickAction : action === 'scroll' ? scrollAction : typeAction;
        const done = await perform(cdp, args, {
          ...limits,
          ...(recordCursor ? { recordCursor } : {}),
          preview: async (kind, target, paused) => {
            const shown = await drawn.show(kind, target, paused, typeof args.cursorMember === 'string' ? args.cursorMember : undefined);
            if (shown !== false) token = shown;
            return shown !== false;
          },
          confirm: (kind, selector, target) => this.bridge().requestBrowserConfirmation(kind, selector, target, where),
        }).catch(async (err: unknown) => { if (token !== undefined) await drawn.hide(token); throw err; });
        // AGENT-CURSOR: the receipt follows this return — the marker settles; a stop marker waits for the decision.
        if (done.cursor === 'cursor_shown' && token !== undefined) {
          const cardId = ('confirmation' in done ? (done.confirmation as { cardId?: unknown } | undefined)?.cardId : undefined);
          if (typeof cardId === 'string') {
            // Decided before this step returned: take the stop marker down now instead of waiting for a decision that came.
            if (this.decidedCards.delete(cardId)) void drawn.hide(token);
            else this.pausedMarkers.set(cardId, { tabId: tab.id, token });
          }
          else if (!('confirmation' in done && done.confirmation)) drawn.settle(token);
        }
        return { ...where, ...done };
      }
      case 'navigate': {
        if (typeof args.url !== 'string') throw new CompanionError('bad-request', 'url must be a string');
        const refused = refusedNavigation(args.url, this.policy);
        if (refused) throw new CompanionError('refused', refused);
        const done = await this.request({ type: 'request', op: 'navigate', tabId: tab.id, url: args.url, expectedUrl: tab.url });
        return { tabId: tab.id, url: typeof done.url === 'string' ? done.url : args.url, title: typeof done.title === 'string' ? done.title : '' };
      }
      case 'fill': return { ...where, ...(await this.fill(tab, args)) };
    }
    throw new CompanionError('bad-request', `unknown action ${String(action)}`);
  }

  /** Questions are serialized because the panel can display only one at a time. */
  private promptRotations(event: { kind: 'app-start' } | { kind: 'visit' | 'fill-failed'; site: string }, fallback?: PendingRotation): Promise<void> {
    const run = async () => {
      try {
        const pending = this.vault.listPendingRotations ? await this.vault.listPendingRotations()
          : fallback && (await this.vault.has(fallback.site)).pendingRotation ? [fallback] : [];
        const selected = pendingPrompt(pending, event, this.rotationShown);
        for (const host of selected?.sites ?? []) {
          if (!this.ext) break;
          this.rotationShown.add(host);
          const result = await settlePasswordRotation(host, this.vault, async () => {
            const reply = await this.request({ type: 'request', op: 'rotation-consent', host,
              waitMs: this.policy.credentials.consentWaitMs,
              question: { message: `Did ${host} accept the new password?`,
                detail: 'Your saved sign-in still has the old password. Elanous keeps both passwords whatever you answer.',
                buttons: { once: 'Yes, use the new password', always: 'Not sure yet', deny: 'No, keep the old password' } } });
            return reply.answer === 'once' ? 'accepted' : reply.answer === 'deny' ? 'rejected' : 'unknown';
          });
          this.log(`[companion] password rotation confirmation outcome=${result.rotation}`);
        }
      } catch {
        // Vault and browser exceptions may contain values; do not log them or settle on failure.
        this.log('[companion] password rotation confirmation unavailable');
      }
    };
    const queued = this.rotationQueue.then(run, run);
    this.rotationQueue = queued;
    return queued;
  }

  /* ── saved sign-ins (ELANOUS-BROWSER-EXT-ACCOUNT) ── */

  /** «Sign in here»: vault → this process → the shared tab's fields. Only names come back; a refusal says who acts next. */
  private async fill(tab: SharedTab, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const rules = this.policy.credentials;
    const target = credentialHostFor(tab.url, rules);
    if (!('host' in target)) throw new CompanionError('refused', `${target.refused} — hand this step to the person: ask them to sign in in the shared tab themselves`);
    const host = target.host;
    let account: string | undefined;
    try {
      const accounts = this.vault.listAccounts ? await this.vault.listAccounts(host) : [];
      if (accounts.length === 1) account = accounts[0];
      else if (accounts.length > 1) {
        if (accounts.length > 2) throw new CompanionError('consent-required', 'There is more than one saved sign-in. Choose the account in the person browser.');
        const choices = accounts.map((label) => ({ id: `account-${randomUUID()}`, label }));
        const reply = await this.request({ type: 'request', op: 'consent', tabId: tab.id, host,
          expectedUrl: tab.url, navigationId: tab.navigationId!, waitMs: rules.consentWaitMs,
          question: { message: 'Which saved sign-in should Elanous use?', detail: 'Choose the account for this page. The account name stays with you.', buttons: { once: accounts[0]!, always: accounts[1]!, deny: 'Not now' }, choices } });
        const selected = typeof reply.answer === 'string' && reply.answer.startsWith('choice:') ? reply.answer.slice('choice:'.length) : '';
        const index = choices.findIndex((choice) => choice.id === selected);
        if (!Number.isInteger(index) || index < 0 || index >= accounts.length) throw new CompanionError('consent-denied', 'The person did not choose a saved sign-in. Nothing was filled.');
        account = accounts[index];
      }
    } catch (error) {
      if (error instanceof CompanionError) throw error;
      throw new CompanionError('no-credential', 'The saved sign-ins could not be listed. Hand this step to the person.');
    }
    let present: Awaited<ReturnType<SiteVault['has']>>;
    try { present = await this.vault.has(host, account); } catch {
      throw new CompanionError('no-credential', 'the secret vault could not be read — hand this step to the person: ask them to sign in in the shared tab themselves');
    }
    if (present.pendingRotation) {
      await this.rotationQueue;
      try { present = await this.vault.has(host, account); } catch {
        throw new CompanionError('no-credential', 'The vault could not be checked. No sign-in was filled.');
      }
      if (args.rotate === true && !present.pendingRotation) return { filled: [], host, submitted: false, rotation: 'settled' };
    }
    if (args.rotate === true && present.pendingRotation) {
      const result = await settlePasswordRotation(host, this.vault, async () => {
        if (!tab.navigationId) return 'unknown';
        const reply = await this.request({ type: 'request', op: 'consent', tabId: tab.id, host,
          expectedUrl: tab.url, navigationId: tab.navigationId, waitMs: rules.consentWaitMs,
          question: { message: `Did ${host} accept the new password?`,
            detail: 'Your saved sign-in still has the old password. Elanous keeps both passwords whatever you answer.',
            buttons: { once: 'Yes, use the new password', always: 'Not sure yet', deny: 'No, keep the old password' } } });
        return reply.answer === 'once' ? 'accepted' : reply.answer === 'deny' ? 'rejected' : 'unknown';
      }, account);
      this.log(`[companion] password rotation settled host=${host} outcome=${result.rotation}`);
      return result;
    }
    if (present.pendingRotation) {
      await this.promptRotations({ kind: 'fill-failed', site: host }, { site: host, since: '' });
      try { present = await this.vault.has(host, account); } catch {
        throw new CompanionError('no-credential', 'The vault could not be checked. No sign-in was filled.');
      }
      if (present.pendingRotation) throw new CompanionError('consent-required', 'The password change is unconfirmed. No sign-in was filled; confirm the change with the person first.');
    }
    if (args.rotate === true) {
      this.rotationShown.delete(host);
      const result = await rotatePassword(this.cdpFor(tab.id, { generation: this.driveGeneration, url: tab.url }), host, this.vault, async () => {
        if (!tab.navigationId) return false;
        const reply = await this.request({ type: 'request', op: 'consent', tabId: tab.id, host,
          expectedUrl: tab.url, navigationId: tab.navigationId, waitMs: rules.consentWaitMs,
          question: { message: `Generate and save a new password for ${host}?`,
            detail: 'Elanous fills the current and new passwords and keeps both. Your saved sign-in changes only after you confirm that the site accepted the new one.',
            buttons: { once: 'Allow once', always: 'Allow this change', deny: "Don't allow" } } });
        return reply.answer === 'once' || reply.answer === 'always';
      }, args.submit === true, account).catch((err: unknown) => {
        void this.promptRotations({ kind: 'fill-failed', site: host }, { site: host, since: '' });
        throw err;
      });
      this.log(`[companion] password rotation pending host=${host} revision=${result.revision} submitted=${result.submitted}`);
      return result;
    }
    if (!present.password) {
      throw new CompanionError('no-credential', 'No saved sign-in is available. Hand this step to the person; after a successful sign-in Elanous will offer to save it.');
    }
    const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
    const usernameSelector = text(args.usernameSelector);
    const passwordSelector = text(args.passwordSelector);
    const accountVault: SiteVault = account ? {
      has: (site) => this.vault.has(site, account),
      read: (site) => this.vault.read(site, account),
      ...(this.vault.listPendingRotations ? { listPendingRotations: () => this.vault.listPendingRotations!() } : {}),
    } : this.vault;
    try {
      const done = await fillSavedSignIn(this.cdpFor(tab.id, { generation: this.driveGeneration, url: tab.url }), {
        sidechannel: { confirm: async question => {
          const reply = await this.request({ type: 'request', op: 'consent', tabId: tab.id, host,
            expectedUrl: tab.url, navigationId: tab.navigationId!, question: { message: question, detail: 'Continue only if you trust the active capture.', buttons: { once: 'Continue once', always: 'Continue once', deny: 'Cancel' } }, waitMs: this.policy.credentials.consentWaitMs });
          return reply.answer === 'once' || reply.answer === 'always';
        } },
        host, vault: accountVault, present, submit: args.submit === true,
        ...(usernameSelector ? { usernameSelector } : {}),
        ...(passwordSelector ? { passwordSelector } : {}),
        ask: (fields) => this.askSignIn(tab, host, fields, account && !present.legacy ? account : undefined),
      });
      this.log(`[companion] sign-in filled host=${host} fields=${done.fields.join(',')} submitted=${done.submitted}`);
      return { filled: done.fields, host, submitted: done.submitted, ...(present.pendingRotation ? { pendingRotation: true } : {}) };
    } catch (err) {
      if (err instanceof BrowserActionError && err.code === 'consent-denied') {
        throw new CompanionError('consent-denied', `the person did not allow the saved sign-in for ${host} — nothing was filled; they sign in in the shared tab themselves`);
      }
      if (err instanceof BrowserActionError && err.code === 'eval-error') {
        throw new CompanionError('extension-error', `${err.message} — hand this step to the person: ask them to sign in in the shared tab themselves`);
      }
      throw err;
    }
  }

  /** The side-panel question, unless «Always allow» (stored) or «Don't allow» (this hub session) already answered it. */
  private async askSignIn(tab: SharedTab, host: string, fields: { username: boolean; password: boolean }, account?: string): Promise<boolean> {
    const consentKey = account ? `${host}\u0000${siteAccountTag(host, account)}` : host;
    const decided = this.siteConsent.decision(consentKey);
    if (decided !== 'ask') return decided === 'allow';
    if (!tab.navigationId) return false;
    const reply = await this.request({ type: 'request', op: 'consent', tabId: tab.id, host, expectedUrl: tab.url, navigationId: tab.navigationId, question: signInQuestion(host, savedSignInWhat(fields)), waitMs: this.policy.credentials.consentWaitMs });
    const raw = reply.answer;
    // No answer in time (or anything unexpected) = not allowed this time, nothing stored.
    if (raw !== 'once' && raw !== 'always' && raw !== 'deny') { this.log(`[companion] sign-in question unanswered host=${host}`); throw new CompanionError('consent-timeout', `nobody answered in time: the saved sign-in for ${host}. Nothing was filled; the person can sign in in the shared tab themselves`); }
    const answer: ConsentAnswer = raw;
    this.siteConsent.record(consentKey, answer);
    this.log(`[companion] sign-in consent host=${host} answer=${answer}`);
    return answer !== 'deny';
  }

  /* ── the world bridge in the hub (ELANOUS-BROWSER-WORLD-BRIDGE ⊕ STEP-RECEIPTS) ── */

  private bridge(): WorldBridge {
    if (!this.worldBridge) {
      if (this.opts.world) this.worldBridge = this.opts.world;
      else {
        const policy = parseWorldPolicy();
        const configDir = this.opts.home ? join(this.opts.home, '.elanous') : getElanousConfigDir();
        this.worldBridge = new WorldBridge({ policy, configDir, home: this.home, surface: 'companion', ports: liveWorldPorts(policy, configDir, this.home), log: this.log });
      }
    }
    return this.worldBridge;
  }

  /** The page context of the shared tab the panel acts on (none shared → an empty page; verbs that need no page still run). */
  private async pageContext(tabId: number | undefined, needsPage: boolean, needsAttachment = false): Promise<PageContext> {
    let tab: SharedTab;
    try { tab = await this.targetTab(typeof tabId === 'number' ? { tabId } : {}); } catch { return { url: '', title: '' }; }
    const cdp = this.cdpFor(tab.id);
    const ctx: PageContext = { url: tab.url, title: tab.title };
    try {
      const sel = await cdp('Runtime.evaluate', { expression: 'String(globalThis.getSelection ? getSelection() : "")', returnByValue: true });
      const v = (sel.result as { value?: unknown } | undefined)?.value;
      if (typeof v === 'string' && v.trim()) ctx.selection = v;
    } catch { /* no selection */ }
    if (needsPage) {
      try { ctx.page = (await snapshotAction(cdp, { snapshotMaxLines: this.policy.hub.snapshotMaxLines, snapshotLineChars: this.policy.hub.snapshotLineChars })).snapshot; } catch { /* page unreadable */ }
    }
    if (needsAttachment) {
      try {
        const result = await cdp('Runtime.evaluate', { expression: krDocsAttachmentExpression, returnByValue: true });
        const url = (result.result as { value?: unknown } | undefined)?.value;
        if (typeof url === 'string' && url) ctx.attachmentUrl = url;
      } catch { /* The request field can supply the attachment URL. */ }
    }
    return ctx;
  }

  /** One side-panel call: verbs · page · run · decide · steps · promote. */
  async world(msg: WorldAsk): Promise<unknown> {
    const bridge = this.bridge();
    switch (msg.op) {
      case 'recipes': return bridge.ledger.savedPageSteps();
      case 'save-step': {
        if (!Number.isInteger(msg.tabId)) throw new Error('Choose the shared tab to save.');
        const tab = await this.targetTab({ tabId: msg.tabId });
        const row = bridge.ledger.savePageStep(tab);
        this.log(`[companion] recipe-step-saved id=${row.id}`);
        return row;
      }
      case 'verbs': return bridge.verbs();
      case 'page': { const c = await this.pageContext(msg.tabId, false); return { url: c.url, title: c.title }; }
      case 'steps': return bridge.ledger.list({ limit: 50 });
      case 'run': {
        const verb = bridge.policy.verbs.find((v) => v.id === msg.verb);
        const ctx = await this.pageContext(msg.tabId, verb ? verbNeedsPage(verb) : false, verb?.via === 'kr-docs');
        if (typeof msg.input === 'string' && msg.input.trim()) ctx.input = msg.input.trim();
        return bridge.run({ verb: String(msg.verb), ctx, ...(msg.confirmed ? { confirmed: true } : {}), ...(msg.remember ? { remember: true } : {}) });
      }
      case 'decide':
        if (typeof msg.cardId !== 'string' || (msg.answer !== 'approve' && msg.answer !== 'decline')) throw new Error('decide needs cardId and approve|decline');
      {
        const decided = await bridge.decide(msg.cardId, msg.answer, `companion:${this.ext?.data.browser ?? 'browser'}`);
        // AGENT-CURSOR: the decided card's stop marker goes (a newer marker on that tab stays — token guard).
        const waiting = this.pausedMarkers.get(msg.cardId);
        this.pausedMarkers.delete(msg.cardId);
        if (waiting) void this.cursors.get(waiting.tabId)?.hide(waiting.token);
        else { this.decidedCards.add(msg.cardId); trimDecided(this.decidedCards); }
        return decided;
      }
      case 'promote':
        if (!Array.isArray(msg.ids) || !PROMOTE_KINDS.includes(msg.kind as PromoteKind)) throw new Error(`promote needs step ids and a kind (${PROMOTE_KINDS.join(' · ')})`);
        return bridge.ledger.promote(msg.ids.map(String), msg.kind as PromoteKind, validateGraphYaml);
    }
    throw new Error(`unknown world op ${String(msg.op)}`);
  }

  /** STEP-RECEIPTS: every companion action leaves one receipt (typed text is never recorded — only where it went). */
  receipt(action: CompanionAction, args: Record<string, unknown>, out: { ok: true; result: Record<string, unknown> } | { ok: false; code: string; error: string; cursor?: CursorStatus }, ms: number): void {
    if (action === 'state') return;
    try {
      const r = out.ok ? out.result : {};
      const cursor = out.ok ? r.cursor : out.cursor;
      const confirmation = r.confirmation as { cardId?: unknown } | undefined;
      const input = args.relayDrive === true ? '' : action === 'navigate' ? String(args.url ?? '') : action === 'click' || action === 'type' || action === 'scroll' ? String(args.selector ?? '') : '';
      const summary = confirmation ? 'Waiting for you to confirm in the browser.' : !out.ok ? out.error
        : action === 'snapshot' ? `${String(r.lines ?? '?')} lines read`
          : action === 'screenshot' ? 'screenshot taken'
            : action === 'tabs' ? `${Array.isArray(r.tabs) ? r.tabs.length : 0} shared tabs`
              : action === 'fill' ? `saved sign-in for ${String(r.host)}: ${Array.isArray(r.filled) ? r.filled.join(', ') : ''}${r.submitted ? ' · submitted' : ''}`
              : 'done';
      this.bridge().recordAction({
        ...(args.relayDrive === true ? {} : browserRunContext(args)),
        action, url: typeof r.url === 'string' ? r.url : '', title: typeof r.title === 'string' ? r.title : '', input, ok: out.ok,
        ...(out.ok ? {} : { code: out.code }), result: summary, ms,
        cursorPoint: receiptCursorPoint(r),
        ...(cursor === 'cursor_shown' || cursor === 'cursor_failed' ? { cursor } : {}),
        ...(typeof confirmation?.cardId === 'string' ? { card: confirmation.cardId } : {}),
        ...(out.ok && action === 'screenshot' && typeof r.dataB64 === 'string' ? { shotPng: r.dataB64 } : {}),
      });
    } catch (err) {
      this.log(`[companion] receipt not written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function toCompanionError(err: unknown): CompanionError {
  if (err instanceof CompanionError) return err;
  if (err instanceof BrowserActionError) {
    const map: Partial<Record<BrowserActionError['code'], CompanionErrorCode>> = { 'not-found': 'not-found', refused: 'refused', timeout: 'timeout', 'bad-request': 'bad-request', 'no-credential': 'no-credential', 'consent-denied': 'consent-denied', 'consent-timeout': 'consent-timeout' };
    return new CompanionError(map[err.code] ?? 'extension-error', err.message);
  }
  return new CompanionError('extension-error', err instanceof Error ? err.message : String(err));
}
