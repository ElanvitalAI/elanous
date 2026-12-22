// FLEET-GOAL-PREREQ-GATE — a goal whose brain found an earlier cell missing waits for that cell, at the doors that already exist.
// World: the real autopsy and read nodes over the real checklist ledger · the real `workNext` as the hand door · main = a subject list.
//   ① the answer names an open cell and a cell on no board → no split · board predecessor written · registration asked once
//   ② while they are open neither the fleet nor a hand takes the goal · the hand launcher's read names both
//   ③ the missing cell is registered → a predecessor too · each one that lands on main is taken off · then the goal is a candidate
//   ④ a circular prerequisite is marked, the goal stays free, the same answer again splits · a plain «split it» answer still splits
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveCellWaits } from '../../../kit/fleet-conductor/goal-prereq-live.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeRead, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { hasCoordinatorAuthority, loadPullPolicy } from '../../../kit/work-pull/index.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { addItem, listChecklist, setItem, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const V = '9.9.20';
const GOAL = 'OFFICE-ROLLOUT-GUIDE', EARLIER = 'OFFICE-FANOUT', UNKNOWN = 'WIN-PS-FANOUT-SUBCAPTAIN', LOOP_A = 'LOOP-FIRST', LOOP_B = 'LOOP-SECOND', BIG = 'BIG-GOAL';
const ANSWER: Record<string, string> = {
  // the live wording of 12-22 (ids shortened) · WINDOWS-OFFICE-UNION is a document, UTF-8 no cell
  [GOAL]: `needs-decompose: Deployment adapters remain predecessor work (${EARLIER}, ${UNKNOWN}). WINDOWS-OFFICE-UNION clarifies the receipt. No PR.\nCHILD_RESULT ${GOAL} pr=none`,
  [LOOP_A]: `needs-decompose: main lacks ${LOOP_B} (UTF-8 card).`,
  [BIG]: `needs-decompose: ${EARLIER} and the ledger cross three areas. Split delivery from rendering.`,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-GOAL-PREREQ-GATE', title: '두뇌가 «앞 칸이 없다»고 답한 골은 그 칸이 착지할 때까지 함대도 손도 받지 않는다',
  async run(ctx) {
    const root = ctx.universeRoot;
    const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const add = (id: string, predecessors?: string[]) => addItem(V, { id, title: id, priority: 'P1', doneCriterion: `${id} done`, ...(predecessors ? { predecessors } : {}) });
      for (const id of [GOAL, EARLIER, LOOP_A, BIG]) add(id);
      add(LOOP_B, [LOOP_A]);
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const main: string[] = [];
      const mails: string[] = [];
      const ports = {
        boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardSet: () => true,
        boardList: () => listChecklist(V).items.map((x) => ({ ...x, contract: simCellContract(x.id) })),
        boardPredecessors: (cell: string, version: string, predecessors: readonly string[]) => { setItem(version, cell, { predecessors: [...predecessors] }, 'OP'); return true; },
        brain: async () => null, hosts: () => ['sim-host'], preemptible: () => true, accountPin: () => ({ account: null, why: 'sim' }),
        launch: () => ({ ok: true, detail: 'ok' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
        prView: () => null, prReady: () => false, mail: (_k: string, _f: string, to: string, body: string) => { mails.push(`${to} ${body}`); return true; },
        crossStatus: () => crossVersionStatusMap(), mainSubjectsRead: () => main,
      } as unknown as ConductorPorts;
      const now = new Date();
      const deps = (): ConductorDeps => ({ dir, now, policy: loadFleetConductorPolicy(), ports, runId: `sim-${Math.floor(ctx.random() * 1e9)}` });
      const ledger = () => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as Ledger;
      const preds = (id: string) => listChecklist(V).items.find((x) => x.id === id)?.predecessors ?? [];
      const autopsy = (...ids: string[]) => {
        let l: Partial<Ledger> = {};
        try { l = ledger(); } catch { l = {}; }
        const goals = Object.fromEntries(ids.map((id) => [id, { id, version: V, kind: 'implement', world: 'ops', priority: 'P1', title: id, done: 'd', route: 'goal', why: 'sim', status: 'autopsy', at: now.toISOString(), attempts: 0, triedHosts: [], summary: ANSWER[id] }]));
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, ...l, goals: { ...(l.goals ?? {}), ...goals } }));
        return (nodeAutopsy(deps()) as unknown as { decided: Record<string, string> }).decided;
      };
      const read = async () => {
        rmSync(join(dir, 'conductor.lock'), { force: true }); rmSync(join(dir, 'candidates.json'), { force: true });
        await nodeRead(deps());
        const ids = (JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[] }).candidates.map((c) => c.id);
        ctx.recorder.event('fleet-read', { candidates: ids, preds: preds(GOAL), prereqs: ledger().prereqs, mails: mails.length });
        return ids;
      };

      // ① ⊕ ②
      const first = autopsy(GOAL, LOOP_A, BIG);
      ctx.recorder.event('autopsy', first);
      if (first[GOAL] !== 'child-needs-decompose→prerequisite') return simWorldFailure(`a missing earlier cell was judged ${first[GOAL]}`, 'the goal is split or launched again and meets the same wall');
      assert.equal(first[BIG], 'child-needs-decompose→split', 'a «split it» answer that only mentions a cell still splits');
      const held = await read();
      if (held.includes(GOAL)) return simWorldFailure(`${GOAL} is a fleet candidate while ${EARLIER} is open`, 'the prerequisite does not hold the fleet');
      assert.ok(held.includes(EARLIER), 'the earlier cell itself is offered');
      assert.deepEqual(preds(GOAL), [EARLIER]);
      assert.deepEqual(liveCellWaits(GOAL, V, root), [EARLIER, UNKNOWN], 'the hand launcher reads both');
      await read();
      assert.deepEqual(mails.filter((m) => m.includes('register candidate')).map((m) => m.split(' ').slice(0, 6).join(' ')), [`BRD [FLEET-CONDUCTOR] register candidate · ${UNKNOWN}`], 'asked once');
      const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: ['TC-1', 'TC-2', 'TC-3', 'TC-4', 'TC-5'] }] });
      const pull = loadPullPolicy();
      const claim = (seat: string) => {
        const r = workNext(seat, { now: () => Date.now(), version: V, cells: () => listChecklist(V).items as unknown as BoardCell[],
          scopeOf: (s) => ladder.parentOf(s).toUpperCase(), lastActiveMs: () => Date.now(), swap: (id, i) => swapOwnerIf(V, id, i), setWriter: (id, i) => setWriterIf(V, id, i),
          policy: () => pull, isCoordinator: (s) => hasCoordinatorAuthority(ladder.depthOf(s), pull), record: () => undefined }, { handPull: true });
        return r.code === 0 ? r.cell.id : `code ${r.code}`;
      };
      const claims = ['TC-1', 'TC-2', 'TC-3', 'TC-4', 'TC-5'].map(claim);
      ctx.recorder.event('hands', { claims });
      if (claims.includes(GOAL)) return simWorldFailure(`a hand took ${GOAL} while ${EARLIER} is open`, 'the prerequisite does not hold the hands');
      assert.ok(claims.includes(EARLIER), `hands do claim the open cells: ${claims.join(',')}`);

      // ③
      add(UNKNOWN);
      assert.equal((await read()).includes(GOAL), false);
      assert.deepEqual(preds(GOAL), [EARLIER, UNKNOWN], 'registered → the board holds it');
      assert.equal(ledger().goals[GOAL], undefined, 'the spent goal row is gone');
      main.push(`[OP] ${EARLIER} — one job on many PCs (#101)`);
      assert.equal((await read()).includes(GOAL), false);
      assert.deepEqual(preds(GOAL), [UNKNOWN]);
      main.unshift(`[OP] ${UNKNOWN}-EXTRA — another cell (#102)`);
      assert.equal((await read()).includes(GOAL), false, 'a longer id is another cell');
      main.unshift(`[OP] ${UNKNOWN} — throttle (#103)`);
      if (!(await read()).includes(GOAL)) return simWorldFailure(`${GOAL} is no candidate after every prerequisite landed`, 'the goal waits for ever');
      assert.deepEqual(preds(GOAL), []);
      assert.equal(ledger().prereqs?.[GOAL], undefined);
      assert.deepEqual(liveCellWaits(GOAL, V, root), []);
      assert.equal(autopsy(GOAL)[GOAL], 'child-needs-decompose→split', 'the same answer after the landing is not a wait');

      // ④
      assert.deepEqual(ledger().prereqs?.[LOOP_A]?.cyclic, [LOOP_B], 'the circle is marked');
      assert.deepEqual(preds(LOOP_A), [], '… and never gated');
      assert.equal(autopsy(LOOP_A)[LOOP_A], 'child-needs-decompose→split');
      return { ok: true };
    } finally {
      if (prev && source) setElanousConfigDir(prev, source); else resetElanousConfigDir();
    }
  },
}];
