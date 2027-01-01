import { redactSecretText } from '../../debug/log.js';

function safeErrorText(text: string): string {
  return redactSecretText(text
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\|$)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')).trim();
}

/** A failed turn's public receipt and the next useful action. */
export function nextTuiErrorCard(
  error: string,
  authFailureKind?: 'codex-auth-missing' | 'codex-auth-failed' | 'codex-owner-auth-failed' | 'glm-auth-missing' | 'llm-unset' | 'codex-headquarters-unconfirmed',
  locale: 'ko' | 'en' = 'en',
): string[] {
  // The one failure every new person can meet, before anything is connected: said in their language.
  if (authFailureKind === 'llm-unset' && locale === 'ko') {
    return ['✘ 아직 연결된 AI 가 없습니다.', '  Ctrl+Q 로 나가서 `elanous onboarding sign-in` 을 입력하면 ChatGPT, Claude, Google 구독으로 연결합니다 (API 키는 `elanous setup keys`). 다시 와서 ↑ 를 누르면 쓴 말이 그대로 있습니다.'];
  }
  const authDetails = {
    'codex-auth-missing': 'Codex authentication is not ready.',
    'codex-auth-failed': 'Codex authentication failed.',
    'codex-owner-auth-failed': 'Codex authentication failed on the owner host (refresh and account fallback both failed).',
    'glm-auth-missing': 'GLM authentication is not ready.',
    'llm-unset': 'No LLM is set up yet.',
    'codex-headquarters-unconfirmed': error.trim(),
  } as const;
  const safe = safeErrorText(error);
  const detail = authFailureKind ? authDetails[authFailureKind] :
    safe.replace(/^요청을 처리하지 못했습니다\.(?=\s*\(|$)/u, 'Could not process the request.') || 'No error detail';
  return [
    `✘ ${detail}`,
    authFailureKind === 'llm-unset' ? '  Next: run `elanous onboarding sign-in` (ChatGPT · Claude · Google subscription, no API key) or `elanous setup keys` → ↑ recall input → Enter resend'
      : authFailureKind === 'codex-headquarters-unconfirmed' ? '  ↑ recall input → Enter resend in a minute · or choose another subscription with /provider'
      : authFailureKind ? '  Check /provider · renew auth → ↑ recall input → Enter resend'
      : '  ↑ recall input → Enter resend · check /provider · /resume to continue',
  ];
}

/** NEXT-TUI-UX-ERROR-CARD: a short, secret-free cause label so a provider failure, a cut stream and a timeout do
 *  not all read as «요청을 처리하지 못했습니다». Matches only the error's class of wording; the raw text is never shown. */
/** Every label {@link classifyTurnFailure} can return (NEXT-TUI-FEATURE-COMPLETE ② · a reloaded failure may keep only these). */
export const TURN_FAILURE_CAUSE_LABELS: readonly string[] = [
  'Authentication was denied', 'Rate limit exceeded or provider overloaded', 'Provider server error',
  'No response; timed out', 'Response stream was cut', 'Network connection failed',
  'A tool schema was rejected by the provider',
  'No config yet — run `elanous` once interactively before using the Next TUI REPL.',
];

export function classifyTurnFailure(error: string | undefined): string | null {
  // Only the exact, fixed child diagnostic may cross the public boundary; arbitrary stderr can contain secrets.
  if (error === 'No config yet — run `elanous` once interactively before using the Next TUI REPL.') {
    return 'No config yet — run `elanous` once interactively before using the Next TUI REPL.';
  }
  const text = (error ?? '').toLowerCase();
  if (!text) return null;
  if (/tool schema has unsupported top-level composition|tool-schema-rejected/.test(text)) return 'A tool schema was rejected by the provider';
  // TUI-MODEL-SWITCH-EASY: Gemini answers a bad key with HTTP 400 «API key not valid» (live 12-14 · `/provider use gemini`).
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid[ _-]?api[ _-]?key|api[ _-]?key (?:is )?(?:not valid|invalid|expired)|authentication/.test(text)) return 'Authentication was denied';
  if (/\b429\b|rate[ _-]?limit|too many requests|quota|overloaded|\b529\b|한도|usage limit|subscription limit|limit reached|resource_exhausted/.test(text)) return 'Rate limit exceeded or provider overloaded';
  if (/\b50[0234]\b|bad gateway|service unavailable|gateway time-?out|internal server error/.test(text)) return 'Provider server error';
  if (/idle|timed? ?out|timeout|etimedout|시간 ?초과|stalled/.test(text)) return 'No response; timed out';
  if (/econnreset|socket hang up|premature close|terminated|stream (?:ended|closed|error)|aborted|스트림/.test(text)) return 'Response stream was cut';
  if (/enotfound|econnrefused|eai_again|fetch failed|network|offline|연결 ?실패/.test(text)) return 'Network connection failed';
  return null;
}
