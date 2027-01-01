// M5-SUBAGENT-BODY-DOOR — one subagent run uses one body and harvests one commit.
// Real path: runElanImplementTick (shipped policy and lease graph) and the live body choice
// (startSubagentBody · subagentRunBody). The board, the PR and the body devices are synthetic.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type Lease } from '../../../kit/elan-implement/index.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import { owedRx } from '../../../kit/elan-organ/rx-actor.js';
import { implementHome, runElanImplementTick, startSubagentBody, subagentRunBody, type BodyDoorPort, type ElanImplementWorld, type SubagentDoorPorts } from '../../../kit/elan-implement/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'M5-SUBAGENT-BODY-DOOR';
const VERSION = '0.4.24';
const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-SUBAGENT-BODY-DOOR',
  title: 'A subagent run takes one lease and one commit',
  async run(ctx) {
    try {
      const policy = loadElanImplementPolicy();
      const actor = policy.actors[0]!;
      const [first, second] = policy.brainDoors;
      assert.ok(first && second, 'the shipped door names two brains');
      const subagentId = policy.bodies.find(b => b.door === 'subagent')!.id;
      const harnessId = policy.bodies.find(b => b.door === 'harness-child')!.id;
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const home = implementHome(root, actor);
      mkdirSync(home, { recursive: true });
      const at = '2026-12-22T00:00:00.000Z';
      // A failed harness and a harvested subagent keep the subagent first in its tier.
      writeFileSync(join(home, 'ledger.jsonl'), [
        { at, do: 'relet-from', body: harnessId },
        { at, do: 'harvest', body: subagentId },
      ].map(row => JSON.stringify(row)).join('\n') + '\n');
      let now = Date.parse(at);
      let ended = false;
      let titled = 'fixture';
      const starts: string[] = [];
      const stops: string[] = [];
      const devices = { git: 0, cli: 0 };
      const ports = (t: { cell: string; pr: number | null; brief: string; brain?: string; branch: string; head: string }): SubagentDoorPorts => ({
        runs: join(root, 'runs'), allowedBrains: policy.brainDoors, exists: () => false, mkdir: () => {},
        git: () => { devices.git++; return { status: 0, stderr: '' }; },
        cli: async task => { devices.cli++; return { run: `conductor:${task.cell}:${task.brain}` }; },
      });
      const subagent: BodyDoorPort = {
        async start(t) {
          const started = await startSubagentBody(t, ports(t));
          if ('run' in started) starts.push(started.run);
          return started;
        },
        async observe(l: Lease) {
          const held = subagentRunBody(l.run);
          assert.equal(held.body, 'cli-child');
          assert.equal(held.dir, null);
          return { state: ended ? 'ended' : 'working', note: ended ? 'ended after a turn' : 'working' };
        },
        async stop(l) { stops.push(l.run); },
      };
      const other = (door: string): BodyDoorPort => ({
        async start(t) {
          starts.push(`${door}:${t.cell}`);
          return door === 'main-thread' ? { refused: 'exclusive seat busy' } : { run: `${door}:${t.cell}` };
        },
        async observe() { return { state: 'working' }; },
        async stop(l) { stops.push(l.run); },
      });
      // 246918d4c2: a lease no longer closes an Rx; harvest closes the actual organ ledger row.
      const ledgerPolicy = loadElanLedgerPolicy();
      const rxFile = rxPath(root, 'organ', { organ: 'dsp' }, ledgerPolicy);
      const rx = rxRow({ id: `dsp:${CELL}@${VERSION}@2026-12-22T00:00:00Z`, elan: 'TC', actor, door: 'implement',
        kpi: 'commits', symptom: 'needs one body', due: '2026-12-23T00:00:00.000Z', verify: 'commits >= 1' }, new Date(at), ledgerPolicy);
      appendRx(rxFile, [rx]);
      const rxStatus = () => readRx(rxFile).find(row => row.id === rx.id)?.status;
      const world: ElanImplementWorld = {
        now: () => new Date(now),
        board: () => ({ version: VERSION, cells: [{ id: CELL, status: 'yellow', updatedAt: at }] }),
        openPrs: () => new Map([[24, { number: 24, head: titled === CELL ? HEAD : BASE, branch: 'fleet/body-door', title: titled }]]),
        commitsSince: () => 0,
        weights: () => ({ [first]: 2, [second]: 1 }),
        prescriptions: () => owedRx(root, actor, ['dsp']).rows,
        doors: { 'main-thread': other('main-thread'), 'harness-child': other('harness-child'), subagent },
      };
      const tick = async () => {
        const result = await runElanImplementTick(root, actor, world, policy);
        now += 1_000;
        assert.equal(result.status, 'ok', result.lines.join('\n'));
        return result.state;
      };
      const rows = () => readFileSync(join(home, 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
        .filter(row => row.cell === CELL);
      const worktreeCalls = { git: 0, cli: 0 };
      const checkout = await startSubagentBody({
        cell: CELL, pr: 24, brief: 'Repair the branch', brain: undefined, branch: 'fleet/body-door', head: BASE,
      }, {
        runs: join(root, 'worktrees'), allowedBrains: policy.brainDoors, exists: () => false, mkdir: () => {},
        git: () => { worktreeCalls.git++; return { status: 0, stderr: '' }; },
        cli: async () => { worktreeCalls.cli++; return { refused: 'a worktree run must not start a CLI child' }; },
      });
      assert.deepEqual(checkout, { refused: 'no eligible mission brain' });
      assert.deepEqual(worktreeCalls, { git: 0, cli: 0 });
      // An eligible start enters the shipped CLI-child path. Keep a failing worktree device beside it:
      // the one-body rule is observable because that device stays untouched and the child is returned.
      const childCalls = { git: 0, cli: 0 };
      const childTasks: { cell: string; brief: string; brain: string }[] = [];
      const child = await startSubagentBody({
        cell: CELL, pr: 24, brief: 'Repair the branch', brain: first, branch: 'fleet/body-door', head: BASE,
      }, {
        runs: join(root, 'worktrees'), allowedBrains: policy.brainDoors, exists: () => false, mkdir: () => {},
        git: () => { childCalls.git++; return { status: 1, stderr: 'worktree preparation failed' }; },
        cli: async task => { childCalls.cli++; childTasks.push(task); return { run: `conductor:${task.cell}:${task.brain}` }; },
      });
      assert.deepEqual(childTasks, [{ cell: 'M5-SUBAGENT-BODY-DOOR', brief: 'Repair the branch', brain: first }]);
      assert.deepEqual(child, { run: `conductor:${CELL}:${first}` });
      assert.deepEqual(childCalls, { git: 0, cli: 1 });
      assert.deepEqual(subagentRunBody(child.run), { body: 'cli-child', id: child.run, dir: null });
      // A refused CLI child must not turn into a worktree lease or a successful run.
      const refusedCalls = { git: 0, cli: 0 };
      const refusedChild = await startSubagentBody({
        cell: CELL, pr: 24, brief: 'Repair the branch', brain: first, branch: 'fleet/body-door', head: BASE,
      }, {
        runs: join(root, 'worktrees'), allowedBrains: policy.brainDoors, exists: () => false, mkdir: () => {},
        git: () => { refusedCalls.git++; return { status: 0, stderr: '' }; },
        cli: async () => { refusedCalls.cli++; return { refused: 'child unavailable' }; },
      });
      assert.deepEqual(refusedChild, { refused: 'child unavailable' });
      assert.deepEqual(refusedCalls, { git: 0, cli: 1 });
      const leased = await tick();
      assert.equal(leased.leases.length, 1);
      assert.equal(leased.leases[0]!.door, 'subagent');
      assert.equal(leased.leases[0]!.n, 1);
      assert.deepEqual(starts, [`conductor:${CELL}:${first}`]);
      assert.deepEqual(devices, { git: 0, cli: 1 });
      assert.equal(rxStatus(), 'open', 'leasing is not completion (246918d4c2)');
      if (ctx.seed % 2 === 0) {
        // One turn, zero commits, fails. The same body is tried on its other brain, then a different body.
        ended = true;
        const secondLease = (await tick()).leases[0]!;
        assert.equal(secondLease.door, 'subagent');
        assert.equal(secondLease.brain, second);
        assert.equal(stops.length, 1);
        const moved = (await tick()).leases[0]!;
        assert.equal(moved.door, 'harness-child');
        assert.equal(starts.filter(s => s.startsWith('conductor:')).length, 2);
        assert.equal(starts.filter(s => s.startsWith('harness-child:')).length, 1);
        assert.equal(starts.filter(s => s.startsWith('main-thread:')).length, 0);
        assert.equal(devices.git, 0, 'a CLI child does not also check out a worktree');
        assert.equal(devices.cli, 2);
        assert.equal(rows().filter(row => row.do === 'harvest').length, 0);
        ctx.recorder.event('body-door', { seed: ctx.seed, leases: 2, commits: 0, next: moved.door });
        return { ok: true };
      }
      titled = CELL;
      const kept = (await tick()).leases[0]!;
      assert.equal(kept.run, leased.leases[0]!.run, 'a commit keeps the same lease');
      assert.equal(starts.length, 1);
      ended = true;
      const done = await tick();
      assert.equal(done.leases.length, 0);
      assert.equal(rxStatus(), 'done', 'harvest records the prescription outcome (246918d4c2)');
      const harvests = rows().filter(row => row.do === 'harvest');
      assert.equal(harvests.length, 1);
      assert.equal(harvests[0].commits, 1);
      assert.equal(harvests[0].head, HEAD);
      assert.equal(harvests[0].body, subagentId);
      assert.equal(stops.length, 1);
      assert.equal(subagentRunBody(stops[0]!).body, 'cli-child');
      assert.equal(starts.filter(s => s.startsWith('harness-child:') || s.startsWith('main-thread:')).length, 0);
      assert.deepEqual(devices, { git: 0, cli: 1 });
      ctx.recorder.event('body-door', { seed: ctx.seed, leases: 1, commits: 1, body: subagentId });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    }
  },
}];
