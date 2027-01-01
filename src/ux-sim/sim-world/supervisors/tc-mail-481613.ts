import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { runSimWorldsAtHead } from '../run-at-head.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario } from '../types.js';
import { fail, wake, yellow } from './judge-binding.js';
import { declared, side, withCriterion } from './judge-sim-receipt.js';

const scene = 'UPDATE-ALL-RETIRED-OP-SEAT-BATON';
const cell = 'OPEN-FINDINGS-CLOSED-UPDATE-ALL-RETIRED-OP-SEAT-BATON';
const targetHead = '09ee9e83c5b2d1dfac168a7525026413f1a9cfe9';

function sourceAt(repo: string, at: string, path: string): string | null {
  try { return execFileSync('git', ['show', `${at}:${path}`], { cwd: repo, encoding: 'utf8' }); } catch { return null; }
}

export function hasBothReceiptEngines(rows: readonly { engine: string }[]): boolean {
  return rows.length === 2 && rows.some(row => row.engine === 'legacy') && rows.some(row => row.engine === 'graph');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-481613',
  title: 'The landed PR head has five measured dual-engine receipts and the next judge tick signs them',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const summaries: SimSummaryIn[] = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorldsAtHead(repo, targetHead, {
        worldId: 'ops', seed, engine: 'both', only: scene, expectBaseFile: null,
        stateRoot: join(ctx.universeRoot, 'measured'), runId: `48487-${targetHead.slice(0, 12)}-s${seed}`, isolate: 'inline',
      });
      if (!summary.ok || summary.sourceHead !== targetHead || !hasBothReceiptEngines(summary.scenarios) ||
          summary.scenarios.some(row => row.verdict !== 'pass' || row.seed !== seed || row.scenario !== scene)) {
        return fail('receipt', `seed ${seed} did not produce two passing receipts at ${targetHead}`);
      }
      summaries.push({ runId: summary.runId, summary });
    }

    const criterion = withCriterion(yellow(cell, '#48487'), `${scene} sim world receipts, five seeds and both engines`);
    const pr = { ...declared(48487, cell), landedHead: targetHead };
    const ports = { ports: { simSourceAt: (at: string, path: string) => sourceAt(repo, at, path) } };
    const before = await wake(ctx, 'before', ctx.engine, [criterion], [pr], [], undefined, side([]), ports);
    if (before.signed.length !== 0 || !before.refused[cell]) return fail('missing-signed', JSON.stringify(before));

    const after = await wake(ctx, 'after', ctx.engine, [criterion], [pr], [], undefined, side(summaries), ports);
    const expectedEvidence = `sim ${scene} 시드 5·graph+legacy·regression 0`;
    if (JSON.stringify(after.signed) !== JSON.stringify([cell]) || !after.evidence[cell]?.includes(expectedEvidence)) {
      return fail('not-signed', JSON.stringify({ after, expectedEvidence }));
    }
    ctx.recorder.event('tc-mail-481613.receipt', {
      targetHead, measuredRuns: summaries.length, engines: ['legacy', 'graph'], signed: after.signed,
    });
    return { ok: true };
  },
}];
