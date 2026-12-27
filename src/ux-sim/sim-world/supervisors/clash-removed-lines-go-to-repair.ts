import assert from 'node:assert/strict';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pickCandidates } from '../../../kit/fleet-conductor/index.js';
import { HOST_SIDE_CODES, noteLaunchWaits, type LaunchWait } from '../../../kit/fleet-conductor/launch-wait.js';
import { loadRepairCellPolicy, repairCellPass } from '../../../land-graph/repair-cell.js';
import { readHolds, setHold } from '../../../land-graph/land-graph.js';
import { executeHeadMove, headMoveKpi, history } from '../../../land-graph/smart-merge/head-move.js';
import { tickHeadMoves } from '../../../land-graph/smart-merge/head-move-clock.js';
import { SIDES_CLASH } from '../../../land-graph/smart-merge/body.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { TrainWorld } from './train-desk.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { ChecklistAddInput, ChecklistItem } from '../../../release-loop/checklist.js';
import type { Job } from '../../../kit/gate-desk/index.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-REMOVED-LINES-GO-TO-REPAIR', title: 'A removed-line clash is handed to the repair fleet in the collecting turn',
  async run(ctx) {
    // `blind`: git cannot name the commit of main and the record of the clash is cut before its end. The repair starts all the same, and the place is free again.
    // `closed`: the board stays unreadable. Two turns wait for it, the third writes the reason, calls a person once and gives the place back.
    for (const kind of ['blind', 'closed', 'plain'] as const) {
    const blind = kind === 'blind', closed = kind === 'closed';
    const git = new GitWorld({ 'src/a.ts': 'const x = 1;\noldCall(value, 1);\nold(2);\n' });
    const w = new TrainWorld(() => ({ end: 'die', mins: 1 }));
    try {
      const base = git.a(['rev-parse', 'HEAD']);
      const head = git.onBranch('repair-me', { 'src/a.ts': 'const x = 1;\noldCall(value, 2);\nold(3);\n' }, 'branch', base);
      const main = git.onMain({ 'src/a.ts': 'const x = 1; // main\n' }, 'remove old call (#123)');
      git.l(['fetch', '-q', 'origin', 'main', 'repair-me']);
      const pr = w.addPr(501, { head, headRef: 'repair-me', files: ['src/a.ts'], headMove: 'CONFLICTING' });
      setHold(w.stateRoot, 501, 'wait for review', 'OP', new Date(w.now));
      const items = new Map<string, ChecklistItem>();
      const rc = { policy: loadRepairCellPolicy, board: () => closed ? null : ({ version: 'sim', ids: new Set(items.keys()), items }),
        add: (_v: string, input: ChecklistAddInput) => { assert.ok(!items.has(input.id)); items.set(input.id, { ...input, status: 'yellow', updatedAt: new Date(w.now).toISOString(), updatedBy: 'sim' } as ChecklistItem); },
        promote: (_v: string, old: ChecklistItem, body: string) => { items.set(old.id, { ...old, body }); } };
      let job: Job | undefined, collected = false;
      const desk = { submitHeadMove: (p: typeof pr, observed: number, pinned: string) => { job = { key: 'job', params: { observed: String(observed), candidates: JSON.stringify([{ pr: p }]), pinned_main: pinned } } as unknown as Job; return 'job'; },
        collectHeadMoves: () => job && !collected ? [job] : [], ackHeadMove: () => { collected = true; }, headMoveRoom: () => job && !collected ? 0 : 1, headMoves: () => [], open: () => [] };
      const d = { ...w.deps(), finisherDesk: desk, repairCell: rc };
      const io = { load5: () => 1, git: blind ? (() => ({ status: 128, stdout: '', stderr: 'no such object' })) as unknown as typeof git.landRun : git.landRun, prs: () => ({ prs: [pr], fetchedAt: Date.now() }), main: () => main, headAt: () => w.now - 86400000,
        finish: async (_d: unknown, j: Job) => executeHeadMove(w.stateRoot, pr, Number(j.params.observed), () => w.now, async () => ({
          status: 'refused', path: [], pr: 501, outcome: 'card', cls: SIDES_CLASH, resolutions: [],
          detail: blind ? 'src/a.ts: the branch changes lines that main removed. One side has to give way. The lines: oldCall(value, 2); ⏎ old(3' : "src/a.ts: the branch changes lines that main removed. One answer was refused for bringing them back and another for losing them, so one side has to give way and no more brains were asked. The lines: oldCall(value, 2);. Keep the branch's change in the form main has now, or drop it, and push a new head."
        }), () => false) };
      await tickHeadMoves(d as never, io as never);
      const result = await tickHeadMoves(d as never, io as never);
      if (closed) {
        const last = () => history(w.stateRoot).at(-1)!, alarms = () => failures(w.stateRoot).filter(f => f.line.includes('#501 needs a person'));
        assert.equal(result.collected, 0); assert.match(result.errors.join(), /repair board unavailable/u); assert.equal(desk.headMoveRoom(), 0, 'one turn does not give up');
        await tickHeadMoves(d as never, io as never); assert.equal(desk.headMoveRoom(), 0); assert.equal(last().needsPerson, undefined); assert.equal(alarms().length, 0);
        const third = await tickHeadMoves(d as never, io as never);
        assert.equal(desk.headMoveRoom(), 1, 'the place is free after the third turn'); assert.equal(third.collected, 1); assert.deepEqual(third.needsPerson, [501]);
        assert.match(last().needsPerson ?? '', /repair board unavailable/u); assert.equal(last().event, 'clash'); assert.equal(alarms().length, 1);
        const rows = history(w.stateRoot).length, fourth = await tickHeadMoves(d as never, io as never);
        assert.deepEqual(fourth.needsPerson, [501], 'it stays to be seen'); assert.equal(history(w.stateRoot).length, rows, 'and it is not tried or said again');
        assert.equal(alarms().length, 1); assert.equal(items.size, 0); continue;
      }
      assert.equal(result.collected, 1, JSON.stringify(result.errors));
      const cell = items.get('LAND-REPAIR-501'); assert.ok(cell);
      assert.match(cell.body!, /oldCall\(value, 2\);/u); assert.match(cell.body!, /Main's removal stays/u);
      if (blind) { assert.equal(desk.collectHeadMoves().length, 0); assert.equal(desk.headMoveRoom(), 1, 'the place on the desk is free again');
        assert.match(cell.body!, /main removal: not named here · look with: git log/u); assert.equal(history(w.stateRoot).at(-1)?.cell, cell.id); continue; }
      assert.ok(cell.body!.includes(main));
      assert.match(cell.body!, /PR #123/u); assert.match(cell.body!, /Main's removal stays/u);
      assert.equal(result.waiting, 0); assert.equal(history(w.stateRoot).at(-1)?.cell, cell.id);
      assert.equal(headMoveKpi(w.stateRoot, w.now + 1, 1)?.clashesPerHour, 1, 'one clash is counted once, with its handoff');
      assert.equal(readHolds(w.stateRoot)['501']?.reason, 'wait for review');
      const later = repairCellPass(rc, [{ pr: 501, head, action: 'refuse', cls: SIDES_CLASH, why: 'same head' } as never], new Map([[501, pr]]), [], true);
      assert.equal(items.size, 1); assert.equal(later.outcomes[0]?.action, 'skip');
      const fleet = pickCandidates('sim', [cell as never, { id: 'NEW-WORK', priority: 'P0', status: 'yellow', doneCriterion: '' }], new Set(), loadFleetConductorPolicy(), 10, w.now);
      assert.equal(fleet[0]?.id, cell.id); assert.equal(fleet[0]?.kind, 'land-repair');
      const goals = [{ id: cell.id, status: 'verified', at: new Date(w.now).toISOString(), wait: undefined as LaunchWait | undefined }];
      noteLaunchWaits(goals, new Map([[cell.id, { code: 'brain-wait', why: 'no brain free', hosts: [] }]]), { code: 'host-room', why: 'full' }, c => HOST_SIDE_CODES.includes(c), { now: new Date(w.now + 30 * 60_000), sayAfterMin: 30, firstMax: 1 });
      assert.equal(goals[0]!.wait?.code, 'brain-wait'); assert.equal(goals[0]!.wait?.why, 'no brain free');
      ctx.recorder.event('removed-line-repair', { id: cell.id });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
    finally { git.dispose(); w.cleanup(); }
    }
    return { ok: true };
  },
}];
