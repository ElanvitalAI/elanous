// HOT-LANE-REQUEST-TO-GH-LOGIN-3: synthetic churn through the real throughput controller.
import { decideThroughput, executeThroughput, type ThroughputSnapshot, type TpOpenPr } from '../../../loops/throughput-controller.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-LANE-REQUEST-EVENT',
  title: 'Synthetic churn events produce seat-addressed merge-main mail',
  async run(ctx) {
    const file = 'src/els/attach-app.ts';
    const now = '2026-11-26T14:30:00.000Z';
    const prs: TpOpenPr[] = [
      { pr: 40280, head: 'a'.repeat(40), headRefName: 'OP/hot-lane', author: 'github-login', files: [file], draft: false },
      { pr: 40281, head: 'b'.repeat(40), headRefName: 'unknown/hot-lane', author: 'github-login', boardOwner: 'HAND-05', files: [file], draft: false },
      { pr: 40282, head: 'c'.repeat(40), headRefName: 'unknown/no-owner', author: 'github-login', files: [file], draft: false },
      { pr: 40283, head: 'd'.repeat(40), headRefName: 'unknown/explicit-writer', body: '작성: TC', author: 'unregistered-login', files: [file], draft: false },
    ];
    const snapshot: ThroughputSnapshot = {
      now, version: '0.4.10', throughputCards: 100, targets: { landsPerH: 10, greensPerH: 10 },
      landsLastHour: 3, graphLandsLastHour: 1, greensLastHour: 10, judgeReady: [], landsWithoutCell: 0,
      land: { readyToLand: 2, slots: 2, mode: 'live', lastTickAgeMin: 5, avgTickMin: 6 },
      churn: prs.flatMap(p => [0, 1].map(() => ({ pr: p.pr, cls: 'merge-conflict', at: now, files: [file] }))),
      openPrs: prs, awaitingPregate: [], receipts: [], pregateHosts: ['minim5'],
      hands: { free: [], holdingIdle: [], working: 12 }, frozen: [], readyCells: 30,
    };
    const verdict = decideThroughput(snapshot);
    const actions = prs.map(p => verdict.lever.actions.find(a => a.key.startsWith(`merge-main:${p.pr}:`)));
    if (actions.some(a => !a)) return { ok: false, reason: 'missing merge-main action', diff: JSON.stringify(verdict) };
    const sent: { to: string; body: string }[] = [];
    const results = await executeThroughput({ ...verdict, safety: [], lever: { ...verdict.lever, actions: actions.map(a => a!) } }, {
      card: (to, body) => { sent.push({ to, body }); return String(sent.length); },
      sentKeys: () => new Set(), record: () => {},
    }, 'live');
    const actual = { binding: verdict.binding.kind, to: sent.map(m => m.to), status: results.map(r => r.status), mentions: sent.map((m, i) => m.body.includes(String(prs[i].pr))) };
    const expected = { binding: 'hot-file-churn', to: ['COS', 'HAND-05', 'OP', 'TC'], status: ['did', 'did', 'did', 'did'], mentions: [true, true, true, true] };
    ctx.recorder.event('hot-lane-request', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'literal routing expectations failed', diff: JSON.stringify({ actual, expected }) };
  },
}];
