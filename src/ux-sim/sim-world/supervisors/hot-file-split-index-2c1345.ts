import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { preProcessFile } from 'typescript';
import { emptyReviewLoopState, planReviewTick, reviewLoopPolicy, reviewWaitsFromLedger } from '../../../kit/review-loop/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-INDEX-2C1345';

function splitEvidence() {
  const modules = ['index', 'engine', 'waits'];
  const lines: Record<string, number> = {};
  const edges: Record<string, string[]> = {};
  for (const name of modules) {
    const source = readFileSync(new URL(`../../../kit/review-loop/${name}.ts`, import.meta.url), 'utf8');
    lines[name] = source.trimEnd().split('\n').length;
    // Include type-only imports. Compare the entire induced graph, including any back edge.
    edges[name] = preProcessFile(source).importedFiles
      .map(({ fileName }) => fileName.replace(/\.[jt]s$/u, ''))
      .filter(path => path.startsWith('./') && modules.includes(path.slice(2)))
      .map(path => path.slice(2)).sort();
  }
  return { lines, edges };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Review-loop facade dispatches outstanding waits only with known capacity',
  async run(ctx) {
    const { lines, edges } = splitEvidence();
    const head = 'a'.repeat(40);
    const at = '2026-12-19T10:00:00Z';
    const decision = { event: 'decision', cls: 'review-required', at, head };
    const waits = reviewWaitsFromLedger([
      { ...decision, pr: 7 },
      { ...decision, pr: 8 },
      { event: 'landed', pr: 8, at: '2026-12-19T10:01:00Z' },
    ]);
    const tick = (free: number | null) => planReviewTick({
      waits, free, now: new Date('2026-12-19T10:02:00Z'), state: emptyReviewLoopState(),
      runStates: new Map(), hasResult: () => false, policy: reviewLoopPolicy(() => 1),
      decide: () => ({ reviewer: 'terra', line: 'available' }),
    });
    const ready = tick(1);
    const blocked = tick(null);
    const observed = {
      edges, shorter: lines.index! < 629, // index.ts at 821de5c890c^
      waits, dispatched: ready.steps, blocked: blocked.steps, pending: blocked.slotWaits,
    };
    const expected = {
      edges: { index: ['engine', 'waits'], engine: ['waits'], waits: [] }, shorter: true,
      waits: [{ pr: 7, head, since: at }],
      dispatched: [{ action: 'review', target: '7@aaaaaaaaaaaa', pr: 7, head, reviewer: 'terra', why: 'available' }],
      blocked: [], pending: [{ pr: 7, head, since: at }],
    };
    ctx.recorder.event('sup:hot-file-split-index-2c1345', { lines, observed, expected });
    return isDeepStrictEqual(observed, expected) ? { ok: true }
      : { ok: false, reason: 'review-loop split or dispatch regression', diff: JSON.stringify({ lines, observed, expected }) };
  },
}];
