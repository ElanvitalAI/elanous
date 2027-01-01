import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { heteroUnionScenario } from '../elan-organ/hetero-union.js';
import { simWorldScenarios as union } from '../elan-organ/union-live.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

type LadderRung = 'Sim' | 'Edge' | 'Live';
type LadderRun = {
  readonly rung: Exclude<LadderRung, 'Live'>;
  readonly source: string;
  readonly evidence: 'synthetic';
  readonly outcome: SimWorldScenarioOutcome;
  readonly receipt?: Readonly<Record<string, unknown>>;
};
type LadderRow = {
  readonly rung: LadderRung;
  readonly status: 'complete' | 'pending' | 'failed';
  readonly source?: string;
  readonly evidence?: 'synthetic' | 'live';
  readonly outcome?: SimWorldScenarioOutcome;
  readonly receipt?: Readonly<Record<string, unknown>>;
  readonly reason?: string;
};

/**
 * The scene's evidence projection consumes the results that the shipped entries
 * produced.  In particular, synthetic entries are never candidates for Live.
 * There is deliberately no default Live row here: it is derived by the absence
 * of a qualifying, non-synthetic live record.
 */
function unionLadderLedger(runs: readonly LadderRun[], liveRuns: readonly LadderRow[] = []): readonly LadderRow[] {
  const rows: LadderRow[] = runs.map(run => ({
    rung: run.rung,
    status: run.outcome.ok ? 'complete' : 'failed',
    source: run.source,
    evidence: run.evidence,
    outcome: run.outcome,
    ...(run.receipt ? { receipt: run.receipt } : {}),
  }));
  const live = liveRuns.find(row => row.rung === 'Live' && row.evidence === 'live' && row.status === 'complete');
  rows.push(live ?? {
    rung: 'Live',
    status: 'pending',
    reason: 'SimKit receipts cannot satisfy this rung',
  });
  return rows;
}

const edgeReceiptShape = (row: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({
  status: row.status,
  runId: row.runId,
  members: row.members,
  hosts: row.hosts,
  missing: row.missing,
  repeatedFailures: row.repeatedFailures,
  leasesLeft: row.leasesLeft,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-UNION-SIM-TO-LIVE-LADDER-PROOF',
  title: 'Union evidence has three rungs without promoting synthetic receipts to live',
  async run(ctx) {
    const ledger = readFileSync(new URL('../../../../docs/evidence/M5-UNION-SIM-TO-LIVE-LADDER.md', import.meta.url), 'utf8');
    const rows = ledger.split('\n').filter(line => /^\| (Sim|Edge|Live) \|/.test(line));
    assert.deepEqual(rows.map(row => row.split('|')[1]!.trim()), ['Sim', 'Edge', 'Live']);
    assert.ok(rows[0]!.includes('elan-organ/hetero-union'));
    assert.ok(rows[1]!.includes('elan-organ/M5-UNION-LIVE-RUN-5X2'));
    assert.ok(rows[2]!.includes('Pending:'));
    assert.ok(rows[2]!.includes('SimKit receipts cannot satisfy this rung'));
    const stages = [heteroUnionScenario('union-ladder-composition'), union[0]!];
    const runs: LadderRun[] = [];
    for (const [index, scenario] of stages.entries()) {
      const universeRoot = join(ctx.universeRoot, index === 0 ? 'sim' : 'edge');
      mkdirSync(universeRoot, { recursive: true });
      const outcome = await scenario.run({ ...ctx, universeRoot });
      assert.equal(outcome.ok, true, JSON.stringify(outcome));
      const receipt = index === 1
        ? edgeReceiptShape(readReceiptRows<Record<string, unknown>>(join(universeRoot, 'union-receipts.jsonl')).at(-1) ?? {})
        : undefined;
      runs.push({
        rung: index === 0 ? 'Sim' : 'Edge',
        source: index === 0 ? 'elan-organ/hetero-union' : 'elan-organ/M5-UNION-LIVE-RUN-5X2',
        evidence: 'synthetic', outcome, ...(receipt ? { receipt } : {}),
      });
      ctx.recorder.event('union.ladder.rung', { rung: index === 0 ? 'sim' : 'edge', evidence: 'synthetic', outcome });
      ctx.recorder.event('union.ladder.run', {
        rung: index === 0 ? 'Sim' : 'Edge',
        source: index === 0 ? 'elan-organ/hetero-union' : 'elan-organ/M5-UNION-LIVE-RUN-5X2',
        evidence: 'synthetic', outcome, ...(receipt ? { receipt } : {}),
      });
    }
    ctx.recorder.event('union.ladder.rung', { rung: 'live', status: 'pending', reason: 'No live receipt supplied' });
    const generatedRows = unionLadderLedger(runs);
    assert.deepEqual(generatedRows.map(row => row.rung), ['Sim', 'Edge', 'Live']);
    assert.equal(generatedRows[0]!.status, 'complete');
    assert.equal(generatedRows[0]!.evidence, 'synthetic');
    assert.equal(generatedRows[1]!.status, 'complete');
    assert.equal(generatedRows[1]!.evidence, 'synthetic');
    assert.equal(generatedRows[1]!.receipt?.status, 'PASS');
    assert.equal(generatedRows[1]!.receipt?.members, 5);
    assert.equal(generatedRows[1]!.receipt?.hosts, 2);
    assert.equal(generatedRows[1]!.receipt?.leasesLeft, 0);
    assert.equal(generatedRows[2]!.status, 'pending');
    assert.equal(generatedRows[2]!.reason, 'SimKit receipts cannot satisfy this rung');
    ctx.recorder.event('union.ladder.ledger', { rows: generatedRows });
    return { ok: true };
  },
}];
