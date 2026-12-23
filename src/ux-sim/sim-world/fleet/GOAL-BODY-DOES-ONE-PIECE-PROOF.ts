// BODY-DOES-ONE-PIECE — 12-22 21:00~03:00: 26 of 109 fleet failures were «this needs decomposition» with no code, and four goals sent
// to be split got a mission, which cannot split, so the same text gave the same answer twice. Real: the instruction a body gets, the
// harvest, the autopsy, the placement, the board door's argv. Replaced: the hosts, the bodies' words and the clock.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveCellAdd, loadGoalSizePolicy, type EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeCards, nodeHarvest, nodePlace, nodeRoute, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { cellContractOf, writeGoal, type Candidate } from '../../../kit/fleet-conductor/index.js';
import { restCells } from '../../../kit/fleet-conductor/split-harvest.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const SCENES = ['instruction', 'old-text-gets-the-step', 'split-goes-to-a-splitter', 'old-card-gets-its-split', 'rest-on-the-board', 'rest-without-a-door', 'rest-by-relay', 'rest-letter-lost', 'rest-of-a-rest', 'decision-names-the-question', 'branch-none', 'one-line-reply'] as const;
export type Scene = typeof SCENES[number];
const ID = 'SPOT-RULE', AT = '2026-12-22T16:00:00.000Z', HEAD = 'a'.repeat(40);
const proof = { kind: 'sim' as const, ref: `fleet/${ID}`, status: 'new' as const };
const contract = { contract: 'goal-contract@1', goal: ID, sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: 'one rule', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'no host', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'a synthetic host', proof }] };
const row = (more: object = {}): GoalRow => ({ id: ID, title: 'one rule', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: 'both read one rule', route: 'goal', why: '',
  status: 'placed', attempts: 0, at: AT, triedHosts: [], goal: 'Do it.', batch: 'b', host: 'far', contract, ...more } as unknown as GoalRow);
const NEEDS = `No code changed. Needs decomposition: recovery and retirement are separate areas. CAPSULE_SHIP ${ID} branch=fleet/implement-spot-rule`;

/** One goal after a mission body answered `summary`, on hosts that have a mission door (`door`) or none. */
function world(root: string, summary: string, goal: object = {}, door = true, batch: object = {}) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { [ID]: row(goal) },
    batches: { b: { id: 'b', host: 'far', goals: [ID], at: AT, state: 'status' in goal ? 'harvested' : 'placed', account: null, executionPath: 'mission', missionDoor: 'native', ship: summary.endsWith('branch=none'), hostClass: 'local', ...batch } } }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: { local: false, spot: false } }));
  const policy = loadFleetConductorPolicy();
  const post = { open: true }, launched: string[] = [], mails: string[] = [], added: { id: string; argv: readonly string[]; contract: unknown }[] = [];
  let file = '';
  const ports = {
    hosts: () => ['far'], preemptible: () => false, missionAvailable: () => door ? { door: 'native', why: 'sim' } : { door: 'none', why: 'sim' }, accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => { launched.push('child-harness'); return { ok: true, detail: 'sim' }; }, launchMission: () => { launched.push('mission'); return { ok: true, id: 'm' }; },
    mail: (_key: string, _from: string, _to: string, body: string) => { if (post.open) mails.push(body); return post.open; }, boardPredecessors: () => true, crossStatus: () => new Map([[ID, 'open']]),
    readMission: () => ({ status: 'done', summary }), prView: () => ({ state: 'OPEN', head: HEAD, isDraft: true, branch: 'fleet/x', base: 'main' }),
    cellAdd: (cell: EdgeCell) => liveCellAdd(cell, loadGoalSizePolicy(), { writeTemp: (_name, text) => { file = text; return 'contract.json'; },
      spawn: (_bin, argv) => { added.push({ id: cell.id, argv, contract: JSON.parse(file) }); return { status: 0, out: '' }; } }),
  } satisfies Partial<Record<keyof ConductorPorts, unknown>>;
  const d: ConductorDeps = { dir, now: new Date(Date.parse(AT) + 600_000), runId: 'sim', policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports: ports as unknown as ConductorPorts };
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string; refused?: string });
  return { d, post, launched, mails, added, events, goal: () => readLedger(d).goals[ID]!, batch: () => readLedger(d).batches['b']! };
}

