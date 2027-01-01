import { hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { refusedByHeadquarters } from '../oauth/headquarters-refusal.js';
import type { UserConfig } from '../user-config/schema.js';

type Reason = 'missing-file' | 'expired' | 'other';
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export type NextTuiAuthFailureKind = 'codex-auth-missing' | 'codex-auth-failed' | 'codex-owner-auth-failed' | 'glm-auth-missing' | 'llm-unset' | 'codex-headquarters-unconfirmed';
/** Public, fixed text per kind — never provider error text or credential values. */
export const NEXT_TUI_AUTH_FAILURE_TEXT: Readonly<Record<NextTuiAuthFailureKind, string>> = {
  'codex-auth-missing': 'Codex 인증이 준비되지 않았습니다. 주인 호스트에서 접근 미러를 갱신하세요.',
  'codex-auth-failed': 'Codex 인증에 실패했습니다. eln login openai-codex를 확인하세요.',
  // CODEX-OWNER-SELF-REFRESH — the owner host is the mirror source: it never tells itself to «refresh the mirror».
  'codex-owner-auth-failed': 'Codex 인증 실패(주인 호스트): 자체 갱신과 다른 계정 전환이 모두 실패했습니다. eln provider codex account list 로 계정을 확인하세요.',
  // Same text as ZAI_CREDENTIAL_MISSING_REASON (src/llm/zai-coding-plan.ts) — kept literal so the TUI core
  // import graph does not load the Z.ai provider module; the focused test pins the two equal.
  'glm-auth-missing': 'GLM 자격 없음: ZAI Coding Plan 키(~/.cache/zai_api_key 또는 ZAI_API_KEY)를 찾지 못했습니다',
  // DEMO-ONBOARD-EN-COPY — a new machine with no provider must name the next step, not end in a bare failure.
  'llm-unset': 'No LLM is set up yet. Run `elanous onboarding sign-in` to use your ChatGPT, Claude or Google subscription (no API key), or add an API key with `elanous setup keys`, then resend.',
  // The error says it with its reason (oauth/codex.ts CodexHeadquartersUnconfirmedError) and is shown as it is; this stands in when only the kind was kept.
  'codex-headquarters-unconfirmed': 'This computer could not confirm that it is headquarters, so it does not use the Codex subscription for now. It asks again within a minute.',
};
/** Only these preflights may create a public auth failure. */
export class NextTuiAuthError extends Error {
  /** `detail` is built only from account names and reason codes (`codexOwnerRecoveryDetail`) — never provider text. */
  constructor(readonly kind: NextTuiAuthFailureKind, readonly detail?: string) {
    super(detail ? `${NEXT_TUI_AUTH_FAILURE_TEXT[kind]} (${detail})` : NEXT_TUI_AUTH_FAILURE_TEXT[kind]);
    this.name = 'NextTuiAuthError';
  }
}

/** The fixed auth failure kind whose public text starts `text`, else undefined. Exact prefix of a fixed literal — the
 * autopilot uses it to tell an auth loop (repair) from a work failure (back-off); no provider text is matched. */
export function nextTuiAuthFailureKindOf(text: string | undefined): NextTuiAuthFailureKind | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  for (const [kind, fixed] of Object.entries(NEXT_TUI_AUTH_FAILURE_TEXT) as Array<[NextTuiAuthFailureKind, string]>) {
    if (trimmed === fixed || trimmed.startsWith(`${fixed} (`)) return kind;
  }
  return undefined;
}

/** DEMO-ONBOARD-EN-COPY — provider `auto` with no usable route (no login, no key, no local server) used to end the
 * first chat in a 0s generic failure. Judge with the same route selector the runtime uses (presence only) and name
 * the next step before the child starts. A judge that throws never blocks the turn. */
export function preflightNextTuiLlmRoute(provider: string | undefined, usable: () => boolean): void {
  if (provider !== 'auto') return;
  let ok = true;
  try { ok = usable(); } catch { ok = true; }
  if (!ok) throw new NextTuiAuthError('llm-unset');
}

