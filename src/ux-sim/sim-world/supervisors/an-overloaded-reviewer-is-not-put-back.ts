// The supervisor starts the real review-body door; only the provider/SSH and clock are simulated.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { join } from 'node:path';
import { reviewWorld } from '../../../agent-substrate/review-placement.fixture.js';
import { dispatchReview, type ReviewPorts } from '../../../agent-substrate/review-body.js';
import { livePlacementDeps, loadReviewPlacementPolicy } from '../../../agent-substrate/review-placement.js';
import { pinFixedReviewColumn } from '../../../kit/review-mix/fixed-column.fixture.js';
import { decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { composeReviewMix, loadLlmPack } from '../../../kit/resource-facts/llm-pack.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody, liveReviewLoopDeps, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-31T10:00:00Z');
const PR = 51326, OLD = 'b'.repeat(40), HEAD = 'a'.repeat(40), NEW = 'c'.repeat(40);

type Mode = 'normal' | 'family' | 'blocked' | 'all-blocked' | 'new-head' | 'healthy';
async function exercise(root: string, mode: Mode) {
  const card = loadCard('review-loop');
  const env = { stateRoot: root, card }, home = agentHome(root, card.id);
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  ok(writeReviewLoopState(home, emptyReviewLoopState()));
  const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
  ok(recordReviewResult(io, { pr: PR, head: OLD, actor: 'SELF-REVIEW', via: 'self-review', reviewer: 'terra', reviewed: true, verdict: 'pass' }, new Date(NOW - 3600000)).ok);
  let clock = NOW, head = HEAD;
  let queued: { argv: string[]; env: NodeJS.ProcessEnv } | undefined;
  const dispatched: string[] = [], dispatchHeads: string[] = [], outputs: string[] = [], logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  let currentLog = '';
  const mix = loadReviewMixPolicy();
  const loopMix = parseReviewMixPolicy(composeReviewMix(loadLlmPack().raw!, 'subscription'));
  const families = () => mode === 'family' ? [mix.independence!.reviewerFamily['gemini-acp']!] : [];
  const live = liveReviewLoopDeps(env, { slotRoot: join(root, 'slots'), resultsDir: join(root, 'review-results'), reviewCap: () => 4, now: () => clock,
    spawnReview: (argv, opts) => { queued = { argv: [...argv], env: opts.env }; return { pid: 100 + dispatched.length, unref() {} }; },
  });
  const deps: ReviewLoopDeps = { ...live, nowMs: () => clock,
    landRows: () => [{ pr: PR, head, at: new Date(NOW - 60000).toISOString(), event: 'decision', cls: 'review-required', noReceipt: false }],
    landQueueP0: () => new Set(), judgeRequests: () => [], trainRequests: () => [], p0GreenWaits: () => [], proactiveGreenWaits: () => [],
    currentHeads: () => null, hostRoom: () => 1, authorFamilies: () => families(),
    decide: pr => decideReviewer({ pr, policy: loopMix, signals: null, authorFamilies: families() }),
    alive: () => false, logTail: () => currentLog, post: () => null,
  };
  delete (deps as { fleetRoom?: unknown }).fleetRoom;
  delete (deps as { production?: unknown }).production;
  delete (deps as { directRounds?: unknown }).directRounds;
  const tick = async () => {
    const { report } = await supervisorTick(card, createReviewLoopBody(env, deps), { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(clock));
    deepStrictEqual([report.error, report.failed], [undefined, []]);
    clock += 61000;
    if (!queued) return;
    const job = queued; queued = undefined;
    let reviewer = '';
    const base = livePlacementDeps(root);
    const ports: ReviewPorts = { ...base, localHost: 'host-a', now: () => clock, sleep: () => {},
      hosts: () => ({ localCap: 0, hosts: [{ host: 'host-b', cap: 2, load1: 0, ncpu: 4 }] }),
      place: ({ candidates }) => candidates.map(c => c.host),
      brainChoices: () => (host, r) => ({ ok: true, host, role: 'review', account: 'default', id: mix.reviewers[r].engine, provider: 'openai-codex', model: '', billing: 'subscription', why: 'sim', skipped: [], failoverLeft: 0 }),
      reviewerBlocked: r => dispatched.length < 2 && mode !== 'healthy' && r !== 'terra' ? 'fixture unavailable'
        : (mode === 'blocked' || mode === 'all-blocked') && r !== 'terra' ? 'fixture blocked'
          : r !== 'terra' && r !== 'gemini-acp' ? 'fixture blocked' : null,
      sticky: { ...base.sticky!, authors: () => dispatched.length < 2 && mode !== 'healthy'
        ? [...families(), mix.independence!.reviewerFamily['gemini-acp']!] : families() },
      ssh: (_host, command) => {
        if (command.includes('ELANOUS_REVIEW_JOB=')) {
          dispatched.push(reviewer); dispatchHeads.push(head);
          const good = mode === 'healthy' || dispatched.length > 2;
          const row = good ? { pr: PR, reviewed: true, headCommit: head, verdict: 'pass' } : { pr: PR, reviewed: false, headCommit: head, failureReason: 'provider overloaded' };
          return { rc: good ? 0 : 1, stdout: Buffer.from(JSON.stringify(row)) };
        }
        if (command.includes('publication.json')) return { rc: 0, stdout: Buffer.from(JSON.stringify({ name: `pr-${PR}-${head.slice(0, 12)}.json`, output: { pr: PR, headCommit: head, currentHeadCommit: head, reviewed: true, verdict: 'pass', reviewer, reviewHost: 'host-b' } })) };
        return { rc: 0, stdout: Buffer.from(command.includes('tar -cf -') ? 'outbox' : '') };
      },
      seedOutbox: async () => null, mergeOutbox: async () => ({ appended: {}, jud: [] }), localFiles: () => null,
      log: (event, data) => { logs.push({ event, data }); if (event === 'dispatch') reviewer = String(data.reviewer); },
      out: b => outputs.push(b.toString()), fail: why => outputs.push(why),
    };
    currentLog = '';
    const before = dispatched.length;
    await dispatchReview(job.argv, job.env, root, ports, async () => 1, loadReviewPlacementPolicy());
    if (dispatched.length > before) {
      const good = mode === 'healthy' || dispatched.length > 2;
      currentLog = good ? '' : 'provider overloaded';
    } else currentLog = 'review-placement-unavailable';
  };
  await tick();
  if (mode !== 'healthy') {
    await tick(); await tick(); await tick();
    if (mode === 'new-head') head = NEW;
    await tick();
    if (mode === 'normal') await tick();
  }
  return { dispatched, dispatchHeads, outputs, logs, state: readReviewLoopState(home), ledger: io.store.read() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AN-OVERLOADED-REVIEWER-IS-NOT-PUT-BACK', title: 'Overload exclusions survive the review loop placement door',
  async run(ctx) {
    const restore = pinFixedReviewColumn(), close = reviewWorld([{ host: 'host-b' }]);
    try {
      const normal = await exercise(join(ctx.universeRoot, 'normal'), 'normal');
      deepStrictEqual(normal.dispatched, ['terra', 'terra', 'gemini-acp']);
      ok(normal.ledger.ok && normal.ledger.rows.some(r => r.meta?.kind === 'reviewer-reassigned' && r.meta.from === 'terra' && r.meta.reviewer === 'gemini-acp' && String(r.meta.why).includes('overload')));
      ok(normal.ledger.ok && normal.ledger.rows.filter(r => r.phase === 'result' && r.path === 'review-loop' && r.meta?.overload === true && r.meta.reviewer === 'terra').length === 2);
      ok(Object.values(normal.state.settled).some(r => r.reviewer === 'gemini-acp'));
      const healthy = await exercise(join(ctx.universeRoot, 'healthy'), 'healthy');
      deepStrictEqual(healthy.dispatched, ['terra']);
      for (const mode of ['family', 'blocked', 'all-blocked'] as const) {
        const result = await exercise(join(ctx.universeRoot, mode), mode);
        deepStrictEqual(result.dispatched, ['terra', 'terra']);
        const why = result.outputs.join(' ');
        ok(why.includes('overloaded at this PR head'));
        ok(mode === 'family' ? why.includes('independence') : why.includes('fixture blocked'));
      }
      const changed = await exercise(join(ctx.universeRoot, 'new-head'), 'new-head');
      deepStrictEqual(changed.dispatched, ['terra', 'terra', 'terra']);
      deepStrictEqual(changed.dispatchHeads, [HEAD, HEAD, NEW]);
      ctx.recorder.event('review.overload-placement', { normal, healthy, changed });
      return { ok: true };
    } finally { close(); restore(); }
  },
}];
