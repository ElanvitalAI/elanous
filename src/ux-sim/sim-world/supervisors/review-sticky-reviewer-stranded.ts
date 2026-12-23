import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { reviewBrainRequest } from '../../../agent-substrate/review-brain-placement.js';
import { loadReviewPlacementPolicy, placeSelfReview } from '../../../agent-substrate/review-placement.js';
import { authorFamilies, decideReviewer, loadReviewMixPolicy, type Reviewer } from '../../../kit/review-mix/index.js';
import { liveStickyReassignmentState, liveStickyReview, reconcileStickyReassignment, recordStickyReassignment } from '../../../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { stageLedgerPath, type StageRow } from '../../../kit/stage-ledger/index.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const PR = 45885; // Source: the stranded PR in the 12-13/14 stage-ledger observations.
const HEAD = 'a'.repeat(40);
const NOW = new Date('2026-12-14T00:00:00Z');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: 'test',
  ELANOUS_PR_REVIEW_MODEL: undefined,
  ELANOUS_REVIEW_SLOT_TOKEN: undefined,
  ELANOUS_CODEX_ACCOUNT: undefined,
  ELANOUS_REVIEW_PLACED: undefined,
};

function fixture(ctx: SimWorldScenarioContext, name = 'review-sticky') {
  const root = join(ctx.universeRoot, name);
  const store = fileReviewLedgerStore(root);
  const io = { store, policy: loadReviewStagePolicy().policy! };
  const policy = loadReviewMixPolicy();
  const request = (pr: number, head = HEAD) => {
    const out = requestReview(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop' }, NOW);
    if (!out.ok) throw new Error(out.reason);
  };
  const result = (pr: number, reviewer: Reviewer, failureReason: string | null, runId: string) => {
    const out = recordReviewResult(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop',
      reviewer, reviewed: failureReason === null, verdict: failureReason === null ? 'pass' : null, failureReason, runId }, NOW);
    if (!out.ok) throw new Error(out.reason);
  };
  const events = () => store.read().rows.filter(row => row.meta?.kind === 'reviewer-reassigned').map(row => row.reason);
  const calls: Reviewer[] = [];
  let call = 0;
  const place = async (pr: number, brain: NonNullable<ReturnType<typeof reviewBrainRequest>['brain']>,
    input: { author?: string; blocked?: Reviewer; args?: readonly string[]; env?: NodeJS.ProcessEnv; remote?: boolean; refuse?: Reviewer; onDispatch?: (reviewer: Reviewer) => void } = {}) => {
    const arg = String(pr);
    const rc = await placeSelfReview({
      localHost: 'host-a', env: input.env ?? env, prArgs: [arg], reviewArgv: [arg, ...(input.args ?? [])],
      policy: loadReviewPlacementPolicy(), brain,
      ...(!input.remote ? { runLocal: async (placed: { reviewer: Reviewer }) => { calls.push(placed.reviewer); return 0; } } : {}),
    }, {
      hosts: () => input.remote
        ? { localCap: 0, hosts: [{ host: 'host-b', cap: 1, load1: 0, ncpu: 1 }] }
        : { localCap: null, hosts: [] },
      brainChoices: () => (host, reviewer) => ({
        ok: true, host, role: 'review', account: 'default', id: policy.reviewers[reviewer].engine,
        provider: 'openai-codex', model: '', billing: 'subscription', why: 'fixture', skipped: [], failoverLeft: 0,
      }),
      reviewerBlocked: r => r === input.blocked ? 'quota blocked' : null,
      sticky: {
        policy: () => policy,
        read: (id, mix, at) => liveStickyReview(root, id, mix, at),
        authors: (_id, mix) => authorFamilies({ branch: input.author ?? '', commits: '' }, mix),
        attemptState: (...args) => reconcileStickyReassignment(root, ...args),
        record: (...args) => recordStickyReassignment(root, ...args),
      },
      ssh: (_host, command) => {
        if (!input.remote) throw new Error('fixture has local capacity');
        if (command.includes(' self review ')) {
          const placed = /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)?.[1];
          if (!placed) throw new Error('missing placed reviewer');
          const { reviewer } = JSON.parse(placed) as { reviewer: Reviewer };
          if (reviewer === input.refuse) return { rc: 255 }; // SSH transport refusal
          input.onDispatch?.(reviewer);
          calls.push(reviewer);
        }
        return { rc: 0 };
      },
      sleep: () => { throw new Error('fixture has local capacity'); },
      localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
      mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => `${ctx.seed}-${++call}`,
      now: () => NOW.getTime(), log: () => {},
    });
    if (rc !== 0) throw new Error(`#${pr} placement returned ${rc}`);
  };
  return { root, policy, request, result, events, calls, place, pin: (pr: number) => liveStickyReview(root, pr, policy, NOW.getTime())?.reviewer };
}

