// SEAT-FOREIGN-PR-PUSH-GUARD — 남의 PR 가지 push 거부 (OP #134088 · 0.3.34 P1-3)
//
// 2026-11-23 하루에 다른 자리의 PR 가지로 push 한 개입이 7건 관측됐다(CC-1×3·CC-2·
// MVP-B·POOL-4·HAND-ELN). 기존 `elanous git push` 관문(`guardPushOwnership`)은 남의
// PR 가지를 «감사 행과 함께 경고하고 통과»시켰다 — 경고는 막지 못한다.
//
// 해소: 결정 코어를 이 공유 모듈에 두고 «eln git/pr 명령 경로» — `git push` 관문과 `eln pr`
// 의 push 페이즈(`pushLiveConflictMerge`) — 가 같은 규칙을 쓴다.
//   ① 호출 자리(ELANOUS_TRACK)의 가지 접두어(`mob1/…`)면 자기 가지 — 허용
//   ② PR 의 `delegates:<호출자리>` 위임 라벨이 있으면 주인 위임 — 허용
//   ③ PR 작성 자리(`seat:` 라벨)가 호출 자리면 자기 PR — 허용
//   ④ 나머지(가지 접두어·PR 자리가 다른 자리) — 거부(영어 문구). git 경로는
//      `--force-owner` 로 명시적 우회만 허용하고 감사 행을 남긴다.
//
// 출처: OP #134088 배정 문구(«eln git/pr 명령 경로» · «주인 위임 표식이 있으면 허용»).
// #39756 수리2: land 원격 워커(`runPrLandRemoteGit`) 배선을 철회했다 — 워커 입력에는 PR
// 라벨이 없어 `delegates:` 위임 표식을 존중할 수 없다(위임받은 격리 land 착지를 거부하는
// 잠복 결함). 관측 27 fail(b08b69b3ad 검증 우주)은 환경(댕글링 node_modules 심볼릭 링크)
// 요인으로 base/head fail 집합이 동일했고 정상 링크에서 base 75/0 · head 78/0 — 출처:
// 하위 분류 원문 ~/.elanous/data/agent-results/c52e6ea1-cbf3-4f5c-8146-8c889e49a133.txt
// (TC-H-CC-1 msg:134814 교차 배달 회신).
//
// 출처: 자리 패턴 `/^[A-Z][A-Z0-9-]{1,11}$/` — git-cli.ts 호출-자리 해석과 동일 규칙.

import { liveSeatRoles } from '../kit/seat-area/index.js';

const SEAT_ID = /^[A-Z][A-Z0-9-]{1,11}$/u;
const SEAT_LABEL = /^seat:([A-Z][A-Z0-9-]{1,11})$/u;
const DELEGATE_LABEL = /^delegates:([A-Z][A-Z0-9-]{1,11})$/u;

/** GitHub 가 공급하는 라벨 목록 그대로(`[{ name }]`, 부재 가능). */
export type PushOwnershipLabels = readonly ({ name?: string } | null)[] | undefined;

/** 호출 자리 — `ELANOUS_TRACK`/`ELANOUS_HARNESS_SEAT`, 없으면 `…/seats/<자리>` 경로 조각. */
export function callingSeatFromEnv(cwd: string = process.cwd()): string | undefined {
  const fromEnv = [process.env.ELANOUS_TRACK, process.env.ELANOUS_HARNESS_SEAT]
    .map((value) => value?.trim())
    .find((value): value is string => Boolean(value && SEAT_ID.test(value)));
  if (fromEnv) return fromEnv;
  const parts = cwd.split(/[\\/]+/);
  const seatIndex = parts.lastIndexOf('seats');
  const fromPath = seatIndex >= 0 ? parts[seatIndex + 1] : undefined;
  return fromPath && SEAT_ID.test(fromPath) ? fromPath : undefined;
}

/** 자리 → 가지 접두어: `MOB-1` → `mob1`(소문자화·하이픈 제거 — 실측 가지 `mob1/…`). */
export function seatPrefixOfSeat(seat: string): string {
  return seat.toLowerCase().replace(/-/g, '');
}

