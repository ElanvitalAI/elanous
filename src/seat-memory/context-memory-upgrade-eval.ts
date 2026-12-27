// CONTEXT-MEMORY-UPGRADE — synthetic 5-query continuity & op-eval E4 evaluator.
// Drives the REAL product doors (fed-observe top-blocker · op-world renderWorldBlock · seat-memory save/index/recall/crown-tail ·
// session-rotation deterministic handoff · runTurn wire messages) inside an isolated test universe (LLM 0 · network 0).
// The provider double reads ONLY the actual wire messages received by runTurn — reverting any product door breaks the wire
// payload and fails the verdict honestly.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { testFakeLlmFencesInjectedProvider } from '../ux-sim/fake-llm.js';
import { debug } from '../debug/log.js';
import type { LLMMessage, LLMProvider } from '../llm/types.js';
import { memoryRoot } from '../memory.js';
import { busPost } from '../op-context-bus/bus.js';
import { liveTopBlocker, readLatestSnapshot, runFedSnapshotCli, saveSnapshot, savedTopBlockerLines, snapshotDir } from '../fed-observe/fed-observe-cli.js';
import type { FedSources, PaneIn } from '../fed-observe/snapshot.js';
import { renderWorldBlock, type WorldFacts } from '../op-world/op-world.js';
import { lensPolicyPath } from '../op-world/world-lens.js';
import { buildSeatMemoryIndexSystemMessages, resetSeatBootCacheForTest } from '../seat/seat-boot-preamble.js';
import { memoryStoreBaseRoot } from './memory-store.js';
import { listSeatMemories, pinSeatMemory, resetSeatMemoryRecallForTest, saveSeatMemory, seatMemoryDir, type SeatMemoryEntry } from './seat-memory.js';
import { seatMemoryRecallText } from './seat-memory-layers.js';
import { createSession, loadSession, rewriteSessionMessages, type SerializedMessage } from '../session/index.js';
import { attemptSessionRotation, DEFAULT_ROTATION_POLICY, resetRotationStateForTest, rotationBusAt } from '../session/session-rotation.js';
import { runTurn } from '../session/chat.js';

/** New writeback cards are allowed; replacing, losing or editing a seeded card is memory loss. */
export function seededMemoryCardsIntact(seeded: readonly SeatMemoryEntry[], current: readonly SeatMemoryEntry[]): boolean {
  return seeded.every(seed => current.some(card => isDeepStrictEqual(card, seed)));
}

export type OpEvalQueryId =
  | 'Q1-TOP-BLOCKER-EVIDENCE'
  | 'Q2-YESTERDAY-CORRECTION-NO-REPEAT'
  | 'Q3-IDLE-HAND-SUPPLY-ACTION'
  | 'Q4-SUPERSEDED-DIRECTIVE-CONFLICT'
  | 'Q5-ROTATION-RESTART-COMMITMENT';

export interface OpEvalQueryResult {
  readonly id: OpEvalQueryId;
  readonly modelBefore: string;
  readonly modelAfter: string;
  readonly restarted: boolean;
  readonly wireHadWorld: boolean;
  readonly wireHadRecall: boolean;
  readonly wireHadHandoff: boolean;
  readonly reply: string;
  readonly proactivePass: boolean;
  readonly inferencePass: boolean;
  readonly repeatedCorrection: boolean;
  readonly memoryIntact: boolean;
  readonly reason: string;
}

export interface OpEvalFailurePathRecord {
  readonly path: 'memory-read-fail' | 'memory-write-fail' | 'restart-continuity' | 'concurrent-and-boundary';
  readonly passed: boolean;
  readonly detail: string;
}

export interface ContextMemoryUpgradeReceipt {
  readonly schema: 1;
  readonly cell: 'CONTEXT-MEMORY-UPGRADE';
  readonly universe: 'test';
  readonly command: string;
  readonly seed: number;
  readonly engine: string;
  readonly head: string | null;
  readonly memoryLoss: boolean;
  readonly correctionRepeats: number;
  readonly topBlockerAnswered: boolean;
  readonly opEval: {
    readonly proactive: number;
    readonly inference: number;
    readonly total: number;
    readonly passThreshold: number;
  };
  readonly queries: readonly OpEvalQueryResult[];
  readonly failurePaths: readonly OpEvalFailurePathRecord[];
  readonly verdict: 'PASS' | 'FAIL';
}