function check(ctx: SimWorldScenarioContext, observed: unknown, expected: unknown) {
  ctx.recorder.event('review-sticky-reviewer-stranded', { observed });
  return JSON.stringify(observed) === JSON.stringify(expected)
    ? { ok: true as const }
    : { ok: false as const, diff: `Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-STICKY-REVIEWER-STRANDED',
    title: 'a removed, blocked, or repeatedly failing reviewer gives way to an available reviewer',
    async run(ctx) {
      const f = fixture(ctx);
      const mix = { ...f.policy, mix: { terra: 1, 'claude-acp': 0, 'gemini-acp': 0, grok: 1 }, whenBlocked: [] };
      const place = (pr: number, reviewer: Reviewer, blocked?: Reviewer) =>
        f.place(pr, { reviewer, decision: decideReviewer({ pr, policy: mix, signals: null }) }, { blocked });
      f.request(PR);
      f.result(PR, 'claude-acp', 'waiver-needed', 'old-claude-run');
      f.request(PR, 'b'.repeat(40));
      await place(PR, 'claude-acp', 'grok');

      const pr = PR + 1;
      f.request(pr);
      const limit = f.policy.stickyReassign!.prFailureRuns;
      for (let n = 0; n < limit; n++) f.result(pr, 'grok', 'model-mismatch', `grok-run-${n}`);
      await place(pr, 'grok');

      const slow = PR + 3;
      f.request(slow);
      const slowLimit = f.policy.stickyReassign!.prTimeLimitRuns;
      for (let n = 0; n < slowLimit; n++) f.result(slow, 'grok', 'failed: time limit 770s', `slow-run-${n}`);
      await place(slow, 'grok');

      const blocked = PR + 2;
      f.request(blocked);
      f.result(blocked, 'grok', null, 'grok-success');
      await place(blocked, 'grok', 'grok');
      return check(ctx, { calls: f.calls, events: f.events() }, {
        calls: ['terra', 'terra', 'terra', 'terra'],
        events: [
          'reviewer-reassigned: claude-acp→terra · weight 0',
          `reviewer-reassigned: grok→terra · PR #${pr}: ${limit} consecutive reviewer failures (limit ${limit})`,
          `reviewer-reassigned: grok→terra · PR #${slow}: ran out of time ${slowLimit}× in a row (limit ${slowLimit})`,
          'reviewer-reassigned: grok→terra · quota blocked',
        ],
      });
    },
  },
  {
    id: 'REVIEW-STICKY-REVIEWER-STRANDED-EDGES',
    title: 'a healthy pin survives mix slot changes and a replacement stays pinned',
    async run(ctx) {
      const f = fixture(ctx);
      f.request(PR);
      f.result(PR, 'terra', null, 'terra-success');
      const brain = reviewBrainRequest(PR, {}, env).brain!;
      const acpBackend = f.policy.reviewers['gemini-acp'].acpBackend!;
      const explicit = reviewBrainRequest(PR, { acp: true, acpBackend }, env).brain!;
      await f.place(PR, explicit, { args: ['--acp', `--acp-backend=${acpBackend}`] });
      await f.place(PR, brain);
      await f.place(PR, brain, { author: 'codex/independence' });
      await f.place(PR, brain);
      const glm = reviewBrainRequest(PR, { model: 'glm' }, env).refusal;
      const remote = fixture(ctx, 'review-sticky-ssh');
      remote.request(PR);
      remote.result(PR, 'claude-acp', null, 'old-claude-run');
      await remote.place(PR, brain, { remote: true, refuse: 'gemini-acp', blocked: 'grok' });
      return check(ctx, {
        calls: f.calls, events: f.events(), glm,
        sshFallback: { calls: remote.calls, events: remote.events(), pin: remote.pin(PR) },
      }, {
        calls: ['gemini-acp', 'terra', 'gemini-acp', 'gemini-acp'],
        events: ['reviewer-reassigned: terra→gemini-acp · independence: author codex'],
        glm: 'GLM review is forbidden',
        sshFallback: {
          calls: ['terra'],
          events: ['reviewer-reassigned: claude-acp→terra · weight 0 · gemini-acp dispatch refused on host-b: ssh 255'],
          pin: 'terra',
        },
      });
    },
  },
  {
    id: 'REVIEW-STICKY-REVIEWER-STRANDED-EVENT',
    title: 'a REVIEW-LOOP request reaches placement and leaves one assignment and one handoff',
    async run(ctx) {
      const f = fixture(ctx);
      f.request(PR);
      f.result(PR, 'claude-acp', 'waiver-needed', 'old-claude-run');
      const head = 'b'.repeat(40);
      const card = loadCard('review-loop');
      const bodyEnv = { stateRoot: f.root, card };
      const spawned: { args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
      const live = liveReviewLoopDeps(bodyEnv, {
        slotRoot: join(f.root, 'slots'),
        reviewCap: () => 1,
        resolveRepo: () => ({ root: null, slug: null }),
        now: () => NOW.getTime(),
        runGh: () => ({ ok: true, stdout: '{"headRefName":"fixture","commits":[]}' }),
        spawnReview: (args, opts) => { spawned.push({ args, env: opts.env }); return { pid: process.pid, unref: () => {} }; },
      });
      const body = createReviewLoopBody(bodyEnv, {
        landRows: () => [{ at: NOW.toISOString(), pr: PR, head, event: 'decision', cls: 'review-required' }],
        decide: (pr, authorFamilies) => decideReviewer({ pr, policy: f.policy, signals: null, authorFamilies }),
        authorFamilies: live.authorFamilies,
        landQueueP0: () => new Set(),
        freeSlots: live.freeSlots,
        start: live.start.bind(live),
        result: () => null,
        alive: () => false,
        logTail: () => '',
        stop: () => false,
        release: live.release,
        heartbeat: live.heartbeat,
        writeTriage: () => { throw new Error('no result to settle'); },
        post: () => null,
      });
      await tickAgent(card, body, {
        memory: fileAgentMemory(f.root, card.id, card.supervisor), post: () => 1, beat: () => {}, llm: null,
      }, NOW);
      if (spawned.length !== 1) throw new Error(`expected one REVIEW-LOOP child, got ${spawned.length}`);
      const [child] = spawned;
      const args = child!.args.slice(3);
      const { values } = parseArgs({ args, options: {
        json: { type: 'boolean' }, model: { type: 'string' }, acp: { type: 'boolean' },
        'acp-backend': { type: 'string' }, 'acp-model': { type: 'string' },
      } });
      const childEnv: NodeJS.ProcessEnv = { ...env, ...child!.env, ELANOUS_REVIEW_PLACED: undefined };
      const brain = reviewBrainRequest(PR, {
        model: values.model, acp: values.acp, acpBackend: values['acp-backend'], acpModel: values['acp-model'],
      }, childEnv).brain!;
      const slotToken = childEnv.ELANOUS_REVIEW_SLOT_TOKEN;
      if (!slotToken) throw new Error('REVIEW-LOOP child is missing its slot token');
      const rowsForPr = () => readFileSync(stageLedgerPath(f.root, 'review'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as StageRow).filter(row => row.meta?.pr === PR);
      const assignments = () => rowsForPr().filter(row => row.phase === 'exec' && row.meta?.state === 'assigned')
        .map(row => [row.meta?.head, row.meta?.reviewer, row.meta?.slotToken === slotToken]);
      const assignedBeforeDispatch = assignments();
      await f.place(PR, brain, {
        args, env: childEnv, remote: true,
        onDispatch: () => {
          if (liveStickyReassignmentState(f.root, PR, slotToken) !== 'pending') {
            throw new Error('remote dispatch has no pending handoff');
          }
        },
      });
      return check(ctx, {
        explicit: Boolean(values.model || values['acp-backend']),
        calls: f.calls,
        assignedBeforeDispatch,
        assignments: assignments(),
        events: rowsForPr().filter(row => row.meta?.kind === 'reviewer-reassigned')
          .map(row => [row.reason, row.meta?.state, row.meta?.attemptId === slotToken]),
      }, {
        explicit: true,
        calls: ['gemini-acp'],
        assignedBeforeDispatch: [[head, 'gemini-acp', true]],
        assignments: [[head, 'gemini-acp', true]],
        events: [['reviewer-reassigned: claude-acp→gemini-acp · weight 0', 'started', true]],
      });
    },
  },
];
