import { extractVerbatimOriginalAsk } from './goal-author.js';
import { declaredNewFilePaths } from './goal-new-paths.js';
import { targetScopedGoalText } from './goal-text-path-scope.js';

/**
 * ⭐ 자식이 실제로 바꾼 파일 중, 골이 선언한 대상 밖에 있는 것을 센다.
 *
 * ⛔ 원장의 경로별 `declared`/`traced`/`both` 와 혼동하지 않는다 — 그 값은 골 문서의
 *   다른 절에서 온 것이고, 이 관측은 `collectRunFacts` 가 모은 자식 변경만 쓴다.
 * ⛔ 막지 않는다. 세기만 한다. 대상 밖 편집이 필요한 경우가 있다.
 * ⛔ 선언을 못 읽으면 0 이 아니라 `unknown` 이다 — 못 읽은 것을 없음으로 접지 않는다.
 */
export const DECLARED_SCOPE_OUTSIDE_NAME_CAP = 6;

export type DeclaredScopeDiffStatus = 'known' | 'unknown' | 'unknown-changed-files';

export interface DeclaredScopeDiff {
  status: DeclaredScopeDiffStatus;
  outsideCount: number | null;
  outsideNames: readonly string[];
  nameCapReached: boolean;
  /**
   * ⭐⭐ ***선언했는데 «하나도 안 채워진» 대상 경로.***
   * ⛔ `outside` 의 «반대 방향»이다 — 그쪽은 「밖으로 샜나」, 이쪽은 「안을 «비웠나»」.
   * 🩸 2026-09-12 실측: A/B 네 판이 `docs/`·`TASK.md` 만 둔 채 ***「구현 완료 · gate 통과」***로 찍혔다.
   *    골은 `index.html`·`style.css` 를 «선언»했는데 ***그것을 보는 자가 «없었다».***
   */
  unmadeCount: number | null;
  unmadeNames: readonly string[];
  /**
   * ⭐⭐ ***선언 경로가 «몇 개였나».*** ⛔ 이것이 없으면 `unmadeCount>0` 을 「결함」으로 읽게 된다.
   * 🩸 [T] 지적(2026-09-12): 골의 `대상 경로:` 는 ***이미 있는 파일***을 자주 대고,
   *    한 조각이 그중 «하나»만 건드리는 것은 ***정상***이다.
   * ⇒ 🔑 찾는 신호는 `unmadeCount > 0` 이 «아니라» ***`unmadeCount === declaredCount`***(하나도 안 채웠다).
   */
  declaredCount: number | null;
}

export function declaredScopeDiffObservation(diff: DeclaredScopeDiff): Record<string, unknown> {
  return {
    declaredScopeDiffStatus: diff.status,
    declaredScopeOutsideCount: diff.outsideCount,
    declaredScopeOutsideNames: diff.outsideNames,
    declaredScopeOutsideNameCapReached: diff.nameCapReached,
    // ⛔ 「못 쟀다」(null)와 「0개」를 «다른 값»으로 낸다 — 앞 칸들과 같은 계약.
    declaredScopeUnmadeCount: diff.unmadeCount,
    declaredScopeUnmadeNames: diff.unmadeNames,
    declaredScopeDeclaredCount: diff.declaredCount,
  };
}

/**
 * 사람 표면에 낼 한 줄. ⛔ ***「하나도 안 만들었을 때만»*** 낸다 — 부분 달성은 다른 축이다.
 * ⛔ 「못 쟀다」(status!=='known')면 «조용하다» — 지어내지 않는다.
 */
