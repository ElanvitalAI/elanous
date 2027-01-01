// ── bounded-interview — 앱 만들기 A 단계 앞 1라운드 짧은 인터뷰 (APP-BUILD-INTERVIEW-BOUNDED) ──
//
// 기본 계약 (대표 11-15 19:5x·20:0x):
//   - 기본 = 1라운드 · 정책에 따른 질문과 추천 기본값.
//   - 같은 카드(TUI·웹 채팅 공통)에 «이렇게 가정했습니다» 가정 목록(assumed: 전부)을 함께 보여 주고
//     [고치기]로 틀린 것만 수정. 답할 의무 없음 · 답 뒤 추가 질문 금지.
//   - «전부 추천대로 진행» 한 번 수락 또는 건너뛰기 · 무응답 타임아웃 → 추천안 진행(무인 실행 유지).
//   - 깊은 인터뷰는 사용자가 명시할 때만(«자세히 물어봐» · `--deep`).
//   - 확정된 답·수정·가정은 정규 JSON SHA-256(`assumptionsSealSha256`)으로 봉인한다.

import { createHash } from 'node:crypto';
import { appQuestions, conditionalAppQuestions, loadAppQuestions } from '../../app-questions/questions.js';

export type BoundedInterviewMode = 'bounded' | 'deep';

export interface BoundedInterviewOption {
  readonly id: string;
  readonly label: string;
  readonly rationale?: string;
}

export interface BoundedInterviewQuestion {
  readonly id: string;
  readonly prompt: string;
  readonly options: readonly BoundedInterviewOption[];
  readonly recommendedOptionId: string;
  readonly when?: { readonly question: string; readonly option: string };
}

export interface BoundedInterviewAssumption {
  readonly id: string;
  readonly statement: string;
  readonly source: 'assumed' | 'user';
  readonly why?: string;
  readonly leaveWhen?: string;
}

/** TUI · 웹 채팅 공통 짧은 인터뷰 카드 계약. */
export interface BoundedInterviewCard {
  readonly schemaVersion: 1;
  readonly mode: BoundedInterviewMode;
  readonly round: 1;
  readonly questions: readonly BoundedInterviewQuestion[];
  readonly conditionalQuestions?: readonly { readonly question: BoundedInterviewQuestion; readonly when: Readonly<Record<string, string>> }[];
  readonly assumptionsTitle: string;
  readonly assumptions: readonly BoundedInterviewAssumption[];
  readonly actions: {
    readonly acceptRecommendedLabel: string;
    readonly editAssumptionLabel: string;
  };
  readonly noFollowUpAllowed: boolean;
}

export interface BoundedInterviewReply {
  readonly kind: 'accept-recommended' | 'skip' | 'answered';
  readonly selectedOptions?: Readonly<Record<string, string>>;
  readonly editedAssumptions?: Readonly<Record<string, string>>;
}

export interface ResolvedPlanningAssumption {
  readonly statement: string;
  readonly source: 'user' | 'assumed';
}

export interface BoundedInterviewResolution {
  readonly mode: BoundedInterviewMode;
  readonly roundsRun: number;
  readonly outcome: 'accept-recommended' | 'skip' | 'answered' | 'timeout';
  readonly card: BoundedInterviewCard;
  readonly selections: Readonly<Record<string, string>>;
  readonly selectionSources: Readonly<Record<string, 'user' | 'assumed'>>;
  readonly resolvedAssumptions: readonly ResolvedPlanningAssumption[];
  readonly assumptionsSealSha256: string;
}

const DEEP_INTERVIEW_HINT_RE = /(?:--deep\b|자세히\s*물어봐|깊은\s*인터뷰|deep\s+interview)/i;
const VALID_CHOICE_COUNTS: readonly number[] = [2, 3, 4];

/** 사용자가 명시적으로 요청한 경우에만 `deep` 모드를 연다. 기본은 항상 `bounded`. */
export function detectInterviewMode(ask: string, explicitDeep?: boolean): BoundedInterviewMode {
  if (explicitDeep === true || DEEP_INTERVIEW_HINT_RE.test(ask)) return 'deep';
  return 'bounded';
}

function normalizeStatement(text: string, source: 'user' | 'assumed'): string {
  const stripped = text.trim().replace(/^(?:assumed|user):\s*/i, '');
  return `${source}: ${stripped}`;
}

function validateQuestion(q: BoundedInterviewQuestion): BoundedInterviewQuestion {
  if (!q.id.trim() || !q.prompt.trim()) {
    throw new Error('bounded interview question requires non-empty id and prompt');
  }
  if (!VALID_CHOICE_COUNTS.includes(q.options.length)) {
    throw new Error(`bounded interview question ${q.id} must have 2..4 options`);
  }
  if (!q.options.some((opt) => opt.id === q.recommendedOptionId)) {
    throw new Error(`bounded interview question ${q.id} recommendedOptionId must match an option`);
  }
  return q;
}

