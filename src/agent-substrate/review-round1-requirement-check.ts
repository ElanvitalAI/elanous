// REVIEW-ROUND1-REQUIREMENT-CHECK (OPS-RULES §리뷰 1라운드):
// Round 1 of both `eln self review` (Terra/ACP) and judge-bureau review verifies the
// requirement itself before code findings across 4 fixed checks:
//   1. goal     — 골·판정식 (observable completion boundary, over/under-specified check)
//   2. split    — 골 쪼개기·기존 구현 중복 (one PR = one goal, IMPL-EXISTING-PRECHECK)
//   3. universe — 시험 우주·시뮬 우주·이벤트 합성 활용 (synthetic over live ops)
//   4. coreEdge — 핵심/엣지 분리 (core in this PR, edge named as FU, core-only PASS)
// Missing items become round-1 mustFix findings ahead of code findings; omitted from round 2+.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export type RequirementCheckKey = 'goal' | 'split' | 'universe' | 'coreEdge';

export const REQUIREMENT_CHECK_KEYS: readonly RequirementCheckKey[] = [
  'goal',
  'split',
  'universe',
  'coreEdge',
] as const;

export interface RequirementCheck {
  goal: string;
  split: string;
  universe: string;
  coreEdge: string;
}

export interface RequirementCheckItemSpec {
  readonly key: RequirementCheckKey;
  readonly label: string;
  readonly guidance: string;
}

export interface Round1RequirementCheckPolicy {
  readonly requiredOnRound: number;
  readonly omitFromRound: number;
  readonly missingAction: 'mustFix';
  readonly source: string;
  readonly items: readonly RequirementCheckItemSpec[];
}

export interface RequirementCheckEvaluation {
  requirementCheck: RequirementCheck;
  missingKeys: RequirementCheckKey[];
  mustFix: string[];
}

const DEFAULT_POLICY_PATH = fileURLToPath(
  new URL('../../graphs/policies/judging.yaml', import.meta.url),
);

const DEFAULT_ITEMS: readonly RequirementCheckItemSpec[] = [
  {
    key: 'goal',
    label: '골·판정식',
    guidance:
      '칸 완료선(판정식)이 관측 가능한 결과로 적혔는지, PR이 그 판정식을 겨냥하는지, 과하거나(24h 지표·실물 강요) 모자라면 수정안을 적는다.',
  },
  {
    key: 'split',
    label: '골 쪼개기·기존 구현 중복',
    guidance:
      '한 PR = 한 골인지, 범위가 크면 쪼갤 선을 제시하고, 이미 있는 구현과 중복되지 않는지(IMPL-EXISTING-PRECHECK) 점검한다.',
  },
  {
    key: 'universe',
    label: '시험 우주·시뮬 우주·이벤트 합성 활용',
    guidance:
      '시험 우주(트리 bun bin/elanous.mjs · --config-dir 격리)·시뮬 우주·이벤트 합성으로 검증했는지, 운영 우주 의존 검증이면 합성 경로를 제시한다.',
  },
  {
    key: 'coreEdge',
    label: '핵심/엣지 분리',
    guidance:
      '핵심(필수)은 이 PR에서 닫고 엣지는 FU 칸 이름으로 분리했는지, 핵심만으로 PASS 가능한지 점검한다.',
  },
] as const;

const DEFAULT_POLICY: Round1RequirementCheckPolicy = {
  requiredOnRound: 1,
  omitFromRound: 2,
  missingAction: 'mustFix',
  source: 'OPS-RULES §리뷰 1라운드',
  items: DEFAULT_ITEMS,
};

const LABEL_BY_KEY: Readonly<Record<RequirementCheckKey, string>> = {
  goal: '골·판정식',
  split: '골 쪼개기·기존 구현 중복',
  universe: '시험 우주·시뮬 우주·이벤트 합성 활용',
  coreEdge: '핵심/엣지 분리',
};

const ROUND1_MISSING_PREFIX = '요구사항 자체 점검(리뷰 1라운드) 누락:';
const PLACEHOLDER_VALUE = /^(?:[-—–]+|없음|해당\s*없음|n\/a|none|tbd|todo|\(\s*(?:없음|none|n\/a)\s*\))$/i;

