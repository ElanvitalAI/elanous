import { runAskLaunchFlow } from '../../../self-dev/ask-launch-flow.js';
import { CLI_HARNESS_ASK_ENTRANCE } from '../../../self-dev/entrance-registry.js';
import { tracedPathReferences } from '../../../self-implement/goal-author.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const id = 'HARNESS-ASK-PATH-INFLATION';
const targets = [
  'apps/desktop/src/main.ts',
  'apps/desktop/src/first-run-setup.ts',
  'apps/desktop/src/first-run-setup.test.ts',
  'src/ux-sim/worlds/packs/desktop/firstrun-no-ai.yaml',
  'src/ux-sim/sim-world/desktop/firstrun-no-ai.ts',
];
const siblingNames = [
  'first-run-ai-list.test.ts', 'first-run-ai-list.fixture.ts', 'first-run-host.ts', 'first-run-host.test.ts',
  'first-run-ai-list.ts', 'first-run-view.ts', 'first-run-state.ts', 'first-run-types.ts',
];
const siblingPaths = siblingNames.map((name) => `apps/desktop/src/${name}`);
const targetLine = (paths: readonly string[]) => `대상 경로: ${paths.join(' · ')}`;

function outcome(ok: boolean, observed: unknown): SimWorldScenarioOutcome {
  return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
}

async function observeLaunch(ctx: SimWorldScenarioContext, askText: string, declaration: string) {
  const document = [
    declaration, '## WHAT TO BUILD', '첫 실행 설정을 구현한다.', '## TRACED PATHS',
    ...targets.map((path) => `- ${path}`),
  ].join('\n');
  let precheck: Record<string, unknown> | undefined;
  let authorCalls = 0;
  const result = await runAskLaunchFlow({
    entrance: CLI_HARNESS_ASK_ENTRANCE,
    inputSource: 'ask',
    askText,
    liveRunWindowMinutes: 30,
    recentChangeWindowDays: 7,
    forceRequested: false,
    decomposeBeforeLaunch: false,
    cardsTouchingPaths: [],
  }, {
    cwd: () => ctx.universeRoot,
    now: () => 0,
    print: () => {},
    log: (event, data) => { if (event === 'goal-precheck') precheck = data; },
    isInteractive: () => false,
    readLine: async () => { throw new Error('unexpected interactive prompt'); },
    readFile: () => document,
    writeFile: () => {},
    measureInvokerBehindDefaultBranch: () => ({ state: 'unmeasurable', reason: 'simulated Git boundary' }),
    measureToolTreeBehindDefaultBranch: () => null,
    priorBlockSamples: () => [],
    recentAuthoringSamples: () => [],
    authorGoal: async () => {
      authorCalls += 1;
      return { path: 'virtual-authored-goal.md' };
    },
    relativeToCwd: (path) => path,
    buildPreflightDeps: async () => ({
      readGoalDocument: () => document,
      tracedPaths: (source) => tracedPathReferences(source).map(({ path }) => path),
      inspectLaunchingTree: () => ({ kind: 'unmeasurable', error: 'simulated Git boundary' }),
      listOpenPrs: () => [],
      listUnfinishedRuns: () => [],
      listCompletedRuns: () => ({ entries: [], unreadableRuns: 0 }),
      listInterruptedRuns: () => ({ entries: [], unreadableRuns: 0 }),
      listPreexistingFailureTestFiles: () => ({ state: 'checked', files: [] }),
      countRecentChanges: () => ({}),
    }),
  });
  const observation = {
    kind: result.kind,
    authorCalls,
    verdict: precheck?.verdict,
    targetPathCount: precheck?.targetPathCount,
    reasons: precheck?.reasons,
  };
  ctx.recorder.event('ask-path-inflation-observed', observation);
  return observation;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: `${id}-SUPERVISORS`,
    title: 'Authored list and file-specific limits allow first-run implementation',
    async run(ctx) {
      const ask = [
        targetLine([...targets, ...siblingPaths.map((path) => `${path} — 참고`)]),
        'first-run-host.ts 는 읽기만 · main.ts 는 변경 금지 (정확한 문구는 기존 흐름 참고)',
        '첫 실행을 구현한다.',
      ].join('\n');
      const result = await observeLaunch(ctx, ask, `## 대상 경로\n${targets.map((path) => `- ${path}`).join('\n')}`);
      return outcome(result.kind === 'launch' && result.verdict === 'pass' && result.targetPathCount === 5, result);
    },
  },
  {
    id: `${id}-EDGES`,
    title: 'Keep the scope cap, hint fallback, and request-wide no-write guard',
    async run(ctx) {
      const wide = [...targets, ...siblingPaths.slice(0, 4)];
      const declared = await observeLaunch(ctx, targetLine(targets), targetLine(wide));
      const fallback = await observeLaunch(ctx, targetLine(wide), '');
      const readOnly = await observeLaunch(ctx, '이번 요청은 읽기 전용이다. src/a.ts를 포함해 어떤 파일도 수정하지 마라', '');
      const capHeld = [declared, fallback].every((result) => result.kind === 'stopped-by-preflight'
        && result.verdict === 'needs-rewrite' && result.targetPathCount === 9
        && Array.isArray(result.reasons) && result.reasons.some((reason) => String(reason).includes('대상 경로 9개 > 8')));
      return outcome(capHeld && readOnly.kind === 'stopped-before-authoring' && readOnly.authorCalls === 0,
        { declared, fallback, readOnly });
    },
  },
  {
    id: `${id}-EVENT`,
    title: 'Replay the December 14 first-run ask through the shared launch entry',
    async run(ctx) {
      const ask = [
        targetLine(targets),
        `참고 파일은 ${siblingNames.join(', ')}. first-run-host.ts (읽기만)`,
        '첫 실행을 구현한다.',
      ].join('\n');
      const result = await observeLaunch(ctx, ask, targetLine(targets));
      return outcome(result.kind === 'launch' && result.authorCalls === 1
        && result.verdict === 'pass' && result.targetPathCount === 5, result);
    },
  },
];
