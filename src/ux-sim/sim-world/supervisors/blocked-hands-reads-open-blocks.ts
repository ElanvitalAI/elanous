import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveStuckHands } from '../../../kit/stuck-hands/live.js';
import { tallyStuckHands } from '../../../kit/stuck-hands/index.js';
import { appendBlockAnswer, blockAnswersPath } from '../../../kit/work-pull/block-answers.js';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { emptyAgentState } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { cellBlocksPath } from '../../../steward/space/cell-block.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const OPEN_SLOTS = [
  { seat: 'HAND-02', cell: 'SLOT-ALPHA-01' },
  { seat: 'HAND-03', cell: 'SLOT-BETA-02' },
  { seat: 'HAND-04', cell: 'SLOT-GAMMA-03' },
  { seat: 'HAND-05', cell: 'SLOT-DELTA-04' },
  { seat: 'HAND-06', cell: 'SLOT-EPSILON-05' },
  { seat: 'HAND-07', cell: 'SLOT-ZETA-06' },
  { seat: 'HAND-08', cell: 'SLOT-ETA-07' },
  { seat: 'HAND-09', cell: 'SLOT-THETA-08' },
] as const;

const CLOSED_SLOTS = [
  { seat: 'HAND-18', cell: 'LAND-REPAIR-45873' },
  { seat: 'HAND-01', cell: 'MEMBER-API-PROBE-ONE' },
] as const;

const ALL_HANDS = [...CLOSED_SLOTS.map(x => x.seat), ...OPEN_SLOTS.map(x => x.seat)];

const fakeFederation = () => ({
  list: async () => ({ exitCode: 0 as const, message: '' }),
  read: async () => ({ exitCode: 0 as const, message: '' }),
});

