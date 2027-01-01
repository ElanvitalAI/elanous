import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendJsonl, missingOrgansPath, readMissingOrgans } from '../../../kit/elan-resident/index.js';
import { runListedElan } from '../../../kit/elan-resident/declared.js';
import { pulseElanPicksPath } from '../../../kit/elan-resident/pulse.js';
import type { ButlerPorts, ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { runCoordinatorTickCli } from '../../../loop-agent/tick-cli.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { lintAgentDir, supervisorSeat } from '../../../loop-agent/v3/agent-yaml.js';
import { KIND_RUNNERS, judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const id = 'GOAL-ELAN-GAP-JUDGE-BUTLER-01A155674F8A7CAA-PROOF';
const action = 'review-loop-recovery';
const target = 'REVIEW-LOOP';
const start = Date.parse('2026-12-12T00:00:00Z');
const minute = 60_000;
const repo = resolve(import.meta.dir, '../../../..');
const triggersDir = join(repo, 'graphs/triggers');

export async function replayDelegateRecovery({ universeRoot, seed, recorder }: SimWorldScenarioContext) {
  const { compiled, errors } = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir });
  ok(compiled?.elan?.contract, errors.join('\n'));
  const spec = compiled.elan;
  const contract = compiled.elan.contract;
  const review = loadCard('review-loop');
  const decl = readTriggerDecl(join(triggersDir, 'review-loop-agent.yaml'), repo);
  let cliTickRan = false;

  for (const [mode, waiting] of [['pinned', 9], ['incident', 9], ['synthetic', 9 + seed]] as const) {
    const stateRoot = join(universeRoot, mode);
    const home = agentHome(stateRoot, compiled.id);
    const reviewHome = agentHome(stateRoot, review.id);
    const staleAt = new Date(start - 120 * minute).toISOString();
    writeReviewLoopState(reviewHome, { ...emptyReviewLoopState(), kpi: { at: staleAt, review_waiting: waiting, running: 0, cap: 1 } });
    writeFileSync(join(reviewHome, 'last-tick.json'), JSON.stringify({ at: staleAt }));
    mkdirSync(home, { recursive: true });

    const pinned = mode === 'pinned';
    const activeSpec = pinned ? { ...spec, contract: { ...contract,
      organs: Object.fromEntries(Object.entries(contract.organs).map(([kpi, names]) => [kpi, names.filter(name => name !== action)])),
      graphOrgans: Object.fromEntries(
      Object.entries(contract.graphOrgans ?? {}).filter(([name]) => name !== action),
    ) } } : spec;
    // r2 must-2: the pinned world drops the recovery action and its organ (the brain must name it missing)
    const active = pinned ? { ...compiled, elan: activeSpec, actions: compiled.actions.filter(a => a.id !== action) } : compiled;
    let prompt = '';
    const brainTurns: string[][] = [];
    // r3 must-1: one tick through the REAL `eln loop agent judge-butler tick` entry (runCoordinatorTickCli → runListedTick → the
    // shipped KIND_RUNNERS incl. the real judge tick judgeButlerTickWith and the real recovery organ). Stubbed = the outside only:
    // the judge tick's I/O (cells · PR facts · holds · mail), the scale-out gate (VMs), the risk responder, the brain, the incident post.
    const cells = new Map<string, CellIn>();
    const prFacts = new Map<number, PrFacts>();
    const signed: string[] = [];
    let clockMs = start;
    const butlerPorts = {
      memory: fileMemory(stateRoot), merged: new Set<number>(), clockMs: () => clockMs,
      sign(cell: string, evidence: string, expected: { status: string }, attribution: { decidedBy: string }) {
        const c = cells.get(cell)!;
        if (c.status !== expected.status) throw new Error('cell status moved');
        cells.set(cell, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
        signed.push(cell);
      },
      readCell: (cell: string) => cells.get(cell) ?? null,
      freshFacts: () => new Map(prFacts),
      decomposeCriterion: async (_id: string, text: string) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' as const }] }),
      judgeCriterion: async (input: { requirements: ReadonlyArray<{ id: string }>; evidence: ReadonlyArray<{ id: string }> }) => ({
        trusted: true, policyVersion: 'sim',
        requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded green receipt' })),
      }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    } as unknown as ButlerPorts;
    const judgeIo: JudgeButlerTickIo = {
      nowMs: () => clockMs, processStartMs: () => clockMs,
      early: () => ({ ...active.policies, sign_every_min: 10 }), compiled: () => active,
      lock: () => ({ held: false, release() {} }) as never,
      liveContext: () => {
        const view: ButlerView = { now: new Date(clockMs), version: '0.4.11', cells: [...cells.values()], prFacts, holds: [], blocks: [], hands: [], signDeadlineMs: null };
        return { view, ports: butlerPorts, inbox: null, store: null, stateRoot, close() {} } as never;
      },
      cards: () => undefined as never, voiceLlm: () => null, phaseBegin: () => null, recovery: () => null, smart: async () => null,
      inboxPass: (async () => null) as never, beat: () => {}, liveWaitCells: async () => 0, journalRollup: async () => {}, l0: () => 'OP',
    };
    const tick = async (elapsed: number): ReturnType<typeof runListedElan> => {
      const now = new Date(start + elapsed * minute);
      clockMs = +now;
      let summary: Record<string, unknown> | null = null;
      const prev = process.env.ELANOUS_PHASE_OFF;
      process.env.ELANOUS_PHASE_OFF = '1';
      const runners = {
        ...KIND_RUNNERS,
        'judge-butler.tick': judgeButlerTickWith(judgeIo),
        ...(pinned ? { 'elan-organ.observe': async () => ({ summary: null, text: '' }) } : {}),
        'loop-scale-out.ready': async () => ({ summary: null, text: '', outcome: 'wait' as const }),
        'risk-report.respond': async () => ({ summary: null, text: '' }),
      };
      const elanDeps = async () => ({
        agentId: compiled.id, existence: compiled.soul.purpose, build: () => null,
        contract: { missing: (row: Parameters<typeof appendJsonl>[1]) => appendJsonl(missingOrgansPath(stateRoot), row) },
        receipt: (turn: { missing?: unknown }) => {
          const missing = turn.missing ?? [];
          // The observer swallows callback errors, so record malformed receipts for the assertions below.
          brainTurns.push(Array.isArray(missing) ? missing.map((row: unknown) =>
            row && typeof row === 'object' && 'organ' in row && typeof row.organ === 'string'
              ? row.organ : '<invalid missing organ>') : ['<invalid missing organs>']);
        },
        brain: (model: string) => ({ async complete(_system: string, user: string) {
          prompt = user;
          const offered = user.split('\n').some(line => line.startsWith(`- ${action} ${target} `));
          return { model, text: JSON.stringify(offered
            ? { picks: [{ action, target, why: 'resume waiting reviews' }], missing: [] }
            : { picks: [], missing: [{ organ: action, why: 'no action to resume the dead review loop' }] }) };
        } }),
      });
      try {
        if (!cliTickRan) {
          cliTickRan = true;
          await runCoordinatorTickCli({ id: 'judge-butler' }, {
            stateRoot, now, loadCard: () => null, staleSec: () => undefined, mail: () => {}, setExitCode: () => {},
            print: v => { if (v && typeof v === 'object') summary = v as Record<string, unknown>; },
            listedCompiled: () => active,
            listedClock: () => ({ nowMs: +now, now: () => now }),
            listedRunners: runners,
            elanPost: () => {},
            elanDeps,
          });
        } else {
          // Subsequent ticks reuse the already-linted agent and skip the CLI's rx-lever sweep so all 5 seeds finish well within Bun's 5s timeout.
          await runLockedTick(home, async () => {
            const wall = budget('tick_wall_budget_sec', active.policies, { startedMs: +now, clock: () => +now });
            const { walked, elanPass } = await runListedTick({
              agentId: 'judge-butler', stateRoot, home, compiled: active, level: 'L2',
              wall, startedMs: +now, nowMs: +now, now: () => now, runners,
              supervisor: supervisorSeat(active.supervisor, 'OP', {}, active.address),
              deps: elanDeps,
            });
            summary = {
              nodes: walked.runs.map(x => ({ node: x.node, kind: x.kind, outcome: x.outcome, ...(x.error ? { error: x.error } : {}) })),
              ...(elanPass ? { elanOrgans: elanPass } : {}),
            };
            if (walked.failed) throw walked.failed;
            return { at: now.toISOString() };
          }, () => now);
        }
      } finally { if (prev === undefined) delete process.env.ELANOUS_PHASE_OFF; else process.env.ELANOUS_PHASE_OFF = prev; }
      const s = summary as Record<string, unknown> | null;
      ok(s, 'the CLI tick printed no summary');
      const nodes = (s.nodes ?? []) as Array<{ node: string; outcome: string; error?: string }>;
      deepStrictEqual(nodes.filter(n => n.outcome === 'error'), []);
      return s.elanOrgans as Awaited<ReturnType<typeof runListedElan>>;
    };

    await tick(0);
    const breach = await tick(58);
    match(prompt, /acted-0: 58분 동안 행동 0/u);
    const missing = () => readMissingOrgans(stateRoot).filter(row => row.organ === action && row.source === 'brain');
    if (pinned) {
      deepStrictEqual(breach?.picks, []);
      strictEqual(missing().length, 1);
      deepStrictEqual(brainTurns, [[action]]);
      recorder.event('review-recovery.missing', { mode, waiting, organ: action });
      continue;
    }
    match(prompt, new RegExp(`REVIEW-LOOP dead .*review_waiting=${waiting}`, 'u'));
    deepStrictEqual(breach?.picks, [`${action} ${target}`]);
    strictEqual(missing().length, 0);
    deepStrictEqual(brainTurns, [[]]);

    const db = openTriggerRegistry(stateRoot);
    try {
      registerTrigger(db, decl, { now: new Date(start) });
      strictEqual(db.query("SELECT status FROM graph_trigger_fires").all().length, 0);
      // r3 must-1: a yellow-green-sign pick queued next to the recovery pick reaches the REAL judge tick (one take for the whole
      // walk) — a yellow cell whose criterion is met is signed on this tick
      const cellId = `JB-RECOVERY-${seed}`;
      const pr = 47000 + seed;
      const head = `${seed.toString(16).padStart(4, '0')}${pr.toString(16).padStart(4, '0')}`.repeat(5);
      cells.set(cellId, { id: cellId, title: cellId, status: 'yellow', owner: 'HAND-AGY-10', evidence: `#${pr} merged`,
        doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(start).toISOString(), updatedBy: 'HAND-AGY-10' });
      prFacts.set(pr, { pr, merged: true, landedHead: head, files: ['src/f.ts', 'src/f.test.ts'], securityFindings: [],
        binding: { declared: [cellId], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 5, fail: 0 }, grade: 'L2', focusedExit: 0 } } as PrFacts);
      const unrelatedFacts = structuredClone(prFacts.get(pr));
      (butlerPorts as unknown as { merged: Set<number> }).merged.add(pr);
      const unrelatedPr = 99999;
      const unrelated = { pr: unrelatedPr, merged: false, files: ['src/unrelated.ts'] } as unknown as PrFacts;
      prFacts.set(unrelatedPr, unrelated);
      const picksPath = pulseElanPicksPath(stateRoot, compiled.id);
      const queued = JSON.parse(readFileSync(picksPath, 'utf8')) as { at: string; picks: Array<{ action: string; target: string; why?: string }> };
      writeFileSync(picksPath, JSON.stringify({ ...queued, picks: [...queued.picks, { action: 'yellow-green-sign', target: 'self', why: 'sign waiting yellow' }] }));
      await tick(59);
      deepStrictEqual(signed, [cellId]);
      deepStrictEqual(prFacts.get(unrelatedPr), { pr: 99999, merged: false, files: ['src/unrelated.ts'] });
      recorder.event('review-recovery.unrelated-pr', { mode, pr: unrelatedPr, intact: true });
      deepStrictEqual(prFacts.get(pr), unrelatedFacts);
      const receipt = JSON.parse(readFileSync(join(home, contract.graphOrgans![action]!.file), 'utf8')) as { acted: Array<{ ok: boolean }>; pickResults?: Record<string, { ok: boolean }> };
      strictEqual(receipt.acted[0]?.ok, true);
      strictEqual(receipt.pickResults?.[`${action}:${target}`]?.ok, true);
      const pending = db.query("SELECT status, reason FROM graph_trigger_fires WHERE graph_id = ?").all(decl.graphId);
      strictEqual(pending.length, 1);
      deepStrictEqual(pending[0], {
        status: 'retry-wait', reason: `judge-butler ${action}: REVIEW-LOOP dead (heartbeat stale) · review_waiting=${waiting}`,
      });

      // The real registry dispatches the request to the actual review body. The worker and PR ledger are synthetic.
      const now = new Date(start + 60 * minute);
      const prs = Array.from({ length: waiting }, (_, i) => 51000 + seed * 100 + i);
      const started: number[] = [];
      const dispatched: string[] = [];
      const body = createReviewLoopBody({ stateRoot, card: review }, {
        landRows: () => prs.map(pr => ({ pr, head: pr.toString(16).padStart(40, '0'), at: staleAt, event: 'decision', cls: 'review-required' })),
        freeSlots: () => 1 - started.length, result: () => null, alive: () => true, logTail: () => '',
        decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
        start: pr => { started.push(pr); return { ok: true, token: 'sim-slot', pid: 51000 }; },
        release: () => {}, heartbeat: () => {}, stop: () => false, writeTriage: () => true, post: () => null,
      });
      await tickTriggers(db, {
        now: () => now, probes: { ...defaultConditionProbes(), now: () => now },
        vars: { stateRoot, seatState: stateRoot }, memoPolicy: null,
        runGraph: async (row, input, runId) => {
          strictEqual(row.graphId, decl.graphId);
          dispatched.push(input.reason ?? '');
          await runLockedTick(reviewHome, async () => (await supervisorTick(review, body, {
            memory: fileAgentMemory(stateRoot, review.id, review.supervisor), post: () => null, beat: () => {},
          }, now)).report, () => now);
          return { status: 'done', runId };
        },
        postCard: async () => { throw new Error('unexpected trigger card'); },
        scheduleAction: async () => { throw new Error('unexpected legacy action'); },
      }, { only: decl.graphId });
      match(dispatched[0] ?? '', /judge-butler review-loop-recovery/u);
      deepStrictEqual(started, [prs[0]]);
      const reviewWaiting = readReviewLoopState(reviewHome).kpi?.review_waiting;
      strictEqual(reviewWaiting, waiting - 1);
      recorder.event('review-recovery.refired', { mode, before: waiting, after: reviewWaiting, started });
      await tick(61);
      strictEqual(missing().length, 0);
      deepStrictEqual(brainTurns, [[]]);
    } finally { db.close(); }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Judge butler refires the dead review loop after 58 minutes without an action',
  async run(ctx) {
    try {
      await replayDelegateRecovery(ctx);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
