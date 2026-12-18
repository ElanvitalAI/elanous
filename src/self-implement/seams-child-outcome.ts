/** Child boot diagnostics and artifact-free completion classification. */
/** 자식이 던진 **거부 메시지 원문**. 이 문구는 `onboarding.ts` 가 throw 하는 것이라 변별적이다. */
const ONBOARDING_REFUSAL_RE = /온보딩 마법사는 자율 컨텍스트/;
/** 러너/노드가 낸 오류 줄만. ⛔ 본문 아무 데나 낱말이 있는 것으로는 진단이 아니다. */
const ERROR_LINE_RE = /^error:\s/i;
/** ⚠️ 휴리스틱 — 거부 메시지 없이 위저드 배너만 보이는 경우. 진단보다 약하다. */
const BOOT_WIZARD_MARKER_RE = /No config yet/;

/** **확정 진단**(자식이 실제로 거부를 던졌다)만 뽑는다. 없으면 `undefined`. */
function explicitBootDiagnostic(lines: readonly string[]): string | undefined {
  // ⛔ `provisionDerivedUniverse` 라는 **낱말만** 있는 평범한 문장은 진단이 아니다(리뷰 must-fix).
  //    거부 원문이거나, **오류 줄 머리**에서 그 낱말이 나올 때만 진단으로 본다.
  return lines.find((line) => ONBOARDING_REFUSAL_RE.test(line)
    || (ERROR_LINE_RE.test(line) && /provisionDerivedUniverse/.test(line)));
}

/**
 * 부팅 실패 사유를 올릴까 — ⭐ **확정 진단과 휴리스틱을 가른다**(리뷰 should-fix).
 *
 * ⭐ **확정 진단이 있으면 무조건 올린다** — 자식이 거부를 던졌다는 사실은 `changed`·`toolCalls` 와
 *    무관하게 참이고, 그것을 휴리스틱 뒤에 숨기면 정작 필요한 경우를 놓친다.
 * ⚠️ **위저드 마커만 있을 때는** 변경 0 · 툴콜 0 이라는 정황이 함께 서야 한다(약한 신호이므로).
 * ⛔ **exit code 는 어느 쪽에서도 조건이 아니다** — 진단을 남기고 정상 종료하는 자식이 있으면
 *    사유가 다시 뭉개진다.
 */
export function resolveBootFailureReason(transcript: string, changed: boolean, toolCalls: number): string | undefined {
  const lines = transcript.split('\n').map((line) => line.trim()).filter(Boolean);
  const explicit = explicitBootDiagnostic(lines);
  if (explicit) return explicit.slice(0, 1000);
  if (changed || toolCalls > 0) return undefined;
  return lines.find((line) => BOOT_WIZARD_MARKER_RE.test(line))?.slice(0, 1000);
}

export type SelfImplementCompletionDisposition = 'completed-without-changes';

/** 완료 마커와 실제 작업을 확인했지만 artifact가 없는 경우를 부팅 실패와 구분한다. */
export function resolveCompletionDisposition(input: {
  timedOut: boolean;
  reachedCompletion: boolean;
  toolCalls: number;
  changed: boolean;
}): SelfImplementCompletionDisposition | undefined {
  return !input.timedOut && input.reachedCompletion && input.toolCalls > 0 && !input.changed
    ? 'completed-without-changes'
    : undefined;
}
