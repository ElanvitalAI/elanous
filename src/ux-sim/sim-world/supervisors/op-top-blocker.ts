// SIM-WORLD supervisors · OP-TURN-STATE-FIRST (0.3.40 P0 · CEO 11-29 20:3x «스스로 돌아가게» · 20:4x «시스템이 스스로 처리 먼저»).
// The 11-29 shape: OP's turn opened on mail (20 unacked) while ten hands sat idle with work, eighteen cells waited for a
// judge, and 248 work blocks sat open. Five overview tools gave different numbers, and OP ranked «the biggest blocker»
// again on every turn. The world drives the real code on main: `eln fed snapshot` (runFedSnapshotCli · buildFedSnapshot)
// over a temp fed root, the pulse's throughput verdict row, and the real policy graphs/policies/op-world.yaml
// `top_blocker`. Each saved run writes the line into latest.json, and the five tools read that line.
//   ① judge wait handled by a machine lever (L-GREEN-BATCH sent) → AUTO · the line carries the result · no «FIRST action»
//   ② the same world when the hour binds on ready-drought (an OP lever) → OP · the line asks for it as the turn's FIRST action
//   ③ a «would» verdict (shadow · nothing sent) is never AUTO
//   ④ open blocks with the block clock live → AUTO · without a clock result → OP («produced no result»)
//   ⑤ an AUTO episode that outlives auto_grace_min climbs to OP
//   ⑥ one latest.json → the same first line on fed snapshot · op world · (fed kpi · fed analyze · pulse next read savedTopBlockerLines)
//   ⑦ KPI «blockers closed without OP»: one episode closed AUTO, one closed after OP → 1/2
// Expected values are literals from the world's own rows (rule 11), never from the kit's verdict.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFedSnapshot, type FedSources, type PaneIn } from '../../../fed-observe/snapshot.js';
import { readLatestSnapshot, runFedSnapshotCli, saveSnapshot, savedTopBlockerLines, latestAnomalyBlock, liveTopBlocker, snapshotDir, topBlockerLedgerPath } from '../../../fed-observe/fed-observe-cli.js';
import { readFedAnomalyDigest } from '../../../op-control/pulse-digest.js';
import { renderWorldBlock, type WorldFacts } from '../../../op-world/op-world.js';
import { lensPolicyPath } from '../../../op-world/world-lens.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const T0 = new Date('2026-11-29T11:00:00.000Z'); // 20:00 KST — the evening reading of SUPPLY-UNBLOCK-2

interface World { mail: number; idle: number; judge: number; blocks: number }
function worldOf(seed: number): World {
  let x = (seed * 2654435761) >>> 0 || 1;
  const r = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
  return { mail: int(20, 40), idle: int(10, 16), judge: int(18, 30), blocks: int(60, 248) };
}

