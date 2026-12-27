import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type BodyDoor, type Lease } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, startSubagentBody, subagentRunBody, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { simWorldScenarios as existing } from '../supervisors/GOAL-M5-SUBAGENT-REMOTE-TAB-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { subagentConductorBoundary } from './m5-subagent-conductor-boundary.js';

type Part = 'E1.1' | 'E1.2' | 'E1.3' | 'U1.1' | 'U1.2';

// External process and PR facts are simulated; the shipped tick owns the decisions.
async function bodyCase(ctx: SimWorldScenarioContext, part: Part): Promise<unknown> {
  const policy = loadElanImplementPolicy();
  const actor = policy.actors[0]!;
  const root = join(ctx.universeRoot, 'sc1307', part);
  const home = implementHome(root, actor);
  const ledger = join(home, 'ledger.jsonl');
  const childFirst = part === 'E1.1' || part === 'E1.2';
  let prNumber = childFirst ? 1306 : 1307;
  let cell = `${policy.cellPrefix}${prNumber}`;
  const base = 'a'.repeat(40), changed = 'b'.repeat(40);
  let head = base;
  let now = Date.parse('2026-12-22T00:00:00.000Z');
  const updatedAt = new Date(now - (policy.unpulledMin + 1) * 60_000).toISOString();
  const ended = new Set<string>();
  const starts: string[] = [];
  const refusals: string[] = [];
  const device = (door: BodyDoor): BodyDoorPort => ({
    async start(t) {
      const launch = async () => { const run = `${door}:${starts.length + 1}`; starts.push(run); return { run }; };
      return door !== 'subagent' ? launch() : startSubagentBody(t, {
        runs: join(root, 'runs'), allowedBrains: policy.brainDoors,
        exists: () => false, mkdir: () => {}, git: () => { throw new Error('unexpected worktree body'); },
        cli: launch,
      });
    },
    async observe(l: Lease) {
      if (door === 'subagent' && subagentRunBody(l.run).body !== 'cli-child') throw new Error('unexpected subagent body');
      return { state: ended.has(l.run) ? 'ended' : 'working' };
    },
    async stop() {},
  });
  const busySeat = 'TC-H-1';
  const held = { id: 'OTHER-CELL', title: 'Other', status: 'yellow', owner: busySeat, priority: 'P0', updatedAt, updatedBy: 'OP' } as const;
  const deps: SeatAssignDeps = {
    now: () => new Date(now), coordinators: () => ({ hq: 'OP', spaces: [actor] }),
    federationSeats: () => new Set([actor, busySeat]), findCell: () => ({ version: 'test', item: { id: cell, title: cell, status: 'yellow', priority: 'P1', updatedAt, updatedBy: 'OP' } }), writers: () => [],
    assign: () => { throw new Error('busy hand must not be assigned'); }, post: () => ({ id: 1 }),
    wake: async () => ({ result: 'injected' }), pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
    handPool: () => [{ seat: busySeat, home: actor, state: 'working', scope: actor, cell: held.id, lent: false, closeCandidate: false, pane: 'WORKING' }],
    heldCells: () => [held],
  };
  const main: BodyDoorPort = {
    async start(t) {
      const result = await seatAssign({ seat: 'POOL', cellId: t.cell, actor, version: t.version, caller: 'elan-implement' }, deps);
      if (result.ok) return { run: `seat:${result.seat}:${t.cell}`, holder: result.seat };
      refusals.push(result.code);
      return { refused: `${result.code}: ${result.reason}` };
    },
    async observe() { return { state: 'working' }; }, async stop() {},
  };
  const world: ElanImplementWorld = {
    now: () => new Date(now),
    board: () => ({ version: 'test', cells: [{ id: cell, status: 'yellow', updatedAt }] }),
    openPrs: () => new Map([[prNumber, { number: prNumber, head, branch: `test/sc${prNumber}` }]]),
    commitsSince: (pr, from, to) => pr === prNumber && from === base && to === changed ? 1 : 0,
    weights: () => Object.fromEntries(policy.brainDoors.map((brain, i) => [brain, policy.brainDoors.length - i])),
    prescriptions: () => [],
    doors: { 'main-thread': main, 'harness-child': device('harness-child'), subagent: device('subagent') },
  };
  const tick = async () => {
    const r = await runElanImplementTick(root, actor, world, policy);
    now += 1000;
    if (r.status !== 'ok') throw new Error(`tick status ${r.status}: ${r.lines.join('; ')}`);
    return r.state;
  };
  const rows = () => readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.cell === cell);
  if (childFirst) {
    await tick();
    const priorA = (await tick()).leases[0];
    if (priorA?.door !== 'harness-child') throw new Error(`prior harness expected, observed ${priorA?.door}`);
    // The history setup must not depend on the first-turn guard tested by E1.1.
    now += 61 * 60_000;
    ended.add(priorA.run);
    const priorB = (await tick()).leases[0];
    if (priorB?.door !== 'subagent') throw new Error(`prior subagent expected, observed ${priorB?.door}`);
    head = changed;
    ended.add(priorB.run);
    await tick();
    const history = rows();
    if (history.filter(row => row.do === 'harvest' && row.body === 'subagent' && row.commits === 1).length !== 1)
      throw new Error('prior subagent harvest missing');
    prNumber = 1307;
    cell = `${policy.cellPrefix}${prNumber}`;
    head = base;
    starts.length = 0;
    refusals.length = 0;
    ended.clear();
  }
  await tick();
  const firstState = await tick();
  const first = firstState.leases[0];
  if (part === 'E1.3') return { refusal: refusals, door: first?.door, leases: firstState.leases.length };
  if (!first) return { error: 'first lease missing' };
  ended.add(first.run);
  const secondState = await tick();
  const second = secondState.leases[0];
  if (part === 'E1.1') {
    const failures = rows().filter(row => row.do === 'relet-from');
    return { first: first.door, failed: failures.map(row => [row.body, row.why]), next: second?.door, leaseCounts: [firstState.leases.length, secondState.leases.length], harvests: rows().filter(row => row.do === 'harvest').length };
  }
  if (part === 'E1.2') {
    if (!second) return { error: 'second lease missing' };
    ended.add(second.run);
    const thirdState = await tick();
    const third = thirdState.leases[0];
    return { first: first.door, second: second.door, next: third?.door, leaseCounts: [firstState.leases.length, secondState.leases.length, thirdState.leases.length], failures: rows().filter(row => row.do === 'relet-from').map(row => row.body) };
  }
  if (part === 'U1.1') return { first: first.door, next: second?.door, firstRun: first.run, nextRun: second?.run, leaseCounts: [firstState.leases.length, secondState.leases.length], failures: rows().filter(row => row.do === 'relet-from').map(row => row.body) };
  if (!second) return { error: 'replacement lease missing' };
  head = changed;
  ended.add(second.run);
  const done = await tick();
  return { leases: done.leases.length, closed: done.closed.filter(row => row.cell === cell).map(row => row.outcome), harvests: rows().filter(row => row.do === 'harvest').map(row => [row.body, row.run, row.head, row.commits]) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-SUBAGENT-REMOTE-TAB',
  title: 'Remote subagent placement, failed turns and recovery',
  async run(ctx) {
    const cases = [
      { part: 'C1.1', event: 'remote tab subagent placement', expect: 'one completed remote subagent tab' },
      { part: 'E1.3', event: 'main thread is occupied', expect: { refusal: ['pool-empty'], door: 'harness-child', leases: 1 } },
      { part: 'U1.1', event: 'body A ends its first turn without a commit', expect: { first: 'harness-child', next: 'subagent', firstRun: 'harness-child:1', nextRun: 'subagent:2', leaseCounts: [1, 1], failures: ['harness-child'] } },
      { part: 'U1.2', event: 'body B completes one commit after A stops', expect: { leases: 0, closed: ['harvest'], harvests: [['subagent', 'subagent:2', 'b'.repeat(40), 1]] } },
      { part: 'E1.1', event: 'subagent ends one turn with zero commits', expect: { first: 'subagent', failed: [['subagent', 'ended after a turn · 0 commits']], next: 'subagent', leaseCounts: [1, 1], harvests: 0 } },
      { part: 'E1.2', event: 'same subagent body fails twice', expect: { first: 'subagent', second: 'subagent', next: 'harness-child', leaseCounts: [1, 1, 1], failures: ['subagent', 'subagent'] } },
    ] as const;
    const failures: string[] = [];
    for (const row of cases) {
      try {
        if (row.part === 'C1.1') {
          const boundary = await subagentConductorBoundary(join(ctx.universeRoot, 'subagent-conductor'));
          if (boundary.tick !== 'ok' || boundary.door !== 'subagent' || boundary.queued.length !== 1 || boundary.launches.length !== 1 || boundary.launches[0]?.host !== 'sim-host' || boundary.launches[0]?.door !== 'mission' || boundary.launches[0]?.agent !== loadElanImplementPolicy().brainDoors[0] || boundary.launches[0]?.cells.join(',') !== `${loadElanImplementPolicy().cellPrefix}1307`) {
            failures.push(`${row.part} tick to remote placement: expected one subagent launch on sim-host for repair 1307, observed ${JSON.stringify(boundary)}`);
          }
          const closed = await subagentConductorBoundary(join(ctx.universeRoot, 'subagent-conductor-closed'), true);
          if (closed.door || closed.launches.length || !closed.lines.some(line => line.includes('subagent:') && line.includes('refused: busy:') && line.includes('does not cover head'))) {
            failures.push(`E1 conductor door closed: expected a busy refusal and no launch, observed ${JSON.stringify(closed)}`);
          }
          const result = await existing[0]!.run(ctx);
          if (!result.ok) {
            const facts = result.diff ? JSON.parse(result.diff) as { opened: unknown[]; rows: unknown[]; receipts: unknown[] } : null;
            const observed = facts ? `${facts.opened.length} opened tabs, ${facts.rows.length} child rows, ${facts.receipts.length} receipts` : (result.reason ?? 'failure');
            const diff = `${row.part} ${row.event}: expected ${row.expect}, observed ${observed}`;
            failures.push(diff);
          }
          continue;
        }
        const observed = await bodyCase(ctx, row.part);
        if (JSON.stringify(observed) !== JSON.stringify(row.expect)) {
          const diff = `${row.part} ${row.event}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`;
          failures.push(diff);
        }
      } catch (error) {
        const diff = `${row.part} ${row.event}: expected ${JSON.stringify(row.expect)}, observed ${error instanceof Error ? error.message : String(error)}`;
        failures.push(diff);
      }
    }
    if (failures.length) {
      const diff = failures.join('\u2028');
      return { ok: false, reason: diff, diff };
    }
    return { ok: true };
  },
}];
