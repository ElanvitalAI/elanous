// SIM-WORLD supervisors · JUD-LOOP-E4 (0.4.2 P0 · judge capsule E4 execution loop).
// Verifies across seeds 1-5 x legacy/graph:
//   1. JUD-LOOP-E4-FIVE-CELLS: 5 synthetic E4 cells -> 5 commands executed, all 5 durable receipts bound,
//      4 passing cells receive signing evidence, 1 failing cell sends 1 card to cell owner (0 false signs),
//      0 hand tabs opened, dedupe on repeat tick, cold reload matches.
//   2. JUD-LOOP-E4-FAULTS: unknown buildSha refused, blank command skipped, runner exception emits owner card
//      with 0 false signs, and corrupt state fails closed.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  emptyJudLoopE4State,
  judLoopE4Paths,
  loadJudLoopE4Policy,
  readJudLoopE4State,
  runJudLoopE4Tick,
  type E4CellCandidate,
  type OwnerFailureCard,
} from '../../../kit/jud-loop-e4/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function fiveCellsForSeed(seed: number): E4CellCandidate[] {
  return [1, 2, 3, 4, 5].map((n) => ({
    cellId: `SYNTH-E4-S${seed}-C${n}`,
    owner: `OWNER-CELL-${n}`,
    prNumber: 43000 + seed * 10 + n,
    headSha: createHash('sha256').update(`s${seed}:c${n}`).digest('hex'),
    command: `bun test synth-e4-c${n}.test.ts --seed=${seed}`,
    version: '0.4.2',
  }));
}

