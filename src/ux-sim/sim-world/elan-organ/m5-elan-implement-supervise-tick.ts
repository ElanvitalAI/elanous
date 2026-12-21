import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type BodyDoor } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ELAN-IMPLEMENT-SUPERVISE-TICK',
  title: 'Supervise a stopped turn through re-leasing and harvest one commit',
  async run(ctx) {
    const policy = loadElanImplementPolicy();
    const actor = policy.actors[0]!;
    const root = join(ctx.universeRoot, 'supervise');
    const home = implementHome(root, actor);
    const ledger = join(home, 'ledger.jsonl');
    const busy = ctx.seed === 2;
    const pr = 7;
    const cell = policy.cellPrefix + pr;
    const base = 'a'.repeat(40);
    const pushed = 'b'.repeat(40);
    let head = base;
    let time = Date.now();
    const updatedAt = new Date(time - (policy.unpulledMin + 1) * 60_000).toISOString();
    if (busy) {
      // A poor harness record keeps the subagent ahead in the same tier, even after two failures.
      mkdirSync(home, { recursive: true });
      const at = new Date(time).toISOString();
      const body = (door: BodyDoor) => policy.bodies.find(b => b.door === door)!.id;
      writeFileSync(ledger, [
        { at, do: 'giveup', body: body('harness-child') },
        { at, do: 'harvest', body: body('subagent') },
      ].map(row => JSON.stringify(row)).join('\n') + '\n');
    }
    const starts: BodyDoor[] = [];
    const stops: string[] = [];
    const brains: string[] = [];
    const door = (kind: BodyDoor): BodyDoorPort => ({
      async start(t) {
        starts.push(kind);
        if (busy && kind === 'main-thread') return { refused: 'exclusive seat busy' };
        if (t.brain) brains.push(t.brain);
        return { run: kind + starts.length };
      },
      async observe() { return { state: 'ended' }; },
      async stop(l) { stops.push(l.run); },
    });
    const world: ElanImplementWorld = {
      now: () => new Date(++time),
      board: () => ({ version: 'test', cells: [{ id: cell, status: 'yellow', updatedAt }] }),
      openPrs: () => new Map([[pr, { number: pr, head, branch: 'fixture' }]]),
      commitsSince: (n, from, to) => n === pr && from === base && to === pushed ? 1 : 0,
      weights: () => Object.fromEntries(policy.brainDoors.map(key => [key, 1])),
      doors: { 'main-thread': door('main-thread'), 'harness-child': door('harness-child'), subagent: door('subagent') },
    };
    const tick = async () => {
      const result = await runElanImplementTick(root, actor, world, policy);
      ctx.recorder?.event('supervise', { lines: result.lines });
      assert.equal(result.status, 'ok', result.lines.join('\n'));
      return result.state;
    };
    if (busy) assert.equal((await tick()).leases.length, 0);
    const first = (await tick()).leases[0]!;
    assert.equal(first.door, busy ? 'subagent' : 'main-thread');
    const second = (await tick()).leases[0]!;
    assert.deepEqual(stops, [first.run]);
    if (busy) {
      assert.equal(second.door, 'subagent');
      assert.equal(new Set(brains).size, 2);
    }
    const last = busy ? (await tick()).leases[0]! : second;
    if (last?.door !== 'harness-child') return simWorldFailure(`Expected harness-child after failed turns, got ${last?.door ?? 'no lease'}`);
    assert.deepEqual(starts, busy ? ['main-thread', 'subagent', 'subagent', 'harness-child'] : ['main-thread', 'harness-child']);
    head = pushed;
    const done = await tick();
    assert.equal(done.leases.length, 0);
    assert.equal(done.closed[0]?.outcome, 'harvest');
    assert.deepEqual(stops, busy ? [first.run, second.run, last.run] : [first.run, last.run]);
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(r => r.cell === cell);
    assert.equal(rows.filter(r => r.do === 'relet-from' && r.why.includes('0 commits')).length, busy ? 2 : 1);
    assert.deepEqual(rows.filter(r => r.do === 'harvest').map(r => [r.run, r.head, r.commits, r.leases]),
      [[last.run, pushed, 1, busy ? 3 : 2]]);
    return { ok: true };
  },
}];
