// STAGE-NUMBERS-MATCH-REALITY: on 12-23 the council's table said 36 PRs wait for review (375 did), 11 cells for a judge (789 did) and 74
// installs queue (none did). Every order that hour was built on those numbers. A number is the whole count, or it is «not measured».
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fleetShare, shareKey, unreadQueues } from '../../../kit/fleet-conductor/stage-share.js';
import { tune } from '../../../kit/flow-council/levers.js';
import { resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { rowLive } from '../../../kit/ops-values/index.js';
import { foldStageTable, type StageId } from '../../../kit/stage-capacity/index.js';
import { gatherReadings, loadStageCapacity, writeTable } from '../../../kit/stage-capacity/live.js';
import type { OpenHead } from '../../../kit/stage-capacity/output.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T23:49:00Z');
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const n = (k: number) => Array.from({ length: k }, (_, i) => i + 1);
const sha = (i: number) => String(i).padStart(40, '0');
function put(root: string, file: string, rows: object[]): void { const f = join(root, file); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); }

/** main took 100 PRs in the hour, the desk saw 80 greens; 400 PRs are open, 40 have a result, 20 are drafts; the judge's tick left 7 cells unread. */
function world(root: string) {
  put(root, 'land-graph/train.jsonl', [{ at: at(400), event: 'train.compose' }, { at: at(30), event: 'train.take', prs: n(20) }]);
  put(root, 'gate-desk/events.jsonl', [{ at: at(400), ev: 'submitted', kind: 'other', key: 'x' }, ...n(90).map(i => ({ at: at(20), ev: 'done', kind: 'pregate-light', key: `k${i}`, rc: i <= 80 ? 0 : 1 }))]);
  put(root, 'stage-ledger/review.jsonl', [{ at: at(400), stage: 'review', subject: 'x', meta: { state: 'cancelled' } }, { at: at(12), stage: 'review', subject: `1100@${sha(1100)}`, meta: { state: 'requested' } }]);
  for (const i of n(40)) put(root, `review-results/pr-${1000 + i}-${sha(1000 + i).slice(0, 12)}.json`, [{ verdict: 'pass' }]);
  put(root, 'loop-agents/judge-butler/last-tick.json', [{ at: at(5), queue: n(50).map(i => ({ cell: `C${i}`, lane: 'evidence', since: at(60) })), queueUnread: 7, kpi: { greensLastHour: 9 } }]);
  put(root, 'stage-ledger/rail.jsonl', [60 * 24 * 20, 60 * 24, 10].map((min, i) => ({ schema: 'stage-ledger/1', stage: 'rail', id: `rail-${i}`, phase: 'request', at: at(min), actor: 'OP', reason: 'r', path: 'install', subject: `h${i}`, meta: { kind: 'install', host: `h${i}`, door: 'd' } })));
  put(root, 'loop-agents/guardian/stage-signals.jsonl', [{ at: at(400), stage: 'impl', waiting: 0 }, { at: at(1), stage: 'impl', waiting: 3 }]);
  const open: OpenHead[] = n(400).map(i => ({ number: 1000 + i, head: sha(1000 + i), draft: i > 380 }));
  const policy = loadStageCapacity(undefined, undefined, root);
  const log = (k: number) => n(k).map(i => `${sha(i)}\tFix (#${i})`).join('\n');
  const io = { pulls: () => [{ number: 2000, created_at: at(30) }, { number: 1999, created_at: at(900) }], git: (): string | null => log(100), open: (): readonly OpenHead[] | null => open };
  const table = (over: Partial<typeof io> = {}, now = NOW) => foldStageTable(gatherReadings(root, now, policy, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 9, landsPerHour: 0, trainQueue: 9, output: { ...io, ...over } }), 50, policy, now);
  const read = (t: ReturnType<typeof table>) => { const s = (id: StageId) => t.stages.find(x => x.id === id)!; return { review: s('review').queue, judge: s('judge').queue, pregate: s('pregate').value, rail: s('rail-install').queue }; };
  return { table, read, log };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-NUMBERS-MATCH-REALITY',
  title: 'C1 E1-E4 · every queue is the whole count · what was read in part, late or not at all is «not measured»',
  async run({ universeRoot: root, recorder }) {
    const w = world(root);
    const seen: Record<string, unknown> = { all: w.read(w.table()) };
    seen.noList = w.read(w.table({ open: () => null })).review;                       // the open PRs could not be listed
    seen.noMain = w.read(w.table({ git: () => null }));                                // main could not be read: nothing to weigh the desk against
    seen.fewLandings = w.read(w.table({ git: () => w.log(3) })).pregate;               // a quiet hour is still a measured one
    seen.quietDesk = w.read(w.table({}, NOW + 25 * 60_000)).pregate;                   // the desk wrote nothing for 45 minutes
    seen.lateJudge = w.read(w.table({}, NOW + 14 * 60_000)).judge;                     // the judge's tick is 19 minutes old
    put(root, 'gate-desk/events.jsonl', [{ at: at(400), ev: 'submitted', kind: 'other', key: 'x' }, ...n(30).map(i => ({ at: at(20), ev: 'done', kind: 'pregate-light', key: `k${i}`, rc: 0 }))]);
    const part = w.table(); seen.partDesk = [w.read(part).pregate, part.stages.find(s => s.id === 'pregate')!.why.includes('창구가 본 초록 30 · 착지 100')];
    put(root, 'stage-ledger/review.jsonl', [{ at: at(12), stage: 'review', subject: `1100@${sha(1100)}`, meta: { state: 'requested' } }]);
    seen.shortLedger = w.read(w.table()).review;                                       // the request ledger is a part, the open list is the whole
    recorder.event('stage.numbers', seen);
    // C1/E1: distinguish a partial desk ledger from a measured throughput, even when main is available.
    const partialExpected = [null, true];
    if (JSON.stringify(seen.partDesk) !== JSON.stringify(partialExpected)) return { ok: false, diff: `partial desk: expected ${JSON.stringify(partialExpected)}, observed ${JSON.stringify(seen.partDesk)}` };
    const want = { all: { review: 340, judge: 57, pregate: 80, rail: 1 }, noList: null, noMain: { review: null, judge: 57, pregate: null, rail: 1 }, fewLandings: 80, quietDesk: null, lateJudge: null, partDesk: [null, true], shortLedger: 340 };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, want }) };
  },
}, {
  id: 'STAGE-NUMBERS-MATCH-REALITY-SHARE',
  title: 'E5 · a share the council set is taken back at the first tick that cannot read a queue it weighed',
  async run({ universeRoot: root, recorder }) {
    const w = world(root); mkdirSync(join(root, 'flow-council'), { recursive: true });
    const live = (now: number) => resolveOpsValues(root).rows.filter(r => r.key === shareKey && r.by === 'TC' && rowLive(r, now)).length;
    const tick = async (over: Parameters<typeof w.table>[0], min: number) => { const now = NOW + min * 60_000; const t = w.table(over, now); writeTable(root, t); await tune(root, now, 30 * 60_000); return { live: live(now), unread: unreadQueues(t), judge: Math.round(fleetShare(t)['judge-evidence'] * 100) > 0 }; };
    const seen = [await tick({}, 0), await tick({ open: () => null }, 5), await tick({}, 8)];
    recorder.event('stage.share', { seen });
    const ok = seen.map(x => x.live).join() === '1,0,1' && seen[1]!.unread.join() === 'review' && !seen[0]!.unread.length && seen[0]!.judge;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(seen) };
  },
}];
