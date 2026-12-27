// GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF (OP 12-19 · cell ELAN-IMPLEMENTS-VIA-BODY) — the DSP Elan carries a repair cell through borrowed
// bodies: it leases a tab's main thread, sees it end a turn with no commit, re-leases a capsule body, and harvests the commit.
// S: 12-19 the land-repair organ started task Elans that sat 60 min and were cut «idle 60m» (142 of 151 generations done 0) — no one
//    watched commits, no one moved the work to another body.
// C: a body that stops after one turn with no commit looks the same as one that is working unless the Elan reads the PR head.
// Q: does the Elan's live tick (runElanImplementTick · the shipped elan-implement.yaml policy and lease graph) lease a body for an
//    unpulled LAND-REPAIR cell, notice the main thread that stopped with 0 commits, re-lease a capsule body, and harvest exactly one
//    commit into its ledger — and with re-leasing off (max_leases_per_task 1) end with 0 commits (RED)?
// A: core — cell 48300: tick 1 lease main-thread (HAND-07) · tick 2 the hand released the cell, head unchanged → relet harness-child ·
//    tick 3 the capsule pushes (working · 1 commit → keep) · tick 4 it ends → harvest «1 commit · harness-child» · edges — cell 48301:
//    the hand pool is empty (main thread refused) → the next tick leases the capsule tier, and a hand that then claims the cell wins
//    (yield · the capsule stopped · no harvest) · the pace weights put claude at 0 → a subagent never starts on it · universe — the
//    shipped policy ⊕ graph through runGraph; RED — re-leasing off → giveup · 0 commits.
// No shadow mode — the tick, the policy, the lease graph and the pure decision are the live code; only the board, the PRs, the doors
// and the clock are synthetic.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type CellView, type ElanImplementPolicy, type Lease, type PrView } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-19T13:00:00Z');
const H0 = 'a'.repeat(40); const H1 = 'b'.repeat(40); const H2 = 'c'.repeat(40);

interface Run {
  bad: string[];
  harvests: { cell: string; pr: number; body: string; run: string; head: string; commits: number }[];
  ledger: Record<string, unknown>[];
  starts: string[];
  stops: string[];
  claudeStarts: number;
  commits48300: number;
}