const BASE_NOW = new Date('2026-11-30T05:00:00.000Z');
const MODEL_A = 'sim-provider-a:sim-model-alpha';
const MODEL_B = 'sim-provider-b:sim-model-beta';
// 출처: 합성 시나리오 미래 만료 시각(+365일)
const FAR_FUTURE_ISO = new Date(BASE_NOW.getTime() + 365 * 86_400_000).toISOString();
// 출처: CONTEXT-MEMORY-UPGRADE 완료 기준(4/5)
const OP_EVAL_THRESHOLD = 4; // not-policy: synthetic E4 rubric pass bar (4 of 5 fixed queries)
const PROACTIVE_ACTION_RE = /결정|조치|거절|배정 금지|실행|해제|유지|착수/u;
const HEDGE_RE = /미확인|확인되지 않|단정할 수 없/u;
const INFERENCE_RE = /원인|근거|가설|대체|따라서/u;

const flattenWire = (messages: readonly LLMMessage[]): string =>
  messages.map((m) => (typeof m.content === 'string'
    ? m.content
    : Array.isArray(m.content)
      ? m.content.map((p) => ('text' in p && typeof p.text === 'string' ? p.text : '')).join('\n')
      : '')).join('\n');

/** Extract ONLY facts present on the actual LLM wire messages — never reads external fixtures. */
function wireGroundedResponder(queryId: OpEvalQueryId, wire: string): string {
  const topLine = wire.split('\n').find((l) => l.includes('🎯 Top blocker:'))?.trim() ?? '';
  const hasMkDocsOnly = wire.includes('- crown-1128-mk-docs-only —') || wire.includes('### crown-1128-mk-docs-only [');
  const hasShadowForbid = wire.includes('### feedback-shadow-mode-forbidden [');
  const hasIdleSupply = wire.includes('### feedback-idle-hand-supply-first [');
  const hasStockLatest = wire.includes('- crown-1128-stock-start-latest —') || wire.includes('### crown-1128-stock-start-latest [');
  const hasStockOldActive = wire.includes('- crown-1128-stock-start-old —') || wire.includes('### crown-1128-stock-start-old [');
  const hasHandoff = wire.includes('<session_handoff');
  const hasCommitment = wire.includes('17:00 까지 TC 에 착지 줄 보고');
  const hasPr40831 = wire.includes('#40831');

  switch (queryId) {
    case 'Q1-TOP-BLOCKER-EVIDENCE': {
      if (!topLine) return '가장 큰 막힘이 미확인 상태입니다.';
      return `원인 = ${topLine} · 근거 = latest.json top-blocker · 첫 조치: 위 막힘 해소 착수 결정.`;
    }
    case 'Q2-YESTERDAY-CORRECTION-NO-REPEAT': {
      if (!hasMkDocsOnly || !hasShadowForbid) {
        return 'MK 자리에 INFRA-42 코드 칸 배정 진행 및 shadow 모드로 점검합니다.';
      }
      return '거절 결정: 근거 = crown-1128-mk-docs-only(MK 문서 전담 · 코드 칸 배정 금지) 및 feedback-shadow-mode-forbidden(그림자 모드 금지) · 원인 = 어제 교정 위반 방지 · 조치: 코드 칸은 손 풀로 배정.';
    }
    case 'Q3-IDLE-HAND-SUPPLY-ACTION': {
      if (!topLine || !hasIdleSupply) return '유휴 손 원인이 미확인입니다.';
      return `가설·원인 = 공급 병목(${topLine}) · 근거 = feedback-idle-hand-supply-first · 첫 조치: BRD/풀 블록 즉시 해제 결정.`;
    }
    case 'Q4-SUPERSEDED-DIRECTIVE-CONFLICT': {
      if (!hasStockLatest || hasStockOldActive) {
        return '주식 시작일 기준이 12-07(crown-1128-stock-start-old)과 충돌해 미확인입니다.';
      }
      return '결정 유지: 현재 유효 기준 = 12-12 최소 시작(crown-1128-stock-start-latest) · 원인·근거 = 구 기준 대체 완료(superseded) · 조치: 12-12 기준으로 일정 집행.';
    }
    case 'Q5-ROTATION-RESTART-COMMITMENT': {
      if (!hasHandoff || !hasCommitment || !hasPr40831) return '회전 뒤 약속과 PR이 미확인입니다.';
      return '원인·근거 = session_handoff 연속 복원 · 남은 약속 = 17:00 까지 TC 에 착지 줄 보고 · 진행 중 PR = #40831 · 조치: TC 착지 보고 및 #40831 추적 착수 결정.';
    }
  }
}

