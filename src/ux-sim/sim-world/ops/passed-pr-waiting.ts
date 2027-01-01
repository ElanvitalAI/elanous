// PASSED-PR-WAITING — 12-22: 79 open PRs had passed their check, 56 of them were on nobody's landing list, and no stage number showed it.
// Fake device = the open-PR list, the review reader, receipt files and train ledger rows. Real code = triageCountOnce → triageInputs →
// passedWaiting → prInventory, the situation reader and the real KPI tree and policies. Expectations are literals.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageCountOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy } from '../../../kit/pr-aging/index.js';
import { prInventoryLine, readInventoryMeasures } from '../../../kit/pr-aging/inventory.js';
import { LIAISON_MAP_PATH, parseLiaisonMap } from '../../../kit/liaison/index.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T06:00:00Z');
const MIN = 60_000; // not-policy: unit conversion
const sha = (n: number, salt = 'a'): string => `${salt}${String(n).padStart(5, '0')}`.padEnd(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PASSED-PR-WAITING',
  title: 'every open PR that passed over an hour ago is listed with one word for what it waits on',
  async run(ctx) {
    const pol = livePrTriagePolicy();
    if (!pol) return simWorldFailure('pr-aging.yaml triage unreadable');
    const stateRoot = join(ctx.universeRoot, 'state'), seatRoot = join(ctx.universeRoot, 'seat'), land = join(stateRoot, 'land-graph');
    mkdirSync(land, { recursive: true });
    const receipt = (lane: 'PREGATE-GREEN' | 'PREGATE-RED', pr: number, minAgo: number, head = sha(pr), host = 'host-a') => {
      const dir = join(pregateLaneDir(lane, seatRoot), `${pr}-${head.slice(0, 12)}-${host}`), file = join(dir, 'receipt.json');
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify({ pr, head, host, status: lane === 'PREGATE-RED' ? 'RED' : 'GREEN', steps: lane === 'PREGATE-RED' ? [{ name: 'focused', exit: 1 }] : [] }));
      utimesSync(file, new Date(NOW - minAgo * MIN), new Date(NOW - minAgo * MIN));
    };
    const pr = (number: number, more: Partial<PrInfo> = {}): PrInfo => ({ number, head: sha(number), base: 'main', draft: false, state: 'OPEN', title: `Change ${number}`, author: 'HAND-1', files: [`src/f${number}.ts`], labels: [], createdAt: new Date(NOW - 600 * MIN).toISOString(), ...more });
    const prs = [
      pr(1, { labels: ['elanous:keep'] }), pr(2, { headMove: 'CONFLICTING' }), pr(3), pr(4), pr(5), pr(6, { title: 'Change 6 [hold]' }),   // wait: line (keep = «do not close») · conflict · review · types · held · held
      pr(7), pr(8), pr(9), pr(10), pr(11, { base: 'OP/other' }), pr(12), pr(13, { head: sha(13, 'b') }), pr(14), pr(15, { labels: ['hold:review'] }),
    ];
    // 7 passed 30 min ago · 8 never passed · 9 also RED on this head · 10 ended RED on the hand line · 11 is stacked · 12's gate cannot be read ·
    // 15 held by label · 13 passed on an older head only · 14 passed on two hosts, the hand line is landing it now
    for (const n of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15]) receipt('PREGATE-GREEN', n, 90 + n * 6);
    receipt('PREGATE-GREEN', 1, 10, sha(1), 'host-b');   // measured again later: it waits since the first pass
    receipt('PREGATE-GREEN', 7, 30); receipt('PREGATE-RED', 9, 5);
    writeFileSync(join(land, 'holds.json'), JSON.stringify({ '5': { reason: 'the owner asked', by: 'OP', at: new Date(NOW).toISOString() } }));
    const train = (event: string, n: number, more: object, minAgo = 40, head = sha(n)) => JSON.stringify({ at: new Date(NOW - minAgo * MIN).toISOString(), event, pr: n, head, ...more });
    writeFileSync(join(land, 'train.jsonl'), [
      train('train.parked', 4, { why: 'needs-merge: tsc@host-a rc=2' }), train('train.parked', 1, { why: 'tsc: on an older head' }, 50, sha(1, 'c')),
      train('train.hand-verdict', 10, { verdict: 'green' }, 80), train('train.hand-verdict', 10, { verdict: 'red' }, 70), train('train.hand-verdict', 14, { verdict: 'green' }, 12), '{"at":"torn',
    ].join('\n'));
    const count = (list: PrInfo[]) => triageCountOnce({ stateRoot, now: () => new Date(NOW), listPrs: async () => list, headTimes: () => new Map(list.map(p => [p.head, NOW - 600 * MIN] as const)) }, pol,
      { seatRoot, cellOf: () => null, reviewMust: () => null, reviewFail: p => (p.number === 12 ? null : p.number === 3) });

    const inv = (await count(prs)).inventory;
    const got = inv?.passedWaiting.map(r => `${r.pr} ${r.wait} ${r.hours}`);
    ctx.recorder.event('passed-waiting:list', { got });
    const want = ['15 held 3', '14 not-in-line 2.9', '12 review 2.7', '6 held 2.1', '5 held 2', '4 types 1.9', '3 review 1.8', '2 conflict 1.7', '1 not-in-line 1.6'];
    if (JSON.stringify(got) !== JSON.stringify(want)) return simWorldFailure(`list ${JSON.stringify(got)}`);
    if (inv!.passed_waiting_1h !== 9 || inv!.passedWaiting.at(-1)?.head !== sha(1)) return simWorldFailure(`count ${inv!.passed_waiting_1h}`);

    // the stage board: the file the count wrote → the situation key the real KPI tree names → the `eln fed kpi` line
    const m = readInventoryMeasures(join(land, 'pr-triage.json'), NOW);
    const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map;
    const stage = map?.kpiTree.stages.find(s => s.kpi === 'passed_waiting_1h');
    if (stage?.measure !== 'passedWaiting1h' || (m as unknown as Record<string, unknown>)[stage.measure] !== 9 || !map!.rnr.domains.get(stage.stage)) return simWorldFailure(`stage ${JSON.stringify([stage, m])}`);
    if (!prInventoryLine(m, {}).endsWith('통과 뒤 1h 대기 9')) return simWorldFailure(prInventoryLine(m, {}));

    // all of them moved on → a real 0 · a pass whose time is not known → unmeasured, with the others still listed
    if ((await count(prs.filter(p => p.number > 6 && ![12, 14, 15].includes(p.number)))).inventory?.passed_waiting_1h !== 0) return simWorldFailure('nothing waits, and the number is not 0');
    const { prInventory, livePrInventoryPolicy } = await import('../../../kit/pr-aging/inventory.js');
    const { passedWaiting } = await import('../../../kit/pr-aging/passed-waiting.js');
    const row = { pr: 1, head: sha(1), base: 'main', draft: false, title: 'x', labels: [], headAt: null, held: false, green: 'GREEN', olderReceipt: false, redSteps: [], landRefusals: [], cell: null, reviewFail: false };
    const part = prInventory([], livePrInventoryPolicy()!, NOW, passedWaiting(stateRoot, [{ ...row, greenAt: NOW - 90 * MIN }, { ...row, pr: 2, head: sha(2), greenAt: null }], pol, 1, NOW));
    if (part.passed_waiting_1h !== null || part.passedWaiting.length !== 1) return simWorldFailure(`unknown time ${JSON.stringify(part)}`);
    return { ok: true };
  },
}];
