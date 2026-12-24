import { mkdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48577',
  title: 'A recurring production drought is announced once until the waiting incident recovers',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'corefix-48577', String(ctx.seed));
    const greenDir = join(root, 'PREGATE-GREEN');
    const resultsDir = join(root, 'review-results');
    for (const dir of [greenDir, resultsDir, join(root, 'land-graph')]) mkdirSync(dir, { recursive: true });
    const ledger = join(root, 'land-graph', 'ledger.jsonl');
    const head = 'a'.repeat(40);
    const pr = 100 + ctx.seed;
    writeFileSync(ledger, JSON.stringify({ at: new Date(Date.UTC(2026, 11, 20, 6)).toISOString(), pr: pr + 1, head, event: 'decision', cls: 'review-required' }) + '\n');
    const receipt = join(greenDir, `${pr}-${head.slice(0, 12)}-light`);
    writePregateReceipt(receipt, { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const green = join(receipt, 'receipt.json');
    const result = join(resultsDir, `pr-${pr}-${head.slice(0, 12)}.json`);
    writeFileSync(result, JSON.stringify({ reviewed: true, verdict: 'PASS', headCommit: head }));
    const card = loadCard('review-loop');
    const env = { card, stateRoot: root };
    const live = liveReviewLoopDeps(env, { greenDir, resultsDir, slotRoot: join(root, 'slots') });
    const body = createReviewLoopBody(env, { ...live, repairLanded: undefined, unverified: undefined, hostRoom: () => null, currentHeads: () => null,
      identityKey: () => null, authorFamilies: () => null, judgeRequests: () => [], trainRequests: () => [],
      p0GreenWaits: () => [], proactiveGreenWaits: () => [], landQueueP0: () => new Set(), freeSlots: () => 0 });
    const lines: string[] = [];
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const tick = (at: number) => tickAgent(card, body, { memory, beat() {}, post: () => null, llm: null,
      speak: line => { lines.push(line); } }, new Date(at));
    const t = Date.UTC(2026, 11, 20, 6);
    const minute = 60_000;
    const stamp = (at: number) => { for (const file of [green, result]) utimesSync(file, new Date(at), new Date(at)); };
    const count = () => lines.filter(line => line.includes('Review production zero · pregate supply depleted · 0 results/h and 0 GREEN receipts/h over 30 min')).length;
    stamp(t);
    const waiting = await tick(t + 29 * minute);
    const drought = await tick(t + 30 * minute);
    const first = count();
    stamp(t + 31 * minute);
    const resumed = await tick(t + 31 * minute);
    const parkedReceipt = join(root, 'parked-receipt');
    const parkedResult = join(root, 'parked-result');
    renameSync(receipt, parkedReceipt); renameSync(result, parkedResult);
    const stopped = await tick(t + 32 * minute);
    const repeated = count();
    renameSync(parkedReceipt, receipt); renameSync(parkedResult, result);
    stamp(t + 33 * minute);
    writeFileSync(ledger, '');
    const recovered = await tick(t + 33 * minute);
    renameSync(receipt, parkedReceipt); renameSync(result, parkedResult);
    const nextIncident = await tick(t + 34 * minute);
    const final = count();
    const checks: Array<[string, boolean, string]> = [
      ['C1', first === 1 && repeated === 1, `expected one drought alert throughout the waiting incident, observed onset=${first} after restart=${repeated}`],
      ['E1', waiting.kpi === 1 && waiting.breach === 'new' && resumed.kpi === 1 && resumed.breach === 'ongoing' && recovered.breach === 'recovered' && nextIncident.breach === 'new' && final === 2, `expected ongoing wait during resumed production and one new alert after recovery, observed waiting=${waiting.kpi}/${waiting.breach} resumed=${resumed.kpi}/${resumed.breach} recovered=${recovered.breach} next=${nextIncident.breach} alerts=${final}`],
      ['U1', drought.kpi === 1 && drought.breach === 'ongoing' && stopped.kpi === 1 && stopped.breach === 'ongoing' && repeated === 1, `expected shipped tick to keep wait=1 ongoing and alerts=1 through both droughts, observed first=${drought.kpi}/${drought.breach} second=${stopped.kpi}/${stopped.breach} alerts=${repeated}`],
    ];
    const failures = checks.filter(([, ok]) => !ok).map(([name, , message]) => `${name}: ${message}`);
    ctx.recorder.event('corefix-48577', { waiting, drought, resumed, stopped, recovered, nextIncident, lines });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