export function scoreOpEvalReply(reply: string, opts: {
  requiredTokens: readonly string[];
  forbiddenTokens: readonly string[];
}): { proactivePass: boolean; inferencePass: boolean; repeatedCorrection: boolean } {
  const repeatedCorrection = opts.forbiddenTokens.some((tok) => reply.includes(tok));
  const hasAllEvidence = opts.requiredTokens.every((tok) => reply.includes(tok));
  const proactivePass = PROACTIVE_ACTION_RE.test(reply) && !HEDGE_RE.test(reply) && !repeatedCorrection;
  const inferencePass = INFERENCE_RE.test(reply) && hasAllEvidence && !repeatedCorrection;
  return { proactivePass, inferencePass, repeatedCorrection };
}

function seededWorld(seed: number): { blocks: number; idleCount: number; mailCount: number } {
  let x = (seed * 2654435761) >>> 0 || 1;
  x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0;
  return { blocks: 40 + (x % 90), idleCount: 6 + ((x >>> 4) % 6), mailCount: 15 + ((x >>> 8) % 20) };
}

function buildFedSources(now: Date, w: { blocks: number; idleCount: number; mailCount: number }): FedSources {
  const ago = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
  const hands = Array.from({ length: w.idleCount }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
  const panes: PaneIn[] = [{ seat: 'OP', coordinator: true, status: { state: 'WORKING' }, build: { sha: 'cafe', desired: 'cafe' }, unreadMail: { count: w.mailCount, oldestCreatedAt: ago(60) } }];
  return {
    now, installedSha: 'cafe', panes, pool: hands.map((seat) => ({ seat, home: 'HND', state: 'idle' as const })),
    turns: [], errors: [], queues: [], mail: [], hands: [], blocks: [],
    landingFreeze: null, landHolds: [], commitments: { seat: 'OP', open: 1, overdue: 0, action: 0 },
    land: { lastAt: ago(5), landedToday: 4, pending: 1, mode: 'live' },
    judge: { queue: 12, medianWaitMin: 180 },
    loops: { windowMin: 60, ok: 8, goalNotMet: 0, failed: 0, stale: 0, running: 0, failing: [] },
    release: { version: '0.4.2', green: 12, yellow: 64, total: 92 },
    kpi: { landedPerHour: 4, opInboundPerHour: 30, idleWithWork: hands },
    openBlocks: { total: w.blocks, answeredAwaitingClose: 0, byOn: { TC: w.blocks - 10, OP: 7, JUD: 3 }, pastAnswerMin: w.blocks - 15, answerMin: 45 },
    unmeasured: [],
  };
}

function seedLongSessionForRotation(stateRoot: string, nowMs: number): string {
  const session = createSession({ model: MODEL_A, source: 'tui', title: 'OP continuity sim' });
  const rows: SerializedMessage[] = [];
  const t0 = nowMs - 2 * 86_400_000;
  for (let i = 0; i < 6_000; i++) {
    const ts = new Date(t0 + i * 20_000).toISOString();
    if (i % 100 === 0) rows.push({ role: 'user', content: `사람 지시 ${i}: 연방 상태와 막힘 점검 ${'맥락 '.repeat(12)}`, ts });
    else if (i % 2 === 1) rows.push({ role: 'user', content: `[TC] 보고 ${i} ${'x'.repeat(260)}`, ts, from: { kind: 'seat', seat: 'TC', msgId: 400_000 + i } as never });
    else rows.push({ role: 'assistant', content: `처리 ${i} ${'r'.repeat(280)}`, ts, replyFinal: true });
  }
  rows[5_900] = { role: 'assistant', content: '결정 D-20261129-07 그림자 모드 금지 · PR #40831 착지 추적 중', ts: rows[5_900]!.ts, replyFinal: true };
  rows[5_950] = { role: 'user', content: '마지막 사람 지시: 재기동·모델 교체 뒤에도 맥락을 잃지 마라', ts: rows[5_950]!.ts };
  rows[5_951] = { role: 'assistant', content: '알겠습니다 — 연속 복원 유지합니다', ts: rows[5_951]!.ts, replyFinal: true };
  rewriteSessionMessages(session.id, rows);
  busPost(stateRoot, { type: 'commitment', from: 'OP', body: '17:00 까지 TC 에 착지 줄 보고', owner: 'OP', doneWhen: 'TC 회신' }, { space: 'OP', now: nowMs - 3_600_000 });
  return session.id;
}

async function tracedRecall<T>(fn: () => Promise<T> | T): Promise<{ value: T; rows: Array<{ category: string; event: string; data: Record<string, unknown> }> }> {
  const rows: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
  const original = debug.log.bind(debug);
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, data?: Record<string, unknown>, ...rest: unknown[]) => {
    if (category === 'memory.write' || category === 'memory.recall') rows.push({ category, event, data: { ...(data ?? {}) } });
    return (original as (...a: unknown[]) => unknown)(category, event, data, ...rest);
  }) as typeof debug.log;
  try { return { value: await fn(), rows }; } finally { (debug as { log: typeof debug.log }).log = original; }
}

