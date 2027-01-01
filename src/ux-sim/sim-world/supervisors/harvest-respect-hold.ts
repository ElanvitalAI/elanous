import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { greenReceiptOf, ledgerPath, loadFleetConductorPolicy, missionLaneDropped, nodeHarvest, nodePass, nodePregate, prViewOf, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { queueDropFile } from '../../../land-graph/train/queue-drop.js';
import type { SimWorldScenario } from '../types.js';

export async function expiredHarvest(root: string, title: string, body: string, draft: boolean, drop?: string, mode?: 'release' | 'stacked' | 'undo' | 'existing' | 'legacy' | 'existing-stack' | 'old-lane' | 'old-ready' | 'old-stack') {
  const dir = mkdtempSync(join(root, 'respect-'));
  try {
    const pr = 46915;
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    const missionHarvest = loadMissionHarvestPolicy();
    const start = new Date('2026-12-16T00:00:00Z');
    const stacked = mode === 'stacked' || mode === 'undo' || mode === 'existing-stack' || mode === 'old-stack';
    // Persist the pre-upgrade row before the first harvest tick, independently of shipToHq.
    const oldLane = mode === 'old-lane' ? { priority: 'P1' }
      : mode === 'old-ready' ? { priority: 'P1', readiedByHarvest: true }
      : mode === 'old-stack' ? { priority: 'P1', stackedOn: 46914 } : undefined;
    if (oldLane) {
      writeFileSync(ledgerPath({ dir }), JSON.stringify({ pregates: {
        [pr]: { pr, cell: null, world: null, version: '9.9.18', state: 'queued', tried: [], requeues: 0, at: start.toISOString(), lane: oldLane },
      } }));
    }
    let legacyShips = 0;
    let parentState = 'OPEN';
    const reg = registerSupervisorMission(dir, missionHarvest, {
      missionId: '11111111-aaaa-4bbb-8ccc-000000000001', host: 'worker-a', cell: 'SIM-HOLD', version: '9.9.18',
      priority: 'P1', title: 'test', branch: 'OP/sim-hold', checkout: '~/wt/sim-hold', base: stacked ? 'origin/OP/parent' : missionHarvest.base, seat: 'OP', claim: true,
    }, start);
    if (!reg.ok) throw new Error(reg.why);
    const queue = join(dir, 'test.queue');
    if (drop) writeFileSync(queueDropFile(queue), JSON.stringify({ pr, head: drop, by: 'OP', why: 'test', at: start.toISOString() }) + '\n');
    const writes: string[] = [];
    let started = false;
    const ports = {
      hosts: () => ['worker-a'], readMission: () => ({ status: 'done', summary: 'committed' }),
      missionBranch: () => ({ ahead: 1, head }), missionPushCheck: () => ({ ok: true }), mainSubjects: () => [], missionInMain: () => ({ landed: false, missing: 1 }),
      openPrForBranch: () => 46914,
      shipToHq: (input: { draft: boolean }) => {
        if (input.draft !== stacked) throw new Error('wrong initial draft flag');
        if (oldLane) {
          legacyShips++;
          return { ok: true, pr, head };
        }
        // Old ship results omitted creation provenance even when the PR opened ready.
        if (mode === 'legacy') { draft = false; return { ok: true, pr, head }; }
        return { ok: true, pr, head, created: mode !== 'existing' && mode !== 'existing-stack' };
      },
      pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }),
      pregateStart: () => {
        started = true;
        const path = join(dir, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-worker-a`);
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, 'receipt.json'), JSON.stringify({ pr, head, host: 'worker-a', status: 'LIGHT_PASS_NOT_FULL_GATE' }));
        return { ok: true, detail: 'sim' };
      },
      pregatePoll: () => started ? { rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head }) } : null,
      prView: (number: number) => number === 46914 ? { state: parentState, head, isDraft: false } : prViewOf(JSON.stringify({ state: 'OPEN', headRefOid: head, title, body, isDraft: draft })),
      prReady: () => { draft = false; writes.push('ready'); return true; },
      greenReceipt: () => greenReceiptOf(dir, pr, head),
      laneDropped: missionLaneDropped(queue),
      laneAdd: (number: number, note: string) => { if (mode === 'undo') { writes.push('lane failed'); return false; } writes.push(`${number}|${note.split(' ')[0]}`); return true; },
      boardList: () => [], boardSet: () => true, evidenceAdd: () => true,
    } as unknown as ConductorPorts;
    const d = { dir, ports, missionHarvest, policy: loadFleetConductorPolicy(), now: new Date('2026-12-16T01:00:00Z'), runId: 'respect', pregateClock: () => 0 };
    nodeHarvest(d);
    await nodeShipRound(d);
    if (oldLane && legacyShips !== 1) throw new Error(`expected one legacy ship, saw ${legacyShips}`);
    nodePregate(d);
    nodePregate(d);
    if (readLedger(d).pregates[pr]?.state !== 'pass' || !ports.greenReceipt?.(pr, head)) throw new Error('missing GREEN pass');
    if (mode === 'legacy' || mode === 'old-ready') draft = true; // supervisor undo before the first pass
    await nodePass(d);
    if (stacked) {
      if (writes.length || readLedger(d).pregates[pr]?.lane?.stackedOn !== 46914) throw new Error('stack not held');
      parentState = 'MERGED';
      await nodePass(d);
      started = false;
      nodePregate(d);
      nodePregate(d);
      await nodePass(d);
      if (mode === 'undo') {
        // GitHub converted_to_draft after our successful ready, before the pending lane retry.
        draft = true;
        await nodePass(d);
        await nodePass(d);
      }
    }
    if (mode === 'release') {
      // Repeat the same hold, then remove only the marker. Both ticks must still leave the PR alone.
      await nodePass(d);
      title = 'work';
      await nodePass(d);
      if (writes.length) throw new Error('promoted before supervisor ready');
      draft = false;
      await nodePass(d);
      if (writes.join() !== '46915|p1') throw new Error('release did not queue once');
    }
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    return { writes, reasons: events.filter(e => e.kind === 'mission-harvest-held').map(e => e.why) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARVEST-RESPECT-HOLD',
  title: 'Supervisor holds survive mission claim expiry',
  async run(ctx) {
    const released = await expiredHarvest(ctx.universeRoot, 'work [hold]', '', true, undefined, 'release');
    if (released.reasons.join() !== '[hold] title,converted_to_draft') return { ok: false, reason: 'hold transitions', diff: JSON.stringify(released) };
    for (const mode of ['stacked', 'undo', 'existing', 'legacy', 'existing-stack', 'old-lane', 'old-ready', 'old-stack'] as const) {
      const observed = await expiredHarvest(ctx.universeRoot, 'work', '', mode !== 'old-ready', undefined, mode);
      const expected = mode === 'stacked' ? { writes: ['ready', '46915|p1'], reasons: [] }
        : mode === 'undo' ? { writes: ['ready', 'lane failed'], reasons: ['converted_to_draft'] }
        : mode === 'old-ready' ? { writes: [], reasons: ['converted_to_draft'] }
        : { writes: [], reasons: ['draft-without-harvest-ready-record'] };
      ctx.recorder.event('mission.harvest.hold', { mode, observed, expected });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) return { ok: false, reason: mode, diff: JSON.stringify({ observed, expected }) };
    }
    const cases = [
      ['work [hold]', '', true, undefined, '[hold] title'],
      ['[HOLD] work', '', false, undefined, '[hold] title'],
      ['work', 'wait [hold]\r\nnotes', false, undefined, '[hold] body'],
      ['work', '', true, undefined, 'converted_to_draft'],
      ['work', '', false, 'abcdef123456', 'dropped'],
      ['work', 'ok\n[hold]', false, '111111111111', null],
    ] as const;
    for (const [title, body, draft, drop, why] of cases) {
      const observed = await expiredHarvest(ctx.universeRoot, title, body, draft, drop);
      const expected = why ? { writes: [], reasons: [why] } : { writes: ['46915|p1'], reasons: [] };
      ctx.recorder.event('mission.harvest.hold', { title, body, draft, drop, observed, expected });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return { ok: false, reason: why ?? 'ready GREEN', diff: JSON.stringify({ observed, expected }) };
      }
    }
    return { ok: true };
  },
}];
