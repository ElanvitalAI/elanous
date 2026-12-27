// SIM-WORLD supervisors · SUPPLY-KPI-PICKABLE-PER-IDLE (0.4.18 P0 · CEO 12-17 06:4x «세 가지 근본 수리»).
// Done-when: the supply KPI is «pickable goals (the fleet conductor's own admission) ÷ idle bodies» — one `eln fed kpi` line, the
// liaison KPI tree stage, and BRD's CONTROL KPI (the claim flow remains independently measured). Below the floor (throughput-targets
// pickable_per_idle) BRD's turn acts (breach) and its runtime ladder cards OP once the miss lasts escalate_after_min. Unread = UNMEASURED.
//
// S: 12-17 06:3x — readyCells 1046 · ready_to_claim_per_hour 39 ≥ 30 «충족» · the conductor could pick ONE goal · five hands idle.
// Drives the REAL fleet conductor read node (nodeRead · its own admission ⊕ busy check → candidates.json supply), the REAL situation writer ·
// the conductor's shipped policy · injected boards), the REAL fed kpi line reader, and the REAL BRD loop (shipped card ⊕ shipped
// rights_turn spec ⊕ shipped rights table on rights-turn.observe through tickAgent). Fakes: the LLM · the ports (recorded). No shadow mode.
//   E1  replay: 1046 yellow (1000 already conductor goals · 40 evidence · 5 contractless · 1 pickable) · idle 5 → 0.2 < 1 · BRD red
//   C1  BRD tick on that reading → a kpi subject → one rights turn acts (the old flow 39 would have said «met»)
//   C2  the miss lasting past escalate_after_min → one L0 OP card (kpi-breach) · the next tick does not card twice
//   E2  idle 0 · pickable 3 → 3 (denominator 1) ≥ 1 ok · both idle sources stale → UNMEASURED (never 0)
//   U1  the fed kpi line reads the saved situation: «supply pickable/idle: 0.2 … BRD 빨강 · 못 집는 이유 taken 1000 …»
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type VoiceLlm } from '../../../loop-agent/runtime.js';
import { createRightsTurnBody, rightsTurnSpecOf, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { loadFleetConductorPolicy, nodeRead, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import { pickablePerIdle } from '../../../kit/supply-pickable/index.js';
import { liveSupplyPickable, supplyPickablePolicy } from '../../../kit/supply-pickable/live.js';
import { savedSupplyPickable } from '../../../kit/supply-pickable/saved.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-16T21:30:00Z');
const ASK = JSON.stringify({ summary: '집을 수 있는 골이 노는 손보다 모자라 계약 공급을 요청한다', commands: [{ cmd: 'ask-dsp', cell: 'PICK-ME', why: '집을 수 있는 골 1 ÷ 노는 손 5' }] });
const yellow = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works`, ...extra });

/** The REAL fleet conductor read node over a board (no host → want 0 · the supply reading is still written). */
async function conductorRead(root: string, items: unknown[] | null, goals: Record<string, { status: string }>) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(Object.entries(goals).map(([id, g]) => [id, { id, version: '0.4.18', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'd', route: 'goal', why: '', status: g.status, at: '2026-12-15T00:00:00.000Z', triedHosts: [] }])), batches: {}, pregates: {} }));
  const ports = {
    boards: () => ['0.4.18'], throughput: () => ({ lands: 13, target: 30 }), boardList: () => (items === null ? { error: 'board unreadable' } : items.map(x => ({ ...(x as object) }))), boardSet: () => true,
    brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
  } as unknown as ConductorPorts;
  await nodeRead({ dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-supply' });
}
/** the read node over an EXISTING ledger file (whatever it holds) */
async function conductorReadOnly(root: string, items: unknown[]) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const ports = {
    boards: () => ['0.4.18'], throughput: () => ({ lands: 13, target: 30 }), boardList: () => items.map(x => ({ ...(x as object) })), boardSet: () => true,
    brain: async () => null, hosts: () => [], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
  } as unknown as ConductorPorts;
  await nodeRead({ dir, now: NOW, policy: loadFleetConductorPolicy(), ports, runId: 'sim-supply-torn' });
}
function idleSnapshot(root: string, idleHands: number) {
  mkdirSync(join(root, 'idle-hands'), { recursive: true });
  writeFileSync(join(root, 'idle-hands', 'last.json'), JSON.stringify({ at: new Date(NOW.getTime() - 60_000).toISOString(), measures: { idleHands } }));
}

export interface PickableResult {
  readonly e1: string; readonly why: string; readonly proofEdge: string; readonly c1: string; readonly c2: string; readonly m2: string;
  readonly e2Busy: string; readonly e2Unread: string; readonly e2Stale: string; readonly e2Torn: string; readonly e2Lost: string; readonly e2NoGoals: string; readonly e2First: string; readonly u1: boolean; readonly u1Stale: boolean;
}

async function brdTick(root: string, pickable: number, idle: number, at: Date[], detail: string | null = null) {
  const card = loadCard('brd');
  const calls: string[] = []; const posts: string[] = []; const bodies: string[] = []; const seen = new Set<string>();   // the live post port dedupes by key
  const llm: VoiceLlm = { async complete() { return { text: ASK, model: 'fake/sim' }; } };
  const deps: RightsTurnDeps = {
    spec: () => rightsTurnSpecOf('brd'), table: ref => loadRights(ref),
    measure: key => (key === 'readyCells' ? 1046 : key === 'readyToClaimPerH' ? 39 : null),
    measureDetail: key => (key === 'pickablePerIdle' ? detail : null),
    situation: () => '', tabLive: () => false, context: () => null, llm: () => llm,
    ports: { record: (k, sub) => { calls.push(`record ${k} ${sub}`); return 'case:sim'; }, receipt: () => true, mail: (to, body) => { calls.push(`mail ${to} ${body.slice(0, 40)}`); return 1; }, eln: argv => { calls.push(`eln ${argv.slice(0, 3).join(' ')}`); return { ok: true, out: '' }; } },
    post: () => 700, boards: () => ({ current: '0.4.18', next: '0.4.19' }), readyOn: () => [],
  };
  const body = createRightsTurnBody({ stateRoot: root, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: (key, to, body) => { if (seen.has(key)) return null; seen.add(key); posts.push(`${to} ${key.split(':')[0]}`); bodies.push(String(body)); return 900 + posts.length; }, beat: () => {}, llm: null };
  const reports = [];
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  for (const t of at) {
    mkdirSync(join(root, 'idle-hands'), { recursive: true });
    writeFileSync(join(root, 'idle-hands', 'last.json'), JSON.stringify({ at: t.toISOString(), measures: { idleHands: idle } }));
    writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: t.toISOString(), eligible: { '0.4.18': pickable }, capacity: { freeHosts: idle, room: 0 }, 'needs-contract': [] }));
    reports.push(await tickAgent(card, body, ports, t));
  }
  return { reports, posts, calls, card, bodies };
}

export async function runPickableScene(ctx: SimWorldScenarioContext): Promise<PickableResult> {
  const pol = supplyPickablePolicy();
  // E1 — the 12-17 shape through the REAL conductor read node → the REAL situation writer → the fed kpi line reader
  const r1 = join(ctx.universeRoot, 'e1');
  const taken = Array.from({ length: 1000 }, (_, i) => `OLD-GOAL-${i}`);
  const goals = Object.fromEntries(taken.map((id, i) => [id, { status: i < 600 ? 'done' : 'carded' }]));
  const items = [
    ...taken.map(id => yellow(id, { contract: simCellContract(id) })),
    ...Array.from({ length: 40 }, (_, i) => yellow(`EVID-${i}`, { contract: simCellContract(`EVID-${i}`), doneCriterion: `완료: eln sim run ops/EVID-${i} (sim 장면 PR #123)` })),
    ...Array.from({ length: 4 }, (_, i) => yellow(`NOCON-${i}`)),
    yellow('CLAIMED', { contract: simCellContract('CLAIMED'), writer: { seat: 'HAND-07', at: new Date(NOW.getTime() - 600_000).toISOString() } }),
    yellow('PICK-ME', { contract: simCellContract('PICK-ME') }),
  ];
  await conductorRead(r1, items, goals); idleSnapshot(r1, 5);
  // E1 — the closest wrong input: a planned command is not a passed proof.
  // Drive both groups through the shipped conductor read and its saved supply, not a shadow classifier.
  const plannedRoot = join(ctx.universeRoot, 'planned-proof');
  const passedRoot = join(ctx.universeRoot, 'passed-proof');
  const planned = Array.from({ length: 40 }, (_, i) => yellow(`PLAN-${i}`, { contract: simCellContract(`PLAN-${i}`), doneCriterion: `eln sim run ops/PLAN-${i}` }));
  const passed = Array.from({ length: 40 }, (_, i) => yellow(`PASS-${i}`, { contract: simCellContract(`PASS-${i}`), doneCriterion: `완료: eln sim run ops/PASS-${i} (sim 장면 PR #123)` }));
  await conductorRead(plannedRoot, planned, {}); idleSnapshot(plannedRoot, 5);
  await conductorRead(passedRoot, passed, {}); idleSnapshot(passedRoot, 5);
  const plannedSupply = liveSupplyPickable(plannedRoot, NOW.getTime(), pol);
  const passedSupply = liveSupplyPickable(passedRoot, NOW.getTime(), pol);
  const proofEdge = `planned 40 → pickable ${plannedSupply.pickableGoals} · passed 40 → pickable ${passedSupply.pickableGoals} · evidence ${passedSupply.pickableWhy?.evidence ?? 'missing'}`;
  const snap = join(r1, 'snapshots');
  const sit = writeSituation(r1, { now: NOW.toISOString(), targets: { landsPerH: 30, greensPerH: 10 }, landsLastHour: 13, greensLastHour: 2, land: null, hands: null, frozen: [], readyCells: 1046, awaitingPregate: [] } as never, snap, { reviewCap: () => 0 }) as unknown as Record<string, any> | null;
  const e1 = `${sit?.pickableGoals} ÷ ${sit?.pickableIdle?.idle} = ${sit?.pickablePerIdle} · floor ${sit?.pickableFloor} · ${typeof sit?.pickablePerIdle === 'number' && sit.pickablePerIdle < sit.pickableFloor ? 'red' : 'ok'}`;
  const why = Object.entries((sit?.pickableWhy ?? {}) as Record<string, number>).sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => `${k} ${n}`).join(' · ');
  // C1 / C2 — the shipped BRD loop on that reading · m2 — 1999 ÷ 1000 is compared raw (0.999 < 2 · never rounded to 2)
  // the L0 card carries the ratio's parts (r1f · OP): the live measureDetail reads the same saved line the fed kpi prints
  const detail = savedSupplyPickable(snap, NOW.getTime()).line.replace(/^supply pickable\/idle: /u, '');
  const b = await brdTick(join(ctx.universeRoot, 'brd'), sit?.pickableGoals, sit?.pickableIdle?.idle, [NOW, new Date(NOW.getTime() + 61 * 60_000), new Date(NOW.getTime() + 62 * 60_000)], detail);
  const c1 = `${b.card.kpi.name} ≥ ${b.card.kpi.target} · kpiOk ${b.reports[0]!.kpiOk} · acted ${b.reports[0]!.acted.join(',')}`;
  const c2 = `cards ${b.posts.filter(p => p.startsWith('OP kpi-breach')).length} · escalated ${b.reports.map(r => r.escalated).join(',')} · card names the parts ${b.bodies.some(x => x.includes('KPI 위반') && x.includes('집을 수 있는 골 1 ÷ 노는 손 5') && !x.includes('당김 하한'))}`;
  const near = await brdTick(join(ctx.universeRoot, 'brd-near'), 999, 1000, [NOW]);
  const m2 = `${pickablePerIdle(999, 1000)} · kpiOk ${near.reports[0]!.kpiOk}`;
  // E2 — all busy · a board the node could not read · a stale conductor file
  const r2 = join(ctx.universeRoot, 'e2'); await conductorRead(r2, ['A', 'B', 'C'].map(id => yellow(`BUSY-${id}`, { contract: simCellContract(`BUSY-${id}`) })), {}); idleSnapshot(r2, 0);
  const busy = liveSupplyPickable(r2, NOW.getTime(), pol);
  const r3 = join(ctx.universeRoot, 'e3'); await conductorRead(r3, null, {}); idleSnapshot(r3, 5);
  const unread = liveSupplyPickable(r3, NOW.getTime(), pol);
  const stale = liveSupplyPickable(r2, NOW.getTime() + 3 * 3_600_000, pol);
  // r1b m1: a corrupt conductor ledger → the read node marks the supply unread → UNMEASURED (never a green from an empty taken set)
  const r4 = join(ctx.universeRoot, 'e4'); mkdirSync(join(r4, 'loop-agents', 'fleet-conductor'), { recursive: true });
  writeFileSync(join(r4, 'loop-agents', 'fleet-conductor', 'ledger.json'), '{"goals": {"TORN-A": ');
  await conductorReadOnly(r4, ['A', 'B', 'C'].map(id => yellow(`TORN-${id}`, { contract: simCellContract(`TORN-${id}`) }))); idleSnapshot(r4, 1);
  const torn = liveSupplyPickable(r4, NOW.getTime(), pol);
  // r1c m1: a lost ledger (events log left · ledger gone) and a ledger without a goals object both read UNMEASURED
  const r5 = join(ctx.universeRoot, 'e5'); mkdirSync(join(r5, 'loop-agents', 'fleet-conductor'), { recursive: true });
  writeFileSync(join(r5, 'loop-agents', 'fleet-conductor', 'events.jsonl'), '{"kind":"read"}\n');
  await conductorReadOnly(r5, ['A'].map(id => yellow(`LOST-${id}`, { contract: simCellContract(`LOST-${id}`) }))); idleSnapshot(r5, 1);
  const lost = liveSupplyPickable(r5, NOW.getTime(), pol);
  const r6 = join(ctx.universeRoot, 'e6'); mkdirSync(join(r6, 'loop-agents', 'fleet-conductor'), { recursive: true });
  writeFileSync(join(r6, 'loop-agents', 'fleet-conductor', 'ledger.json'), '{"batches":{}}');
  await conductorReadOnly(r6, ['A'].map(id => yellow(`NOGOALS-${id}`, { contract: simCellContract(`NOGOALS-${id}`) }))); idleSnapshot(r6, 1);
  const noGoals = liveSupplyPickable(r6, NOW.getTime(), pol);
  // r1d m1: neither ledger nor events (a first tick) → UNMEASURED · the next tick (the node wrote its ledger) → measured
  const r7 = join(ctx.universeRoot, 'e7'); mkdirSync(join(r7, 'loop-agents', 'fleet-conductor'), { recursive: true });
  const first = ['A', 'B'].map(id => yellow(`FIRST-${id}`, { contract: simCellContract(`FIRST-${id}`) }));
  await conductorReadOnly(r7, first); idleSnapshot(r7, 1);
  const firstTick = liveSupplyPickable(r7, NOW.getTime(), pol);
  // placement is unchanged by the supply's UNMEASURED: the same board read with a written empty ledger gives the same candidates
  const candOf = (root: string) => { const c = JSON.parse(readFileSync(join(root, 'loop-agents', 'fleet-conductor', 'candidates.json'), 'utf8')); delete c.supply; delete c.at; return JSON.stringify(c); };
  const r8 = join(ctx.universeRoot, 'e8'); mkdirSync(join(r8, 'loop-agents', 'fleet-conductor'), { recursive: true });
  writeFileSync(join(r8, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  await conductorReadOnly(r8, first);
  const placementSame = candOf(r7) === candOf(r8);
  if (!existsSync(join(r7, 'loop-agents', 'fleet-conductor', 'ledger.json'))) writeFileSync(join(r7, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  rmSync(join(r7, 'loop-agents', 'fleet-conductor', 'conductor.lock'), { force: true });
  await conductorReadOnly(r7, first);
  const nextTick = liveSupplyPickable(r7, NOW.getTime(), pol);
  // U1 — the fed kpi line from the saved situation (fresh · then stale)
  const line = savedSupplyPickable(snap, NOW.getTime()).line;
  const staleLine = savedSupplyPickable(snap, NOW.getTime() + 3 * 3_600_000).line;
  ctx.recorder.event('supply-pickable', { e1, why, c1, c2, m2, line, staleLine, candidatesSupply: JSON.parse(readFileSync(join(r1, 'loop-agents', 'fleet-conductor', 'candidates.json'), 'utf8')).supply?.pickable });
  return {
    e1, why, proofEdge, c1, c2, m2,
    e2Busy: `${busy.pickableGoals} ÷ ${busy.idleBodies?.idle} = ${busy.pickablePerIdle}`,
    e2Unread: `${unread.pickablePerIdle ?? 'UNMEASURED'} · ${unread.why ?? '-'}`,
    e2Stale: `${stale.pickablePerIdle ?? 'UNMEASURED'} · ${stale.why ?? '-'}`,
    e2Torn: `${torn.pickablePerIdle ?? 'UNMEASURED'} · ${torn.why ?? '-'}`,
    e2Lost: `${lost.pickablePerIdle ?? 'UNMEASURED'} · ${lost.why ?? '-'}`,
    e2NoGoals: `${noGoals.pickablePerIdle ?? 'UNMEASURED'} · ${noGoals.why ?? '-'}`,
    e2First: `${firstTick.pickablePerIdle ?? 'UNMEASURED'} · ${firstTick.why ?? '-'} → ${nextTick.pickablePerIdle ?? 'UNMEASURED'} · placement same ${placementSame}`,
    u1: JSON.parse(readFileSync(join(r1, 'loop-agents', 'fleet-conductor', 'candidates.json'), 'utf8')).supply?.pickable === 1 && line.startsWith('supply pickable/idle: 0.20 (집을 수 있는 골 1 ÷ 노는 손 5 = 손 5 ⊕ 함대 자리 0) · 하한 1 · BRD 빨강 · 못 집는 이유 ended-no-pr:done 600 · ended-no-pr:carded 400 · evidence 40 · contract 4'),
    u1Stale: staleLine.startsWith('supply pickable/idle: UNMEASURED') && staleLine.includes('situation stale'),
  };
}

const EXPECTED: PickableResult = {
  e1: '1 ÷ 5 = 0.2 · floor 1 · red',
  why: 'contract 4 · ended-no-pr:carded 400 · ended-no-pr:done 600 · evidence 40 · ineligible:claimed 1',
  proofEdge: 'planned 40 → pickable 40 · passed 40 → pickable 0 · evidence 40',
  c1: 'pickable_per_idle ≥ 1 · kpiOk false · acted rights-turn:supply:breach',
  c2: 'cards 1 · escalated false,true,false · card names the parts true',
  m2: '0.999 · kpiOk false',
  e2Busy: '3 ÷ 0 = 3',
  e2Unread: 'UNMEASURED · fleet conductor could not read every board',
  e2Stale: 'UNMEASURED · fleet conductor candidates.json stale',
  e2Torn: 'UNMEASURED · fleet conductor ledger unreadable',
  e2Lost: 'UNMEASURED · fleet conductor ledger unreadable',
  e2NoGoals: 'UNMEASURED · fleet conductor ledger unreadable',
  e2First: 'UNMEASURED · fleet conductor ledger not written yet → 2 · placement same true',
  u1: true,
  u1Stale: true,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPPLY-KPI-PICKABLE-PER-IDLE',
  title: 'The supply KPI = the fleet conductor read node\'s own pickable verdict ÷ idle bodies · BRD control KPI · red below the floor → BRD acts → OP card when it lasts · unread / stale = UNMEASURED',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = await runPickableScene(ctx);
    for (const key of Object.keys(EXPECTED) as (keyof PickableResult)[]) {
      if (got[key] !== EXPECTED[key]) {
        const labels: Partial<Record<keyof PickableResult, string>> = {
          e1: 'pickable goals per idle hand', why: 'excluded cell reasons', proofEdge: 'planned and passed proof admission',
          c1: 'organ action on red', c2: 'delayed escalation card', m2: 'unrounded floor comparison',
          e2Busy: 'zero-idle supply reading', e2Unread: 'unreadable board reading', e2Stale: 'stale candidate reading',
          e2Torn: 'corrupt ledger reading', e2Lost: 'lost ledger reading', e2NoGoals: 'missing goals reading',
          e2First: 'first ledger reading and placement', u1: 'shipped conductor and saved KPI line', u1Stale: 'stale saved KPI line',
        };
        const first = `The ${labels[key] ?? key} is wrong: expected ${JSON.stringify(EXPECTED[key])}, observed ${JSON.stringify(got[key])}.`;
        return { ok: false, reason: first, diff: `${first}\nExpected all: ${JSON.stringify(EXPECTED)}\nObserved all: ${JSON.stringify(got)}` };
      }
    }
    return { ok: true };
  },
}];
