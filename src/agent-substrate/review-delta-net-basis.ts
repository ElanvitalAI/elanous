/**
 * REVIEW-INPUT-SLIM-ROOT (대표 12-19 08:2x «리뷰 입력을 작게 하는 근본 정리 · 델타 리뷰 포함») — CORE.
 *
 * 델타 리뷰의 판정 기준은 «main 대비 PR 순변경»이다. 직전 head 대비 diff(interdiff)는 «이번 라운드에 바뀐 곳 안내»일 뿐이다.
 *  (b) interdiff 의 삭제 줄이 main(merge-base)에 없던 줄이면 = 이전 라운드 PR 코드 철회의 «단서» — 판정은 main 대비 동작으로
 *      (main 줄을 고친 뒤 지운 경우는 회귀일 수 있다 · 리뷰 #48155 r1 must 2).
 *      실측 함정 156: #48123 r1d · #48137 r1h 가 지난 라운드 코드를 뺀 «제거»를 회귀로 판정했다(main 엔 없던 코드).
 *  (c) 이월 must 가 가리키는 코드 이름이 직전 리뷰 head 의 PR 순변경 «추가 줄»에는 있었고 지금 head 의 순변경에는 없으면
 *      그 지적의 대상 코드가 PR 에서 빠졌을 수 있다(«scope-removed» 단서) — 이름 변경·이동과 구별할 수 없으므로 자동 제외하지 않고
 *      단서로 리뷰어에게 준다(리뷰 #48155 r1 must 1).
 *      실측 함정 161: CORE/EDGE 분할·수리 뒤에도 «기존 실패 미해소»로 남았다.
 * 모두 순수 함수 — git 읽기는 호출부(self-review-cli)가 한다.
 */

/** 너무 흔해서 «같은 줄» 근거가 못 되는 줄(괄호·빈 줄·짧은 토큰)은 철회 판정에서 뺀다. */
const TRIVIAL_LINE = /^[\s{}()[\];,]*$/;
const MIN_SIGNIFICANT_CHARS = 4; // not-policy: syntactic token-length filter for trivial diff lines

export interface DeltaWithdrawal {
  file: string;
  /** interdiff 에서 지운 의미 있는 줄 수. */
  removed: number;
  /** 그중 main(merge-base) 파일에 없는 줄 수 = 이전 라운드 PR 코드의 철회. */
  withdrawn: number;
}

function significant(line: string): boolean {
  const t = line.trim();
  return t.length >= MIN_SIGNIFICANT_CHARS && !TRIVIAL_LINE.test(t);
}

/** `diff --git a/x b/x` 블록별 (파일 · 삭제 줄). 이름 바뀜은 a 쪽(지운 쪽) 경로로 센다. */
export function removedLinesByFile(diff: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let file: string | undefined;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      file = m ? m[1] : undefined;
      inHunk = false;
      continue;
    }
    if (line.startsWith('@@')) { inHunk = true; continue; }
    if (!inHunk || !file) continue;
    if (line.startsWith('-') && !line.startsWith('--- ')) {
      const body = line.slice(1);
      if (!significant(body)) continue;
      const rows = out.get(file) ?? [];
      rows.push(body.trim());
      out.set(file, rows);
    }
  }
  return out;
}

/**
 * interdiff 의 삭제 줄을 main(merge-base) 파일과 대조한다.
 * `mainFile(path)` = merge-base 의 파일 본문 · 파일이 main 에 없으면 `null` · 읽지 못하면 `undefined`(그 파일은 판정 안 함).
 */
export function deltaWithdrawals(deltaDiff: string, mainFile: (path: string) => string | null | undefined): DeltaWithdrawal[] {
  const rows: DeltaWithdrawal[] = [];
  for (const [file, removed] of removedLinesByFile(deltaDiff)) {
    const text = mainFile(file);
    if (text === undefined) continue;
    const mainLines = new Set((text ?? '').split('\n').map(l => l.trim()).filter(Boolean));
    const withdrawn = removed.filter(line => !mainLines.has(line)).length;
    if (withdrawn > 0) rows.push({ file, removed: removed.length, withdrawn });
  }
  return rows;
}

/** 델타 프롬프트에 싣는 «판정 기준» 규칙 — 직전 head 대비 diff 는 안내, 회귀 판정은 main 대비 동작. */
export const DELTA_NET_BASIS_RULE = [
  '판정 기준 = main 대비 PR 순변경이다. 아래 diff 는 직전 리뷰 head 대비 «이번 라운드 바뀐 곳 안내»다.',
  '이 diff 에서 지운 줄이 main 에 없던 줄이면 이전 라운드에 이 PR 이 넣은 코드를 거둔 것(범위 축소)일 수 있다 — 단서일 뿐이다.',
  '«지웠다» 는 사실만으로 회귀라 하지 말고, main 에 있던 동작이 이 PR 의 지금 head 에서 깨졌는지로 판정한다',
  '(main 의 줄을 고친 뒤 그 고친 줄을 지운 경우처럼 main 동작이 사라졌으면 회귀다).',
].join(' ');