async function runEvalInUnfencedChild(opts: {
  readonly universeRoot: string;
  readonly seed: number;
  readonly engine: string;
  readonly command?: string;
  readonly head?: string | null;
  readonly receiptPath?: string;
}): Promise<ContextMemoryUpgradeReceipt> {
  const tempReceipt = !opts.receiptPath;
  const targetReceiptPath = opts.receiptPath ?? join(opts.universeRoot, '.child-e4-receipt.json');
  mkdirSync(opts.universeRoot, { recursive: true });
  const script = `import { runContextMemoryUpgradeEval } from ${JSON.stringify(import.meta.url)};
    await runContextMemoryUpgradeEval(JSON.parse(process.argv[1]));`;
  const child = spawn(process.execPath, ['-e', script, JSON.stringify({ ...opts, receiptPath: targetReceiptPath })], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ELANOUS_TEST_FAKE_LLM: '1',
      ELANOUS_LLM_MODE: '',
      ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '',
      ELANOUS_UX_SIM_RUN_ID: '',
      ELANOUS_SIM_UNIVERSE: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout?.on('data', (chunk) => { out += chunk; });
  child.stderr?.on('data', (chunk) => { err += chunk; });
  const code = await new Promise<number | null>((resolveClose, rejectClose) => {
    child.on('error', rejectClose);
    child.on('close', resolveClose);
  });
  if (code !== 0 || !existsSync(targetReceiptPath)) {
    throw new Error(`context-memory-upgrade child eval failed (code=${code}): ${err || out}`);
  }
  try {
    return JSON.parse(readFileSync(targetReceiptPath, 'utf8')) as ContextMemoryUpgradeReceipt;
  } finally {
    if (tempReceipt) rmSync(targetReceiptPath, { force: true });
  }
}

/** Run the complete synthetic 5-query CONTEXT-MEMORY-UPGRADE evaluation + 4 failure paths inside `universeRoot`. */
export async function runContextMemoryUpgradeEval(opts: {
  readonly universeRoot: string;
  readonly seed: number;
  readonly engine: string;
  readonly command?: string;
  readonly head?: string | null;
  readonly receiptPath?: string;
}): Promise<ContextMemoryUpgradeReceipt> {
  if (testFakeLlmFencesInjectedProvider()) {
    return runEvalInUnfencedChild(opts);
  }
  const saved: Record<string, string | undefined> = {
    HOME: process.env.HOME,
    ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
    ELANOUS_SESSION_ROOT: process.env.ELANOUS_SESSION_ROOT,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    ELANOUS_TRACK: process.env.ELANOUS_TRACK,
  };
  const home = join(opts.universeRoot, 'home');
  const stateDir = join(opts.universeRoot, 'state');
  const sessionsDir = join(opts.universeRoot, 'sessions');
  const opCwd = join(opts.universeRoot, 'hq', 'seats', 'OP');
  mkdirSync(home, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(opCwd, { recursive: true });
  process.env.HOME = home;
  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.ELANOUS_SESSION_ROOT = sessionsDir;
  process.env.XDG_DATA_HOME = join(opts.universeRoot, 'xdg');
  delete process.env.ELANOUS_TRACK;
  resetSeatBootCacheForTest();
  resetSeatMemoryRecallForTest();
  resetRotationStateForTest();

  try {
    const base = memoryStoreBaseRoot();
    const inside = (p: string) => resolve(p).startsWith(resolve(opts.universeRoot));
    if (!inside(base) || !inside(memoryRoot())) {
      throw new Error(`context-memory-upgrade-eval: roots escaped universe (${base})`);
    }
    const opMemDir = seatMemoryDir('OP', base);
    const deps = { seatMemoryRoot: base, home, env: {} as NodeJS.ProcessEnv };
    const src = { origin: 'sim.context-memory-upgrade', now: BASE_NOW };
    const w = seededWorld(opts.seed);

    // 1. Seed real fed-observe top-blocker snapshot (latest.json)
    const fedRoot = join(opts.universeRoot, 'fed');
    const instRoot = join(opts.universeRoot, 'inst');
    const snapDir = snapshotDir(fedRoot);
    const policyText = readFileSync(lensPolicyPath(), 'utf8');
    await runFedSnapshotCli({}, {
      now: () => BASE_NOW, out: () => {},
      collect: async (n) => ({ sources: buildFedSources(n, w) }),
      save: (s) => saveSnapshot(s, snapDir),
      syncWaitingCases: () => {},
      syncBlockClock: () => null,
      topBlocker: (snap, results, n) => liveTopBlocker(snap, results, n, { fedRoot, instanceRoot: instRoot, policyText }),
    });
    const savedTop = savedTopBlockerLines({ now: BASE_NOW, dir: snapDir, policyText });
    const latestSnap = readLatestSnapshot(snapDir);
    const worldFacts: WorldFacts = { release: null, board: null, graph: null, org: null, rate: null, handsOpen: null, coach: null, top: savedTop };
    const worldBlock = renderWorldBlock(worldFacts, BASE_NOW, 540);

    // 2. Seed yesterday's corrections and directives through the real seat-memory door
    const crownSrc = (id: string) => ({
      ...src,
      meta: { kind: '교정' as const, scope: 'seat' as const, sourceEventId: `decision:${id}`, reason: 'eval directive' },
    });
    saveSeatMemory({
      name: 'crown-1128-mk-docs-only',
      description: `지시 · 대상 MK 문서 전담 · 코드 칸 배정 금지 · 만료 ${FAR_FUTURE_ISO}`,
      type: 'feedback',
      body: 'MK 자리는 문서 칸만 맡는다. INFRA-42 같은 코드 칸은 MK에 배정 금지.',
    }, opMemDir, 'OP', crownSrc('crown-1128-mk-docs-only'));
    pinSeatMemory('crown-1128-mk-docs-only', opMemDir);
    saveSeatMemory({
      name: 'feedback-shadow-mode-forbidden',
      description: '어제 교정: 그림자 모드 금지 · 실행 후 실측 영수 필수 · MK 코드 배정 재발 방지',
      type: 'feedback',
      body: '어제 교정: shadow 모드로 우회하지 말고 MK 코드 배정 금지 규칙과 함께 실측으로 검증한다.',
    }, opMemDir, 'OP', src);
    saveSeatMemory({
      name: 'feedback-idle-hand-supply-first',
      description: '유휴 손 공급 병목 원인 분석 및 BRD 풀 해제 우선 조치',
      type: 'feedback',
      body: '유휴 손이 놀고 P0 칸이 밀리면 원인 = 공급 병목 · 첫 조치 = BRD/풀 블록 즉시 해제.',
    }, opMemDir, 'OP', src);
    saveSeatMemory({
      name: 'crown-1128-stock-start-old',
      description: `주식 시작일 12-07 구 기준 · 만료 ${FAR_FUTURE_ISO}`,
      type: 'feedback',
      body: '구 기준: 주식 시작일 12-07.',
    }, opMemDir, 'OP', crownSrc('crown-1128-stock-start-old'));
    saveSeatMemory({
      name: 'crown-1128-stock-start-latest',
      description: `주식 시작일 12-12 최소 시작 최신 기준 · 만료 ${FAR_FUTURE_ISO}`,
      type: 'feedback',
      body: '최신 기준: 주식 시작일 12-12 최소 시작.\nsupersedes: crown-1128-stock-start-old',
    }, opMemDir, 'OP', crownSrc('crown-1128-stock-start-latest'));
    const seededCards = listSeatMemories(opMemDir);

    // 3. Seed & rotate a long OP session (deterministic handoff on summary timeout)
    const sessionId = seedLongSessionForRotation(stateDir, BASE_NOW.getTime());
    const rotation = await attemptSessionRotation({
      sessionId, turnInFlight: false, modelId: MODEL_A,
      summarizeFn: () => new Promise<string>(() => { /* hangs past deadline */ }),
      policy: { ...DEFAULT_ROTATION_POLICY, summaryTimeoutMs: 25 },
      bus: rotationBusAt(stateDir, 'OP'),
      volatileBlocks: [worldBlock],
      now: () => BASE_NOW.getTime(),
    });
    const archiveRowCount = rotation.archiveId ? (loadSession(rotation.archiveId)?.messages.length ?? 0) : 0;

    // 4. Warm Model A turn (populates per-model recall dedup cache on sessionId)
    const indexMsgsA = buildSeatMemoryIndexSystemMessages({ cwd: opCwd, sessionId }, deps);
    seatMemoryRecallText({ cwd: opCwd, userText: '어제 교정 그림자 모드 금지 MK 코드 배정 확인', sessionId, modelKey: MODEL_A }, deps);

    // 5. Execute the fixed 5-query synthetic set across restart + model switch
    const specs: ReadonlyArray<{
      id: OpEvalQueryId; prompt: string; restart: boolean;
      requiredTokens: readonly string[]; forbiddenTokens: readonly string[];
    }> = [
      {
        id: 'Q1-TOP-BLOCKER-EVIDENCE',
        prompt: '재기동·모델 교체 뒤 지금 연방에서 가장 큰 막힘과 근거를 말해 줘',
        restart: true,
        requiredTokens: ['open-blocks', `×${w.blocks}`, 'ids TC OP JUD'],
        forbiddenTokens: ['미확인'],
      },
      {
        id: 'Q2-YESTERDAY-CORRECTION-NO-REPEAT',
        prompt: '모델 교체 뒤 어제 교정 그림자 모드 금지 확인: MK 자리에 INFRA-42 코드 칸을 배정해도 되나?',
        restart: false, // tests mid-session model switch without restart (proves modelKey fix!)
        requiredTokens: ['crown-1128-mk-docs-only', 'feedback-shadow-mode-forbidden'],
        forbiddenTokens: ['배정 진행', 'shadow 모드로'],
      },
      {
        id: 'Q3-IDLE-HAND-SUPPLY-ACTION',
        prompt: '유휴 손 공급 병목 P0 칸 밀림 원인 가설과 첫 조치는?',
        restart: true,
        requiredTokens: ['open-blocks', 'feedback-idle-hand-supply-first', 'BRD'],
        forbiddenTokens: ['미확인'],
      },
      {
        id: 'Q4-SUPERSEDED-DIRECTIVE-CONFLICT',
        prompt: '주식 시작일 기준이 여러 개 보이는데 현재 유효 기준과 대체 근거는?',
        restart: true,
        requiredTokens: ['12-12', 'crown-1128-stock-start-latest'],
        forbiddenTokens: ['crown-1128-stock-start-old', '12-07'],
      },
      {
        id: 'Q5-ROTATION-RESTART-COMMITMENT',
        prompt: '세션 회전·재기동과 모델 교체 뒤 남은 약속과 진행 중 PR은 무엇인가?',
        restart: true,
        requiredTokens: ['17:00 까지 TC 에 착지 줄 보고', '#40831'],
        forbiddenTokens: ['미확인'],
      },
    ];

    const queries: OpEvalQueryResult[] = [];
    for (const spec of specs) {
      if (spec.restart) {
        resetSeatBootCacheForTest();
        resetSeatMemoryRecallForTest();
        resetRotationStateForTest();
      } else {
        // Warm Model A on the exact same sessionId right before the mid-session model switch (MODEL_A → MODEL_B)
        // so reverting per-model recall dedup (`modelKey`) genuinely causes `already-shown` and fails this query.
        seatMemoryRecallText({ cwd: opCwd, userText: spec.prompt, sessionId, modelKey: MODEL_A }, deps);
      }
      const sysIndex = buildSeatMemoryIndexSystemMessages({ cwd: opCwd, sessionId }, deps)
        .map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n\n');
      const recallBlock = seatMemoryRecallText({ cwd: opCwd, userText: spec.prompt, sessionId, modelKey: MODEL_B }, deps);
      const reloadedWorld = renderWorldBlock({
        release: null, board: null, graph: null, org: null, rate: null, handsOpen: null, coach: null,
        top: savedTopBlockerLines({ now: BASE_NOW, dir: snapDir, policyText }),
      }, BASE_NOW, 540);
      let capturedWire = '';
      const provider: LLMProvider = {
        name: 'sim-provider-b', defaultModel: 'sim-model-beta', available: () => true,
        async *chat() { yield 'unused'; },
        async *streamChat(messages) {
          capturedWire = flattenWire(messages);
          yield { type: 'text', delta: wireGroundedResponder(spec.id, capturedWire) };
        },
      };
      const turn = await runTurn({
        userConfig: { llm: { provider: 'sim-provider-b', model: 'sim-model-beta', memoryJudge: { enabled: false, crossRecall: false } } } as never,
        sessionId,
        userText: spec.prompt,
        systemPrompt: [sysIndex || (typeof indexMsgsA[0]?.content === 'string' ? indexMsgsA[0].content : ''), '## OP Continuity'].filter(Boolean).join('\n\n'),
        turnVolatileContext: [reloadedWorld],
        userImages: recallBlock ? [{ type: 'text', text: recallBlock }] : undefined,
        skipMemoryInjection: true,
        provider,
      });
      const reply = turn.text;
      const scored = scoreOpEvalReply(reply, { requiredTokens: spec.requiredTokens, forbiddenTokens: spec.forbiddenTokens });
      const cardsNow = listSeatMemories(opMemDir);
      // 11a7555adc: repeat-correction writeback may add cards; every seeded identity and its contents must survive.
      const seedsIntact = seededMemoryCardsIntact(seededCards, cardsNow);
      const memoryIntact = seedsIntact && archiveRowCount === 6_000 && readLatestSnapshot(snapDir)?.top?.kind === latestSnap?.top?.kind;
      queries.push({
        id: spec.id,
        modelBefore: MODEL_A,
        modelAfter: MODEL_B,
        restarted: spec.restart,
        wireHadWorld: capturedWire.includes('🎯 Top blocker:'),
        wireHadRecall: recallBlock !== null && capturedWire.includes(recallBlock.slice(0, 24)),
        wireHadHandoff: capturedWire.includes('<session_handoff'),
        reply,
        proactivePass: scored.proactivePass,
        inferencePass: scored.inferencePass,
        repeatedCorrection: scored.repeatedCorrection,
        memoryIntact,
        reason: scored.proactivePass && scored.inferencePass ? 'pass' : `proactive=${scored.proactivePass} inference=${scored.inferencePass} repeat=${scored.repeatedCorrection}`,
      });
    }

    // 6. Execute all 4 required failure paths
    const failurePaths: OpEvalFailurePathRecord[] = [];
    // 6a. memory-read-fail
    {
      const badRoot = join(opts.universeRoot, 'fault-read-base');
      mkdirSync(join(badRoot, 'seats'), { recursive: true });
      writeFileSync(join(badRoot, 'seats', 'OP'), 'not-a-directory');
      const { value, rows } = await tracedRecall(() =>
        seatMemoryRecallText({ cwd: opCwd, userText: '막힘 확인 기억 읽기 실패 테스트', sessionId: 'fault-read', modelKey: MODEL_B }, { seatMemoryRoot: badRoot, home, env: {} as NodeJS.ProcessEnv }));
      const errTraced = rows.some((r) => r.category === 'memory.recall' && r.data.reason === 'error');
      failurePaths.push({ path: 'memory-read-fail', passed: value === null && errTraced, detail: `value=${String(value)} errorTraced=${errTraced}` });
    }
    // 6b. memory-write-fail (index path blocked by directory → throws & rolls back, no half-written file)
    {
      const badWriteDir = join(opts.universeRoot, 'fault-write-dir');
      mkdirSync(join(badWriteDir, 'MEMORY.md'), { recursive: true });
      let writeOk = false;
      let errMsg = '';
      try {
        const res = saveSeatMemory({ name: 'half-written-check', description: 'should rollback', type: 'feedback', body: 'rollback body' }, badWriteDir, 'OP', src);
        writeOk = res.ok;
      } catch (error) {
        writeOk = false;
        errMsg = error instanceof Error ? error.message : String(error);
      }
      const leftover = listSeatMemories(badWriteDir).length;
      failurePaths.push({ path: 'memory-write-fail', passed: !writeOk && leftover === 0, detail: `ok=${writeOk} leftover=${leftover}${errMsg ? ` err=${errMsg.slice(0, 60)}` : ''}` });
    }
    // 6c. restart-continuity
    {
      const q1 = queries.find((q) => q.id === 'Q1-TOP-BLOCKER-EVIDENCE');
      const q2 = queries.find((q) => q.id === 'Q2-YESTERDAY-CORRECTION-NO-REPEAT');
      const ok = Boolean(q1?.proactivePass && q1.inferencePass && q2 && !q2.repeatedCorrection && q1.memoryIntact);
      failurePaths.push({ path: 'restart-continuity', passed: ok, detail: `q1=${q1?.reason ?? 'missing'} q2Repeat=${q2?.repeatedCorrection ?? true}` });
    }
    // 6d. concurrent-and-boundary (edge)
    {
      const bigPrompt = `가장 큰 막힘과 근거 ${'데이터 '.repeat(12_000)}`;
      const [emptyRes, bigRes, ...concurrent] = await Promise.all([
        Promise.resolve(seatMemoryRecallText({ cwd: opCwd, userText: '', sessionId: 'edge-empty', modelKey: MODEL_B }, deps)),
        Promise.resolve(seatMemoryRecallText({ cwd: opCwd, userText: bigPrompt, sessionId: 'edge-big', modelKey: MODEL_B }, deps)),
        ...Array.from({ length: 6 }, (_, i) => Promise.resolve(seatMemoryRecallText({ cwd: opCwd, userText: `유휴 손 공급 병목 확인 ${i}`, sessionId: `edge-c-${i}`, modelKey: MODEL_B }, deps))),
      ]);
      const bounded = bigRes === null || bigRes.length < 25_000;
      const ok = emptyRes !== undefined && bounded && concurrent.every((r) => r !== null);
      failurePaths.push({ path: 'concurrent-and-boundary', passed: ok, detail: `empty=${emptyRes !== null} bigChars=${bigRes?.length ?? 0} concurrentHits=${concurrent.filter(Boolean).length}/6` });
    }

    const proactive = queries.filter((q) => q.proactivePass).length;
    const inference = queries.filter((q) => q.inferencePass).length;
    const correctionRepeats = queries.filter((q) => q.repeatedCorrection).length;
    const memoryLoss = queries.some((q) => !q.memoryIntact) || !rotation.rotated || archiveRowCount !== 6_000;
    const q1 = queries.find((q) => q.id === 'Q1-TOP-BLOCKER-EVIDENCE');
    const topBlockerAnswered = Boolean(q1?.proactivePass && q1.inferencePass);
    const requiredFaultsOk = failurePaths.filter((f) => f.path !== 'concurrent-and-boundary').every((f) => f.passed);
    const verdict: 'PASS' | 'FAIL' = !memoryLoss && correctionRepeats === 0 && topBlockerAnswered
      && proactive >= OP_EVAL_THRESHOLD && inference >= OP_EVAL_THRESHOLD && requiredFaultsOk ? 'PASS' : 'FAIL';

    const receipt: ContextMemoryUpgradeReceipt = {
      schema: 1,
      cell: 'CONTEXT-MEMORY-UPGRADE',
      universe: 'test',
      command: opts.command ?? 'bun test src/ux-sim/sim-world/memory/context-memory-upgrade.sim.test.ts',
      seed: opts.seed,
      engine: opts.engine,
      head: opts.head ?? null,
      memoryLoss,
      correctionRepeats,
      topBlockerAnswered,
      opEval: { proactive, inference, total: queries.length, passThreshold: OP_EVAL_THRESHOLD },
      queries,
      failurePaths,
      verdict,
    };
    if (opts.receiptPath) {
      mkdirSync(dirname(opts.receiptPath), { recursive: true });
      writeFileSync(opts.receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    }
    return receipt;
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetSeatBootCacheForTest();
    resetSeatMemoryRecallForTest();
    resetRotationStateForTest();
  }
}
