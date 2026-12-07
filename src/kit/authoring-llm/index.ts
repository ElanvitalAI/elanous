// AUTHORING-LLM-ACP — the goal author's LLM door. Primary = the role path (src/llm/role-stream.ts · provider auto → openai-codex
// subscription · accounts rotate inside); it throws → the ACP backends of graphs/policies/authoring-llm.yaml in order, each one
// text-only turn on the shared ACP hand runner (src/acp/acp-hand-runner.ts · same client as the agy hand and ACP reviews):
// read-only approval (file writes · commands · anything not a read are refused) · session cwd = a fresh empty temp dir.
//
//   ① parseAuthoringPolicy / loadAuthoringPolicy — primary · fallback [{acp_backend, model}] · acp_timeout_sec · forbid (GLM refused)
//   ② authoringPermission                       — the read-only approval policy of an authoring turn
//   ③ runAuthoringAcp                           — one text-only ACP turn (temp cwd · explicit model · no match = failure)
//   ④ streamAuthoringLlm                        — streamRoleLlm's signature: primary, then the fallbacks (not on abort)
//   ⑤ authoringPayment                          — AUTHORING-PAYS-CREDITS (대표 12-01 07:5x «저작에 쓰이는 codex 는 credit 을 쓰는
//                                                  것으로»): llm-accounts.yaml uses.authoring credits_first → the codex primary
//                                                  runs pinned to an account whose window is full (credits); none can → the ACP
//                                                  fallbacks directly, never a subscription window. One `pay` line per call.
//
// 세 얼굴: 관측 = debug category `authoring-llm` (primary-failed · acp-start · acp-done · acp-failed) · 판단 근거 = the YAML ⊕
//          the codex provider's rotation · 수복과 인계 = codex out → agy → claude → the caller's own failure path (last error).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { llmPackView, readPolicyDoc } from '../resource-facts/llm-pack.js';
import { debug } from '../../debug/log.js';
import type { HandPermissionDecision, HandPermissionRequest } from '../../acp/acp-hand-event-adapter.js';
import type { AcpHandTurnOpts, AcpHandTurnResult } from '../../acp/acp-hand-runner.js';
import type { AcpBackendSpec } from '../../acp/backend-registry.js';
import type { LLMMessage } from '../../llm/types.js';
import type { ModelRole } from '../../user-config/types.js';
import type { RoleStreamOptions } from '../../llm/role-stream.js';
import { withCodexAccountOverride } from '../../oauth/codex-account-override.js';
import type { UsePaymentRoute } from '../resource-facts/llm-decide.js';
import { operatorDay, recordAuthoringPay, type AuthoringPayRoute, type AuthoringPayRow } from './pay-ledger.js';

