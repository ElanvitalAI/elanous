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
    // Always verify max_failures_per_body=2 across brains regardless of ctx.seed.
    const capRoot = join(ctx.universeRoot, 'supervise-body-cap');
    const capHome = implementHome(capRoot, actor);
    const capLedger = join(capHome, 'ledger.jsonl');
    let capHead = base;
    let capTime = time;
    mkdirSync(capHome, { recursive: true });
    const capAt = new Date(capTime).toISOString();
    const bodyId = (d: BodyDoor) => policy.bodies.find(b => b.door === d)!.id;
    writeFileSync(capLedger, [
      { at: capAt, do: 'giveup', body: bodyId('harness-child') },
      { at: capAt, do: 'harvest', body: bodyId('subagent') },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    const capStarts: BodyDoor[] = [];
    const capStops: string[] = [];
    const capBrains: string[] = [];
    const capDoor = (kind: BodyDoor): BodyDoorPort => ({
      async start(t) {
        capStarts.push(kind);
        if (kind === 'main-thread') return { refused: 'exclusive seat busy' };
        if (t.brain) capBrains.push(t.brain);
        return { run: `cap-${kind}-${capStarts.length}` };
      },
      async observe() { return { state: 'ended' }; },
      async stop(l) { capStops.push(l.run); },
    });
    const capWorld: ElanImplementWorld = {
      now: () => new Date(++capTime),
      board: () => ({ version: 'test', cells: [{ id: cell, status: 'yellow', updatedAt }] }),
      openPrs: () => new Map([[pr, { number: pr, head: capHead, branch: 'fixture' }]]),
      commitsSince: (n, from, to) => n === pr && from === base && to === pushed ? 1 : 0,
      weights: () => Object.fromEntries(policy.brainDoors.map(key => [key, 1])),
      doors: { 'main-thread': capDoor('main-thread'), 'harness-child': capDoor('harness-child'), subagent: capDoor('subagent') },
    };
    const capTick = async () => {
      const result = await runElanImplementTick(capRoot, actor, capWorld, policy);
      ctx.recorder?.event('supervise-body-cap', { lines: result.lines });
      assert.equal(result.status, 'ok', result.lines.join('\n'));
      return result.state;
    };
    assert.equal((await capTick()).leases.length, 0);
    const capFirst = (await capTick()).leases[0]!;
    assert.equal(capFirst.door, 'subagent');
    const capSecond = (await capTick()).leases[0]!;
    assert.equal(capSecond.door, 'subagent');
    assert.equal(new Set(capBrains).size, 2);
    const capLast = (await capTick()).leases[0];
    if (capLast?.door !== 'harness-child') {
      return simWorldFailure(`Expected harness-child after 2 failed subagent turns (max_failures_per_body=2), got ${capLast?.door ?? 'no lease'}`);
    }
    assert.deepEqual(capStarts, ['main-thread', 'subagent', 'subagent', 'harness-child']);
    capHead = pushed;
    const capDone = await capTick();
    assert.equal(capDone.leases.length, 0);
    assert.equal(capDone.closed[0]?.outcome, 'harvest');
    assert.deepEqual(capStops, [capFirst.run, capSecond.run, capLast.run]);
    const capRows = readFileSync(capLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(r => r.cell === cell);
    assert.equal(capRows.filter(r => r.do === 'relet-from' && r.why.includes('0 commits')).length, 2);
    assert.deepEqual(capRows.filter(r => r.do === 'harvest').map(r => [r.run, r.head, r.commits, r.leases]),
      [[capLast.run, pushed, 1, 3]]);

    // Verify a refused start occupies only a tried key and does not count toward max_failures_per_body.
    const refusedRoot = join(ctx.universeRoot, 'supervise-refused-not-failure');
    const refusedHome = implementHome(refusedRoot, actor);
    const refusedLedger = join(refusedHome, 'ledger.jsonl');
    let refusedHead = base;
    let refusedTime = capTime;
    mkdirSync(refusedHome, { recursive: true });
    const refusedAt = new Date(refusedTime).toISOString();
    writeFileSync(refusedLedger, [
      { at: refusedAt, do: 'giveup', body: bodyId('harness-child') },
      { at: refusedAt, do: 'harvest', body: bodyId('subagent') },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    const refusedStarts: string[] = [];
    let subagentAttempts = 0;
    const refusedDoor = (kind: BodyDoor): BodyDoorPort => ({
      async start(t) {
        refusedStarts.push(t.brain ? `${kind}:${t.brain}` : kind);
        if (kind === 'main-thread') return { refused: 'exclusive seat busy' };
        if (kind === 'subagent') {
          subagentAttempts++;
          if (subagentAttempts === 1) return { refused: 'brain busy' };
        }
        return { run: `ref-${kind}-${refusedStarts.length}` };
      },
      async observe() { return { state: 'ended' }; },
      async stop() {},
    });
    const refusedWorld: ElanImplementWorld = {
      now: () => new Date(++refusedTime),
      board: () => ({ version: 'test', cells: [{ id: cell, status: 'yellow', updatedAt }] }),
      openPrs: () => new Map([[pr, { number: pr, head: refusedHead, branch: 'fixture' }]]),
      commitsSince: (n, from, to) => n === pr && from === base && to === pushed ? 1 : 0,
      weights: () => Object.fromEntries(policy.brainDoors.map(key => [key, 1])),
      doors: { 'main-thread': refusedDoor('main-thread'), 'harness-child': refusedDoor('harness-child'), subagent: refusedDoor('subagent') },
    };
    const refusedTick = async () => {
      const result = await runElanImplementTick(refusedRoot, actor, refusedWorld, policy);
      ctx.recorder?.event('supervise-refused-not-failure', { lines: result.lines });
      assert.equal(result.status, 'ok', result.lines.join('\n'));
      return result.state;
    };
    assert.equal((await refusedTick()).leases.length, 0);
    assert.equal((await refusedTick()).leases.length, 0);
    const refusedSecond = (await refusedTick()).leases[0]!;
    assert.equal(refusedSecond.door, 'subagent');
    const refusedThird = (await refusedTick()).leases[0];
    if (refusedThird?.door !== 'subagent') {
      return simWorldFailure(`Expected subagent on next brain after 1 refused start and 1 failed run, got ${refusedThird?.door ?? 'no lease'}`);
    }
    refusedHead = pushed;
    const refusedDone = await refusedTick();
    assert.equal(refusedDone.closed[0]?.outcome, 'harvest');
    const refusedHarvestRows = readFileSync(refusedLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(r => r.cell === cell && r.do === 'harvest');
    assert.deepEqual(refusedHarvestRows.map(r => [r.run, r.head, r.commits, r.leases]), [[refusedThird.run, pushed, 1, 2]]);
    return { ok: true };
  },
}];
