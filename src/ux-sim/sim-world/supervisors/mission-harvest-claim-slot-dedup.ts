// MISSION-HARVEST-CLAIM-NO-SLOT ⊕ MISSION-HARVEST-OPEN-PR-DEDUP (0.4.18 P0 · 12-17 06:56 KST)
// S: a supervisor registers its mission with --claim and renews it while the mission's work rides a PR it opened by hand.
// C: three RTCU missions done 17h earlier, held only by that claim, filled 3 of msb1's 5 batch slots (8 verified goals · 0 placed);
//    and the claim could not lapse — the harvester would open a duplicate PR (#46957 #46958 #46965).
// Q: does an ended claimed mission still take a slot · does the harvester open a PR for work an open PR already carries?
// A: real conductor nodes (nodeHarvest · hostBatchRoom) over a synthetic ledger + ports: done-claim batches take no slot (room 3 of
//    5 with 2 live batches) · a running mission keeps its slot · a mission whose head is in an open PR naming its cell is linked to
//    that PR (0 new PRs) · a failed PR read holds the harvest · no candidate → the ship path as before.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { nodeRead, hostBatchRoom, ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const mid = (n: number): string => `11111111-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;

function world(root: string) {
  const dir = mkdtempSync(join(root, 'mh-slot-'));
  const missionHarvest = loadMissionHarvestPolicy();
  const policy = loadFleetConductorPolicy();
  return { dir, missionHarvest, policy, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const events = (dir: string): Array<Record<string, unknown>> => {
  try { return readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; }
};

/** Scene 1: the train host (cap 5) with 2 live conductor batches ⊕ 3 ended claimed missions ⊕ (optionally) 1 running claimed mission. */
export async function claimSlotScene(root: string, opts: { running?: boolean; resume?: boolean; empty?: boolean; failed?: boolean; relaunch?: boolean } = {}) {
  const facts = parse(readFileSync(join(import.meta.dir, '../../../../scenarios/ux-sim/night-train-world.yaml'), 'utf8'));
  const { name: host, cpu } = facts.hosts.find((h: { pools: string[] }) => h.pools.includes('train')) as { name: string; cpu: number };
  const w = world(root);
  try {
    const start = new Date('2026-12-16T04:10:00Z');
    const now = new Date('2026-12-16T21:54:00Z');
    const ids = opts.empty ? [] : [1, 2, 3, ...(opts.running ? [4] : [])];
    const register = (at: Date, missions = ids) => {
      for (const n of missions) {
        const r = registerSupervisorMission(w.dir, w.missionHarvest, {
          missionId: mid(n), host, cell: `SIM-SLOT-${n}`, version: '9.9.18', priority: 'P1', title: 'sim', branch: `OP/sim-slot-${n}`,
          checkout: `~/wt/sim-slot-${n}`, base: w.missionHarvest.base, seat: 'OP', claim: true,
        }, at);
        if (!r.ok) throw new Error(r.why);
      }
    };
    register(new Date(+now - 60_000));
    // two batches the conductor itself placed on the same host
    writeFileSync(ledgerPath({ dir: w.dir }), JSON.stringify({ goals: {}, pregates: {}, batches: opts.empty ? {} : {
      'fc-1': { id: 'fc-1', host, goals: ['G1'], at: start.toISOString(), state: 'placed', account: null },
      'fc-2': { id: 'fc-2', host, goals: ['G2'], at: start.toISOString(), state: 'placed', account: null },
    } }));
    let ships = 0;
    const ports = {
      hosts: () => [host], batchHost: () => ({ cpus: cpu, load1: 1, freeRamMb: 64000, totalRamMb: null }),
      boards: () => [], openPrs: () => [], throughput: () => ({ lands: null, target: null }),
      readMission: (_h: string, _b: string, id?: string) => {
        if (id === mid(4)) return { status: 'running' };
        if (opts.relaunch && id === mid(1)) return { status: 'failed', tried: [{
          body: Object.keys(w.missionHarvest.relaunch.swap)[0], class: 'other', why: 'no turns', items: 0, output: false,
        }] };
        return { status: opts.failed ? 'failed' : 'done', summary: 'committed' };
      },
      relaunchMission: () => ({ ok: true, id: mid(5) }),
      readBatch: () => null,
      shipToHq: () => { ships++; return { ok: false, detail: 'sim: no ship expected' }; },
      boardList: () => [], boardSet: () => true, evidenceAdd: () => true,
    } as unknown as ConductorPorts;
    const d = { dir: w.dir, ports, missionHarvest: w.missionHarvest, policy: w.policy, now, runId: 'sim-slot', pregateClock: () => 0 };
    // first tick adopts the inbox lines (batches placed · nothing read yet) → every adopted batch counts
    const adoptOnly = { ...d, ports: { ...ports, readMission: () => ({ unreachable: 'sim: first read' }) } as unknown as ConductorPorts };
    nodeHarvest(adoptOnly);
    const before = hostBatchRoom(d, readLedger(d), host).left;
    nodeHarvest(d);   // the mission status reads: 3 done (claim keeps the harvest) · 1 running
    const first = hostBatchRoom(d, readLedger(d), host);
    register(now); // renew the same claims and re-read the persisted ledger
    nodeHarvest(d);
    const repeated = hostBatchRoom(d, readLedger(d), host);
    // a supervisor resumes mission 1 outside the conductor (a reply) → it runs again and takes its slot again
    if (opts.resume) nodeHarvest({ ...d, ports: { ...ports, readMission: (_h: string, _b: string, id?: string) => (id === mid(1) || id === mid(4) ? { status: 'running' } : { status: 'done', summary: 'committed' }) } as unknown as ConductorPorts });
    if (opts.relaunch) {
      // Let only the failed mission's claim expire so the real harvester retries it.
      d.now = new Date(+now + (w.missionHarvest.claimMin + 1) * 60_000);
      register(d.now, [2, 3]);
      nodeHarvest(d);
      if (readLedger(d).batches['mission-' + mid(1)]?.missionId !== mid(5)) throw new Error('mission did not relaunch');
    }
    const l = readLedger(d);
    const room = hostBatchRoom(d, l, host);
    if (ships) throw new Error('a claimed mission was shipped');
    const ended = Object.values(l.batches).filter(b => b.adopted?.endedAt && b.state === 'placed').length;
    await nodeRead(d);
    const { capacity } = JSON.parse(readFileSync(join(w.dir, 'candidates.json'), 'utf8'));
    const busy = Array.from(String(capacity.why).matchAll(/ batch (\S+)/g), m => m[1]);
    return { host, before, after: room.left, cap: room.cap, placed: room.placed, ended, first, repeated, busy };
  } finally { w.done(); }
}

/** Scene 2: an unclaimed ended mission whose head is (or is not) in an open PR naming its cell. */
export async function openPrDedupScene(root: string, inPr: 'ancestor' | 'patch-id' | 'absent' | 'error' | 'no-candidate' | 'snapshot-error' | 'strict-missing'):
    Promise<{ ships: number; linked: number; unread: number; pr: number | null; status: string | undefined; evidence: string[] }> {
  const w = world(root);
  try {
    const now = new Date('2026-12-16T23:00:00Z');
    const r = registerSupervisorMission(w.dir, w.missionHarvest, {
      missionId: mid(7), host: 'worker-a', cell: 'SIM-DEDUP', version: '9.9.18', priority: 'P1', title: 'sim', branch: 'OP/sim-dedup.r3',
      checkout: '~/wt/sim-dedup.r3', base: w.missionHarvest.base, seat: 'OP', claim: false,
    }, new Date('2026-12-16T04:27:00Z'));
    if (!r.ok) throw new Error(r.why);
    let ships = 0;
    const evidence: string[] = [];
    const ports = {
      hosts: () => ['worker-a'], readBatch: () => null,
      readMission: () => ({ status: 'done', summary: 'committed' }),
      missionBranch: () => ({ ahead: 1, head: HEAD }), missionPushCheck: () => ({ ok: true }), mainSubjects: () => [], missionInMain: () => ({ landed: false, missing: 1 }),
      openPrForBranch: () => null,
      openPrs: () => inPr === 'strict-missing' ? [] : inPr === 'snapshot-error' ? (() => { throw new Error('sim: snapshot unreadable'); })() : inPr === 'no-candidate' ? [{ number: 46900, title: '[OP] p1 OTHER-CELL — x', state: 'OPEN' }]
        : [{ number: 46900, title: '[OP] p1 OTHER-CELL — x', state: 'OPEN' }, { number: 46946, title: '[OP] p1 SIM-DEDUP — by hand', body: '칸: SIM-DEDUP\n\nshipped by its supervisor', state: 'OPEN' }],
      // the live shape: the lenient openPrs falls back to [] while the harvest's strict read has no snapshot at all
      ...(inPr === 'strict-missing' ? { missionOpenPrs: () => { throw new Error('sim: source failed and no snapshot file'); } } : {}),
      missionInPr: (input: { pr: number }) => {
        if (input.pr !== 46946) throw new Error(`read a PR that does not name the cell: #${input.pr}`);
        if (inPr === 'error') return { error: 'sim: PR head fetch failed' };
        return inPr === 'absent' ? { landed: false, missing: 1 } : { landed: true, via: inPr, main: null, pr: null };
      },
      shipToHq: () => { ships++; return { ok: true, pr: 47999, head: HEAD, created: true } },
      prView: () => ({ state: 'OPEN', head: HEAD, isDraft: false, title: 'x', body: '' }),
      boardList: () => [], boardSet: () => true, evidenceAdd: (_v: string, _c: string, line: string) => { evidence.push(line); return true; },
    } as unknown as ConductorPorts;
    const d = { dir: w.dir, ports, missionHarvest: w.missionHarvest, policy: w.policy, now, runId: 'sim-dedup', pregateClock: () => 0 };
    nodeHarvest(d);
    await nodeShipRound(d);
    const g = readLedger(d).goals['SIM-DEDUP'];
    const ev = events(w.dir);
    return { ships, linked: ev.filter(e => e.kind === 'mission-harvest-linked').length, unread: ev.filter(e => e.kind === 'mission-harvest-unread').length,
      pr: g?.pr ?? null, status: g?.status, evidence };
  } finally { w.done(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-HARVEST-CLAIM-NO-SLOT',
  title: 'An ended mission held only by its claim takes no host batch slot',
  async run(ctx) {
    for (const [mode, opts, placed, ended] of [
      ['done', {}, 2, 3], ['empty', { empty: true }, 0, 0], ['failed', { failed: true }, 2, 3],
      ['running', { running: true }, 3, 3], ['resume', { resume: true }, 3, 2], ['relaunch', { relaunch: true }, 3, 2],
    ] as const) {
      const s = await claimSlotScene(ctx.universeRoot, opts);
      ctx.recorder.event('mission.harvest.claim-slot', { mode, ...s });
      const initial = mode === 'resume' || mode === 'relaunch' ? 2 : placed;
      const expectedBusy = mode === 'empty' ? [] : ['fc-1', 'fc-2'];
      if (mode === 'running' || mode === 'resume' || mode === 'relaunch') expectedBusy.push('mission-' + mid(mode === 'running' ? 4 : 1));
      if (s.cap !== 5 || s.before !== (mode === 'empty' ? 5 : 0) || s.ended !== ended ||
          [s.first, s.repeated].some(r => r.placed !== initial || r.left !== 5 - initial) ||
          s.placed !== placed || s.after !== 5 - placed || s.busy.sort().join() !== expectedBusy.sort().join()) {
        return { ok: false, reason: mode + ' claim occupancy', diff: JSON.stringify(s) };
      }
    }
    return { ok: true };
  },
}, {
  id: 'MISSION-HARVEST-OPEN-PR-DEDUP',
  title: 'A mission whose work rides an open PR is linked to it, never shipped again',
  async run(ctx) {
    for (const via of ['ancestor', 'patch-id'] as const) {
      const s = await openPrDedupScene(ctx.universeRoot, via);
      ctx.recorder.event('mission.harvest.dedup', { via, ...s });
      if (s.ships !== 0 || s.linked !== 1 || s.pr !== 46946 || s.status !== 'done' || s.evidence.length !== 1) return { ok: false, reason: `linked via ${via}`, diff: JSON.stringify(s) };
    }
    for (const mode of ['error', 'snapshot-error', 'strict-missing'] as const) {
      const err = await openPrDedupScene(ctx.universeRoot, mode);
      ctx.recorder.event('mission.harvest.dedup', { via: mode, ...err });
      if (err.ships !== 0 || err.linked !== 0 || err.unread !== 1 || err.status !== 'placed') return { ok: false, reason: `${mode}: a failed read holds`, diff: JSON.stringify(err) };
    }
    for (const mode of ['absent', 'no-candidate'] as const) {
      const s = await openPrDedupScene(ctx.universeRoot, mode);
      ctx.recorder.event('mission.harvest.dedup', { via: mode, ...s });
      if (s.ships !== 1 || s.linked !== 0) return { ok: false, reason: `${mode} ships as before`, diff: JSON.stringify(s) };
    }
    return { ok: true };
  },
}];