function sources(now: Date, w: World, blocks: boolean): FedSources {
  const ago = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
  const hands = Array.from({ length: w.idle }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
  const panes: PaneIn[] = [{ seat: 'OP', coordinator: true, status: { state: 'WORKING' }, build: { sha: 'cafe', desired: 'cafe' }, unreadMail: { count: w.mail, oldestCreatedAt: ago(90) } }];
  for (const seat of hands) panes.push({ seat, status: { state: 'IDLE' } });
  return {
    now, installedSha: 'cafe', panes, pool: hands.map(seat => ({ seat, home: 'HND', state: 'idle' as const })), turns: [], errors: [], queues: [], mail: [], hands: [], blocks: [],
    landingFreeze: null, landHolds: [], commitments: { seat: 'OP', open: 2, overdue: 0, action: 0 },
    land: { lastAt: ago(5), landedToday: 3, pending: 1, mode: 'live' }, judge: { queue: w.judge, medianWaitMin: w.judge ? 390 : 0 },
    loops: { windowMin: 60, ok: 10, goalNotMet: 0, failed: 0, stale: 0, running: 0, failing: [] },
    release: { version: '0.3.40', green: 44, yellow: 98, total: 229 }, kpi: { landedPerHour: 0, opInboundPerHour: 60, idleWithWork: hands },
    ...(blocks ? { openBlocks: { total: w.blocks, answeredAwaitingClose: 0, byOn: { TC: w.blocks - 20, OP: 15, JUD: 5 }, pastAnswerMin: w.blocks - 30, answerMin: 45 } } : { openBlocks: null }),
    unmeasured: [],
  };
}

interface Tp { verdict: string; actor: 'machine' | 'op'; sent: number; inflight: number }
function writeVerdict(instanceRoot: string, now: Date, t: Tp | null): void {
  const p = join(instanceRoot, 'loops', 'throughput-controller.jsonl'); mkdirSync(join(instanceRoot, 'loops'), { recursive: true });
  const rows = t ? [{ at: now.toISOString(), verdict: t.verdict, lever: t.verdict === 'green-judge' ? 'L-GREEN-BATCH' : 'L-SUPPLY', signal: `sim ${t.verdict}`, actor: t.actor, owner: t.actor === 'machine' ? 'JUD' : 'BRD', sent: t.sent, inflight: t.inflight, failed: 0 }] : [];
  writeFileSync(p, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}

interface Run { head: string; top: NonNullable<ReturnType<typeof readLatestSnapshot>>['top'] }
async function run(root: string, now: Date, w: World, o: { blocks: boolean; clock: boolean; tp: Tp | null; policyText: string }): Promise<Run> {
  const fedRoot = join(root, 'state'); const instanceRoot = join(root, 'inst'); const dir = snapshotDir(fedRoot);
  writeVerdict(instanceRoot, now, o.tp);
  const out: string[] = [];
  await runFedSnapshotCli({}, {
    now: () => now, out: l => out.push(l), collect: async (n) => ({ sources: sources(n, w, o.blocks) }),
    save: s => saveSnapshot(s, dir), syncWaitingCases: () => {},
    syncBlockClock: () => (o.clock ? { opened: ['a'], escalated: [], released: ['b', 'c'], resolved: [] } : null),
    topBlocker: (snap, results, n) => liveTopBlocker(snap, results, n, { fedRoot, instanceRoot, policyText: o.policyText }),
  });
  return { head: (out[0] ?? '').split('\n')[0]!, top: readLatestSnapshot(dir)?.top ?? null };
}

async function oneSeed(base: string, seed: number, policyText: string): Promise<SimWorldScenarioOutcome | { row: Record<string, number | string> }> {
  const w = worldOf(seed);
  const root = join(base, `s${seed}`);
  const at = (min: number) => new Date(T0.getTime() + min * 60_000);
  const greenSent: Tp = { verdict: 'green-judge', actor: 'machine', sent: 1, inflight: 0 };

  // ① judge wait under a machine lever that sent its card → AUTO
  const a = await run(join(root, 'a'), at(0), w, { blocks: false, clock: false, tp: greenSent, policyText });
  if (a.top?.kind !== 'green-judge' || a.top.route !== 'auto') return fail('judge-auto', `seed ${seed}: ${a.top?.kind}/${a.top?.route}`);
  if (!a.head.includes('AUTO throughput:green-judge: L-GREEN-BATCH sent 1') || a.head.includes('FIRST action')) return fail('judge-auto-line', a.head);
  // mail (20+) · idle (10+) · judge queue (18+) are all candidates; mail never leads
  if (a.top.candidates !== 4) return fail('judge-candidates', `seed ${seed}: ${a.top.candidates} candidates (want mail-backlog · idle-with-work · judge-queue · green-judge)`);

  // ② the hour binds on ready-drought → the supply owner
  const b = await run(join(root, 'b'), at(0), w, { blocks: false, clock: false, tp: { verdict: 'ready-drought', actor: 'op', sent: 0, inflight: 0 }, policyText });
  if (b.top?.kind !== 'ready-drought' || b.top.route !== 'owner' || b.head.includes('FIRST action')) return fail('drought-route', b.head);
  if (!b.head.includes('no prescription → BRD')) return fail('drought-why', b.head);
  // 대표 11-30: the ready supply (L-SUPPLY) is BRD's (판·피처 서브 조율자) — the line names it
  if (b.top.owner !== 'BRD' || !b.head.includes('· owner BRD ·')) return fail('drought-owner', b.head);

  // ③ shadow: the machine lever «would» send — nothing sent → never AUTO
  const c = await run(join(root, 'c'), at(0), w, { blocks: false, clock: false, tp: { verdict: 'green-judge', actor: 'machine', sent: 0, inflight: 0 }, policyText });
  if (c.top?.kind !== 'green-judge' || c.top.route !== 'owner' || c.top.owner !== 'JUD' || !c.head.includes('produced no result')) return fail('shadow-not-auto', c.head);

  // ④ open blocks: clock live → AUTO with the sweep counts · no clock result → OP
  const d = await run(join(root, 'd'), at(0), w, { blocks: true, clock: true, tp: greenSent, policyText });
  if (d.top?.kind !== 'open-blocks' || d.top.route !== 'auto' || d.top.count !== w.blocks) return fail('blocks-auto', `seed ${seed}: ${d.head}`);
  if (!d.head.includes('sweep opened 1 · escalated 0 · released 2 · resolved 0') || !d.head.includes('ids TC OP JUD')) return fail('blocks-auto-line', d.head);
  const e = await run(join(root, 'e'), at(0), w, { blocks: true, clock: false, tp: greenSent, policyText });
  if (e.top?.kind !== 'open-blocks' || e.top.route !== 'op' || !e.head.includes('prescription block-clock produced no result')) return fail('blocks-no-clock', e.head);

  // ⑤ grace: the same AUTO episode, one run per 10 min — at 120 min (auto_grace_min) it climbs to OP
  const g = join(root, 'g'); let climbedAt = -1;
  for (let m = 0; m <= 130; m += 10) {
    const r = await run(g, at(m), w, { blocks: true, clock: true, tp: greenSent, policyText });
    if (r.top?.kind !== 'open-blocks') return fail('grace-kind', `seed ${seed} +${m}: ${r.top?.kind}`);
    if (r.top.route === 'op' && climbedAt < 0) { climbedAt = m; if (!r.head.includes('has not closed it in 120m (grace 120m)')) return fail('grace-why', r.head); }
    if (climbedAt >= 0 && r.top.route !== 'op') return fail('grace-sticky', `seed ${seed} +${m}: back to ${r.top.route}`);
  }
  if (climbedAt !== 120) return fail('grace-time', `seed ${seed}: climbed at +${climbedAt}m (want +120)`);

  // ⑥ one latest.json → one line: fed snapshot printed head = savedTopBlockerLines = op world line 2
  const saved = savedTopBlockerLines({ now: at(130), dir: snapshotDir(join(g, 'state')), policyText });
  const last = await run(g, at(140), w, { blocks: true, clock: true, tp: greenSent, policyText });
  const savedNow = savedTopBlockerLines({ now: at(140), dir: snapshotDir(join(g, 'state')), policyText });
  const facts: WorldFacts = { release: null, board: null, graph: null, org: null, rate: null, handsOpen: null, coach: null, top: savedNow };
  const world = renderWorldBlock(facts, at(140)).split('\n');
  if (savedNow[0] !== last.head || world[1] !== `- ${last.head}` || saved[0] === savedNow[0]) return fail('one-line', `snapshot «${last.head}» · saved «${savedNow[0]}» · world «${world[1]}»`);

  // ⑦ KPI on a fresh root: an open-blocks episode the clock handles (AUTO twice) closes · a ready-drought episode (OP) closes
  const k = join(root, 'k'); const none: World = { mail: 0, idle: 0, judge: 0, blocks: w.blocks };
  await run(k, at(0), none, { blocks: true, clock: true, tp: null, policyText });
  await run(k, at(10), none, { blocks: true, clock: true, tp: null, policyText });
  await run(k, at(20), none, { blocks: false, clock: false, tp: null, policyText });
  await run(k, at(30), none, { blocks: false, clock: false, tp: { verdict: 'ready-drought', actor: 'op', sent: 0, inflight: 0 }, policyText });
  await run(k, at(40), none, { blocks: false, clock: false, tp: null, policyText });
  const kpi = readLatestSnapshot(snapshotDir(join(k, 'state')))?.topKpi ?? null;
  if (!kpi || kpi.closed !== 2 || kpi.closedAuto !== 1 || kpi.ratio !== 0.5) return fail('kpi', `seed ${seed}: ${JSON.stringify(kpi)} (want closed 2 · auto 1)`);
  const quiet = readLatestSnapshot(snapshotDir(join(k, 'state')))?.top;
  if (quiet?.route !== 'none') return fail('quiet-none', `seed ${seed}: ${quiet?.kind}/${quiet?.route}`);
  const kline = savedTopBlockerLines({ now: at(40), dir: snapshotDir(join(k, 'state')), policyText })[1] ?? '';
  if (!kline.includes('blockers closed without OP (24h): 1/2 (50%)')) return fail('kpi-line', kline);
  // a plain snapshot (no ranking) keeps the old output shape
  const plain = buildFedSnapshot(sources(at(0), w, false));
  if ('top' in plain) return fail('plain-shape', 'buildFedSnapshot grew a top field');
  return { row: { seed, mail: w.mail, idle: w.idle, judge: w.judge, blocks: w.blocks, climbedAt, closed: kpi.closed, closedAuto: kpi.closedAuto } };
}

const turnStateFirstScenario: SimWorldScenario = {
  id: 'OP-TURN-STATE-FIRST',
  title: 'OP-TURN-STATE-FIRST: one ranked blocker leads every OP turn and all five overview tools from one latest.json · a prescribed kind with a handler result is AUTO (result only) · no prescription / no result / grace passed → OP first action · KPI blockers closed without OP',
  async run(ctx) {
    const policyText = readFileSync(lensPolicyPath(), 'utf8');
    const rows: Array<Record<string, number | string>> = [];
    for (let s = ctx.seed; s < ctx.seed + 3; s++) {
      const r = await oneSeed(ctx.universeRoot, s, policyText);
      if ('ok' in r) return r;
      rows.push(r.row);
    }
    ctx.recorder.event('op-turn-state-first', { rows });
    return { ok: true };
  },
};

const staleTopBlockerScenario: SimWorldScenario = {
  id: 'OBS-STALE-TOPBLOCKER-READY-COUNT-FED',
  title: 'A stale blocker loses its action prompt and a light refresh resumes its ledger',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'stale-blocker');
    const fedRoot = join(root, 'state');
    const dir = snapshotDir(fedRoot);
    const policyText = readFileSync(lensPolicyPath(), 'utf8');
    const now = new Date(T0.getTime() + 27 * 3_600_000);
    const quiet = { mail: 0, idle: 0, judge: 0, blocks: 0 };
    const old = await run(root, T0, quiet, {
      blocks: false, clock: false, tp: { verdict: 'ready-drought', actor: 'op', sent: 0, inflight: 0 }, policyText,
    });
    const stale = savedTopBlockerLines({ now, dir, policyText });
    if (old.top?.kind !== 'ready-drought' || !stale[0]?.includes('stale snapshot') || !stale[0].includes('it read ready-drought') || stale.join(' ').includes('FIRST action')) {
      return fail('stale-blocker', stale.join(' '));
    }
    // a fresh stage table answers in its place, with its own time; an old one does not
    const table = (minutesOld: number) => {
      mkdirSync(join(fedRoot, 'stage-capacity'), { recursive: true });
      writeFileSync(join(fedRoot, 'stage-capacity', 'latest.json'), JSON.stringify({ at: new Date(now.getTime() - minutesOld * 60_000).toISOString(),
        stages: [{ id: 'judge', lever: 'judge-submit' }], verdict: { state: 'front', front: 'judge', unmeasured: [], line: 'Judge 2 < 20 cells/h' } }));
      return savedTopBlockerLines({ now, dir, policyText });
    };
    const fromTable = table(4), oldTable = table(600);
    if (fromTable[0] !== '🎯 Top blocker (stage table 4m old): Judge 2 < 20 cells/h' || fromTable[1] !== stale[0] || oldTable.join() !== stale.join())
      return fail('blocker-from-table', JSON.stringify({ fromTable, oldTable }));
    const modes: boolean[] = [];
    const refreshed: Promise<Run>[] = [];
    readFedAnomalyDigest({
      latest: () => latestAnomalyBlock({ now: now.getTime(), dir }),
      launchSnapshot: (advanced, done) => {
        modes.push(advanced);
        if (advanced) done(false);
        else refreshed.push(run(root, now, quiet, { blocks: false, clock: false, tp: null, policyText }));
      },
    });
    await Promise.all(refreshed);
    const current = savedTopBlockerLines({ now, dir, policyText });
    const ledger = readFileSync(topBlockerLedgerPath(fedRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    ctx.recorder.event('blocker-refresh', { modes, stale, current, ledger });
    if (modes.join(',') !== 'true,false' || ledger.length !== 2 || ledger[1].at !== now.toISOString() ||
        !current[0]?.includes('Top blocker: none')) {
      return fail('blocker-recovery', JSON.stringify({ modes, current, ledger }));
    }
    return { ok: true };
  },
};

export const simWorldScenarios = [turnStateFirstScenario, staleTopBlockerScenario];