export function declaredScopeUnmadeLine(diff: DeclaredScopeDiff): string | null {
  if (diff.status !== 'known') return null;
  if (diff.unmadeCount === null || diff.declaredCount === null) return null;
  if (diff.declaredCount === 0) return null;
  // ⛔⭐ ***「일부만 채웠다」는 «정상»이다*** — 조각이 선언 셋 중 하나만 건드리는 것은 흔하다([T] 2026-09-12).
  //    ⇒ 사람 줄은 ***「하나도 안 채웠을 때만»*** 낸다.
  if (diff.unmadeCount !== diff.declaredCount) return null;
  return `⚠️ 선언한 대상 ${diff.declaredCount}개를 «하나도» 안 만들었다 — ${diff.unmadeNames.join(' · ')}`;
}

export function normalizeDeclaredScopePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

export function changedFileIsInsideDeclaredTarget(changedFile: string, declaredPath: string): boolean {
  const file = normalizeDeclaredScopePath(changedFile);
  const target = normalizeDeclaredScopePath(declaredPath);
  if (!file || !target) return false;
  return file === target || file.startsWith(`${target}/`)
    || (target.endsWith('.ts') && !target.endsWith('.test.ts') && file === `${target.slice(0, -3)}.test.ts`)
    // SCOPE-LOCKFILE-PAIR — 선언한 package.json 을 고치면 같은 폴더의 bun.lock 이 따라 바뀐다(10-11 TSGO-TRIAL 이 bun.lock 하나로 보류).
    || ((target === 'package.json' || target.endsWith('/package.json')) && file === `${target.slice(0, -'package.json'.length)}bun.lock`);
}

function parseDeclaredTargetPathsFromAsk(askText: string): { readable: boolean; paths: readonly string[] } {
  const firstLine = askText.split(/\r?\n/).find((line) => line.trim() !== '');
  if (firstLine === undefined) return { readable: false, paths: [] };
  const match = /^\s*(?:대상\s*경로|target\s*paths?)\s*[:：]\s*(.*)$/i.exec(firstLine);
  if (!match) return { readable: false, paths: [] };
  const paths: string[] = [];
  for (const fragment of match[1]!.split(/[·,]/)) {
    const piece = fragment.trim().replace(/^`+|`+$/g, '');
    if (piece === '' || !/[/.]/.test(piece) || /\s/.test(piece)) continue;
    paths.push(normalizeDeclaredScopePath(piece));
  }
  return { readable: true, paths: [...new Set(paths.filter(Boolean))] };
}

// SCOPE-NEW-FILES-LINE — 칸 문면의 신설 경로도 선언 범위다.
//   10-11 FLEX-SIGNALS run-95799887: 칸이 적은 신설 파일 둘을 «범위 밖»으로 세어 구현을 보류했다.
export function declaredPathsFromGoalDocumentText(document: string): { readable: boolean; paths: readonly string[] } {
  const originalAsk = extractVerbatimOriginalAsk(document)?.ask ?? null;
  if (originalAsk === null) return { readable: false, paths: [] };
  const declared = parseDeclaredTargetPathsFromAsk(originalAsk);
  if (!declared.readable) return declared;
  const newFiles = declaredNewFilePaths(originalAsk);
  return newFiles.length > 0 ? { readable: true, paths: [...new Set([...declared.paths, ...newFiles])] } : declared;
}

/** P3 전제의 경계 — ask 머리줄 «대상 경로:» ⊕ «신설:» 줄의 합집합. 못 읽으면 빈 목록(그때 P3 는 unknown). */
export function declaredPremiseScopePaths(askText: string): string[] {
  return [...new Set([...parseDeclaredTargetPathsFromAsk(askText).paths, ...declaredNewFilePaths(askText)])];
}

