import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderReview, reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir, type ConfigDirOverrideSource } from '../../../elanous-config-dir.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HEAD_OID = '0123456789abcdef0123456789abcdef01234567';
const BASE_OID = 'aaaabbbbccccddddeeeeffff0000111122223333';
const TARGET_TOKEN = 'EXCERPT_BOUNDARY_TOKEN_42';

function buildLargeHelperSource(): string {
  const lines: string[] = [];
  for (let i = 1; i <= 260; i += 1) {
    if (i === 135) {
      lines.push(`export function verifyBoundaryTarget(): string { return '${TARGET_TOKEN}'; }`);
    } else {
      lines.push(`export function helperPaddingLine${i}(): string { return '${'x'.repeat(50)}-${i}'; }`);
    }
  }
  return lines.join('\n');
}

function makeDeps(o: {
  largeHelperBody: string;
  pr: string;
  prompts: string[];
  replies: string[];
}): SelfReviewCliDeps {
  const prDiff = [
    'diff --git a/src/other-caller.ts b/src/other-caller.ts',
    'index 1111111..2222222 100644',
    '--- a/src/other-caller.ts',
    '+++ b/src/other-caller.ts',
    '@@ -1,3 +1,4 @@',
    '+import { verifyBoundaryTarget } from "./large-helper.js";',
    ' export function runCaller() {',
    '+  return verifyBoundaryTarget();',
    ' }',
  ].join('\n');

  return {
    gh: (args) => {
      if (args[1] === 'diff') return { status: 0, stdout: prDiff, stderr: '' };
      if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
        return { status: 0, stdout: prDiff, stderr: '' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/large-helper.ts')) {
        return { status: 0, stdout: o.largeHelperBody, stderr: '' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/src/other-caller.ts')) {
        return { status: 0, stdout: 'export function runCaller() { return "ok"; }\n', stderr: '' };
      }
      if (args[0] === 'api' && (args[1] ?? '').includes('/contents/')) {
        return { status: 1, stdout: '', stderr: 'HTTP 404 Not Found' };
      }
      const jsonIdx = args.indexOf('--json');
      const fields = jsonIdx >= 0 ? (args[jsonIdx + 1] ?? '').split(',').map((f) => f.trim()).filter(Boolean) : [];
      const full: Record<string, unknown> = {
        title: 'Test excerpt widening',
        body: '',
        isCrossRepository: false,
        headRefOid: HEAD_OID,
        headRefName: 'feature/excerpt-test',
        baseRefName: 'main',
        baseRefOid: BASE_OID,
        headRepositoryOwner: { login: 'joosung80' },
        headRepository: { name: 'elanous-agent' },
        url: `https://github.com/joosung80/elanous-agent/pull/${o.pr}`,
      };
      const picked: Record<string, unknown> = {};
      for (const f of fields) if (f in full) picked[f] = full[f];
      return { status: 0, stdout: JSON.stringify(picked), stderr: '' };
    },
    readReferencedFile: (path) => (
      path === 'src/large-helper.ts'
        ? { kind: 'ok', contents: o.largeHelperBody }
        : { kind: 'missing' }
    ),
    reviewPullRequest,
    renderReview,
    makeApiLlm: (model, options) => async (prompt) => {
      options?.onResolved?.('openai-codex', model);
      o.prompts.push(prompt);
      const reply = o.replies.shift();
      if (reply === undefined) throw new Error('unexpected extra LLM call');
      return reply;
    },
    makeAcpLlm: () => async () => {
      throw new Error('ACP not expected in this scenario');
    },
    envModel: () => tierModel('best', 'openai-codex'),
    lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
    log: () => {},
    info: () => {},
    print: () => {},
    error: () => {},
    now: () => 1_700_000_000_000,
    registerSink: async () => {},
  };
}

function restoreConfigDirOverride(previous: string | undefined, source: ConfigDirOverrideSource | undefined): void {
  if (previous === undefined || source === undefined) resetElanousConfigDir();
  else setElanousConfigDir(previous, source);
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const prevState = process.env.ELANOUS_STATE_DIR;
  const prevConfig = getElanousConfigDirOverride();
  const prevConfigSource = getElanousConfigDirOverrideSource();
  const stateDir1 = join(ctx.universeRoot, 'state-1');
  const stateDir2 = join(ctx.universeRoot, 'state-2');
  mkdirSync(stateDir1, { recursive: true });
  mkdirSync(stateDir2, { recursive: true });

  const largeHelperBody = buildLargeHelperSource();
  try {
    // The SimKit runner installs a config override, which otherwise wins over each scene state root.
    resetElanousConfigDir();
    // 1. Core scenario: reviewer asks for missing line range in REQUIREMENTS -> no round spent, excerpt widened, re-asked -> PASS
    process.env.ELANOUS_STATE_DIR = stateDir1;
    const prompts1: string[] = [];
    const deps1 = makeDeps({
      largeHelperBody,
      pr: '5502',
      prompts: prompts1,
      replies: [
        [
          'VERDICT: WARN',
          'SHOULD-FIX:',
          '- [edge scene=REVIEW-EXCERPT-NOT-SHOWN] src/large-helper.ts:130-140 구간이 발췌에 없어 확인할 수 없다',
          'REQUIREMENTS:',
          '- src/large-helper.ts:130-140',
          'MOCK-FIRST-CLASSIFICATION:',
        ].join('\n'),
        [
          'VERDICT: PASS',
          'REQUIREMENT-CHECK:',
          '- goal: verified',
          '- split: single goal',
          '- universe: synthetic sim',
          '- coreEdge: core in PR',
          'MOCK-FIRST-CLASSIFICATION:',
        ].join('\n'),
      ],
    });
    const outcome1 = await runSelfReviewCliCommand(
      ['5502'],
      { model: tierModel('best', 'openai-codex'), json: true, context: ['src/large-helper.ts'], noContextPack: true, reviewerMix: null },
      deps1,
    );
    if (prompts1.length !== 2) {
      return fail('expected-reask-with-widened-excerpt', { calls: prompts1.length, outcome1 });
    }
    if (prompts1[0]!.includes(TARGET_TOKEN)) {
      return fail('first-prompt-should-omit-middle-token', { promptLength: prompts1[0]!.length });
    }
    if (!prompts1[1]!.includes(TARGET_TOKEN)) {
      return fail('second-prompt-missing-widened-excerpt', { promptLength: prompts1[1]!.length });
    }
    if (outcome1.failed !== 0 || outcome1.results[0]?.verdict !== 'pass' || outcome1.results[0]?.reviewed !== true) {
      return fail('expected-final-pass-after-widen', outcome1);
    }
    const savedFiles = readdirSync(join(stateDir1, 'review-results')).filter((f) => f.endsWith('.json'));
    if (savedFiles.length !== 1) {
      return fail('expected-single-saved-round', { savedFiles });
    }

    // 2. Failure edge: reviewer requests a missing/unreadable file with FAIL -> stays FAIL, never becomes PASS
    process.env.ELANOUS_STATE_DIR = stateDir2;
    const prompts2: string[] = [];
    const deps2 = makeDeps({
      largeHelperBody,
      pr: '5503',
      prompts: prompts2,
      replies: [
        [
          'VERDICT: FAIL',
          'MUST-FIX:',
          '- [core scene=REVIEW-EXCERPT-NOT-SHOWN] src/does-not-exist.ts:10-20 누락',
          'REQUIREMENTS:',
          '- src/does-not-exist.ts:10-20',
          'MOCK-FIRST-CLASSIFICATION:',
          '- CODE-DEFECT: src/does-not-exist.ts:10-20 누락',
        ].join('\n'),
      ],
    });
    const outcome2 = await runSelfReviewCliCommand(
      ['5503'],
      { model: tierModel('best', 'openai-codex'), json: true, context: ['src/large-helper.ts'], noContextPack: true, reviewerMix: null },
      deps2,
    );
    if (prompts2.length !== 1 || outcome2.results[0]?.verdict !== 'fail') {
      return fail('unreadable-file-must-stay-fail', { calls: prompts2.length, outcome2 });
    }

    // 3. Head-bound edge (Finding 1): ignore stale local --context and never fall back to worktree on remote failure
    const stateDir3 = join(ctx.universeRoot, 'state-3');
    mkdirSync(stateDir3, { recursive: true });
    process.env.ELANOUS_STATE_DIR = stateDir3;
    const prompts3: string[] = [];
    const deps3 = makeDeps({
      largeHelperBody,
      pr: '5511',
      prompts: prompts3,
      replies: [
        'VERDICT: WARN\nREQUIREMENTS:\n- src/large-helper.ts:130-140\nMOCK-FIRST-CLASSIFICATION:',
        'VERDICT: PASS\nREQUIREMENT-CHECK:\n- goal: verified\n- split: single goal\n- universe: synthetic sim\n- coreEdge: edge in PR\nMOCK-FIRST-CLASSIFICATION:',
      ],
    });
    const staleBody = largeHelperBody.replace(TARGET_TOKEN, 'STALE_LOCAL_WORKTREE_TOKEN');
    deps3.readReferencedFile = (path) => (
      path === 'src/large-helper.ts' ? { kind: 'ok', contents: staleBody } : { kind: 'missing' }
    );
    const outcome3 = await runSelfReviewCliCommand(
      ['5511'],
      { model: tierModel('best', 'openai-codex'), json: true, context: ['src/large-helper.ts'], noContextPack: true, reviewerMix: null },
      deps3,
    );
    if (prompts3.length !== 2 || !prompts3[1]!.includes(TARGET_TOKEN) || prompts3[1]!.includes('STALE_LOCAL_WORKTREE_TOKEN') || outcome3.results[0]?.verdict !== 'pass') {
      return fail('expected-head-bound-excerpt-ignoring-local-context', { calls: prompts3.length, outcome3 });
    }

    // 4. Budget protection edge (Finding 2): multiple large --context items + long range still delivers middle target token
    const stateDir4 = join(ctx.universeRoot, 'state-4');
    mkdirSync(stateDir4, { recursive: true });
    process.env.ELANOUS_STATE_DIR = stateDir4;
    const prompts4: string[] = [];
    const deps4 = makeDeps({
      largeHelperBody,
      pr: '5512',
      prompts: prompts4,
      replies: [
        'VERDICT: WARN\nREQUIREMENTS:\n- src/large-helper.ts:95-175\nMOCK-FIRST-CLASSIFICATION:',
        'VERDICT: PASS\nREQUIREMENT-CHECK:\n- goal: verified\n- split: single goal\n- universe: synthetic sim\n- coreEdge: edge in PR\nMOCK-FIRST-CLASSIFICATION:',
      ],
    });
    const ctxFiles = ['ctx/1.ts', 'ctx/2.ts', 'ctx/3.ts', 'ctx/4.ts', 'ctx/5.ts'];
    const bigCtx = 'c'.repeat(5_000);
    deps4.readReferencedFile = (path) => (
      ctxFiles.includes(path) ? { kind: 'ok', contents: bigCtx } : { kind: 'missing' }
    );
    const outcome4 = await runSelfReviewCliCommand(
      ['5512'],
      { model: tierModel('best', 'openai-codex'), json: true, context: ctxFiles, noContextPack: true, reviewerMix: null },
      deps4,
    );
    if (prompts4.length !== 2 || !prompts4[1]!.includes(TARGET_TOKEN) || outcome4.results[0]?.verdict !== 'pass') {
      return fail('expected-long-widened-excerpt-under-12k-pressure', { calls: prompts4.length, outcome4 });
    }

    ctx.recorder.event('review-excerpt-widened', { calls: prompts1.length, savedFiles: savedFiles.length });
    return { ok: true };
  } finally {
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevState;
    restoreConfigDirOverride(prevConfig, prevConfigSource);
  }
}

async function runRoleReviewProof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const excerpt = await run(ctx);
  if (!excerpt.ok) return excerpt;
  const previousState = process.env.ELANOUS_STATE_DIR;
  const previousConfig = getElanousConfigDirOverride();
  const previousConfigSource = getElanousConfigDirOverrideSource();
  const stateDir = join(ctx.universeRoot, 'role-review-state');
  mkdirSync(stateDir, { recursive: true });
  try {
    resetElanousConfigDir();
    process.env.ELANOUS_STATE_DIR = stateDir;
    const deps = makeDeps({ largeHelperBody: buildLargeHelperSource(), pr: '5507', prompts: [], replies: [] });
    let roleCalls = 0;
    let apiCalls = 0;
    deps.makeRoleReviewerLlm = (_spec, options) => ({
      backend: 'claude',
      llm: async () => {
        roleCalls += 1;
        options.onResolved?.('acp:claude', tierModel('best', 'anthropic'));
        return 'VERDICT: PASS\nREQUIREMENT-CHECK:\n- goal: verified\n- split: single\n- universe: sim\n- coreEdge: core\nMOCK-FIRST-CLASSIFICATION:';
      },
    });
    deps.makeApiLlm = () => { apiCalls += 1; throw new Error('API construction failed'); };
    const outcome = await runSelfReviewCliCommand(['5507'], {
      json: true, reviewerMix: null, roleReviewer: { provider: 'claude-acp' },
    }, deps);
    if (roleCalls !== 1 || apiCalls !== 0 || outcome.failed !== 0 ||
        outcome.results[0]?.reviewed !== true || outcome.results[0]?.verdict !== 'pass') {
      return { ok: false, reason: 'role-review-not-preserved', diff: JSON.stringify({ roleCalls, apiCalls, outcome }) };
    }
    return { ok: true };
  } finally {
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
    restoreConfigDirOverride(previousConfig, previousConfigSource);
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-51766-PROOF',
    title: 'Completed role review does not construct an unused API reviewer',
    run: runRoleReviewProof,
  },
  {
    id: 'REVIEW-EXCERPT-NOT-SHOWN',
    title: 'Reviewer missing-excerpt request widens excerpt and re-asks without spending a round',
    run,
  },
];