function isNonEmptyValue(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return !PLACEHOLDER_VALUE.test(trimmed);
}

function normalizeKey(rawKey: string): RequirementCheckKey | undefined {
  const token = rawKey.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (token === 'goal') return 'goal';
  if (token === 'split') return 'split';
  if (token === 'universe') return 'universe';
  if (token === 'coreedge') return 'coreEdge';
  return undefined;
}

export function loadRound1RequirementCheckPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): Round1RequirementCheckPolicy {
  try {
    const parsed = parseYaml(readFileSync(policyPath, 'utf8')) as {
      round1_requirement_check?: {
        required_on_round?: unknown;
        omit_from_round?: unknown;
        source?: unknown;
        items?: unknown;
      };
    } | null;
    const block = parsed?.round1_requirement_check;
    if (!block || typeof block !== 'object') return DEFAULT_POLICY;
    const itemsByKey = new Map<RequirementCheckKey, RequirementCheckItemSpec>();
    if (Array.isArray(block.items)) {
      for (const entry of block.items) {
        if (!entry || typeof entry !== 'object') continue;
        const row = entry as { key?: unknown; label?: unknown; guidance?: unknown };
        const key = typeof row.key === 'string' ? normalizeKey(row.key) : undefined;
        if (!key) continue;
        const label = typeof row.label === 'string' && row.label.trim() ? row.label.trim() : LABEL_BY_KEY[key];
        const fallbackGuidance = DEFAULT_ITEMS.find((item) => item.key === key)!.guidance;
        const guidance = typeof row.guidance === 'string' && row.guidance.trim()
          ? row.guidance.trim()
          : fallbackGuidance;
        itemsByKey.set(key, { key, label, guidance });
      }
    }
    const items = REQUIREMENT_CHECK_KEYS.map(
      (key) => itemsByKey.get(key) ?? DEFAULT_ITEMS.find((item) => item.key === key)!,
    );
    return {
      requiredOnRound:
        typeof block.required_on_round === 'number' && block.required_on_round >= 1
          ? Math.floor(block.required_on_round)
          : DEFAULT_POLICY.requiredOnRound,
      omitFromRound:
        typeof block.omit_from_round === 'number' && block.omit_from_round >= 2
          ? Math.floor(block.omit_from_round)
          : DEFAULT_POLICY.omitFromRound,
      missingAction: 'mustFix',
      source: typeof block.source === 'string' && block.source.trim()
        ? block.source.trim()
        : DEFAULT_POLICY.source,
      items,
    };
  } catch {
    return DEFAULT_POLICY;
  }
}

export function isRound1RequirementCheckActive(round?: number): boolean {
  return round === 1;
}

export function buildRound1RequirementCheckPromptSection(
  options: { format?: 'text' | 'json'; policyPath?: string } = {},
): string[] {
  const policy = loadRound1RequirementCheckPolicy(options.policyPath);
  const numbered = policy.items.map(
    (item, idx) => `${idx + 1}. **${item.label}** (\`${item.key}\`) — ${item.guidance}`,
  );
  if (options.format === 'json') {
    return [
      `## 요구사항 자체 점검 (리뷰 1라운드 · ${policy.source})`,
      '리뷰 1라운드는 코드 지적보다 먼저 아래 4항으로 요구사항 자체를 점검하고, 응답 JSON 최상위에 `requirementCheck` 객체를 반드시 채워라(2라운드부터 생략):',
      ...numbered,
      'JSON 형식: `"requirementCheck": {"goal": "<점검 결과>", "split": "<점검 결과>", "universe": "<점검 결과>", "coreEdge": "<점검 결과>"}`.',
      '4항 중 하나라도 비어 있거나 빠지면 1라운드 필수 지적(mustFix)으로 기록된다.',
    ];
  }
  return [
    `## 요구사항 자체 점검 (리뷰 1라운드 · ${policy.source})`,
    '리뷰 첫 라운드(기능·보안 모두)는 코드 지적보다 먼저 아래 4항으로 요구사항 자체를 점검하고 판정문 맨 위에 적어라(2라운드부터 생략):',
    ...numbered,
    '아래 고정 절 `REQUIREMENT-CHECK:` 에 4개 키를 모두 한 줄씩 작성하라:',
    'REQUIREMENT-CHECK:',
    '- goal: <골·판정식 점검 결과>',
    '- split: <골 쪼개기·기존 구현 중복 점검 결과>',
    '- universe: <시험·시뮬 우주·이벤트 합성 활용 점검 결과>',
    '- coreEdge: <핵심/엣지 분리 점검 결과>',
    '4항 중 빠지거나 빈 항목이 있으면 코드 지적보다 먼저 1라운드 MUST-FIX 블로커로 승격된다.',
  ];
}