/** 가지 접두어: `mob1/cell` → `mob1`, `refs/heads/mob1/cell` → `mob1`, `main` → undefined. */
export function seatPrefixOfBranch(branch: string): string | undefined {
  const ref = branch.replace(/^refs\/heads\//u, '');
  return /^([a-z0-9]+)\//u.exec(ref)?.[1];
}

/** The registered seat that a branch or tag name belongs to: `tc/work` → `TC`, `hand7/fix` → `HAND7`. undefined = no seat says so (`fix/…`, `capsule/…`). */
export function seatOfRefName(name: string, seats: readonly { readonly key: string }[] = liveSeatRoles().policy.seats): string | undefined {
  const prefix = seatPrefixOfBranch(name);
  if (!prefix) return undefined;
  for (const { key } of seats) {
    if (!key.endsWith('*')) { if (seatPrefixOfSeat(key) === prefix) return key; continue; }
    const start = seatPrefixOfSeat(key.slice(0, -1));
    if (prefix.startsWith(start) && /^[a-z]*\d+$/u.test(prefix.slice(start.length))) return prefix.toUpperCase();
  }
  return undefined;
}

/** PR 소유 자리 라벨(`seat:MOB-1`). */
export function seatLabelOf(labels: PushOwnershipLabels): string | undefined {
  for (const item of labels ?? []) {
    const match = SEAT_LABEL.exec(item?.name ?? '');
    if (match) return match[1];
  }
  return undefined;
}

/** 주인 위임 라벨(`delegates:MOB-1`)이 위임한 자리들(여러 개 가능). */
export function delegatedSeatsOf(labels: PushOwnershipLabels): string[] {
  const seats: string[] = [];
  for (const item of labels ?? []) {
    const match = DELEGATE_LABEL.exec(item?.name ?? '');
    if (match) seats.push(match[1]!);
  }
  return seats;
}

export type PushSeatOwnership =
  | { kind: 'allow'; reason?: string }
  | { kind: 'refuse'; reason: string };

/** 가지 접두어·PR 작성 자리 ↔ 호출 자리 대조 — 자기/위임/주인이면 허용, 남의 것이면 거부 사유. */
export function decidePushSeatOwnership(input: {
  callingSeat: string | undefined;
  branch: string;
  ownerSeat?: string | undefined;
  delegatedTo?: readonly string[];
}): PushSeatOwnership {
  const callingSeat = input.callingSeat?.trim();
  if (!callingSeat) return { kind: 'allow', reason: 'calling seat is unavailable' };
  if (input.delegatedTo?.includes(callingSeat)) return { kind: 'allow', reason: `owner delegated this PR to seat ${callingSeat}` };
  if (input.ownerSeat === callingSeat) return { kind: 'allow', reason: `own PR (seat:${callingSeat})` };
  if (input.ownerSeat) {
    return { kind: 'refuse', reason: `branch ${input.branch} belongs to PR owner seat ${input.ownerSeat}; calling seat is ${callingSeat}` };
  }
  const prefix = seatPrefixOfBranch(input.branch);
  const ownPrefix = seatPrefixOfSeat(callingSeat);
  if (prefix && prefix !== ownPrefix) {
    return { kind: 'refuse', reason: `branch ${input.branch} has prefix '${prefix}' that does not match calling seat ${callingSeat} (own prefix '${ownPrefix}/')` };
  }
  return { kind: 'allow', reason: 'no seat ownership signal contradicts the calling seat' };
}

/** 거부 문구(영어) — 사람 화면·감사 행에 그대로 쓴다. */
export function foreignPushRefusal(input: { callingSeat: string | undefined; branch: string; ownerSeat?: string | undefined; what?: 'deletion' | 'tag' | undefined }): string {
  const act = input.what === 'deletion' ? 'deletion of branch' : `push to ${input.what ?? 'branch'}`;
  const caller = input.callingSeat ?? '(unavailable)';
  const owned = input.ownerSeat ? ` owned by seat ${input.ownerSeat}` : '';
  return `push owner guard refused: ${act} ${input.branch}${owned} is another seat's ${input.what === 'tag' ? 'tag' : 'branch'}; calling seat ${caller} may push its own '${seatPrefixOfSeat(caller)}/' branches, its own PRs, or PRs labeled 'delegates:${caller}'; use --force-owner to override with an audit record`;
}

export const PUSH_HUMAN_BYPASS_ENV = 'ELANOUS_ALLOW_UNSAFE_PUSH' as const;
const PROTECTED_PUSH_BRANCHES = new Set(['main', 'master']);
const PUSH_GLOBAL_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--super-prefix']);
const PUSH_OPTIONS_WITH_VALUE = new Set(['-o', '--push-option', '--receive-pack', '--repo', '--exec', '--recurse-submodules']);
const PUSH_OPTIONS_INLINE_PREFIXES = ['--push-option=', '--receive-pack=', '--repo=', '--exec=', '--force-with-lease='];

export type PushGuardViolationKind = 'force-flag' | 'forced-refspec' | 'protected-branch';

export interface PushGuardViolation {
  readonly kind: PushGuardViolationKind;
  readonly token: string;
  readonly branch?: 'main' | 'master';
  readonly reason: string;
}

export interface ParsedPushInspection {
  readonly isPush: boolean;
  readonly remote: string | undefined;
  readonly positionals: readonly string[];
  readonly refspecs: readonly string[];
  readonly forceTokens: readonly string[];
  readonly pushAll: boolean;
  readonly isHelp: boolean;
}

export interface PushSafetyDecision {
  readonly allowed: boolean;
  readonly bypassed: boolean;
  readonly violations: readonly PushGuardViolation[];
  readonly inspection: ParsedPushInspection;
  readonly destinations: readonly string[];
  readonly reason?: string;
}

function shortClusterIncludesForce(flag: string): boolean {
  if (!flag.startsWith('-') || flag.startsWith('--')) return false;
  for (let i = 1; i < flag.length; i++) {
    const ch = flag[i]!;
    if (ch === 'o') return false; // Subsequent characters belong to -o operand.
    if (ch === 'f') return true;
  }
  return false;
}

/** Parse `git ... push ...` arguments (without invoking git) to extract remote, refspecs, and all force forms. */
export function inspectPushCommand(args: readonly string[]): ParsedPushInspection {
  let subIdx = -1;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (PUSH_GLOBAL_OPTIONS_WITH_VALUE.has(arg)) { i++; continue; }
    if (arg.startsWith('-')) continue;
    subIdx = i;
    break;
  }
  if (subIdx < 0 || args[subIdx] !== 'push') {
    return { isPush: false, remote: undefined, positionals: [], refspecs: [], forceTokens: [], pushAll: false, isHelp: false };
  }

  const pushTokens = args.slice(subIdx + 1);
  const positionals: string[] = [];
  const forceTokens: string[] = [];
  let pushAll = false;
  let isHelp = false;

  for (let i = 0; i < pushTokens.length; i++) {
    const tok = pushTokens[i]!;
    if (tok === '--') {
      positionals.push(...pushTokens.slice(i + 1));
      break;
    }
    if (tok === '--help' || tok === '-h') {
      isHelp = true;
      continue;
    }
    if (tok === '--all' || tok === '--mirror') {
      pushAll = true;
      continue;
    }
    if (PUSH_OPTIONS_WITH_VALUE.has(tok) || /^-[qv]*o$/.test(tok)) {
      i++;
      continue;
    }
    if (tok === '--force' || tok === '--force-with-lease' || tok === '--force-if-includes'
      || tok.startsWith('--force-with-lease=') || shortClusterIncludesForce(tok)) {
      forceTokens.push(tok);
      continue;
    }
    if (PUSH_OPTIONS_INLINE_PREFIXES.some((prefix) => tok.startsWith(prefix))) {
      continue;
    }
    if (tok.startsWith('-')) {
      continue;
    }
    positionals.push(tok);
  }

  const first = positionals[0];
  const firstIsRefspec = Boolean(first && (first.includes(':') || first.startsWith('+')));
  const remote = first && !firstIsRefspec ? first : undefined;
  const refspecs = firstIsRefspec ? positionals : positionals.slice(1);
  for (const spec of refspecs) {
    if (spec.startsWith('+')) forceTokens.push(spec);
  }
  return { isPush: true, remote, positionals, refspecs, forceTokens, pushAll, isHelp };
}

