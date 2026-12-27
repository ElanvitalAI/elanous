// ELANOUS-BROWSER-EXT-COMPANION — the pure rules of the companion bridge: policy (graphs/policies/browser-companion.yaml),
// pairing (a short code the person types into the extension → a long token), which CDP a shared tab may receive, which pages
// are never touched, and the wire messages between the hub and the extension. No I/O here, so the rules are tested alone.
// Ported in part from BrowserMCP extension-core (https://github.com/BrowserMCP/mcp · Apache-2.0 · a51ddc4ee221):
// the CDP deny list idea (cdp-policy.ts) — modified by ElanvitalAI. See apps/browser-extension/THIRD_PARTY_NOTICES.md.

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import policyPack from '../../graphs/policies/browser-companion.yaml';
import type { CredentialRules } from '../browser-shared/site-credentials.js';

export interface CompanionPolicy {
  readonly edge: { readonly minimumMajor: number; readonly managedInstallAllowed: boolean };
  readonly hub: {
    readonly port: number;
    readonly discoveryFile: string;
    readonly requestTimeoutMs: number;
    readonly elementWaitMs: number;
    readonly snapshotMaxLines: number;
    readonly snapshotLineChars: number;
  };
  readonly pairing: {
    readonly codeDigits: number;
    readonly codeTtlMs: number;
    readonly maxAttempts: number;
    readonly tokenTtlMs: number;
    readonly allowedOrigins: readonly string[];
  };
  readonly consent: {
    readonly groupTitle: string;
    readonly groupColor: string;
    readonly refusedUrlPrefixes: readonly string[];
  };
  /** ELANOUS-BROWSER-EXT-ACCOUNT — saved sign-ins from the vault (same id rules as the desktop browser). */
  readonly credentials: CredentialRules & { readonly consentFile: string; readonly consentWaitMs: number };
  readonly cdpDeniedMethods: readonly string[];
  readonly cdpDeniedDomains: readonly string[];
}

function sec(raw: unknown, key: string): Record<string, unknown> {
  const v = (raw as Record<string, unknown> | null)?.[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`browser-companion policy: missing section «${key}»`);
  return v as Record<string, unknown>;
}
function num(s: Record<string, unknown>, key: string, where: string, min = 1): number {
  const v = s[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`browser-companion policy: ${where}.${key} must be a number ≥ ${min}`);
  return v;
}
function str(s: Record<string, unknown>, key: string, where: string): string {
  const v = s[key];
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`browser-companion policy: ${where}.${key} must be a non-empty string`);
  return v;
}
function list(v: unknown, where: string): string[] {
  if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string' && x !== '')) throw new Error(`browser-companion policy: ${where} must be a non-empty list of strings`);
  return v as string[];
}

export function parseCompanionPolicy(raw: unknown = policyPack): CompanionPolicy {
  if ((raw as Record<string, unknown> | null)?.version !== 1) throw new Error('browser-companion policy: version must be 1');
  const edge = sec(raw, 'edge');
  const hub = sec(raw, 'hub');
  const pairing = sec(raw, 'pairing');
  const consent = sec(raw, 'consent');
  const credentials = sec(raw, 'credentials');
  const port = num(hub, 'port', 'hub');
  if (port > 65535) throw new Error('browser-companion policy: hub.port must be a TCP port');
  const digits = num(pairing, 'code_digits', 'pairing');
  if (digits < 6 || digits > 9) throw new Error('browser-companion policy: pairing.code_digits must be 6..9');
  const r = raw as Record<string, unknown>;
  const requestTimeoutMs = num(hub, 'request_timeout_ms', 'hub');
  const consentWaitMs = num(credentials, 'consent_wait_ms', 'credentials');
  if (consentWaitMs >= requestTimeoutMs) throw new Error('browser-companion policy: credentials.consent_wait_ms must be shorter than hub.request_timeout_ms');
  const idPrefix = credentials.id_prefix;
  if (typeof idPrefix !== 'string') throw new Error('browser-companion policy: credentials.id_prefix must be a string');
  return {
    edge: {
      minimumMajor: Math.min(999, Math.max(1, Math.floor(num(edge, 'minimum_major', 'edge')))),
      managedInstallAllowed: edge.managed_install_allowed === true,
    },
    hub: {
      port,
      discoveryFile: str(hub, 'discovery_file', 'hub'),
      requestTimeoutMs,
      elementWaitMs: num(hub, 'element_wait_ms', 'hub', 0),
      snapshotMaxLines: num(hub, 'snapshot_max_lines', 'hub'),
      snapshotLineChars: num(hub, 'snapshot_line_chars', 'hub'),
    },
    pairing: {
      codeDigits: digits,
      codeTtlMs: num(pairing, 'code_ttl_ms', 'pairing'),
      maxAttempts: num(pairing, 'max_attempts', 'pairing'),
      tokenTtlMs: num(pairing, 'token_ttl_ms', 'pairing'),
      allowedOrigins: list(pairing.allowed_origins, 'pairing.allowed_origins'),
    },
    consent: {
      groupTitle: str(consent, 'group_title', 'consent'),
      groupColor: str(consent, 'group_color', 'consent'),
      refusedUrlPrefixes: list(consent.refused_url_prefixes, 'consent.refused_url_prefixes'),
    },
    credentials: {
      idPrefix,
      usernameSuffix: str(credentials, 'username_suffix', 'credentials'),
      passwordSuffix: str(credentials, 'password_suffix', 'credentials'),
      httpHosts: list(credentials.http_hosts, 'credentials.http_hosts'),
      consentFile: str(credentials, 'consent_file', 'credentials'),
      consentWaitMs,
    },
    cdpDeniedMethods: list(r.cdp_denied_methods, 'cdp_denied_methods'),
    cdpDeniedDomains: list(r.cdp_denied_domains, 'cdp_denied_domains'),
  };
}