/**
 * 한 줄 요청에 대해 RFC 구조를 가장 크게 가르는 기본 갈림길(객관식 2~4안 + 추천안)를 생성한다.
 * 호출자가 도메인 특화 질문을 이미 제공했다면 그것을 우선 사용한다.
 */
function legacyRfcForkQuestions(ask: string): readonly BoundedInterviewQuestion[] {
  const isKorean = /[가-힣]/.test(ask);
  if (isKorean) {
    return [
      {
        id: 'auth-scope',
        prompt: '접근·계정 범위를 어떻게 잡을까요?',
        options: [
          { id: 'member-login', label: '회원 로그인 + 역할별 권한 (추천)' },
          { id: 'public-read', label: '공개 조회 + 관리자 로그인' },
          { id: 'single-owner', label: '단일 소유자 전용' },
        ],
        recommendedOptionId: 'member-login',
      },
      {
        id: 'data-topology',
        prompt: '데이터·결제/외부 연동 경계는 어떻게 시작할까요?',
        options: [
          { id: 'local-sqlite-sim', label: '로컬 SQLite + 외부 연동 모의(시뮬레이션 우선 · 추천)' },
          { id: 'external-webhook', label: '외부 웹훅/결제 API 계약 포함' },
        ],
        recommendedOptionId: 'local-sqlite-sim',
      },
    ];
  }
  return [
    {
      id: 'auth-scope',
      prompt: 'Which access and role model should the RFC assume?',
      options: [
        { id: 'member-login', label: 'Member login with role-based permissions (Recommended)' },
        { id: 'public-read', label: 'Public read with admin login' },
        { id: 'single-owner', label: 'Single-owner private workspace' },
      ],
      recommendedOptionId: 'member-login',
    },
    {
      id: 'data-topology',
      prompt: 'Which persistence and external integration boundary should we target first?',
      options: [
        { id: 'local-sqlite-sim', label: 'Local SQLite with simulated external integrations (Recommended)' },
        { id: 'external-webhook', label: 'External payment/webhook API contract included' },
      ],
      recommendedOptionId: 'local-sqlite-sim',
    },
  ];
}

export function defaultRfcForkQuestions(ask: string): readonly BoundedInterviewQuestion[] {
  const all = appQuestions(ask);
  return all.filter(q => q.id !== 'concurrency' || explicitAnswers(ask).audience === 'everyone');
}

function explicitAnswers(ask: string): Record<string, string> {
  const answers: Record<string, string> = {};
  if (/나만\s*(?:쓸|사용|쓰|을|이)|only\s+(?:for\s+)?(?:i|me)|just\s+me/i.test(ask)) answers.audience = 'self';
  else if (/누구나|everyone|anyone/i.test(ask)) answers.audience = 'everyone';
  else if (/링크\s*(?:받은|가진)|people with (?:the )?link/i.test(ask)) answers.audience = 'link';
  if (/결제(?:는|를|가)?\s*(?:안\s*받|받지\s*않)|no\s+payments|do(?:es)? not (?:take|accept) payments/i.test(ask)) answers.payments = 'no';
  else if (/결제(?:를|는)?\s*받|accept(?:s|ing)? payments/i.test(ask)) answers.payments = 'test';
  return answers;
}

/**
 * TUI·웹 채팅 공통 1라운드 인터뷰 카드를 조립한다.
 * 기본(`bounded`) 모드에서는 정책 상한을 적용하고 추가 라운드를 금지한다.
 */