export function formatMissingRequirementCheckMustFix(key: RequirementCheckKey): string {
  return `${ROUND1_MISSING_PREFIX} ${LABEL_BY_KEY[key]} (${key}) — OPS-RULES §리뷰 1라운드 4항(goal/split/universe/coreEdge)을 REQUIREMENT-CHECK 절에 모두 기재해야 합니다.`;
}

export function isRound1RequirementCheckMustFix(finding: string): boolean {
  return finding.trim().startsWith(ROUND1_MISSING_PREFIX);
}

export function parseRequirementCheckText(text: string): Partial<Record<RequirementCheckKey, string>> {
  const found: Partial<Record<RequirementCheckKey, string>> = {};
  const lines = text.split('\n').map((line) => line.trim());
  let inSection = false;
  for (const line of lines) {
    if (/^REQUIREMENT-?CHECK\s*:/i.test(line)) {
      inSection = true;
      continue;
    }
    if (
      inSection
      && /^(?:VERDICT|MUST-?FIX|SHOULD-?FIX|UNVERIFIED|REQUIREMENTS|REAUTHOR-CLASSIFICATION|MOCK-FIRST-CLASSIFICATION|SECURITY-FINDINGS|securityClass|WATCH)\s*:/i.test(line)
    ) {
      inSection = false;
      continue;
    }
    if (!inSection || !line) continue;
    const bullet = line.startsWith('- ') ? line.slice(2).trim() : line;
    const match = /^([a-zA-Z_-]+)\s*:\s*(.*)$/.exec(bullet);
    if (!match) continue;
    const key = normalizeKey(match[1]!);
    if (!key) continue;
    const value = match[2]!.trim();
    if (isNonEmptyValue(value) && found[key] === undefined) {
      found[key] = value;
    }
  }
  return found;
}

function finalizeRequirementCheck(
  partial: Partial<Record<RequirementCheckKey, string>>,
): RequirementCheckEvaluation {
  const requirementCheck: RequirementCheck = {
    goal: partial.goal ?? '',
    split: partial.split ?? '',
    universe: partial.universe ?? '',
    coreEdge: partial.coreEdge ?? '',
  };
  const missingKeys = REQUIREMENT_CHECK_KEYS.filter((key) => !isNonEmptyValue(requirementCheck[key]));
  const mustFix = missingKeys.map((key) => formatMissingRequirementCheckMustFix(key));
  return { requirementCheck, missingKeys, mustFix };
}

export function evaluateRound1RequirementCheck(text: string): RequirementCheckEvaluation {
  return finalizeRequirementCheck(parseRequirementCheckText(text));
}

export function normalizeRequirementCheckObject(raw: unknown): RequirementCheckEvaluation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return finalizeRequirementCheck({});
  }
  const obj = raw as Record<string, unknown>;
  const partial: Partial<Record<RequirementCheckKey, string>> = {};
  for (const [rawKey, value] of Object.entries(obj)) {
    const key = normalizeKey(rawKey);
    if (!key) continue;
    if (isNonEmptyValue(value) && partial[key] === undefined) {
      partial[key] = value.trim();
    }
  }
  return finalizeRequirementCheck(partial);
}

export function mergeRound1RequirementChecks(
  checks: readonly (RequirementCheck | undefined)[],
): RequirementCheckEvaluation | undefined {
  const present = checks.filter((entry): entry is RequirementCheck => entry !== undefined);
  if (present.length === 0) return undefined;
  const partial: Partial<Record<RequirementCheckKey, string>> = {};
  for (const key of REQUIREMENT_CHECK_KEYS) {
    for (const check of present) {
      if (isNonEmptyValue(check[key])) {
        partial[key] = check[key].trim();
        break;
      }
    }
  }
  return finalizeRequirementCheck(partial);
}
