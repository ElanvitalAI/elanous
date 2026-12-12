// CLASS-RELAY-REVOKE-FEEDBACK (P0 · 12-12 multi-client onboarding run) — when the instructor withdraws a class code, the class
// day ends or a seat's share is used up, the student's chat showed «응답 오류» and, folded, the provider's raw words
// («openrouter HTTP 401», «User not found.», «Key limit exceeded … <workspace key URL>») while the AI hub kept «✓ via code».
// Here: a chat turn that failed the way a switched-off class key fails asks the relay about this device's class seats; a seat
// that ended (withdrawn · expired · spent) is cleared from the device (Codex config ⊕ env ⊕ the brain's vault key ⊕ the seat
// record — `releaseClassSeat`, the same door as `eln grant release`) and the turn answers with one plain sentence instead.
// The hub reads the seat file, so its «✓ via code» row goes with the seat.
import { readSeats, seatBadge, type SeatEntry } from './client.js';

export type ClassEnded = 'withdrawn' | 'expired' | 'spent';
export type ClassLocale = 'en' | 'ko';
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const TEXT: Readonly<Record<ClassLocale, Readonly<Record<ClassEnded, string>> & { tail: string; kept: string }>> = {
  en: {
    withdrawn: 'Your instructor ended this class session ({from}).',
    expired: 'This class session is over ({from}).',
    spent: 'You have used all of this class\'s AI credit ({from}).',
    tail: 'The class AI connection was removed from this device. To continue, enter a new code from your instructor in Settings › Connections & codes, or connect your own AI.',
    kept: 'To continue, enter a new code from your instructor in Settings › Connections & codes (remove the old one there), or connect your own AI.',
  },
  ko: {
    withdrawn: '강사가 이 수업 세션을 종료했습니다({from}).',
    expired: '이 수업 세션 시간이 끝났습니다({from}).',
    spent: '이 수업의 AI 크레딧을 모두 사용했습니다({from}).',
    tail: '이 기기의 수업 AI 연결을 정리했습니다. 계속하려면 강사에게 새 코드를 받아 설정 › Connections & codes 에 입력하거나, 내 AI 를 연결하세요.',
    kept: '계속하려면 강사에게 새 코드를 받아 설정 › Connections & codes 에 입력하거나(이전 코드는 그곳에서 제거), 내 AI 를 연결하세요.',
  },
};

/** The class name as the notice shows it: no link, no line break, short (an instructor's label is free text). */
function className(from: string): string {
  const name = from.replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, '').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  return name || 'class';
}

/** The one sentence a student reads — no provider words, no key, no link. `cleared` = the device was really cleaned up
 *  (a clean-up that failed never claims it did — it points at the place to remove the code instead). */
export function classEndedNotice(locale: ClassLocale, ended: ClassEnded, from: string, cleared = true): string {
  const t = TEXT[locale];
  return `${t[ended].replace('{from}', className(from))} ${cleared ? t.tail : t.kept}`;
}

/** Accept-Language → the notice language (Korean when it leads, English otherwise). */
export function classLocale(acceptLanguage: string | null | undefined): ClassLocale {
  return /^\s*ko(\b|[_-])/i.test(acceptLanguage ?? '') ? 'ko' : 'en';
}

/** The notice language for a chat turn: Hangul in the person's own words → ko; else LANG; else the machine's locale (a Korean
 *  Windows has no LANG — Intl gives «ko-KR»). Returned as a locale tag for classLocale. */
export function classNoticeLocale(said: string, env: { readonly [name: string]: string | undefined }, machineLocale: string | undefined): string | null {
  if (/[\uac00-\ud7a3]/.test(said)) return 'ko';
  return env['LANG'] || machineLocale || null;
}

/** A failed turn that may be a switched-off class key: the provider refused the key (401/402/403) or named its limit. */
export function looksLikeCreditRefusal(message: string | null | undefined): boolean {
  const m = message ?? '';
  return /\b(401|402|403)\b/.test(m) || /auth_rejected|unauthori[sz]ed|user not found|key limit|limit exceeded|insufficient credits/i.test(m);
}