async function runFiveCellsScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `jud-loop-e4-5-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const policy = loadJudLoopE4Policy();
  const t0 = new Date(Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000);
  const buildSha = createHash('sha256').update(`build-s${ctx.seed}`).digest('hex');
  const candidates = fiveCellsForSeed(ctx.seed);
  const failIndex = ctx.seed % 5;
  const failCell = candidates[failIndex]!;

  const attachedMap = new Map<string, string>();
  const ownerCards: OwnerFailureCard[] = [];
  const ranCommands: string[] = [];

  const tick1 = await runJudLoopE4Tick(
    {
      stateRoot,
      state: emptyJudLoopE4State(t0),
      candidates,
      buildSha,
      policy,
      now: t0,
      seedTag: `s${ctx.seed}-${ctx.engine}`,
    },
    {
      runCommand(input) {
        ranCommands.push(input.command);
        if (input.cellId === failCell.cellId) {
          return { rc: 1, stdout: '0 pass / 1 fail', stderr: `injected E4 defect in ${input.cellId}` };
        }
        return { rc: 0, stdout: `5 pass / 0 fail (${input.runId})`, stderr: '' };
      },
      attachEvidence(cellId, line) {
        attachedMap.set(cellId, line);
        return true;
      },
      sendOwnerCard(card) {
        ownerCards.push(card);
        return true;
      },
    },
  );

  if (tick1.executed !== 5 || ranCommands.length !== 5) {
    return fail('exec-count-not-5', `executed=${tick1.executed} cmds=${ranCommands.length}`);
  }
  if (tick1.passed !== 4 || tick1.failed !== 1) {
    return fail('pass-fail-mismatch', `passed=${tick1.passed} failed=${tick1.failed}`);
  }
  if (tick1.handTabsOpened !== 0) {
    return fail('hand-tab-opened', `handTabs=${tick1.handTabsOpened}`);
  }
  if (tick1.receipts.length !== 5) {
    return fail('receipt-count-not-5', `receipts=${tick1.receipts.length}`);
  }
  for (const r of tick1.receipts) {
    if (!existsSync(r.receiptPath) || !existsSync(r.rawOutputPath)) {
      return fail('receipt-file-missing', `${r.receiptPath} | ${r.rawOutputPath}`);
    }
    const rawHash = createHash('sha256').update(readFileSync(r.rawOutputPath, 'utf8')).digest('hex');
    if (rawHash !== r.rawSha256) return fail('receipt-sha-mismatch', r.cellId);
  }
  if (attachedMap.size !== 4 || tick1.signingEligibleCells.length !== 4 || tick1.signingEligibleCells.includes(failCell.cellId)) {
    return fail('signing-eligibility-wrong', JSON.stringify(tick1.signingEligibleCells));
  }
  if (ownerCards.length !== 1 || ownerCards[0]?.to !== failCell.owner || ownerCards[0]?.cellId !== failCell.cellId) {
    return fail('owner-card-mismatch', JSON.stringify(ownerCards));
  }

  // Repeat tick on same build inside cooldown: 0 duplicate commands & 0 duplicate cards
  const tick2 = await runJudLoopE4Tick(
    {
      stateRoot,
      state: tick1.state,
      candidates,
      buildSha,
      policy,
      now: new Date(t0.getTime() + 15 * 60_000),
      seedTag: `s${ctx.seed}-${ctx.engine}-dup`,
    },
    {
      runCommand() { throw new Error('unexpected duplicate execution'); },
      attachEvidence() { return true; },
      sendOwnerCard() { throw new Error('unexpected duplicate owner card'); },
    },
  );
  if (tick2.executed !== 0 || tick2.ownerCards.length !== 0) {
    return fail('dedupe-failed', `exec=${tick2.executed} cards=${tick2.ownerCards.length}`);
  }

  // Restart durability check
  const reloaded = readJudLoopE4State(stateRoot);
  if (!reloaded.ok || reloaded.state.seq !== 5 || Object.keys(reloaded.state.completed).length !== 5) {
    return fail('reload-mismatch', JSON.stringify(reloaded));
  }

  ctx.recorder.event('jud-loop-e4.five-cells', {
    seed: ctx.seed,
    engine: ctx.engine,
    executed: tick1.executed,
    passed: tick1.passed,
    failed: tick1.failed,
    receipts: tick1.receipts.length,
    ownerCards: ownerCards.length,
    handTabsOpened: tick1.handTabsOpened,
  });
  return { ok: true };
}

async function runFaultsScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `jud-loop-e4-faults-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const policy = loadJudLoopE4Policy();
  const now = new Date(Date.parse('2026-12-01T02:00:00.000Z') + ctx.seed * 60_000);
  const buildSha = createHash('sha256').update(`fault-build-s${ctx.seed}`).digest('hex');

  // Fault 1: unknown buildSha -> 0 commands run
  const noBuild = await runJudLoopE4Tick(
    { stateRoot, state: emptyJudLoopE4State(now), candidates: fiveCellsForSeed(ctx.seed), buildSha: null, policy, now },
    {
      runCommand() { throw new Error('must not run without buildSha'); },
      attachEvidence() { return true; },
      sendOwnerCard() { return true; },
    },
  );
  if (noBuild.executed !== 0 || noBuild.signingEligibleCells.length !== 0) {
    return fail('unknown-build-not-refused', JSON.stringify(noBuild));
  }

  // Fault 2: blank command skipped & runner exception triggers owner card with 0 false signs
  const cards: OwnerFailureCard[] = [];
  const res = await runJudLoopE4Tick(
    {
      stateRoot,
      state: emptyJudLoopE4State(now),
      candidates: [
        { cellId: `BLANK-S${ctx.seed}`, owner: 'OWNER-BLANK', prNumber: 43901, headSha: buildSha, command: '', version: '0.4.2' },
        { cellId: `CRASH-S${ctx.seed}`, owner: 'OWNER-CRASH', prNumber: 43902, headSha: buildSha, command: 'bun test crash.test.ts', version: '0.4.2' },
      ],
      buildSha,
      policy,
      now,
      seedTag: `f${ctx.seed}`,
    },
    {
      runCommand() { throw new Error('runner crash injected'); },
      attachEvidence() { throw new Error('must not attach on crash'); },
      sendOwnerCard(card) { cards.push(card); return true; },
    },
  );
  if (res.executed !== 1 || res.failed !== 1 || res.signingEligibleCells.length !== 0 || cards.length !== 1 || cards[0]?.to !== 'OWNER-CRASH') {
    return fail('crash-fault-mismatch', JSON.stringify({ res, cards }));
  }

  // Fault 3: corrupt state JSON fails closed
  writeFileSync(judLoopE4Paths(stateRoot).statePath, '{corrupt', 'utf8');
  const bad = readJudLoopE4State(stateRoot);
  if (bad.ok || bad.missing) return fail('corrupt-state-not-refused', JSON.stringify(bad));

  ctx.recorder.event('jud-loop-e4.faults', {
    seed: ctx.seed,
    engine: ctx.engine,
    unknownBuildRefused: true,
    crashCardSent: true,
    corruptRefused: true,
    handTabsOpened: 0,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'JUD-LOOP-E4-FIVE-CELLS', title: '5 synthetic E4 cells -> 5 commands run, 5 durable receipts bound, 1 failure -> owner card, 0 hand tabs, 0 false signs', run: runFiveCellsScenario },
  { id: 'JUD-LOOP-E4-FAULTS', title: 'Judge E4 loop fails closed on unknown buildSha, blank command, runner crash (owner card), and corrupt state', run: runFaultsScenario },
];