export interface AuthoringFallback { readonly acpBackend: string; readonly model: string }
export interface AuthoringPolicy {
  /** codex = the role path first · acp = no codex call (TERRA-OP-ONLY 대표 12-01 11:3x) — the ACP fallbacks only. */
  readonly primary: 'codex' | 'acp';
  readonly fallback: readonly AuthoringFallback[];
  readonly acpTimeoutSec: number;
  /** AUTHORING-PAYS-CREDITS — a guardian level sample older than this is not trusted for «window full» (→ ACP). */
  readonly paySampleMaxAgeMin: number;
  readonly forbid: readonly string[];
  /** ROLE-MODEL-TIERS-MIX (CEO 12-01 18:3x «저작은 codex 가 있으면 sol 로, 없으면 acp claude opus 로»): the codex model the primary
   *  role path is pinned to while the codex subscription is there (roles.yaml author · subscription column) — absent = role default. */
  readonly codexModel?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parse authoring-llm.yaml. Invalid → throws with its path. A fallback naming a forbidden family (GLM) throws. */
export function parseAuthoringPolicy(doc: unknown): AuthoringPolicy {
  const v = isObj(doc) ? doc : {};
  const bad = (path: string): never => { throw new Error(`authoring-llm policy: invalid ${path}`); };
  if (v.version !== 1) bad('version');
  const forbid = Array.isArray(v.forbid) && v.forbid.every((x) => typeof x === 'string' && x.trim()) ? (v.forbid as string[]).map((x) => x.trim().toLowerCase()) : bad('forbid');
  if (!forbid.includes('glm')) bad('forbid (glm must stay forbidden)');
  const a = isObj(v.authoring) ? v.authoring : bad('authoring');
  if (a.primary !== 'codex' && a.primary !== 'acp') bad('authoring.primary (codex | acp)');
  if (a.primary === 'acp' && !(Array.isArray(a.fallback) && a.fallback.length)) bad('authoring.fallback (primary acp needs at least one ACP fallback)');
  const fb = Array.isArray(a.fallback) ? a.fallback : bad('authoring.fallback');
  const fallback = fb.map((row, i): AuthoringFallback => {
    const r = isObj(row) ? row : bad(`authoring.fallback[${i}]`);
    const acpBackend = typeof r.acp_backend === 'string' && r.acp_backend.trim() ? r.acp_backend.trim() : bad(`authoring.fallback[${i}].acp_backend`);
    const model = typeof r.model === 'string' && r.model.trim() ? r.model.trim() : bad(`authoring.fallback[${i}].model (the ACP model is always explicit)`);
    if (forbid.some((f) => `${acpBackend} ${model}`.toLowerCase().includes(f))) bad(`authoring.fallback[${i}] (forbidden)`);
    return { acpBackend, model };
  });
  const t = a.acp_timeout_sec;
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) bad('authoring.acp_timeout_sec');
  const age = a.pay_sample_max_age_min;
  if (typeof age !== 'number' || !Number.isFinite(age) || age <= 0) bad('authoring.pay_sample_max_age_min');
  const cm = a.codex_model;
  if (cm !== undefined && !(typeof cm === 'string' && cm.trim())) bad('authoring.codex_model');
  if (typeof cm === 'string' && forbid.some((f) => cm.toLowerCase().includes(f))) bad('authoring.codex_model (forbidden)');
  return { primary: a.primary as 'codex' | 'acp', fallback, acpTimeoutSec: t as number, paySampleMaxAgeMin: age as number, forbid, ...(typeof cm === 'string' ? { codexModel: cm.trim() } : {}) };
}

/** The author row of the LLM routing policy pack (graphs/policies/llm/uses.yaml author · LLM-ROUTING-POLICY-PACK 12-01).
 *  authoring-llm.yaml is a one-release alias of it. */
export const authoringPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'llm', 'uses.yaml');
/** No path = the pack (kit/resource-facts/llm-pack authoring view) · a path = that file (an `alias_of` file = the pack). */
export function loadAuthoringPolicy(path?: string): AuthoringPolicy {
  return parseAuthoringPolicy(path ? readPolicyDoc(path, 'authoring') : llmPackView('authoring'));
}

// ── ② read-only approval ──────────────────────────────────────────────────────────────────────────────────────────

const READ_KINDS = new Set(['read', 'search', 'think', 'fetch']);

/** Authoring is text output only: a read / search / think / fetch request is allowed; a write, edit, delete, move, command,
 *  or a request of unknown kind is refused (fail-closed). */
export function authoringPermission(req: HandPermissionRequest): HandPermissionDecision {
  if (req.kind && READ_KINDS.has(req.kind)) return { decision: 'allow', reason: `read-only kind=${req.kind}` };
  return { decision: 'deny', reason: `authoring is text-only (kind=${req.kind ?? 'unknown'})` };
}

// ── ③ one ACP authoring turn ──────────────────────────────────────────────────────────────────────────────────────

const TEXT_ONLY_PREAMBLE = [
  'You are writing text for a goal author. Reply with the requested output as text in this message only.',
  'Do not create, edit or delete files and do not run commands — such requests are refused.',
  '',
].join('\n');

/** The ACP spec of a fallback backend: agy = the hand spec (not a chat registry entry); others = the registry entry (ACP transport). */
export async function authoringAcpSpec(backend: string): Promise<AcpBackendSpec> {
  if (backend === 'agy') return (await import('../../acp/acp-hand-runner.js')).AGY_ACP_HAND_SPEC;
  const spec = (await import('../../acp/backend-registry.js')).getAcpBackend(backend);
  if ((spec.transport ?? 'acp') !== 'acp') throw new Error(`authoring-llm: backend ${backend} is not an ACP-transport backend`);
  return spec;
}

export interface AuthoringAcpDeps {
  readonly runTurn?: (opts: AcpHandTurnOpts) => Promise<AcpHandTurnResult>;
  readonly spec?: (backend: string) => Promise<AcpBackendSpec>;
  readonly tempDir?: () => string;
}