export interface EndedSeat { readonly grant: string; readonly from: string; readonly ended: ClassEnded; readonly cleared: boolean }

/** Ask the relay about each class seat on this device; clear every seat that ended. Never throws (a relay that cannot be
 *  reached says nothing — the seat stays, the turn keeps its own error). */
export async function settleEndedClassSeats(deps: {
  seatsPath: string;
  /** clear one seat from this device (given the same time-capped fetch) — true only when it was really cleared */
  release: (grant: string, fetch: Fetch) => Promise<boolean>;
  fetch?: Fetch;
  now?: () => Date;
  timeoutMs?: number;
  /** the refusal's own words — when they name a provider, only class seats of that provider are asked (an unrelated key's 401
   *  next to an old ended class seat keeps its own error) */
  failure?: string;
}): Promise<EndedSeat[]> {
  let seats: SeatEntry[];
  try { seats = readSeats(deps.seatsPath).filter((s) => s.llm || (s.benefit && s.benefit.kind === 'provider-credential')); } catch { return []; }
  const named: string[] = [...((deps.failure ?? '').toLowerCase().match(/openrouter|openai|anthropic|gemini|codex|grok|glm|claude/g) ?? [])];
  if (named.length) seats = seats.filter((s) => !s.llm || named.includes(s.llm.provider.toLowerCase()) || named.some((n) => s.llm!.provider.toLowerCase().includes(n)));
  const out: EndedSeat[] = [];
  const timeoutMs = deps.timeoutMs ?? 6000;
  const fetchWithin: Fetch = (url, init) => (deps.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  // seats are asked at once (one time cap for the turn, not one per seat)
  const found = await Promise.all(seats.map(async (seat): Promise<{ seat: SeatEntry; ended: ClassEnded } | null> => {
    const b = await seatBadge(seat, fetchWithin, deps.now).catch(() => null);
    if (!b) return null;
    let ended: ClassEnded | null = null;
    if (!b.ok) ended = b.code === 'unknown-seat' ? 'withdrawn' : null; // the relay no longer knows this seat
    else {
      const badge = b.badge as { ended?: 'withdrawn' | 'expired'; leftMicros?: number };
      ended = badge.ended ?? (badge.leftMicros === 0 ? 'spent' : null);
    }
    return ended ? { seat, ended } : null;
  }));
  // releases share one seat file — one at a time, in seat order, after the reads
  for (const f of found) {
    if (!f) continue;
    const cleared = await deps.release(f.seat.grant, fetchWithin).catch(() => false);
    out.push({ grant: f.seat.grant, from: f.seat.from, ended: f.ended, cleared });
  }
  return out;
}

/** The live wiring (daemon chat turn): a failed turn → the notice, or null to keep the turn's own outcome. */
export async function classCreditTurnNotice(failure: string | null | undefined, acceptLanguage: string | null | undefined): Promise<string | null> {
  if (!looksLikeCreditRefusal(failure)) return null;
  try {
    // a test that did not isolate its config dir never asks (or clears) this machine's real class seats
    if (process.env.NODE_ENV === 'test') {
      const { getElanousConfigDirOverride } = await import('../../elanous-config-dir.js');
      if (!getElanousConfigDirOverride()) return null;
    }
    const { seatsFile } = await import('./client.js');
    const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
    const seatsPath = seatsFile(effectiveInstanceRoot());
    const { releaseClassSeat, localCodexDeps } = await import('./cli.js');
    const ended = await settleEndedClassSeats({
      seatsPath,
      release: async (grant, fetchWithin) => (await releaseClassSeat({ seatsPath, codexDeps: localCodexDeps(), grant, fetch: fetchWithin })).ok,
      ...(failure ? { failure } : {}),
    });
    const first = ended[0];
    return first ? classEndedNotice(classLocale(acceptLanguage), first.ended, first.from, ended.every((e) => e.cleared)) : null;
  } catch { return null; }
}