export function buildBoundedInterviewCard(input: {
  readonly ask: string;
  readonly assumptions: readonly { readonly statement: string; readonly source: 'assumed' | 'user'; readonly why?: string; readonly leaveWhen?: string }[];
  readonly questions?: readonly BoundedInterviewQuestion[];
  readonly mode?: BoundedInterviewMode;
}): BoundedInterviewCard {
  const mode = input.mode ?? detectInterviewMode(input.ask);
  const explicit = mode === 'bounded' ? explicitAnswers(input.ask) : {};
  const rawQuestions = input.questions !== undefined ? input.questions : mode === 'deep'
    ? legacyRfcForkQuestions(input.ask)
    : defaultRfcForkQuestions(input.ask);
  const policy = mode === 'bounded' ? loadAppQuestions() : undefined;
  const boundedQuestions = (mode === 'bounded'
    ? rawQuestions.filter(q => !(q.id in explicit)).slice(0, policy!.maxQuestions)
    : rawQuestions
  ).map(validateQuestion);

  const given: ReadonlyArray<{ readonly statement: string; readonly source: 'assumed' | 'user'; readonly why?: string; readonly leaveWhen?: string }> = mode === 'bounded' ? appQuestions(input.ask).flatMap(q => {
    const id = explicit[q.id];
    const option = q.options.find(o => o.id === id);
    if (!option) return [];
    const label = q.id === 'audience' && id === 'self' && /[가-힣]/.test(input.ask) ? '나만 씀' : option.label;
    return [{ statement: label, source: 'user' as const }];
  }) : [];
  const assumptions: BoundedInterviewAssumption[] = [...input.assumptions, ...given].map((entry, idx) => ({
    id: `a${idx + 1}`,
    statement: normalizeStatement(entry.statement, entry.source),
    source: entry.source,
    ...(entry.why === undefined ? {} : { why: entry.why }),
    ...(entry.leaveWhen === undefined ? {} : { leaveWhen: entry.leaveWhen }),
  }));

  const isKorean = /[가-힣]/.test(input.ask);
  return {
    schemaVersion: 1,
    mode,
    round: 1,
    questions: boundedQuestions,
    ...(mode === 'bounded' && input.questions === undefined ? { conditionalQuestions: conditionalAppQuestions(input.ask).filter(item => !boundedQuestions.some(q => q.id === item.question.id) && Object.keys(item.when).every(id => !(id in explicit))) } : {}),
    assumptionsTitle: isKorean ? '이렇게 가정했습니다' : 'Assumed defaults',
    assumptions,
    actions: {
      acceptRecommendedLabel: isKorean ? '전부 추천대로 진행' : 'Proceed with all recommended defaults',
      editAssumptionLabel: isKorean ? '고치기' : 'Edit',
    },
    noFollowUpAllowed: mode === 'bounded',
  };
}