/** One text-only ACP turn. Resolves the turn's text; throws on a failed turn, an empty answer, or a model the session lacks. */
export async function runAuthoringAcp(input: { fallback: AuthoringFallback; prompt: string; timeoutMs: number; usagePhase?: string }, deps: AuthoringAcpDeps = {}): Promise<string> {
  const { fallback } = input;
  const cwd = (deps.tempDir ?? (() => mkdtempSync(join(tmpdir(), 'eln-authoring-acp-'))))();
  const startedAt = Date.now();
  debug.log('authoring-llm', 'acp-start', { backend: fallback.acpBackend, model: fallback.model, phase: input.usagePhase ?? null, promptChars: input.prompt.length });
  try {
    const spec = await (deps.spec ?? authoringAcpSpec)(fallback.acpBackend);
    const runTurn = deps.runTurn ?? (await import('../../acp/acp-hand-runner.js')).runAcpHandTurn;
    let denied = 0;
    const result = await runTurn({
      spec, cwd, prompt: TEXT_ONLY_PREAMBLE + input.prompt, model: fallback.model, timeoutMs: input.timeoutMs,
      permission: (req) => { const d = authoringPermission(req); if (d.decision === 'deny') denied++; return d; },
      emit: (kind, payload) => { if (kind === 'turn.terminal' || kind === 'usage.updated') debug.log('authoring-llm', 'acp-event', { backend: fallback.acpBackend, kind, payload }); },
    });
    if (result.pickedModel === null) throw new Error(`authoring-llm: ${fallback.acpBackend} session offers no model ${fallback.model}`);
    if (!result.ok) throw new Error(`authoring-llm: ${fallback.acpBackend} ${result.failure ? `${result.failure.class}: ${result.failure.message}` : `stopReason=${result.stopReason ?? 'unknown'}`}`);
    if (!result.text.trim()) throw new Error(`authoring-llm: ${fallback.acpBackend} ended the turn without text`);
    debug.log('authoring-llm', 'acp-done', { backend: fallback.acpBackend, model: fallback.model, picked: result.pickedModel ?? null, chars: result.text.length, denied, durationMs: Date.now() - startedAt });
    return result.text;
  } catch (error) {
    debug.log('authoring-llm', 'acp-failed', { backend: fallback.acpBackend, model: fallback.model, message: String((error as Error)?.message ?? error).slice(0, 400), durationMs: Date.now() - startedAt }, { level: 'warn' });
    throw error;
  } finally {
    try { rmSync(cwd, { recursive: true, force: true }); } catch { /* temp dir */ }
  }
}

// ── ④ the door ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The messages as one prompt (ACP takes one text block); a structured response format is stated as an instruction. */
export function authoringPrompt(messages: readonly LLMMessage[], options: Pick<RoleStreamOptions, 'responseFormat'> = {}): string {
  const text = messages.map((m) => {
    const body = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
    return m.role === 'user' ? body : `[${m.role}]\n${body}`;
  }).join('\n\n');
  const fmt = options.responseFormat as { json_schema?: { schema?: unknown } } | undefined;
  return fmt ? `${text}\n\nReply with JSON only (no prose, no code fence)${fmt.json_schema?.schema ? ` matching this JSON schema:\n${JSON.stringify(fmt.json_schema.schema)}` : '.'}` : text;
}

// ── ⑤ how the call pays (AUTHORING-PAYS-CREDITS) ─────────────────────────────────────────────────────────────────

export interface AuthoringPay { readonly pay: AuthoringPayRoute; readonly account: string | null; readonly why: string }

/** Pure: the account decision's per-use route → how this authoring call pays. `route` is decideUsePayment's answer for
 *  openai-codex · authoring (null = the role does not run on codex, or no live levels — the ordinary rule). An explicit
 *  ELANOUS_CODEX_ACCOUNT (a person's pin) wins over the credit pin and is reported as such. */