function makeDspDeps(hands: readonly string[], record: (reading: Awaited<ReturnType<typeof liveStuckHands>>) => void): DspDeps {
  return {
    readHands: () => [],
    readCells: () => ({ version: '0.4.27', cells: [] }),
    readHints: () => ({}),
    hint: () => {},
    unhint: () => false,
    modelFor: () => ({ line: '', tier: 'easy' }),
    post: () => null,
    wake: () => '',
    // The event's clock must reach the live lookback, not its Date.now() default.
    readStuck: async (now) => {
      const reading = await liveStuckHands({ now: now.getTime(), hands, federation: () => fakeFederation() });
      record(reading);
      return reading;
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BLOCKED-HANDS-READS-OPEN-BLOCKS',
    title: 'Blocked-hand incidents report only open blocks and include all eight slot names',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const previousConfig = getElanousConfigDirOverride();
      const previousSource = getElanousConfigDirOverrideSource();
      process.env.ELANOUS_STATE_DIR = stateRoot;
      // An explicit runner --test/--config-dir takes precedence over the stamp.
      // Point both readers and the fixture writer at the same isolated universe.
      setElanousConfigDir(stateRoot);
      try {
        const nowMs = Date.parse('2026-12-22T23:13:00.000Z');
        const oldBlockAt = '2026-12-22T21:00:00.000Z';
        const resumeAt = '2026-12-22T21:30:00.000Z';
        const answerAt = '2026-12-22T21:35:00.000Z';
        const openBlockAt = new Date(nowMs - 45 * 60_000).toISOString();

        // 1) Closed blocks only: HAND-18 resumed, HAND-01 answered in block-answers.jsonl, plus explicit open:false signal.
        const blocksFile = cellBlocksPath(stateRoot);
        mkdirSync(dirname(blocksFile), { recursive: true });
        writeFileSync(
          blocksFile,
          [
            JSON.stringify({ op: 'block', version: '0.4.27', cell: 'LAND-REPAIR-45873', by: 'HAND-18', on: 'OP', at: oldBlockAt, reason: 'closed by resume' }),
            JSON.stringify({ op: 'resume', version: '0.4.27', cell: 'LAND-REPAIR-45873', by: 'OP', on: 'OP', at: resumeAt, blockAt: oldBlockAt, reason: 'resolved' }),
            JSON.stringify({ op: 'block', version: '0.4.27', cell: 'MEMBER-API-PROBE-ONE', by: 'HAND-01', on: 'OP', at: oldBlockAt, reason: 'closed by answer' }),
          ].join('\n') + '\n',
        );
        appendBlockAnswer(blockAnswersPath(stateRoot), {
          op: 'answer',
          at: answerAt,
          version: '0.4.27',
          cell: 'MEMBER-API-PROBE-ONE',
          blockAt: oldBlockAt,
          on: 'OP',
          by: 'OP',
          pattern: 'manual',
          action: 'proceed',
          auto: false,
          source: 'work-answer',
          text: 'done',
        });

        const explicitClosedTally = tallyStuckHands({
          signals: [{ seat: 'HAND-18', source: 'block', owner: 'OP', sinceMs: Date.parse(oldBlockAt), why: 'block LAND-REPAIR-45873', open: false }],
          panes: [{ seat: 'HAND-18', observed: true, working: false }],
          nowMs,
        });
        if (explicitClosedTally.count !== 0) {
          return simWorldFailure(`closed signal counted as stuck: count=${explicitClosedTally.count}`, `expected 0, got ${explicitClosedTally.count}`);
        }

        const policies = {
          blocked_hands_incident_min: 30,
          blocked_hands_max: 0,
          tick_budget_sec: 300,
          thread_assign_budget_sec: 60,
          thread_claim_budget_sec: 60,
          asking_fresh_min: 10,
          claim_hold_min: 45,
          claim_after_hint_min: 10,
          claim_start_min: 10,
          idle_floor_hands: 99,
          idle_floor_min: 99,
          unhealthy_lease_stale_min: 60,
          unhealthy_lease_release_min: 120,
          brain_choice_cells_max: 10,
          brain_choice_hands_max: 10,
        };

        const closedObs = await withPolicies(policies, async () => {
          const body = await createBody({ stateRoot, card: { id: 'dsp', address: 'DSP' } as never }, makeDspDeps(ALL_HANDS, reading => ctx.recorder.event('stuck-tally', { tally: reading.tally, line: reading.line })));
          return body.observe({ now: new Date(nowMs), state: emptyAgentState() } as never);
        });
        const closedBlocked = (closedObs.incidents ?? []).filter(i => i.key.startsWith('blocked-hands:'));
        ctx.recorder.event('closed-only-observe', { incidents: closedBlocked });
        if (closedBlocked.length > 0) {
          return simWorldFailure(
            `closed-only blocks raised incident: ${closedBlocked.map(i => i.detail).join('; ')}`,
            'expected 0 blocked-hands incidents for closed-only blocks',
          );
        }

        // 2) Add 8 genuinely open blocks; all 8 must appear with their slot names, and closed blocks must stay absent.
        const openRows = OPEN_SLOTS.map(s => JSON.stringify({
          op: 'block',
          version: '0.4.27',
          cell: s.cell,
          by: s.seat,
          on: 'OP',
          at: openBlockAt,
          reason: 'needs OP decision',
        }));
        writeFileSync(
          blocksFile,
          [
            JSON.stringify({ op: 'block', version: '0.4.27', cell: 'LAND-REPAIR-45873', by: 'HAND-18', on: 'OP', at: oldBlockAt, reason: 'closed by resume' }),
            JSON.stringify({ op: 'resume', version: '0.4.27', cell: 'LAND-REPAIR-45873', by: 'OP', on: 'OP', at: resumeAt, blockAt: oldBlockAt, reason: 'resolved' }),
            JSON.stringify({ op: 'block', version: '0.4.27', cell: 'MEMBER-API-PROBE-ONE', by: 'HAND-01', on: 'OP', at: oldBlockAt, reason: 'closed by answer' }),
            ...openRows,
          ].join('\n') + '\n',
        );

        const openObs = await withPolicies(policies, async () => {
          const body = await createBody({ stateRoot, card: { id: 'dsp', address: 'DSP' } as never }, makeDspDeps(ALL_HANDS, reading => ctx.recorder.event('stuck-tally', { tally: reading.tally, line: reading.line })));
          return body.observe({ now: new Date(nowMs), state: emptyAgentState() } as never);
        });
        const openBlocked = (openObs.incidents ?? []).filter(i => i.key === 'blocked-hands:OP');
        ctx.recorder.event('open-eight-observe', { incidents: openBlocked });
        if (openBlocked.length !== 1) {
          return simWorldFailure(`expected 1 blocked-hands:OP incident, got ${openBlocked.length}`, `got ${openBlocked.length}`);
        }
        const detail = openBlocked[0]!.detail;
        if (!detail.includes('막힌 손 8 이 OP 를 30분 넘게 기다림')) {
          return simWorldFailure(`expected count 8 in detail, got: ${detail}`, detail);
        }
        for (const s of OPEN_SLOTS) {
          if (!detail.includes(s.seat) || !detail.includes(s.cell)) {
            return simWorldFailure(`missing open block ${s.seat}/${s.cell} in incident detail: ${detail}`, `${s.seat}/${s.cell} missing`);
          }
        }
        for (const c of CLOSED_SLOTS) {
          if (detail.includes(c.seat) || detail.includes(c.cell)) {
            return simWorldFailure(`closed block ${c.seat}/${c.cell} leaked into incident detail: ${detail}`, `${c.seat}/${c.cell} leaked`);
          }
        }

        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } finally {
        if (previousConfig === undefined) resetElanousConfigDir();
        else setElanousConfigDir(previousConfig, previousSource);
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
      }
    },
  },
];