/** 측정한 철회 단서를 프롬프트 줄로. 없으면 빈 목록. */
export function renderDeltaWithdrawals(rows: readonly DeltaWithdrawal[], maxFiles = 12): string[] {
  if (!rows.length) return [];
  const shown = rows.slice(0, maxFiles).map(r => r.withdrawn === r.removed
    ? `- ${r.file}: 지운 ${r.removed}줄 모두 main 에 없음 (철회 단서 · main 대비 동작으로 판정)`
    : `- ${r.file}: 지운 ${r.removed}줄 중 ${r.withdrawn}줄은 main 에 없음 (철회 단서 · main 대비 동작으로 판정)`);
  if (rows.length > maxFiles) shown.push(`- … 외 ${rows.length - maxFiles}개 파일`);
  return ['이번 라운드 삭제 중 main 에 없던 줄(측정값 · merge-base 대조 · 판정 아님):', ...shown];
}

const FILE_NAME = /^[\w.-]+\.(?:[cm]?[jt]sx?|json|ya?ml|md|sh|py|rs|go|css|html|toml|tsv|jsonl|ps1)(?::\d+)*$/i;

/** 지적 문장의 백틱 안 «코드 이름»(경로가 아닌 식별자). `a.b()` → `b`. 4자 미만은 버린다. */
export function findingCodeTokens(finding: string): string[] {
  const tokens = new Set<string>();
  for (const [, raw] of finding.matchAll(/`([^`\n]{1,120})`/g)) {
    const span = raw!.trim();
    if (span.includes('/') || FILE_NAME.test(span)) continue; // 경로 · 파일명
    const m = /^(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)(?:\(\))?$/.exec(span);
    if (m && m[1]!.length >= MIN_SIGNIFICANT_CHARS) tokens.add(m[1]!);
  }
  return [...tokens];
}

/** diff 의 추가 줄(`+`)만 이은 글. */
export function addedLinesText(diff: string): string {
  return diff.split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++ ')).map(l => l.slice(1)).join('\n');
}

const containsToken = (text: string, token: string): boolean =>
  new RegExp(`(?<![\\w$])${token.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);

/**
 * (c) 이월 must 가 가리킨 코드 이름 중 «직전 리뷰 head 의 순변경 추가 줄에는 있었고 지금 head 의 추가 줄에는 없는» 것.
 * 단서일 뿐 — 이름 변경·이동도 같은 모양이므로 지적은 목록에 남고 리뷰어가 판정한다.
 */
export function scopeRemovedTokens(finding: string, priorNetDiff: string, currentNetDiff: string): string[] {
  const before = addedLinesText(priorNetDiff);
  const now = addedLinesText(currentNetDiff);
  const owned = findingCodeTokens(finding).filter(token => containsToken(before, token));
  return owned.length && owned.every(token => !containsToken(now, token)) ? owned : [];
}

export interface ScopeClue {
  /** 직전 리뷰 head 의 순변경 추가 줄엔 있었고 지금은 없는 코드 이름. */
  names: string[];
  /** 직전 리뷰 head 에선 PR 이 고쳤고 지금은 고치지 않는 인용 파일(이동·되돌림·분할). */
  files: string[];
  /** 직전 리뷰 head 의 순변경을 읽지 못함 — 파일 단서는 «지금 PR 이 고치지 않는 인용 파일» 만으로 낸다. */
  unmeasured?: boolean;
}

/** 이월 지적 옆에 붙는 단서 한 줄(없으면 빈 글). 판정은 리뷰어가 한다. */
export function renderScopeClue(clue: ScopeClue | undefined): string {
  if (!clue || clue.names.length + clue.files.length === 0) return '';
  const quote = (xs: readonly string[]) => xs.map(x => `\`${x}\``).join(', ');
  const parts = [
    ...(clue.names.length ? [`지적 대상 ${quote(clue.names)} 가 지금 head 의 PR 추가 줄에 없음`] : []),
    ...(clue.files.length ? [clue.unmeasured
      ? `인용 파일 ${quote(clue.files)} 를 지금 head 의 PR 이 고치지 않음(직전 head 의 PR 파일 목록 미측정)`
      : `인용 파일 ${quote(clue.files)} 를 지금 head 의 PR 이 더는 고치지 않음`] : []),
  ];
  return ` [단서: ${parts.join(' · ')} — 대상 코드가 PR 에서 실제로 빠졌으면 FIXED | scope-removed: <근거>, 이름만 바뀌었거나 다른 곳(다른 파일 포함)으로 옮겨져 결함이 남았으면 OPEN]`;
}