export async function redOf(scene: Scene, ctx: SimWorldScenarioContext): Promise<string | null> {
  const fail = (seen: unknown) => JSON.stringify(seen);
  if (scene === 'instruction') {
    const policy = loadFleetConductorPolicy();
    const text = writeGoal({ ...row(), goal: undefined, route: 'goal' } as unknown as Candidate, 'Make both read one rule.', policy);
    const step = text.split('\n').find(line => line.startsWith('2. ')) ?? '';
    return step.includes('is not a reason to stop: pick the smallest piece') && step.includes('`REST: <SHORT-NAME> — ') && step.includes(`pr=none needs-decision: <the question> — who: `)
      && !text.includes('needs-decompose') ? null : fail(step);
  }
  if (scene === 'old-text-gets-the-step') {
    const old = `Task: mine.\n2. Make the smallest real change here. If the cell needs several areas, stop and end with \`CHILD_RESULT ${ID} pr=none … needs-decompose <why>\`.\n3. Evidence.`;
    const w = world(ctx.universeRoot, NEEDS, { status: 'verified', goal: old });
    Object.assign(w.d.ports, { launchMission: (_host: string, _batch: string, goal: string) => { w.launched.push(goal); return { ok: true, id: 'm' }; } });
    nodePlace(w.d);
    const [sent = ''] = w.launched, step = sent.split('\n').find(line => line.startsWith('2. ')) ?? '';
    return step.includes('is not a reason to stop') && step.includes(`CHILD_RESULT ${ID} pr=none needs-decision`) && !sent.includes('needs-decompose')
      && sent.includes('Task: mine.') && sent.includes('3. Evidence.') ? null : fail(w.launched);
  }
  if (scene === 'split-goes-to-a-splitter' || scene === 'old-card-gets-its-split') {
    const old = scene === 'old-card-gets-its-split';
    const seen: unknown[] = [];
    for (const door of [true, false]) {
      const w = world(join(ctx.universeRoot, String(door)), NEEDS, old ? { status: 'carded', cls: 'child-needs-decompose', splitTried: AT, summary: NEEDS } : {}, door);
      if (old) nodeRoute(w.d); else { nodeHarvest(w.d); nodeAutopsy(w.d); }
      const between = w.goal().status;
      nodePlace(w.d);
      seen.push([between, w.launched.join(), w.goal().status]);
    }
    const want = JSON.stringify([['verified', 'child-harness', 'placed'], ['verified', 'child-harness', 'placed']]);
    return JSON.stringify(seen) === want ? null : fail(seen);
  }
  const rest = 'REST: HOST-GATE — a host with a live job is never retired';
  if (scene === 'rest-letter-lost') {
    const lines = Array.from({ length: 4 }, (_, i) => `REST: PIECE-${'ABCD'[i]} — ${`the rule of area ${i} is read by every caller `.repeat(4).trim()}`);
    const w = world(ctx.universeRoot, `${lines.join('\n')}\nCHILD_RESULT ${ID} pr=7 head=${HEAD} expect=green`);
    delete (w.d.ports as { cellAdd?: unknown }).cellAdd;
    w.post.open = false; nodeHarvest(w.d);
    const kept = w.goal().rest;
    w.post.open = true; nodeHarvest(w.d); nodeHarvest(w.d);
    const letters = w.mails.filter(m => m.includes('remaining pieces are not on the board'));
    return kept && letters.length === 1 && lines.every(line => letters[0]!.includes(line)) && !w.goal().rest ? null : fail([kept, w.mails]);
  }
  if (scene === 'rest-of-a-rest') {
    const parent = { goal: `${ID}-REST-HOST-GATE`, version: 'sim', priority: 'P0' };
    const cells = restCells(`${rest.replace('HOST-GATE', 'SPOTS')}`, { id: parent.goal, version: parent.version, priority: parent.priority, contract: cellContractOf({ contract: contract as never }) }, 4);
    return Array.isArray(cells) && cells.map(c => (c as EdgeCell).id).join() === `${parent.goal}-REST-SPOTS` ? null : fail(cells);
  }
  const said: Record<Exclude<Scene, 'instruction' | 'old-text-gets-the-step' | 'split-goes-to-a-splitter' | 'old-card-gets-its-split' | 'rest-letter-lost' | 'rest-of-a-rest'>, string> = {
    'rest-by-relay': `https://github.com/o/r/pull/7 · ${HEAD}\nRecovery reads the rule.\n${rest}`,
    'rest-on-the-board': `Recovery reads the rule.\n${rest}\nREST: ROW-NAME — a missing row is named in the report\nCHILD_RESULT ${ID} pr=7 head=${HEAD} expect=green`,
    'rest-without-a-door': `Recovery reads the rule.\n${rest}\nCHILD_RESULT ${ID} pr=7 head=${HEAD} expect=green`,
    'decision-names-the-question': `CHILD_RESULT ${ID} pr=none needs-decision: the done-when asks for a hold and C1 forbids one — who: TC`,
    'branch-none': `CHILD_RESULT ${ID} pr=none head=${HEAD} needs-decompose: three areas. CAPSULE_SHIP ${ID} branch=none`,
    'one-line-reply': `Focused tests pass.\\nMAIN_FAIL: a.test.ts > b\\nCHILD_RESULT ${ID} pr=7 head=${HEAD}`,
  };
  const w = world(ctx.universeRoot, said[scene], {}, true, scene === 'rest-by-relay' ? { missionDoor: 'relay' } : {});
  if (scene === 'rest-without-a-door') delete (w.d.ports as { cellAdd?: unknown }).cellAdd;
  nodeHarvest(w.d);
  if (scene === 'decision-names-the-question') { nodeAutopsy(w.d); nodeCards(w.d); }
  const g = w.goal(), seen = { status: g.status, pr: g.pr, why: g.why, cls: g.cls, ship: g.ship, added: w.added.map(a => a.id), mails: w.mails, outcome: w.batch().outcomes?.[0]?.class };
  const delivered = g.pr === 7 && seen.outcome === 'pr';
  const ok = scene === 'one-line-reply' ? delivered && !w.added.length
    : scene === 'rest-by-relay' ? delivered && seen.added.join() === `${ID}-REST-HOST-GATE`
    : scene === 'rest-on-the-board' ? delivered && seen.added.join() === `${ID}-REST-HOST-GATE,${ID}-REST-ROW-NAME` && w.added.every(a => cellContractOf({ contract: a.contract as never })?.goal === a.id)
      && w.added[0]!.argv.includes('a host with a live job is never retired') && w.added[0]!.argv.includes('P0')
      : scene === 'rest-without-a-door' ? delivered && w.mails.some(m => m.includes(`${ID}: remaining pieces are not on the board`) && m.includes('a host with a live job is never retired'))
        : scene === 'branch-none' ? g.status === 'autopsy' && !g.ship
          : g.status === 'carded' && w.mails.some(m => m.includes('child-needs-decision: the done-when asks for a hold and C1 forbids one — who: TC'));
  return ok ? null : fail(seen);
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map(scene => ({
  id: `GOAL-BODY-DOES-ONE-PIECE-PROOF${scene === 'instruction' ? '' : `-${scene.toUpperCase()}`}`,
  title: `A body finishes one piece instead of stopping: ${scene}`,
  async run(ctx) { const red = await redOf(scene, ctx); return red ? simWorldFailure(red) : { ok: true }; },
}));