export function authoringPayFromRoute(route: UsePaymentRoute | null, why: string | null, explicitAccount?: string): AuthoringPay {
  if (!route) return { pay: 'subscription', account: null, why: why ?? 'ordinary rule' };
  if (route.route === 'policy') return { pay: 'subscription', account: null, why: route.why };
  if (explicitAccount && (route.route === 'exhausted' || explicitAccount !== route.account)) return { pay: 'subscription', account: explicitAccount, why: `explicit ELANOUS_CODEX_ACCOUNT=${explicitAccount} wins over the authoring payment rule (${route.route === 'credit' ? `credit pin ${route.account}` : 'no credit account → ACP'})` };
  if (route.route === 'exhausted') return { pay: 'acp', account: null, why: route.why };
  return { pay: 'credit', account: route.account, why: route.why };
}

/** Live: role provider · llm-accounts decision (guardian levels ⊕ overrides) · credit grant expiries. Never throws. */
export async function authoringPayment(role: ModelRole, options: RoleStreamOptions = {}): Promise<AuthoringPay> {
  try {
    if (options.roleModelOverride) return authoringPayFromRoute(null, `explicit model pin ${options.roleModelOverride} — ordinary rule`);
    const { resolveRoleLlm } = await import('../../user-config.js');
    const provider = resolveRoleLlm(role, options.config ? { config: options.config } : {}).provider;
    if (provider !== 'openai-codex' && provider !== 'auto') return authoringPayFromRoute(null, `role ${role} runs on ${provider} — not codex`);
    const { llmAccountDecision, decideUsePayment } = await import('../resource-facts/llm-decide.js');
    const d = llmAccountDecision('authoring-llm');
    if (d.revision === null) return authoringPayFromRoute(null, 'no usable llm-accounts pack — ordinary rule');
    if (d.stateAt === null) return authoringPayFromRoute(null, 'no guardian level sample (window fullness unknown) — ordinary rule');
    const explicit = process.env.ELANOUS_CODEX_ACCOUNT?.trim() || undefined;
    if (explicit) return { pay: 'subscription', account: explicit, why: `explicit ELANOUS_CODEX_ACCOUNT=${explicit} wins over the authoring payment rule` };
    // A stale sample may still say L3 after a window reset — the pin would then spend the reopened window. Not fresh → ACP.
    const maxAge = loadAuthoringPolicy().paySampleMaxAgeMin;
    const ageMin = (Date.now() - Date.parse(d.stateAt)) / 60_000;
    if (!(ageMin <= maxAge)) return { pay: 'acp', account: null, why: `guardian level sample is ${Number.isFinite(ageMin) ? Math.round(ageMin) : '?'} min old (> ${maxAge}) — window fullness not trusted, no subscription` };
    let expiries: Record<string, string> = {};
    try {
      const { loadLlmPolicy } = await import('../../policy/llm-policy.js');
      const today = operatorDay(Date.now());
      for (const g of loadLlmPolicy().policy.credits.grants) if (g.expires >= today && (!expiries[g.account] || g.expires < expiries[g.account]!)) expiries = { ...expiries, [g.account]: g.expires };
    } catch { /* no grant dates — balance order */ }
    return authoringPayFromRoute(decideUsePayment(d, { provider: 'openai-codex', use: 'authoring', expiries }), null);
  } catch (error) {
    return { pay: 'subscription', account: null, why: `payment decision failed (${String((error as Error)?.message ?? error).slice(0, 200)}) — ordinary rule` };
  }
}

export interface AuthoringDeps extends AuthoringAcpDeps {
  readonly policy?: () => AuthoringPolicy;
  readonly primary?: (role: ModelRole, messages: LLMMessage[], onChunk: (delta: string, all: string) => void, options: RoleStreamOptions) => Promise<string>;
  /** How this call pays (default = authoringPayment · in a test run without it: the ordinary rule, nothing recorded). */
  readonly payment?: (role: ModelRole, options: RoleStreamOptions) => AuthoringPay | Promise<AuthoringPay>;
  readonly recordPay?: (row: AuthoringPayRow) => void;
}

/** streamRoleLlm for authoring: the primary role path first; when it throws (and the caller did not abort), each ACP fallback in
 *  policy order. The caller's own error handling sees the last error when every one fails. */