/** Return `'main'` or `'master'` if the destination side of a refspec targets a protected branch. */
export function protectedBranchOfRefspec(refspec: string): 'main' | 'master' | undefined {
  const clean = refspec.startsWith('+') ? refspec.slice(1) : refspec;
  const dest = clean.includes(':') ? clean.slice(clean.indexOf(':') + 1) : clean;
  if (!dest) return undefined;
  if (dest.startsWith('refs/') && !dest.startsWith('refs/heads/')) return undefined;
  const normalized = dest.replace(/^refs\/heads\//u, '');
  return PROTECTED_PUSH_BRANCHES.has(normalized) ? (normalized as 'main' | 'master') : undefined;
}

/** Evaluate force-push flags/refspecs and protected main/master branch targets for a git push invocation. */
export function evaluatePushSafety(input: {
  readonly args: readonly string[];
  readonly currentBranch?: string | undefined;
  readonly dryRunDestinations?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}): PushSafetyDecision {
  const inspection = inspectPushCommand(input.args);
  if (!inspection.isPush || inspection.isHelp) {
    return { allowed: true, bypassed: false, violations: [], inspection, destinations: [] };
  }

  const violations: PushGuardViolation[] = [];
  for (const token of inspection.forceTokens) {
    violations.push({
      kind: token.startsWith('+') ? 'forced-refspec' : 'force-flag',
      token,
      reason: token.startsWith('+')
        ? `forced refspec '${token}' is forbidden — use non-forced 'git merge origin/main' and 'git push'`
        : `force push flag '${token}' is forbidden — use non-forced 'git merge origin/main' and 'git push'`,
    });
  }

  const destinations = new Set<string>();
  const addProtected = (branch: 'main' | 'master', token: string) => {
    destinations.add(`refs/heads/${branch}`);
    if (!violations.some((v) => v.kind === 'protected-branch' && v.branch === branch)) {
      violations.push({
        kind: 'protected-branch',
        token,
        branch,
        reason: `direct push to protected branch '${branch}' is forbidden — push a topic branch and open a PR instead`,
      });
    }
  };

  for (const spec of inspection.refspecs) {
    const clean = spec.startsWith('+') ? spec.slice(1) : spec;
    const rawDest = clean.includes(':') ? clean.slice(clean.indexOf(':') + 1) : clean;
    const direct = protectedBranchOfRefspec(spec);
    if (direct) {
      addProtected(direct, spec);
    } else if (rawDest === 'HEAD' && input.currentBranch && PROTECTED_PUSH_BRANCHES.has(input.currentBranch)) {
      addProtected(input.currentBranch as 'main' | 'master', spec);
    } else if (rawDest) {
      destinations.add(rawDest.startsWith('refs/') ? rawDest : `refs/heads/${rawDest}`);
    }
  }

  for (const dest of input.dryRunDestinations ?? []) {
    const branch = protectedBranchOfRefspec(dest);
    if (branch) addProtected(branch, dest);
    else if (dest) destinations.add(dest.startsWith('refs/') ? dest : `refs/heads/${dest}`);
  }

  if ((inspection.refspecs.length === 0 || inspection.pushAll) && input.currentBranch && PROTECTED_PUSH_BRANCHES.has(input.currentBranch)) {
    const explicitNonMainDest = inspection.refspecs.length > 0 && !inspection.refspecs.some((s) => protectedBranchOfRefspec(s));
    if (!explicitNonMainDest && (!input.dryRunDestinations || input.dryRunDestinations.length === 0)) {
      addProtected(input.currentBranch as 'main' | 'master', input.currentBranch);
    }
  }

  if (violations.length === 0) {
    return { allowed: true, bypassed: false, violations: [], inspection, destinations: [...destinations] };
  }

  const bypassed = input.env?.[PUSH_HUMAN_BYPASS_ENV] === '1';
  const summary = violations.map((v) => v.reason).join('; ');
  return {
    allowed: bypassed,
    bypassed,
    violations,
    inspection,
    destinations: [...destinations],
    reason: bypassed
      ? `push guard: ${PUSH_HUMAN_BYPASS_ENV}=1 override recorded (${summary})`
      : `push guard refused: ${summary}; set ${PUSH_HUMAN_BYPASS_ENV}=1 for explicit audited human bypass`,
  };
}
