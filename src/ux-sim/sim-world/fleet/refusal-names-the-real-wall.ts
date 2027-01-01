// REFUSAL-NAMES-THE-REAL-WALL — a hold names the wall that really stopped the goal:
// brain-wait when brains are the wall (and no server is asked for), host-room when servers are the wall
// (and servers are asked for exactly once), and with server room but a full first kind of brain the goal
// starts on the next allowed brain in the same round. Real place node; synthetic host, brain door and relay seat facts.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import type { SimWorldScenario } from '../types.js';

type Knobs = { seats: number; codex: number; claude: number; room: boolean; hosts?: string[]; installed?: string[]; held?: string[]; roomByHost?: Record<string, number> };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REFUSAL-NAMES-THE-REAL-WALL',
  title: 'A hold names the wall that really stopped the goal: brain-wait for brains (no server ask), host-room for servers (asked once), the next allowed brain in the same round, the front goal takes the last seat, one body per goal',
  async run(ctx) {
    const p = loadFleetConductorPolicy();
    const now = new Date('2026-12-26T12:00:00Z');
    const mk = (name: string) => { const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true }); return dir; };
    const goal = (id: string, waitedMin: number, extra: Partial<GoalRow> = {}): GoalRow => ({ id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: new Date(+now - waitedMin * 60_000).toISOString(), triedHosts: [], goal: `Edit ${id}.`, ...extra } as GoalRow);
    const seed = (dir: string, goals: GoalRow[]) => {
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    };
    const drive = (name: string, k: Knobs, goals: GoalRow[]) => {
      const dir = mk(name); seed(dir, goals);
      // DSP names the goals in front order (FLEET-PLACES-BY-THE-DSP-LINE); the fresh line keeps them front for this drive.
      const dsp = join(dirname(dir), 'dsp'); mkdirSync(dsp, { recursive: true });
      writeFileSync(join(dsp, 'fleet-line.json'), JSON.stringify({ contract: 'fleet-line@1', at: now.toISOString(), until: new Date(+now + 2 * 3_600_000).toISOString(), by: 'DSP', front: goals.map(g => ({ id: g.id, rule: 'longest-wait' })), rules: [] }));
      // A person-held goal is goal-holds.json (GOAL_HOLDS_FILE): it keeps the goal out of the mission line until its release condition.
      if (k.held) writeFileSync(join(dir, 'goal-holds.json'), JSON.stringify({ holds: k.held.map(id => ({ id: `person-holds-${id}`, cell: id, why: 'a person asked to hold the front goal', owner: 'the person', createdAt: new Date(+now - 5 * 60_000).toISOString(), expiresAt: new Date(+now + 2 * 3_600_000).toISOString(), release: { kind: 'at', at: new Date(+now + 2 * 3_600_000).toISOString() } })) }));
      const launched: string[] = [], asked: string[] = [], resolved: string[] = [];
      const asks: { extra: number; why: string; until: string }[] = [];
      const w = { seats: k.seats, codex: k.codex, claude: k.claude };
      const never = (): never => { throw new Error('unexpected port'); };
      const ports: ConductorPorts = {
        boards: never, throughput: never, boardList: never, boardSet: never, brain: never, readBatch: never,
        pregateStart: never, pregatePoll: never, prView: never, prReady: never, accountPin: never, launch: never,
        hosts: () => k.hosts ?? ['host-1', 'host-2'],
        missionAvailable: () => ({ door: 'native', why: 'sim' }),
        relaySeats: () => ({ policy: { ...RELAY_OFF, enabled: true, order: ['codex', 'claude'], backends: { codex: { id: 'codex', route: 'codex', payer: 'codex', enabled: true, maxSessions: w.codex }, claude: { id: 'claude', route: 'claude', payer: 'claude', enabled: true, maxSessions: w.claude } } }, errors: [] }),
        missionBrain: (ask: { host: string; agent?: string; named?: boolean; avoid?: readonly string[] }, relay: (host: string, backend?: string) => { why?: string; url?: string }) => {
          asked.push(`${ask.host}:${ask.agent ?? ''}:${(ask.avoid ?? []).join('|')}`);
          const whys: string[] = [];
          for (const backend of ['codex', 'claude'] as const) {
            if (ask.avoid?.includes(backend)) continue;
            const answer = relay(ask.host, backend);
            if (answer.why) { whys.push(answer.why); continue; }
            resolved.push(backend);
            return { door: 'native', agent: backend, route: backend, payer: backend, model: null, account: null, pace: null, why: 'sim' };
          }
          return { wait: `no mission brain: ${whys.join(' · ')}` };
        },
        relayDoor: () => ({ door: 'relay', why: 'sim' }), prepareRelayMission: () => ({ ok: true, url: 'http://relay.invalid' }),
        launchMission: (host: string, _id: string, text: string) => { launched.push(`${host}:${text}`); return { ok: true, id: 'sim' }; },
        ...(k.room ? { resourceRoom: (host: string) => (k.roomByHost ? { cap: 64, left: k.roomByHost[host] ?? 0, slots: k.roomByHost[host] ?? 0 } : { cap: 64, left: w.seats, slots: w.seats }) } : {}),
        ...(k.installed ? { batchHost: (host: string) => ({ hostname: host, totalRamMb: 64, freeRamMb: 64, cpus: 4, measuredAt: new Date(+now - 2 * 3_600_000).toISOString() }), measureLoad: (host: string) => k.installed!.includes(host) } : {}),
        capacityAskRead: () => (asks.length ? { extra: asks[0]!.extra } : null),
        capacityAskWrite: (ask: { extra: number; why: string; until: string }) => { asks.push(ask); return true; },
        mail: () => true,
      };
      const d = { now, dir, runId: 'sim', ports, policy: { ...p, yield: { ...p.yield, explorationShare: 0, capsuleShare: 0, forcedCapsule: false } } };
      return { dir, d, w, launched, asked, resolved, asks, tick: () => nodePlace(d) };
    };
    const bodies = (dir: string, id: string) => Object.values(readLedger({ dir }).batches).filter(b => (b.goals ?? []).includes(id));

    // C1 — a server has room and every brain of the first kind is full: the goal starts on the next allowed brain in the same round.
    const c1 = drive('c1-next-brain', { seats: 5, codex: 0, claude: 5, room: true }, [goal('G-front', 30)]);
    c1.tick();
    assert(c1.launched.length === 1, `C1 same-round start: launched ${JSON.stringify(c1.launched)}`);
    assert(c1.launched[0]!.includes('G-front'), 'C1 the goal itself starts');
    assert(c1.resolved.includes('claude'), 'C1 the next allowed brain is asked in the same round');
    const c1ledger = readLedger({ dir: c1.dir });
    assert(!c1ledger.goals['G-front']!.brainWait, 'C1 no brain wait when an allowed brain is free');
    assert(Object.values(c1ledger.batches).some(b => b.brain?.route === 'claude'), 'C1 the body runs on the next allowed brain');

    // E4 — two rounds overlap: one body for one goal.
    c1.tick();
    assert(bodies(c1.dir, 'G-front').length === 1, 'E4 one body per goal across overlapping rounds');
    assert(c1.launched.filter(t => t.includes('G-front')).length === 1, 'E4 the goal is not launched twice');

    // C2 — no allowed brain is free: the code is brain-wait with its reason and no server is asked for.
    const c2 = drive('c2-brain-wait', { seats: 5, codex: 0, claude: 0, room: true }, [goal('G-front', 30)]);
    const c2first = c2.tick();
    assert(c2.launched.length === 0, 'C2 nothing starts');
    const c2holds = c2first.holds;
    assert(Array.isArray(c2holds), 'C2 placement returned no hold details');
    assert(c2holds.some((h: unknown) => typeof h === 'object' && h !== null && 'code' in h && h.code === 'brain-wait'), `C2 holds include brain-wait: ${JSON.stringify(c2holds)}`);
    const c2goal = readLedger({ dir: c2.dir }).goals['G-front']!;
    assert(c2goal.wait?.code === 'brain-wait', `C2 goal wait code is brain-wait: ${JSON.stringify(c2goal.wait)}`);
    assert(c2goal.brainWait?.why.includes('relay seats codex 0/0'), `C2 brain-wait with its reason: ${c2goal.brainWait?.why}`);
    assert(c2.asks.length === 0, `C2 no server is asked for when brains are the wall (saw ${c2.asks.length})`);

    // C3 — every server is full: the code stays host-room and servers are asked for once.
    const c3 = drive('c3-host-room', { seats: 0, codex: 5, claude: 5, room: true }, [goal('G-front', 90)]);
    const c3first = c3.tick();
    c3.tick(); c3.tick();
    assert(c3.launched.length === 0, 'C3 nothing starts without a server');
    assert.equal(c3.asks.length, 0, `C3 no ask while the streak is short, saw ${JSON.stringify(c3.asks)}`);
    assert.equal(c3.asks.slice().length, 0, `C3 no ask while the streak is short, saw ${JSON.stringify(c3.asks)}`);
    c3.tick();
    assert.equal(c3.asks.length, 1, `C3 servers are asked for once, saw ${c3.asks.length}: ${JSON.stringify(c3.asks)}`);
    assert(c3.asks.slice().length === 1, `C3 servers are asked for once, saw ${c3.asks.length}: ${JSON.stringify(c3.asks)}`);
    c3.tick();
    assert.equal(c3.asks.length, 1, `C3 the ask is not repeated, saw ${JSON.stringify(c3.asks)}`);
    const c3holds = c3first.holds;
    assert(Array.isArray(c3holds), 'C3 placement returned no hold details');
    assert(c3holds.some((h: unknown) => typeof h === 'object' && h !== null && 'code' in h && h.code === 'host-room'), 'C3 the code is host-room');
    assert(c3.asks.length === 1, `C3 the ask is not repeated, saw ${JSON.stringify(c3.asks)}`);
    assert(Array.isArray(c3first.holds), 'C3 holds are reported');
    assert(Array.isArray(c3first.holds), 'C3 placement reports its holds');
    assert(c3first.holds.some((h: unknown) => typeof h === 'object' && h !== null && 'code' in h && h.code === 'host-room'), 'C3 the code is host-room');
    assert(c3first.holds.some((h: { code: string }) => h.code === 'host-room'), 'C3 the code is host-room');
    assert(!readLedger({ dir: c3.dir }).goals['G-front']!.brainWait, 'C3 brains are not the wall');

    // C4 — the last mission seat goes to the front goal, not to one behind it.
    const c4 = drive('c4-front-goal', { seats: 1, codex: 5, claude: 5, room: true, hosts: ['host-1'] }, [goal('G-front', 60), goal('G-back', 1)]);
    c4.tick();
    assert(c4.launched.length === 1 && c4.launched[0]!.includes('G-front'), `C4 the last seat goes to the front goal: ${JSON.stringify(c4.launched)}`);

    // E1 — a brain becomes free in the middle of the round: the next tick starts it.
    const e1 = drive('e1-brain-frees', { seats: 5, codex: 0, claude: 0, room: true }, [goal('G-front', 30)]);
    e1.tick();
    assert(e1.launched.length === 0, 'E1 nothing starts while every brain is full');
    e1.w.claude = 5; e1.tick();
    assert(e1.launched.length > 0, 'E1 a freed brain starts the goal on the next tick');

    // E3 — the front goal is held by a person: it stays held and takes no seat.
    const e3 = drive('e3-person-hold', { seats: 1, codex: 5, claude: 5, room: true, hosts: ['host-1'], held: ['G-front'] }, [
      goal('G-front', 60),
      goal('G-back', 1),
    ]);
    e3.tick();
    assert(e3.launched.length === 1 && e3.launched[0]!.includes('G-back'), `E3 the seat goes past the held goal: ${JSON.stringify(e3.launched)}`);
    assert(readLedger({ dir: e3.dir }).goals['G-front']!.wait?.code === 'goal-hold', 'E3 the person-held goal stays held');

    // E2 — half the servers do not answer: their reason is not known, never full.
    const e2 = drive('e2-not-known', { seats: 0, roomByHost: { 'h-0': 0, 'h-1': 0, 'h-2': 2, 'h-3': 2 }, codex: 5, claude: 5, room: true, hosts: ['h-0', 'h-1', 'h-2', 'h-3'], installed: ['h-0', 'h-1'] }, [goal('G-front', 90)]);
    e2.tick();
    const e2events = readFileSync(join(e2.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind?: string; host?: string; answered?: boolean });
    const silent = e2events.filter(e => e.kind === 'load-read' && e.answered === false);
    assert(silent.length === 2 && silent.every(e => ['h-2', 'h-3'].includes(e.host ?? '')), `E2 a silent server is named as not answering: ${JSON.stringify(silent)}`);
    const e2wait = readLedger({ dir: e2.dir }).goals['G-front']!.wait;
    assert(!!e2wait && !e2wait.why.includes('full'), `E2 a silent server is never called full: ${JSON.stringify(e2wait)}`);
    const e2tick = e2events.find(e => e.kind === 'place-tick') as { hosts?: Record<string, string> } | undefined;
    assert(!!e2tick?.hosts, 'E2 place-tick reports per-host reasons');
    for (const h of ['h-2', 'h-3']) {
      assert(e2tick!.hosts![h] === 'the host did not answer the load question', `E2 silent server ${h} reason is unanswered: ${JSON.stringify(e2tick!.hosts)}`);
    }
    const e2reasons = JSON.parse(readFileSync(join(e2.dir, 'empty-seat-reasons.json'), 'utf8')) as { hosts?: Record<string, string> };
    for (const h of ['h-2', 'h-3']) {
      assert(e2reasons.hosts?.[h] === 'the host did not answer the load question', `E2 empty-seat-reasons names ${h} as not answering: ${JSON.stringify(e2reasons.hosts)}`);
    }
    assert(e2.launched.length === 0, 'E2 nothing starts on silent servers');

    ctx.recorder.event('refusal-names-the-real-wall', { c1: 'started on claude in the same round', c2: 'brain-wait, no server ask', c3: 'host-room, asked once', c4: 'front goal took the last seat', e1: 'freed brain started the next tick', e2: 'silent servers are not known, never full', e3: 'person-held goal took no seat', e4: 'one body for one goal' });
    return { ok: true };
  },
}];
