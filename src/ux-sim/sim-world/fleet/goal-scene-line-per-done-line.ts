// GOAL-SCENE-LINE-PER-DONE-LINE: real goal authors and conductor ship, synthetic PRs only.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { buildRefillGoal, loadRefillPolicy } from '../../../kit/supply-refill/index.js';
import { liveDeps, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, registerManualShipBatch, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SCENE-LINE-PER-DONE-LINE', title: 'Implementation PRs carry a scene check for every done line',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const template = policy.templates.implement!;
    const cell = { id: 'TEST-CELL', title: 'Test', status: 'yellow', priority: 'P1', doneCriterion: 'first\nsecond' } as ChecklistItem;
    const goal = buildRefillGoal(cell, '0.4.25', { cell: cell.id, files: ['src/example.ts'], missing: [], confidence: 'high', why: 'synthetic' }, loadRefillPolicy()).goal;
    const dir = join(ctx.universeRoot, 'fleet-scene-harvest');
    const files: Record<number, string[] | null> = { 101: ['src/example.ts'], 102: ['src/example.ts', 'src/ux-sim/sim-world/fleet/example.ts'], 103: ['docs/example.md'], 104: null };
    const calls: string[] = [];
    const sceneGh = ((args: string[]) => {
      calls.push(args.join(' '));
      const pr = Number(/pulls\/(\d+)/.exec(args.at(-1)!)?.[1]);
      const names = files[pr];
      const data = args.includes('--paginate') ? [names?.map(filename => ({ filename }))] : { head: { sha: 'a'.repeat(40) }, changed_files: names?.length };
      return { ok: !!names, stdout: Buffer.from(JSON.stringify(data)), stderr: Buffer.alloc(0), exitCode: names ? 0 : 1 };
    }) as typeof runGhCliWithResult;
    const live = liveDeps({ input: { vars: { stateRoot: ctx.universeRoot, seatState: ctx.universeRoot } } } as Parameters<typeof liveDeps>[0], { policy, sceneGh });
    const ports = { scenePrFiles: live.ports.scenePrFiles, hosts: () => ['worker'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: [1, 2, 3, 4].map(n => ({ id: `G${n}`, state: 'done', summary: `CAPSULE_SHIP G${n} branch=fleet/scene-g${n} head=${'a'.repeat(40)}` })) }),
      shipToHq: ({ goalId }: { goalId: string }) => ({ ok: true, pr: 100 + Number(goalId.slice(1)), head: 'a'.repeat(40) }),
    } as unknown as ConductorPorts;
    const d = { ...live, dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: ctx.scenarioId };
    const registered = registerManualShipBatch(d, { id: 'b', host: 'worker', env: policy.ship.env, goals: [1, 2, 3, 4].map(n => ({ id: `G${n}`, title: `G${n}` })) });
    nodeHarvest(d);
    const shipped = await nodeShipRound(d);
    const initialCalls = [...calls];
    const goals = readLedger(d).goals;
    let sent: readonly BatchGoalRow[] = [];
    const placePorts = { ...ports, preemptible: () => false, accountPin: () => ({ account: null, why: 'synthetic' }),
      prView: () => ({ state: 'OPEN', isDraft: false, head: 'a'.repeat(40), branch: 'fleet/scene-g1', title: 'fleet: synthetic' }),
      launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => { sent = rows; return { ok: true, detail: 'launched' }; },
    } as unknown as ConductorPorts;
    const placement = nodePlace({ ...d, ports: placePorts });
    nodeHarvest(d);
    const after = readLedger(d).goals;
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    // An unrelated repair already owns the normal ID. It must finish before the scene continuation takes the same branch.
    const collisionDir = join(ctx.universeRoot, 'fleet-scene-collision');
    const collision = { ...d, dir: collisionDir, ports: { ...ports,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'COLLISION', state: 'done', summary: `CHILD_RESULT COLLISION pr=101 head=${'a'.repeat(40)}` }] }),
      prView: placePorts.prView,
    } as ConductorPorts };
    registerManualShipBatch(collision, { id: 'collision', host: 'worker', env: policy.ship.env, goals: [{ id: 'COLLISION', title: 'COLLISION' }] });
    const before = readLedger(collision);
    before.goals['LAND-REPAIR-101'] = { ...before.goals.COLLISION!, id: 'LAND-REPAIR-101', kind: 'land-repair', status: 'placed', title: 'existing repair' };
    writeFileSync(join(collisionDir, 'ledger.json'), JSON.stringify(before));
    nodeHarvest(collision);
    const waiting = readLedger(collision);
    const waited = !waiting.goals.COLLISION?.sceneFollowup;
    waiting.goals['LAND-REPAIR-101']!.status = 'done';
    writeFileSync(join(collisionDir, 'ledger.json'), JSON.stringify(waiting));
    nodeHarvest(collision);
    const retried = readLedger(collision);
    let collisionSent: readonly BatchGoalRow[] = [];
    const collisionPlace = nodePlace({ ...collision, ports: { ...placePorts,
      launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => { collisionSent = rows; return { ok: true, detail: 'launched' }; },
    } as ConductorPorts });
    nodeHarvest(collision);
    const collisionEvents = readFileSync(join(collisionDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const landedDir = join(ctx.universeRoot, 'fleet-scene-landed');
    let githubReads = 0;
    const landed = { ...d, dir: landedDir, ports: { hosts: () => [], preemptible: () => true,
      prView: () => { githubReads++; return { state: 'MERGED', head: 'a'.repeat(40) }; },
      scenePrFiles: () => { githubReads++; return null; },
    } as unknown as ConductorPorts };
    registerManualShipBatch(landed, { id: 'landed', host: 'worker', env: policy.ship.env, goals: [{ id: 'LANDED', title: 'LANDED' }] });
    const landedLedger = readLedger(landed);
    Object.assign(landedLedger.goals.LANDED!, { status: 'done', pr: 101, sceneReview: { pr: 101, head: 'a'.repeat(40), way: 'partial' } });
    landedLedger.goals['LAND-REPAIR-101'] = { ...landedLedger.goals.LANDED!, id: 'LAND-REPAIR-101', kind: 'land-repair', status: 'done' };
    landedLedger.batches.landed!.state = 'harvested';
    writeFileSync(join(landedDir, 'ledger.json'), JSON.stringify(landedLedger));
    nodeHarvest(landed);
    const closed = readLedger(landed).goals.LANDED?.sceneFollowup === 'pr-closed' && githubReads === 1;
    githubReads = 0;
    nodeHarvest(landed);
    const closedOnce = githubReads === 0;
    const checks = {
      closed, closedOnce,
      conductorGoal: ['same PR', 'already has a scene on main', 'one independent literal check for each done-when line', 'done-when line → scene check', 'remove the fix once'].every(x => template.includes(x)),
      refillGoal: ['같은 PR의 장면', '이미 main에 있으면', '완료 조건 줄마다', '완료 조건 줄 → 장면의 확인', '고침을 빼고'].every(x => goal.includes(x)),
      partial: goals.G1?.sceneReview?.way === 'partial' && goals.G1.sceneReview.pr === 101,
      followupSamePr: goals.G1?.sceneFollowup === 'LAND-REPAIR-101' && placement.outcome === 'placed' && sent.length === 1 && sent[0]?.pr === 101 && sent[0]?.goal.includes("add the lines that check this cell's done conditions to its scene") === true,
      once: after.G1?.sceneFollowup === 'LAND-REPAIR-101' && events.filter(e => e.kind === 'implementation-scene-requeued' && e.cell === 'G1').length === 1,
      scenePresent: goals.G2?.sceneReview?.way === 'complete' && !goals.G2.sceneFollowup,
      docsOnly: goals.G3?.sceneReview?.way === 'not-required',
      unread: goals.G4?.sceneReview?.way === 'unknown',
      notBlocked: registered && JSON.stringify(shipped.queued.sort()) === JSON.stringify([101, 102, 103, 104]),
      realCaller: initialCalls.length === 8 && initialCalls.filter(c => c.startsWith('api --paginate --slurp ')).length === 4,
      event: events.some(e => e.kind === 'implementation-scene' && e.cell === 'G1' && e.pr === 101 && e.way === 'partial'),
      collisionWait: waited && collisionEvents.some(e => e.kind === 'implementation-scene-requeue-wait' && e.cell === 'COLLISION'),
      collisionRetry: retried.goals['LAND-REPAIR-101']?.title === 'existing repair' && retried.goals.COLLISION?.sceneFollowup === 'LAND-REPAIR-101-SCENE-COLLISION' && collisionPlace.outcome === 'placed' && collisionSent.length === 1 && collisionSent[0]?.pr === 101,
      collisionOnce: collisionEvents.filter(e => e.kind === 'implementation-scene-requeued' && e.cell === 'COLLISION').length === 1,
    };
    ctx.recorder.event('scene-harvest.judgment', { synthetic: true, checks });
    const failures = Object.keys(checks).filter(k => !checks[k as keyof typeof checks]);
    return failures.length ? { ok: false as const, diff: failures.join(', ') } : { ok: true as const };
  },
}];
