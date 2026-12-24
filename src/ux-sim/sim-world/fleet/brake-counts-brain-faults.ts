// BRAKE-COUNTS-BRAIN-FAULTS. S: in the night of 12-24 runs without a result came five and more in a row (once 14), and each time every server was held
// back to 12 missions of the one subscription that was left. Their words: work left undone, the turn limit, a file of the server, a refused push.
// Q: when is it the brain? A: when it gave no answer. The shipped causes, brain door, ledger form and count of running goals decide here.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { nodePlace, readLedger, runningInBody } from '../../../kit/fleet-conductor/graph-nodes.js';
import { BrainDoor, type DoorIo } from '../../../kit/brain-door/live.js';
import type { BrainCandidate, DoorFacts } from '../../../kit/brain-door/door.js';
import type { BrainFact } from '../../../kit/brain-door/ledger.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { rig } from './spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const NIGHT = ['Error: agent exited with code 1: gave up with work left: C1: scene supervisors/X is missing', 'Error: agent exited with code 1: max turns',
  'Error: agent exited with code 1: Error: Failed to write last message file "[internal output]"\n\nCaused by:\n    output path was replaced',
  'Added the scene. The new files remain uncommitted in the worktree.', 'The commit remains unpushed: the earlier push hook refused on two type errors'];
const SILENT = 'mission ended without a verified final reply';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAKE-COUNTS-BRAIN-FAULTS',
  title: 'Only a brain that gave no answer is held back, and on one server only there',
  run(ctx) {
    const causes = loadCausePolicy(), start = Date.parse('2026-12-24T04:00:00Z');
    const terra: BrainCandidate = { id: 'terra', provider: 'codex', family: 'gpt', context: 1_000_000, accounts: ['w'], billing: 'subscription', model: 'terra', signin: null, probed: true };
    const night = (name: string) => {
      let now = start;
      mkdirSync(ctx.universeRoot!, { recursive: true });
      const ledger = join(ctx.universeRoot!, `${name}.jsonl`); writeFileSync(ledger, '');
      const facts: Omit<DoorFacts, 'book'> = { curvePolicy: null, caps: {}, defaultCapPct: 95, pace: {}, usage: [{ provider: 'codex', account: 'w', usedPercent: 40, status: 'ok' }] };
      const door = new BrainDoor({ ledgerPath: ledger, now: () => now, append: (f: BrainFact) => { appendFileSync(ledger, `${JSON.stringify(f)}\n`); }, buildFacts: () => ({ ...facts, routerUses: {}, routerRoutes: {} }), gradeSteps: () => [] } as unknown as DoorIo);
      const end = (host: string, reason: string | null) => { now += 60_000; door.worked({ host, candidate: { id: 'mission:codex', provider: 'codex' }, work: 'implement', consumer: 'sim',
        result: reason === null ? { ok: true } : { ok: false, error: reason }, ...(reason === null ? {} : { cause: causeOf({ class: 'agent-fail', reason }, causes).cause }) }); };
      // 21 missions on seven servers, as at 13:24
      const batches = Array.from({ length: 21 }, (_, i) => ({ state: 'placed' as const, host: `s${i % 7}`, brain: { payer: 'codex' }, executionPath: 'mission' as const, goals: [`G${i}`] })) as unknown as Parameters<typeof runningInBody>[0];
      const open = (host: string) => door.ask({ role: 'implement', host, candidates: [terra], needs: { work: 'implement', body: 'mission' }, inBody: runningInBody(batches, 'mission'), admit: () => null }).ok;
      return { end, door, batches, servers: () => Array.from({ length: 7 }, (_, i) => `s${i}`).filter(open) };
    };
    const ALL = ['s0', 's1', 's2', 's3', 's4', 's5', 's6'];
    // C1 fourteen in a row that the goal or the server ended
    const a = night('a'); a.end('s0', null); for (let i = 0; i < 14; i++) a.end(`s${i % 7}`, NIGHT[i % NIGHT.length]!);
    assert.deepEqual(a.servers(), ALL);
    // C2 no answer five times on one server closes that one · results elsewhere do not open it · one of its own does
    const b = night('b'); for (let i = 0; i < 4; i++) { b.end('s3', SILENT); assert.deepEqual(b.servers(), ALL); }
    b.end('s3', SILENT);
    assert.deepEqual(b.servers(), ALL.filter(h => h !== 's3')); b.end('s1', null); assert.deepEqual(b.servers(), ALL.filter(h => h !== 's3')); b.end('s3', null); assert.deepEqual(b.servers(), ALL);
    // E1 no answer on five servers is the brain: no new mission above the number for a brain that is alone, until one result
    const c = night('c'); for (const h of ALL.slice(0, 5)) c.end(h, SILENT);
    assert.deepEqual(c.servers(), []); c.end('s6', null); assert.deepEqual(c.servers(), ALL);
    // C3 the brake is about new work only: a pass of the conductor starts nothing and leaves the 21 running missions as they were; after one result it starts one
    const e = night('e'); for (const h of ALL.slice(0, 5)) e.end(h, SILENT);
    let started = 0; const at = new Date(start), id = (b: { host: string }, i: number) => `run-${i}-${b.host}`;
    const c3 = rig(join(ctx.universeRoot!, 'fleet-conductor'), 'G-NEW', () => false, { hosts: () => ['hand-new'], missionAvailable: () => ({ door: 'native', why: 'sim' }), readMission: () => ({ status: 'running', id: 'sim' }),
      missionBrain: (q, relay) => missionBrainFor(e.door, { backends: [{ id: 'codex', provider: 'codex' }], hqHost: 'hq', probe: (_h, agent) => agent === 'codex' ? null : 'no login here', relay }, q), launchMission: () => { started++; return { ok: true, id: 'sim' }; } });
    writeFileSync(join(c3.dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    const file = join(c3.dir, 'ledger.json'), l = JSON.parse(readFileSync(file, 'utf8'));
    l.batches = Object.fromEntries(e.batches.map((b, i) => [id(b, i), { ...b, id: id(b, i), at: at.toISOString(), account: null, missionId: `m${i}`, missionDoor: 'native', hostClass: 'local' }])); writeFileSync(file, JSON.stringify(l));
    const pass = () => { nodePlace(c3.d(at)); const now = readLedger(c3.d(at)).batches; return { kept: Object.fromEntries(Object.keys(l.batches).map(k => [k, now[k]])), started }; };
    const same = (n: number) => { const r = pass(), said = readFileSync(join(c3.dir, 'events.jsonl'), 'utf8').trim().split('\n').at(-1)!.slice(0, 900); assert.deepEqual(r, { kept: l.batches, started: n }, `${n} new and all 21 running wanted, ${r.started} started: ${said}`); };
    same(0); e.end('s6', null); same(1);
    ctx.recorder.event('brake', { servers: ALL.length });
    return Promise.resolve({ ok: true });
  },
}];