/* ── CDP and page rules (the extension enforces the same lists; the hub checks first) ── */

/** Why this CDP command is never relayed, or null when it may be. */
export function deniedCdp(method: string, policy: Pick<CompanionPolicy, 'cdpDeniedMethods' | 'cdpDeniedDomains'>): string | null {
  const domain = method.split('.')[0] ?? '';
  if (policy.cdpDeniedMethods.includes(method) || policy.cdpDeniedDomains.includes(domain)) {
    return `${method} is not allowed: it reaches other sites or tabs`;
  }
  return null;
}

/** Why the agent may not touch this page, or null. Incognito tabs are never shared. */
export function refusedPage(tab: { url: string; incognito?: boolean }, policy: Pick<CompanionPolicy, 'consent'>): string | null {
  if (tab.incognito) return 'incognito tabs are never shared';
  const url = tab.url.toLowerCase();
  const hit = policy.consent.refusedUrlPrefixes.find((p) => url.startsWith(p.toLowerCase()));
  return hit ? `pages under ${hit} are never driven` : null;
}

/** Page.navigate target: only http/https, and not a refused page. Null = allowed. */
export function refusedNavigation(url: string, policy: Pick<CompanionPolicy, 'consent'>): string | null {
  if (!/^https?:\/\//i.test(url)) return 'only http and https pages can be opened';
  return refusedPage({ url }, policy);
}

/* ── pairing ── */

export interface PairingState {
  code: string;
  issuedAt: number;
  attempts: number;
}

export function newPairingCode(digits: number, now: number): PairingState {
  let code = '';
  for (let i = 0; i < digits; i++) code += String(randomInt(10));
  return { code, issuedAt: now, attempts: 0 };
}

/** `companion status` line for the hub's `state.pairing` ({code, expiresAt ISO}); null when there is none to show. */
export function companionPairingLine(pairing: unknown, now: number): string | null {
  if (!pairing || typeof pairing !== 'object') return null;
  const { code, expiresAt } = pairing as { code?: unknown; expiresAt?: unknown };
  if (typeof code !== 'string' || typeof expiresAt !== 'string') return null;
  const ms = Date.parse(expiresAt) - now;
  if (!Number.isFinite(ms)) return `Pairing code: ${code}`;
  const left = ms <= 0 ? 'expired — a new code is issued on the next try; run status again' : `expires in ${Math.max(1, Math.ceil(ms / 60_000))} min (${expiresAt})`;
  return `Pairing code: ${code}  · ${left} — open the Elanous side panel in your browser and type it`;
}

export type PairingVerdict = { ok: true } | { ok: false; reason: 'expired' | 'wrong-code' | 'too-many-tries' };

/** Check a typed code. Wrong tries count; after max_attempts (or the TTL) the code is dead and the hub prints a new one. */
export function checkPairingCode(state: PairingState, typed: unknown, now: number, policy: Pick<CompanionPolicy, 'pairing'>): PairingVerdict {
  if (state.attempts >= policy.pairing.maxAttempts) return { ok: false, reason: 'too-many-tries' };
  if (now - state.issuedAt > policy.pairing.codeTtlMs) return { ok: false, reason: 'expired' };
  const given = Buffer.from(typeof typed === 'string' ? typed.replace(/\s+/g, '') : '');
  const want = Buffer.from(state.code);
  if (given.length === want.length && timingSafeEqual(given, want)) return { ok: true };
  state.attempts++;
  return { ok: false, reason: state.attempts >= policy.pairing.maxAttempts ? 'too-many-tries' : 'wrong-code' };
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function originAllowed(origin: string | null, policy: Pick<CompanionPolicy, 'pairing'>): boolean {
  return typeof origin === 'string' && policy.pairing.allowedOrigins.some((p) => origin.startsWith(p));
}

/* ── wire ── */

export interface SharedTab { id: number; url: string; title: string; active: boolean; navigationId?: string }

/** A local, explicit decision about one pending extension socket. */
export type AccountPairingDecision = 'approve' | 'deny';
export type AccountPairingResult = 'paired' | 'denied' | 'unavailable' | 'expired';
export interface AccountPairingReceipt {
  readonly method: 'account-approval';
  readonly accountVerified: true;
  readonly codeUsed: false;
}

/** Extension → hub. */
export type ExtMessage =
  | { type: 'account-pairing'; browser?: string; browserVersion?: string; relayDrive?: true }
  | { type: 'hello'; code?: string; token?: string; resume?: true; browser?: string; version?: string; browserVersion?: string; relayDrive?: true }
  | { type: 'result'; id: number; ok: true; result: Record<string, unknown> }
  | { type: 'result'; id: number; ok: false; code: string; error: string }
  | { type: 'shared'; tabs: SharedTab[] }
  | { type: 'stopped' }
  | WorldAsk;

/** ELANOUS-BROWSER-WORLD-BRIDGE — the side panel calls Elanous back (src/browser-world/bridge.ts runs it in the hub). */
export const WORLD_OPS = ['verbs', 'page', 'run', 'decide', 'steps', 'promote', 'save-step', 'recipes'] as const;
export type WorldOp = (typeof WORLD_OPS)[number];
export interface WorldAsk {
  type: 'world';
  id: number;
  op: WorldOp;
  tabId?: number;
  verb?: string;
  input?: string;
  confirmed?: boolean;
  remember?: boolean;
  cardId?: string;
  answer?: 'approve' | 'decline';
  ids?: string[];
  kind?: string;
}

/** Hub → extension. */
export type HubMessage =
  | { type: 'account-pairing-pending'; requestId: string }
  | { type: 'welcome'; token: string; browser: string }
  | { type: 'denied'; reason: string }
  | { type: 'request'; id: number; op: 'tabs' }
  | { type: 'request'; id: number; op: 'cdp'; tabId: number; method: string; expectedUrl?: string; params?: Record<string, unknown> }
  | { type: 'request'; id: number; op: 'navigate'; tabId: number; url: string; expectedUrl?: string }
  // ELANOUS-BROWSER-EXT-ACCOUNT — the side panel asks the person; the extension answers {answer: once|always|deny|timeout}.
  | { type: 'request'; id: number; op: 'consent'; tabId: number; host: string; expectedUrl: string; navigationId: string; question: ConsentQuestion; waitMs: number }
  | { type: 'request'; id: number; op: 'rotation-consent'; host: string; question: ConsentQuestion; waitMs: number }
  | { type: 'world-result'; id: number; ok: true; result: unknown }
  | { type: 'world-result'; id: number; ok: false; error: string };

/** The per-site question the side panel shows before a saved sign-in is filled (product UI text — English). */
export interface ConsentQuestion { message: string; detail: string; buttons: { once: string; always: string; deny: string }; choices?: readonly { id: string; label: string }[] }

export function signInQuestion(host: string, what: string): ConsentQuestion {
  return {
    message: `Fill your saved sign-in for ${host}?`,
    detail: `Elanous fills your saved ${what} for ${host} into this tab. The agent never sees it.`,
    buttons: { once: 'Allow once', always: 'Always allow', deny: "Don't allow" },
  };
}

export function parseExtMessage(text: string): ExtMessage | null {
  let m: unknown;
  try { m = JSON.parse(text); } catch { return null; }
  if (!m || typeof m !== 'object') return null;
  const t = (m as { type?: unknown }).type;
  if (t === 'account-pairing' || t === 'hello' || t === 'shared' || t === 'stopped') return m as ExtMessage;
  if (t === 'world' && typeof (m as { id?: unknown }).id === 'number' && (WORLD_OPS as readonly string[]).includes(String((m as { op?: unknown }).op))) return m as ExtMessage;
  if (t === 'result' && typeof (m as { id?: unknown }).id === 'number' && typeof (m as { ok?: unknown }).ok === 'boolean') return m as ExtMessage;
  return null;
}