async function scene(root: string, policy: ElanImplementPolicy): Promise<Run> {
  let now = T0;
  const cells = new Map<string, CellView>([
    ['LAND-REPAIR-48300', { id: 'LAND-REPAIR-48300', status: 'yellow', updatedAt: new Date(T0 - 40 * 60_000).toISOString() }],
    ['LAND-REPAIR-48301', { id: 'LAND-REPAIR-48301', status: 'yellow', updatedAt: new Date(T0 - 40 * 60_000).toISOString() }],
    ['LAND-REPAIR-48302', { id: 'LAND-REPAIR-48302', status: 'yellow', updatedAt: new Date(T0 - 5 * 60_000).toISOString() }],   // fresh — hands first
    ['LAND-REPAIR-48303', { id: 'LAND-REPAIR-48303', status: 'yellow', updatedAt: new Date(T0 - 40 * 60_000).toISOString() }],
  ]);
  const heads = new Map<number, string>([[48300, H0], [48301, H2], [48302, H2], [48303, H2]]);
  const set = (id: string, patch: Partial<CellView>) => cells.set(id, { ...cells.get(id)!, ...patch });
  const starts: string[] = []; const stops: string[] = [];
  let claudeStarts = 0;
  let tick = 0;
  // the world's physics per body run
  const capsuleState = new Map<string, 'working' | 'ended'>();
  // 48301: every capsule door refuses it (the harness child · then the subagent on its only brain with room) — the brain at pace 0
  // (claude) is never tried, so the task waits instead
  const capsule = (door: string): BodyDoorPort => ({
    async start(t) {
      starts.push(`${door}:${t.cell}${t.brain ? `:${t.brain}` : ''}`); if (t.brain === 'claude') claudeStarts++;
      if (t.cell === 'LAND-REPAIR-48301') return { refused: `${door} has no room` };
      const run = `${door}-${t.cell}-${tick}`; capsuleState.set(run, 'working'); return { run }; },
    async observe(l) { return { state: capsuleState.get(l.run) ?? 'gone' }; },
    async stop(l) { stops.push(`${door}:${l.cell}`); capsuleState.set(l.run, 'ended'); },
  });
  let pool = ['HAND-07'];
  const doors: ElanImplementWorld['doors'] = {
    'main-thread': {
      async start(t) {
        const seat = pool.shift();
        starts.push(`main-thread:${t.cell}${seat ? `:${seat}` : ':refused'}`);
        if (!seat) return { refused: 'pool-empty: no idle hand' };
        set(t.cell, { owner: seat, writer: seat }); return { run: `seat:${seat}:${t.cell}`, holder: seat };
      },
      async observe(l: Lease) { return (cells.get(l.cell)?.owner ?? '') === l.holder ? { state: 'working' } : { state: 'ended', note: 'hand released the cell' }; },
      async stop(l: Lease) { stops.push(`main-thread:${l.cell}`); if (cells.get(l.cell)?.owner === l.holder) set(l.cell, { owner: null }); },
    },
    'harness-child': capsule('harness-child'),
    subagent: capsule('subagent'),
  };
  const world: ElanImplementWorld = {
    now: () => new Date(now),
    board: () => ({ version: '9.9.9', cells: [...cells.values()] }),
    openPrs: () => new Map([...heads].map(([n, head]) => [n, { number: n, head, branch: `hand-07/fix-${n}`, title: `fixture ${n}` } satisfies PrView] as const)),
    commitsSince: (pr, start, head) => (pr === 48300 && start === H0 && head === H1 ? 1 : 0),
    weights: () => ({ claude: 0, agy: 20 }),
    doors,
  };
  const bad: string[] = [];
  const step = async (mins: number, before?: () => void) => {
    now += mins * 60_000; tick++; before?.();
    const r = await runElanImplementTick(root, 'DSP', world, policy);
    if (r.status === 'failed' || r.status === 'unmeasured') bad.push(`tick ${tick}: ${r.status} ${r.lines.join(' / ')}`);
  };
  // the hand pool empties after HAND-07 (48301's main thread is refused)
  await step(0);
  pool = [];
  // tick 2: HAND-07 ended its turn on 48300 with no commit (released the owner · its writer mark stays · head unchanged)
  await step(5, () => set('LAND-REPAIR-48300', { owner: null }));
  // tick 3: the 48300 capsule pushed one commit and is still working (HAND-07's leftover writer is the Elan's own release, not «taken»)
  await step(5, () => { heads.set(48300, H1); });
  // tick 4: the 48300 capsule ended its turn · a hand claims 48303 under its capsule (the hand wins)
  await step(5, () => { for (const [run] of capsuleState) if (run.includes('48300')) capsuleState.set(run, 'ended'); set('LAND-REPAIR-48303', { claimedBy: 'HAND-03' }); });
  await step(5);
  const ledger = readFileSync(join(implementHome(root, 'DSP'), 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
  const harvests = ledger.filter(r => r.do === 'harvest').map(r => ({ cell: String(r.cell), pr: Number(r.pr), body: String(r.body), run: String(r.run), head: String(r.head), commits: Number(r.commits) }));
  return { bad, harvests, ledger, starts, stops, claudeStarts, commits48300: harvests.filter(h => h.cell === 'LAND-REPAIR-48300').reduce((n, h) => n + h.commits, 0) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF',
  title: 'The DSP Elan leases a main thread, re-leases a capsule body after a 0-commit turn, and harvests one commit',
  engines: ['legacy', 'graph'],
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const shipped = loadElanImplementPolicy();
    const live = await scene(join(ctx.universeRoot, 'live'), shipped);
    const red = await scene(join(ctx.universeRoot, 'red'), { ...shipped, maxLeasesPerTask: 1 });
    const liveHarvest = live.harvests.find(h => h.cell === 'LAND-REPAIR-48300');
    const liveLeaseRows = live.ledger.filter(r => r.do === 'lease' && r.cell === 'LAND-REPAIR-48300');
    const liveReclaimRows = live.ledger.filter(r => r.do === 'relet-from' && r.cell === 'LAND-REPAIR-48300');
    // This is the cell evidence consumed by the scene: it is copied from the live harvest row, including its run id.
    ctx.recorder?.event('elan-implement', {
      cell: 'ELAN-IMPLEMENTS-VIA-BODY',
      evidence: liveHarvest ? { runId: liveHarvest.run, pr: liveHarvest.pr, head: liveHarvest.head, commits: liveHarvest.commits } : null,
      live: { harvests: live.harvests, leaseRows: liveLeaseRows, reclaimRows: liveReclaimRows, starts: live.starts, stops: live.stops },
      red: red.harvests,
    });
    const want = [
      ['core: one lease row for 48300', liveLeaseRows.length === 1 && liveLeaseRows[0]?.pr === 48300 && typeof liveLeaseRows[0]?.run === 'string'],
      ['core: one harvest of 1 commit on 48300 by harness-child', JSON.stringify(live.harvests) === JSON.stringify([{ cell: 'LAND-REPAIR-48300', pr: 48300, body: 'harness-child', run: liveHarvest?.run, head: H1, commits: 1 }])],
      ['core: one reclaim row for the stalled main-thread turn', liveReclaimRows.length === 1 && liveReclaimRows[0]?.body === 'main-thread' && String(liveReclaimRows[0]?.why).includes('0 commits')],
      ['core: cell evidence carries the live run id and PR/head/count', liveHarvest !== undefined && liveHarvest.run.length > 0 && liveHarvest.pr === 48300 && liveHarvest.head === H1 && liveHarvest.commits === 1],
      ['core: main thread first, then the capsule', live.starts[0] === 'main-thread:LAND-REPAIR-48300:HAND-07' && live.starts.includes('harness-child:LAND-REPAIR-48300')],
      ['every tick ran its graph to done', !live.bad.length && !red.bad.length],
      ['edge: main thread refused → harness child refused → subagent on the brain with room', live.starts.includes('main-thread:LAND-REPAIR-48301:refused')
        && live.starts.includes('harness-child:LAND-REPAIR-48301') && live.starts.includes('subagent:LAND-REPAIR-48301:agy')],
      ['edge: the brain at pace 0 is never started (the task waits)', live.claudeStarts === 0 && !live.starts.some(s => s.endsWith(':claude'))],
      ['edge: a hand claiming 48303 wins (yield · capsule stopped)', live.ledger.some(r => r.do === 'yield' && r.cell === 'LAND-REPAIR-48303') && live.stops.includes('harness-child:LAND-REPAIR-48303')],
      ['edge: a fresh cell is left to hands', !live.starts.some(s => s.includes('48302'))],
      ['RED: re-leasing off → 0 commits and giveup', red.commits48300 === 0 && red.ledger.some(r => r.do === 'giveup' && r.cell === 'LAND-REPAIR-48300')],
    ] as const;
    const bad = want.filter(([, ok]) => !ok).map(([name]) => name);
    return bad.length ? simWorldFailure(`failed: ${bad.join(' | ')}\nlive=${JSON.stringify({ b: live.bad, h: live.harvests, s: live.starts, st: live.stops })}\nred=${JSON.stringify(red.harvests)}`) : { ok: true };
  },
}];