/** Only paths explicitly designated as targets in the ask or piece text protect an intentional revert. */
function declaredRevertGuardPaths(text: string): string[] {
  const lines = targetScopedGoalText(text).split(/\r?\n/);
  const pieceTargets: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.replace(/^\s*(?:[-*+]\s+|>\s*)+/, '');
    const declaration = /^(?:조각\s+)?(?:대상\s*경로|target\s*paths?)\s*[:：]\s*(.*)$/i.exec(line);
    if (!declaration) continue;
    const fragments = [declaration[1]!];
    while (index + 1 < lines.length) {
      const next = lines[index + 1]!.trim().replace(/^(?:[-*+]\s+|>\s*)+/, '');
      const paths = parseDeclaredTargetPathsFromAsk(`대상 경로: ${next}`).paths;
      const tokens = next.split(/[·,]/).map((part) => part.trim().replace(/^`+|`+$/g, ''));
      if (!tokens.length || !tokens.every((token) => token && paths.includes(normalizeDeclaredScopePath(token)))) break;
      fragments.push(next);
      index++;
    }
    pieceTargets.push(...parseDeclaredTargetPathsFromAsk(`대상 경로: ${fragments.join(',')}`).paths);
  }
  return pieceTargets;
}

export function revertGuardTargetPaths(feature: string, goalDocument?: string): string[] {
  const originalAsk = goalDocument ? extractVerbatimOriginalAsk(goalDocument)?.ask : undefined;
  return [...new Set([...declaredRevertGuardPaths(feature), ...(originalAsk ? declaredRevertGuardPaths(originalAsk) : [])])];
}

/** 하니스가 작업 트리에 잠깐 쓰는 임시물 — 범위 판정·결정 카드에서 뺀다. */
export function isHarnessTempArtifact(file: string): boolean {
  return /(^|\/)\.elanous-typecheck-scope-[^/]+\.json$/.test(file);
}

/** Only this run's GOAL document is a harness artifact; unrelated GOAL edits remain in scope accounting. */
export function isHarnessGeneratedGoal(file: string, goalDocumentPath?: string): boolean {
  const ownGoal = goalDocumentPath?.replace(/\\/g, '/').match(/(?:^|\/)(docs\/goals\/GOAL-[^/]+\.(?:md|txt))$/)?.[1];
  return !!ownGoal && normalizeDeclaredScopePath(file) === ownGoal;
}

export function detectDeclaredScopeDiff(input: {
  goalDocument?: string | null;
  goalDocumentPath?: string;
  changedFiles?: readonly string[] | null;
  nameCap?: number;
}): DeclaredScopeDiff {
  const nameCap = input.nameCap ?? DECLARED_SCOPE_OUTSIDE_NAME_CAP;
  if (input.goalDocument === undefined || input.goalDocument === null) {
    return { status: 'unknown', outsideCount: null, outsideNames: [], nameCapReached: false, unmadeCount: null, unmadeNames: [], declaredCount: null };
  }
  const declared = declaredPathsFromGoalDocumentText(input.goalDocument);
  if (!declared.readable) {
    return { status: 'unknown', outsideCount: null, outsideNames: [], nameCapReached: false, unmadeCount: null, unmadeNames: [], declaredCount: null };
  }
  if (input.changedFiles === undefined || input.changedFiles === null) {
    return { status: 'unknown-changed-files', outsideCount: null, outsideNames: [], nameCapReached: false, unmadeCount: null, unmadeNames: [], declaredCount: null };
  }
  const outside = [...new Set(input.changedFiles.map(normalizeDeclaredScopePath).filter(Boolean))]
    .filter((file) => !isHarnessGeneratedGoal(file, input.goalDocumentPath)
      && !declared.paths.some((target) => changedFileIsInsideDeclaredTarget(file, target)));
  // ⭐ 「선언했는데 «안 채워진»」 것 — `outside` 의 반대 방향이다.
  const changed = [...new Set(input.changedFiles.map(normalizeDeclaredScopePath).filter(Boolean))];
  const unmade = declared.paths.filter((target) => !changed.some((file) => changedFileIsInsideDeclaredTarget(file, target)));
  return {
    status: 'known',
    outsideCount: outside.length,
    outsideNames: outside.slice(0, nameCap),
    nameCapReached: outside.length > nameCap,
    unmadeCount: unmade.length,
    unmadeNames: unmade.slice(0, nameCap),
    declaredCount: declared.paths.length,
  };
}