/** TUI-GLM-PROVIDER-USES-ZAI-CODING-PLAN — a glm turn with no Z.ai Coding Plan key used to end in 0s
 * as a generic failure. Judge with the production resolver (key cache → ZAI_API_KEY; presence only)
 * and surface the reason before the child starts. */
export function preflightNextTuiGlmAuth(provider: string | undefined, available: () => boolean): void {
  if (provider !== 'glm') return;
  if (!available()) throw new NextTuiAuthError('glm-auth-missing');
}

export function classifyNextAuthFailure(error: unknown): Reason {
  // CODEX-OWNER-SELF-REFRESH — a programming error is not an auth state. 12-03 gcp1: a store entry without `tokens`
  // threw «undefined is not an object (evaluating 'state.tokens.expiresAt')», the word «expires» matched, and three
  // seats showed «refresh the mirror» for 2 h on the owner host itself.
  if (error instanceof TypeError || error instanceof ReferenceError) return 'other';
  const message = error instanceof Error ? error.message : String(error);
  if (/reason=missing-file|mirror.*(?:missing|absent)/i.test(message)) return 'missing-file';
  if (/reason=expiry|\bexpired\b|\bexpires\b/i.test(message)) return 'expired';
  return 'other';
}

/** The owner validates its own lease and sends access-only credentials. This
 * seat never reads or transports a refresh token. One bounded request only. */
export function requestOwnerMirrorOnce(config: UserConfig): boolean {
  const owner = config.llm.codexTokenOwnerHost?.trim();
  const target = config.hq?.hostName?.trim() || hostname();
  if (!owner || !HOST.test(owner) || !HOST.test(target) || owner === target) return false;
  const result = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=1', owner,
    `~/.local/share/elanous/bin/eln codex mirror push ${target}`],
  { timeout: 1_500, encoding: 'utf8', stdio: 'ignore' });
  return result.status === 0;
}

/** Result of the owner host's own recovery (`recoverCodexAuthOnOwner`). `detail` holds names and reason codes only. */
export type CodexOwnerRecovery =
  | { ok: true; account: string; via: 'refreshed' | 'fallback'; from?: string }
  | { ok: false; detail: string };

export async function preflightNextTuiAuth(
  config: UserConfig,
  deps: {
    load: () => Promise<unknown>;
    request: () => boolean;
    observe?: (reason: Reason, requested: boolean) => void;
    /** Present only on the Codex token owner host: it refreshes locally and rotates accounts instead of asking
     * itself for a mirror (CODEX-OWNER-SELF-REFRESH). */
    owner?: { recover: (reason: Reason) => Promise<CodexOwnerRecovery>; observe?: (result: CodexOwnerRecovery, reason: Reason) => void };
  },
): Promise<void> {
  if (config.llm.provider !== 'openai-codex') return;
  try {
    if (await deps.load()) return;
    throw new Error('Codex auth absent');
  } catch (error) {
    if (refusedByHeadquarters(error)) throw error;   // no account is at fault: the person reads that sentence, no account is tried or marked
    const reason = classifyNextAuthFailure(error);
    if (deps.owner) {
      let result: CodexOwnerRecovery;
      try { result = await deps.owner.recover(reason); }
      catch (failed) { if (refusedByHeadquarters(failed)) throw failed; result = { ok: false, detail: 'recover:other' }; }
      try { deps.owner.observe?.(result, reason); } catch { /* observation cannot block the turn */ }
      if (result.ok) return;
      throw new NextTuiAuthError('codex-owner-auth-failed', result.detail);
    }
    const requested = (reason === 'missing-file' || reason === 'expired') && deps.request();
    deps.observe?.(reason, requested);
    if (requested) {
      try { if (await deps.load()) return; } catch { /* show one safe recovery line */ }
    }
    throw new NextTuiAuthError(reason === 'missing-file' || reason === 'expired'
      ? 'codex-auth-missing' : 'codex-auth-failed');
  }
}