export function sealPlanningAssumptions(input: {
  readonly ask: string;
  readonly mode: BoundedInterviewMode;
  readonly outcome: BoundedInterviewResolution['outcome'];
  readonly resolvedAssumptions: readonly ResolvedPlanningAssumption[];
}): string {
  const canonical = JSON.stringify({
    ask: input.ask.trim(),
    mode: input.mode,
    outcome: input.outcome,
    resolvedAssumptions: input.resolvedAssumptions.map((a) => ({
      source: a.source,
      statement: a.statement,
    })),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function visibleQuestions(card: BoundedInterviewCard, reply: BoundedInterviewReply | null): readonly BoundedInterviewQuestion[] {
  const selected = reply?.kind === 'answered' ? reply.selectedOptions ?? {} : {};
  const matches = (id: string, value: string) => {
    const parent = card.questions.find(question => question.id === id);
    if (!parent) return false;
    const choice = parent.options.some(option => option.id === selected[id]) ? selected[id] : parent.recommendedOptionId;
    return choice === value;
  };
  const questions = card.questions.filter(question => !question.when || matches(question.when.question, question.when.option));
  const conditional = card.conditionalQuestions?.filter(item => Object.entries(item.when).every(([id, value]) => matches(id, value))).map(item => item.question) ?? [];
  return [...questions, ...conditional];
}

function resolvedSelections(
  card: BoundedInterviewCard,
  reply: BoundedInterviewReply | null,
  ask?: string,
  selectionAliases: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const prefilled = ask && card.mode === 'bounded' ? explicitAnswers(ask) : {};
  const selections: Record<string, string> = {};
  for (const [key, value] of Object.entries(prefilled)) {
    if (typeof value === 'string') selections[key] = value;
  }
  for (const q of visibleQuestions(card, reply)) {
    const candidate = reply?.kind === 'answered' ? reply.selectedOptions?.[q.id] : undefined;
    selections[q.id] = candidate && q.options.some(option => option.id === candidate) ? candidate : q.recommendedOptionId;
  }
  for (const [id, value] of Object.entries(prefilled)) {
    if (selections[id] === undefined) selections[id] = value;
  }
  for (const [from, to] of Object.entries(selectionAliases)) {
    if (selections[from] !== undefined && selections[to] === undefined) selections[to] = selections[from]!;
  }
  return selections;
}

function selectionSources(card: BoundedInterviewCard, reply: BoundedInterviewReply | null, ask: string,
  selectionAliases: Readonly<Record<string, string>> = {}): Record<string, 'user' | 'assumed'> {
  const selections = resolvedSelections(card, reply, ask, selectionAliases);
  const explicit = card.mode === 'bounded' ? explicitAnswers(ask) : {};
  const visible = visibleQuestions(card, reply);
  return Object.fromEntries(Object.keys(selections).map(id => {
    const question = visible.find(q => q.id === id);
    const chosen = reply?.kind === 'answered' ? reply.selectedOptions?.[id] : undefined;
    const sourceId = Object.entries(selectionAliases).find(([, alias]) => alias === id)?.[0];
    const user = question ? question.options.some(option => option.id === chosen)
      : explicit[id] !== undefined || (sourceId !== undefined && explicit[sourceId] !== undefined);
    return [id, user ? 'user' : 'assumed'];
  }));
}

function applyReply(
  card: BoundedInterviewCard,
  reply: BoundedInterviewReply | null,
): ResolvedPlanningAssumption[] {
  const edited = reply?.editedAssumptions ?? {};
  const selected = reply?.selectedOptions ?? {};
  const out: ResolvedPlanningAssumption[] = [];

  for (const q of visibleQuestions(card, reply)) {
    const chosenId = reply?.kind === 'answered' ? selected[q.id] : undefined;
    const matched = chosenId ? q.options.find((opt) => opt.id === chosenId) : undefined;
    const option = matched ?? q.options.find((opt) => opt.id === q.recommendedOptionId)!;
    const source: 'user' | 'assumed' = matched ? 'user' : 'assumed';
    out.push({
      source,
      statement: normalizeStatement(`${q.prompt} -> ${option.label}`, source),
    });
  }

  for (const item of card.assumptions) {
    const override = edited[item.id]?.trim();
    if (override) {
      out.push({
        source: 'user',
        statement: normalizeStatement(override, 'user'),
      });
    } else {
      out.push({
        source: item.source,
        statement: normalizeStatement(item.statement, item.source),
      });
    }
  }

  return out;
}

/**
 * 1라운드 짧은 인터뷰를 실행한다.
 * - `skip: true` 또는 `askUser` 미주입 시 기존 무인 흐름과 동일하게 추천 기본값으로 즉시 확정한다.
 * - `timeoutMs` 안에 응답이 없으면 무인 실행을 유지하기 위해 추천 기본값(`outcome: 'timeout'`)으로 진행한다.
 * - 어떤 경우에도 기본(`bounded`) 모드에서 두 번째 질문을 던지지 않는다.
 */
export async function runBoundedInterview(input: {
  readonly ask: string;
  readonly card: BoundedInterviewCard;
  readonly questions?: readonly BoundedInterviewQuestion[];
  readonly askUser?: (card: BoundedInterviewCard, signal?: AbortSignal) => Promise<BoundedInterviewReply>;
  readonly timeoutMs?: number;
  readonly skip?: boolean;
  readonly signal?: AbortSignal;
  readonly selectionAliases?: Readonly<Record<string, string>>;
}): Promise<BoundedInterviewResolution> {
  const selectionCard = input.card;
  const card = input.questions === undefined
    ? input.card
    : { ...input.card, questions: input.questions, conditionalQuestions: undefined };
  if (input.skip || !input.askUser) {
    const resolvedAssumptions = applyReply(card, null);
    return {
      mode: card.mode,
      roundsRun: 0,
      outcome: 'skip',
      card: card,
      selections: resolvedSelections(selectionCard, null, input.ask, input.selectionAliases),
      selectionSources: selectionSources(selectionCard, null, input.ask, input.selectionAliases),
      resolvedAssumptions,
      assumptionsSealSha256: sealPlanningAssumptions({
        ask: input.ask,
        mode: card.mode,
        outcome: 'skip',
        resolvedAssumptions,
      }),
    };
  }

  const waitMs = input.timeoutMs;
  let reply: BoundedInterviewReply | null = null;
  let timedOut = false;

  if (waitMs !== undefined && waitMs > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        input.askUser(card, input.signal).then((r) => ({ timedOut: false as const, reply: r })),
        new Promise<{ timedOut: true }>((resolve) => {
          timer = setTimeout(() => resolve({ timedOut: true }), waitMs);
        }),
      ]);
      if (result.timedOut) {
        timedOut = true;
      } else {
        reply = result.reply;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  } else {
    reply = await input.askUser(card, input.signal);
  }

  if (!timedOut && (!reply || !['accept-recommended', 'skip', 'answered'].includes(reply.kind))) {
    throw new Error('Invalid interview reply');
  }
  const outcome: BoundedInterviewResolution['outcome'] = timedOut
    ? 'timeout'
    : reply!.kind;
  const resolvedAssumptions = applyReply(card, timedOut ? null : reply);

  return {
    mode: card.mode,
    roundsRun: 1,
    outcome,
    card: { ...card, assumptions: card.assumptions.map(item => {
      const edited = reply?.editedAssumptions?.[item.id]?.trim();
      return edited ? { id: item.id, statement: normalizeStatement(edited, 'user'), source: 'user' as const } : item;
    }) },
    selections: resolvedSelections(selectionCard, timedOut ? null : reply, input.ask, input.selectionAliases),
    selectionSources: selectionSources(selectionCard, timedOut ? null : reply, input.ask, input.selectionAliases),
    resolvedAssumptions,
    assumptionsSealSha256: sealPlanningAssumptions({
      ask: input.ask,
      mode: card.mode,
      outcome,
      resolvedAssumptions,
    }),
  };
}