export async function streamAuthoringLlm(
  role: ModelRole,
  messages: LLMMessage[],
  onChunk: (delta: string, all: string) => void,
  options: RoleStreamOptions = {},
  deps: AuthoringDeps = {},
): Promise<string> {
  const primary = deps.primary ?? (async (r, m, c, o) => (await import('../../llm/role-stream.js')).streamRoleLlm(r, m, c, o));
  // ROLE-MODEL-TIERS-MIX (CEO 12-01 18:3x): with the codex subscription the primary runs pinned to the roles.yaml author model
  // (sol · on the subscription — a model pin is the ordinary payment rule) · an explicit caller pin wins.
  try {
    const pol0 = deps.policy ? deps.policy() : process.env.NODE_ENV === 'test' ? null : loadAuthoringPolicy();
    if (pol0?.primary === 'codex' && pol0.codexModel && !options.roleModelOverride) options = { ...options, roleModelOverride: pol0.codexModel };
  } catch { /* the policy error surfaces below */ }
  const phase0 = (options as { usagePhase?: string }).usagePhase ?? null;
  const pay = deps.payment ? await deps.payment(role, options) : process.env.NODE_ENV === 'test' ? null : await authoringPayment(role, options);
  // One `pay` line per call, written with the route that actually answered (a failed credit primary → acp).
  const note = (route: AuthoringPayRoute, account: string | null, why: string): void => {
    if (!pay) return;
    debug.log('authoring-llm', 'pay', { pay: route, account, role, phase: phase0, why: why.slice(0, 400) }, { level: 'info' });
    (deps.recordPay ?? recordAuthoringPay)({ at: new Date().toISOString(), pay: route, account, role, phase: phase0 });
  };
  try {
    // TERRA-OP-ONLY: primary acp → straight to the ACP fallbacks (no codex role-path call · no pay probe).
    let acpOnly = false;
    const polOf = deps.policy ?? (process.env.NODE_ENV === 'test' ? null : loadAuthoringPolicy);
    try { acpOnly = polOf ? polOf().primary === 'acp' : false; } catch { acpOnly = false; }
    if (acpOnly) throw new Error('authoring-llm: policy primary acp — the ACP fallbacks only');
    // credits_first and no account can pay with credits now → straight to the ACP fallbacks (never a subscription window).
    if (pay?.pay === 'acp') throw new Error(`authoring-llm: codex credits unavailable for authoring — ${pay.why}`);
    if (pay?.pay === 'credit' && pay.account) {
      const account = pay.account;
      const text = await withCodexAccountOverride(account, () => primary(role, messages, onChunk, options));
      note('credit', account, pay.why);
      return text;
    }
    const text = await primary(role, messages, onChunk, options);
    if (pay) note(pay.pay, pay.account, pay.why);
    return text;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return streamAuthoringAcpFallback(role, messages, onChunk, options, error, deps, (fallback) => {
      note('acp', null, `${pay?.why ?? 'primary failed'} → ${fallback.acpBackend}/${fallback.model}`);
    });
  }
}

/** Use the policy's text-only ACP chain after the caller's primary has failed. */
export async function streamAuthoringAcpFallback(
  role: ModelRole,
  messages: LLMMessage[],
  onChunk: (delta: string, all: string) => void,
  options: RoleStreamOptions,
  primaryError: unknown,
  deps: Pick<AuthoringDeps, 'policy' | keyof AuthoringAcpDeps> = {},
  onResolved?: (fallback: AuthoringFallback) => void,
): Promise<string> {
  // Tests may inject an ACP transport.
  if (options.signal?.aborted || (process.env.NODE_ENV === 'test' && !deps.runTurn)) throw primaryError;
  let policy: AuthoringPolicy;
  try { policy = (deps.policy ?? loadAuthoringPolicy)(); } catch { throw primaryError; }
  const phase = options.usagePhase;
  debug.log('authoring-llm', 'primary-failed', { role, phase: phase ?? null, message: String((primaryError as Error)?.message ?? primaryError).slice(0, 400), fallbacks: policy.fallback.map((f) => `${f.acpBackend}/${f.model}`) }, { level: 'warn' });
  let last: unknown = primaryError;
  const prompt = authoringPrompt(messages, options);
  for (const fallback of policy.fallback) {
    if (options.signal?.aborted) break;
    try {
      const text = await runAuthoringAcp({ fallback, prompt, timeoutMs: policy.acpTimeoutSec * 1000, ...(phase ? { usagePhase: phase } : {}) }, deps);
      onResolved?.(fallback);
      onChunk(text, text);
      return text;
    } catch (error) { last = error; }
  }
  throw last;
}
