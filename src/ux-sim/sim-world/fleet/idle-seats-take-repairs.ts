// IDLE-SEATS-TAKE-REPAIRS — 12-23 07:57Z: three bodies started, 214 repairs waited behind «the repair share of this tick», and 79 goals waited
// because the pass had used its 90 s: one host took 12 of them to say what it has installed. A share divides seats that several kinds of work
// want; it must not leave a seat empty. And the silence of one host must not cost the others their turn.
// Real: the placement node with the shipped policy, the launch door and its script, the version question. Given: the hosts, and an `ssh` that
// runs the command in this folder.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostRouteReady, liveDeps, loadFleetConductorPolicy, nodePlace, readLedger, versionsBeforeTurn, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { shellQuote } from '../../../kit/fleet-conductor/index.js';
import { loadLlmCatalog } from '../../../kit/resource-facts/llm-catalog.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** What HQ sends along. Given, because the checkout of a check server can be far from its own main. */
const UNIVERSE = { stamp: { kind: 'test' as const, headSha: 'a'.repeat(40), baseSha: 'a'.repeat(40), patchHash: null, patchBytes: 0, configDirId: 'scene', stateRootName: 'rtu-test-scene' }, patch: null };
const T0 = Date.parse('2026-12-23T08:00:00Z'), SHARE = 2;
/** Six hosts with one seat each, `repairs` repairs that wait, a share of two, and `cells` ordinary goals. */
function world(root: string, repairs: number, cells: number, lendMax?: number) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'), policy = loadFleetConductorPolicy(), rule = policy.board.kinds.find(k => k.repairsPr)!; mkdirSync(dir, { recursive: true });
  const store = OpsValueStore.open(root)!; try { store.set('repair-stage.yaml#k_max', SHARE, 'OP', 'scene', null, new Date(T0).toISOString()); if (lendMax !== undefined) store.set('repair-stage.yaml#lend_max', lendMax, 'OP', 'scene', null, new Date(T0).toISOString()); } finally { store.close(); }
  const goal = (id: string, kind: string): GoalRow => ({ id, title: id, kind, priority: 'P0', version: 'sim', world: 'land', route: 'goal', goal: `Do ${id}`, why: '', done: '', status: 'verified', at: new Date(T0).toISOString(), attempts: 0, triedHosts: [] });
  const goals: Ledger['goals'] = {}, hosts = Array.from({ length: 6 }, (_, i) => `worker-${i + 1}`), launched: { host: string; repair: boolean }[] = [];
  for (let i = 1; i <= repairs; i++) goals[rule.prefix + i] = goal(rule.prefix + i, rule.kind);
  const addCells = (n: number, tag: string) => { for (let i = 1; i <= n; i++) goals[`CELL-${tag}${i}`] = goal(`CELL-${tag}${i}`, 'implement'); };
  addCells(cells, 'A');
  const save = (l: Ledger) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l)); save({ goals, batches: {}, pregates: {} });
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'scene', limited: {}, paths: { local: { [rule.kind]: 'mission', implement: 'mission' }, spot: {} } }));
  const ports = { hosts: () => hosts, missionAvailable: () => ({ door: 'native', why: 'scene' }),
    launchMission: (host: string, batch: string, _goal: string, _m: unknown, pr?: number) => { launched.push({ host, repair: !!pr }); return { ok: true, id: batch }; },
    prView: (pr: number) => ({ state: 'OPEN', isDraft: false, title: 'fleet: repair', branch: `fleet/${pr}`, labels: [], head: pr.toString(16).padStart(40, '0') }) } as unknown as ConductorPorts;
  const d = (min = 0): ConductorDeps => ({ dir, now: new Date(T0 + min * 60_000), runId: 'scene', ports, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 }, placement: { ...policy.placement, hostBatchesMax: 1 } } });
  const tick = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Record<string, any>).filter(e => e.kind === 'place-tick').at(-1)!;
  return { d, hosts, ports, launched, save, goal, tick, count: () => ({ repairs: launched.filter(x => x.repair).length, cells: launched.filter(x => !x.repair).length }) };
}
const say = (x: unknown) => JSON.stringify(x);
const CASES: Record<string, { title: string; run(root: string): unknown }> = {
  'ONLY-REPAIRS': { title: 'Nothing but repairs waits: they fill every seat, and the tick says how many were lent', run: root => {
    const w = world(root, 9, 0); nodePlace(w.d()); const t = w.tick();
    const share = (t.holds ?? []).some((h: { code: string }) => h.code === 'repair-share');
    return (say(w.count()) === say({ repairs: 6, cells: 0 }) && t.repair.lent === 4 && !share && t.placeableRepairs === 0) || { got: w.count(), t }; } },
  'LENDING-OFF': { title: 'Lending is turned off or limited by one value in the ledger, and the share stays as it is', run: root => {
    const off = world(join(root, 'off'), 9, 0, 0), one = world(join(root, 'one'), 9, 0, 1); nodePlace(off.d()); nodePlace(one.d());
    return (off.count().repairs === SHARE && one.count().repairs === SHARE + 1) || { off: off.count(), one: one.count() }; } },
  'MIXED': { title: 'Other work wants the seats too: repairs keep to their share', run: root => {
    const w = world(root, 9, 9); nodePlace(w.d()); const t = w.tick();
    return (say(w.count()) === say({ repairs: SHARE, cells: 4 }) && t.repair.lent === undefined) || { got: w.count(), t }; } },
  'SHARE-COMES-BACK': { title: 'After a lent tick new work takes the freed seats, and no repair is added while repairs are over their share', run: root => {
    const w = world(root, 12, 0); nodePlace(w.d());
    const l = readLedger(w.d(1)); let freed = 0;
    for (const b of Object.values(l.batches)) if (freed < 3) { freed++; b.state = 'harvested'; for (const id of b.goals) l.goals[id]!.status = 'done'; }
    for (let i = 1; i <= 5; i++) l.goals[`CELL-B${i}`] = w.goal(`CELL-B${i}`, 'implement');
    w.save(l); w.launched.length = 0; nodePlace(w.d(5));
    return say(w.count()) === say({ repairs: 0, cells: 3 }) || { got: w.count(), t: w.tick() }; } },
  'SILENT-HOST-LAST': { title: 'A host that did not say what it has installed is offered work after the others, and is not asked while they wait', run: async root => {
    const w = world(root, 0, 6), order: string[] = [], quiet = w.hosts[0]!; canaryLedger(root).close();
    w.ports.launchMission = ((host: string, batch: string) => { order.push(host); return { ok: true, id: batch }; }) as never;
    w.ports.installedVersions = ((host: string) => { order.push(`asked ${host}`); return null; }) as never;
    w.ports.installedVersionsAhead = async host => host === quiet ? undefined : null;
    nodePlace(await versionsBeforeTurn(w.d()));
    return (order.length === 7 && order.at(-2) === `asked ${quiet}` && order.at(-1) === quiet) || order; } },
  'ASKS-ONCE': { title: 'A pass asks a host for its room once and again after each start, so a seat another program took meanwhile is seen', run: root => {
    const w = world(root, 0, 12), asked: string[] = [], twice: string[] = []; const doors: string[] = []; let taken = false, again = 0;
    const from = w.d(), at = { ...from, policy: { ...from.policy, placement: { ...from.policy.placement, hostBatchesMax: 9 } } };
    w.ports.resourceRoom = ((...q: unknown[]) => { const k = say(q); if (asked.includes(k)) twice.push(k); asked.push(k);
      const left = Math.max(0, (taken && q[0] === w.hosts[1] ? 0 : 2) - Number(q[1])); return { cap: 2, left, slots: 2, ...(left ? {} : { why: 'batch cap' }) }; }) as never;
    // each question about room asks for the door first: 12-23 12:38Z it read the facts of every server about 700 times in one pass
    w.ports.missionAvailable = ((h: string) => { if (doors.includes(h)) again++; doors.push(h); return { door: 'native', why: 'scene' }; }) as never;
    const start = w.ports.launchMission!; w.ports.launchMission = ((...a: Parameters<typeof start>) => { asked.length = doors.length = 0; taken ||= a[0] === w.hosts[0]; return start(...a); }) as never;
    nodePlace(at); const on = w.hosts.map(h => w.launched.filter(x => x.host === h).length), t = w.tick();
    return (say(on) === say([2, 0, 2, 2, 2, 2]) && twice.length === 0 && again === 0 && t.asks?.roomRead > 0 && t.asks.roomRead < t.asks.resourceRoom) || { on, again, asks: t.asks, twice: twice.slice(0, 3), n: twice.length, t }; } },
  'ROOM-READ-ONCE': { title: 'A pass reads the facts of the hosts once for all its starts; what it placed itself and what another program placed since are counted on top', run: root => {
    const w = world(root, 0, 12), desk = new Set<string>(); let reads = 0;
    // As the live reading: the machine as it was once, minus the bodies the question names, minus what the desk's list says now.
    const reader = () => { reads++; return (h: string, n: number) => { const left = n || desk.has(h) ? 0 : 1; return { cap: left, left, slots: left, ...(left ? {} : { why: 'batch cap' }) }; }; };
    Object.assign(w.ports, { roomReader: reader, resourceRoom: () => { throw new Error('a reading for one question'); } });
    // another program takes the last host's seat while this pass runs
    const start = w.ports.launchMission!; w.ports.launchMission = ((...a: Parameters<typeof start>) => { if (!desk.size) desk.add(w.hosts.find(h => h !== a[0])!); return start(...a); }) as never;
    nodePlace(w.d()); const t = w.tick(), on = w.launched.map(x => x.host);
    return (reads === 1 && t.asks?.roomFacts === 1 && on.length === 5 && new Set(on).size === 5 && !on.some(h => desk.has(h))) || { reads, on, desk: [...desk], asks: t.asks }; } },
  'ONE-SEAT': { title: 'After a start the room and the cap are asked anew: a host with one seat never gets two', run: root => {
    const w = world(root, 0, 12), used = new Map<string, number>(), caps: number[] = [];
    const from = w.d(), at = { ...from, policy: { ...from.policy, placement: { ...from.policy.placement, hostBatchesMax: 9 } } };
    // The answer comes from the machine, not from what the pass believes it has started.
    w.ports.resourceRoom = ((h: string) => { const left = 1 - (used.get(h) ?? 0); return { cap: 1, left, slots: 1, ...(left ? {} : { why: 'batch cap' }) }; }) as never;
    w.ports.implementationCap = ((_: number, l: Ledger) => { caps.push(Object.keys(l.batches).length); return 5; }) as never;
    const start = w.ports.launchMission!; w.ports.launchMission = ((...a: Parameters<typeof start>) => { used.set(a[0], (used.get(a[0]) ?? 0) + 1); return start(...a); }) as never;
    nodePlace(at); const on = w.hosts.map(h => used.get(h) ?? 0);
    return (Math.max(...on) === 1 && on.reduce((a, b) => a + b) === 5 && new Set(caps).size === caps.length) || { on, caps, t: w.tick() }; } },
  'CLOCK-AT-FIRST-START': { title: 'A slow reading before the first start takes no time from the starts, has a limit of its own, and after a start only the host used next is asked anew', run: root => {
    const go = (name: string, prepMaxSec: number) => {
      const w = world(join(root, name), 0, 12), from = w.d(), asks: string[] = []; let slow = true, offers = 0, others = 0, last = '';
      w.ports.resourceRoom = ((h: string, n: number, body?: string) => { const k = `${h} ${n} ${body}`; if (w.launched.length && asks.includes(k) && h !== last) others++; asks.push(k); const left = Math.max(0, 1 - n); return { cap: 1, left, slots: 1, ...(left ? {} : { why: 'batch cap' }) }; }) as never;
      // once the room of every host is read, the pass looks whether one stays (first question), then offers one (second): that one takes longer to answer than the whole time to place, and is taken when it is offered again
      const drain = w.ports.drain; w.ports.drain = ((h: string) => { if (slow && w.hosts.every(x => asks.some(k => k.startsWith(`${x} `))) && ++offers === 2) { slow = false; Bun.sleepSync(700); return { host: h }; } return drain?.(h) ?? null; }) as never;
      const start = w.ports.launchMission!; w.ports.launchMission = ((...a: Parameters<typeof start>) => { last = a[0]; return start(...a); }) as never;
      nodePlace({ ...from, policy: { ...from.policy, placement: { ...from.policy.placement, placeBudgetSec: 0.5, prepMaxSec } } }); const t = w.tick();
      return { placed: w.launched.length, others, prep: t.prepMs >= 700, sum: t.prepMs + t.startMs === t.tookMs, late: (t.holds ?? []).some((h: { code: string }) => h.code === 'place-time') };
    };
    const ok = go('slow', 60), over = go('over', 0.3);
    // each of the six hosts is asked anew at most once, right before it is used: never all of them after every start
    return (ok.placed === 6 && ok.others <= 6 && ok.prep && ok.sum && !ok.late && over.placed === 0 && over.late) || { ok, over }; } },
  'LEASE-ONCE': { title: 'A pass renews the relay key of a host once for all its starts and says how often it asked for a brain; the next pass renews it again', run: root => {
    const w = world(root, 0, 12), renewed: string[] = [], hosts = w.hosts.slice(0, 2), at = (min: number) => { const from = w.d(min); return { ...from, policy: { ...from.policy, yield: { ...from.policy.yield, missionRelay: true }, placement: { ...from.policy.placement, hostBatchesMax: 9 } } }; };
    Object.assign(w.ports, { hosts: () => hosts, missionAvailable: () => ({ door: 'relay', why: 'scene' }), relayDoor: () => ({ door: 'relay', why: 'scene' }),
      relaySeats: () => ({ errors: [], policy: { ...RELAY_OFF, enabled: true, order: ['agy'], backends: { agy: { id: 'agy', route: 'agy', payer: 'agy', enabled: true, maxSessions: 99 } } } }),
      prepareRelayMission: (host: string) => { renewed.push(host); return { ok: true, url: 'http://relay.invalid' }; },
      missionBrain: (ask: { host: string }, relay: (h: string, b: string) => { url: string } | { why: string }) => { const r = relay(ask.host, 'agy'); return 'why' in r ? { wait: r.why } : { door: 'relay', agent: 'agy', route: 'agy', payer: 'agy', model: null, account: null, pace: null, relayUrl: r.url, why: 'scene' }; },
      resourceRoom: (_h: string, n: number) => ({ cap: 3, left: Math.max(0, 3 - n), slots: Math.max(0, 3 - n), ...(n < 3 ? {} : { why: 'batch cap' }) }) });
    nodePlace(at(0)); const first = [...renewed], n = w.launched.length, t = w.tick();
    const l = readLedger(w.d(1)); for (const b of Object.values(l.batches)) { b.state = 'harvested'; for (const id of b.goals) l.goals[id]!.status = 'done'; } w.save(l);
    nodePlace(at(5));
    return (n === 6 && say([...first].sort()) === say(hosts) && t.asks?.missionBrain >= 6 && t.asks.prepareRelayMission >= 6 && renewed.length === 4) || { n, renewed, asks: t.asks, holds: t.holds }; } },
  'SIGNED-IN-KEPT': { title: 'A server that said it is signed in is not asked again in each pass; one that said no, or an answer older than ten minutes, is', run: root => {
    const hop = join(root, 'ssh'), log = join(root, 'asked'), says = join(root, 'says'); mkdirSync(root, { recursive: true });
    writeFileSync(hop, `#!/bin/bash\necho call >> ${shellQuote(log)}\ncat ${shellQuote(says)}\n`); chmodSync(hop, 0o755);
    const base = loadFleetConductorPolicy(), policy = { ...base, placement: { ...base.placement, sshArgv: [hop] } }; let clock = 0;
    const route = loadLlmCatalog().models.flatMap(m => m.routes).find(r => r.provider === 'agy')!, brain = `agy:${route.modelId}`;   // any brain the worker can be asked for
    // each pass has a door of its own, as the live conductor makes one
    const pass = (ready: boolean) => { writeFileSync(says, JSON.stringify({ ready })); return hostRouteReady(policy, () => clock)('worker-a', { id: brain, accounts: [] } as never); };
    const calls = () => readFileSync(log, 'utf8').trim().split('\n').length, seen: unknown[] = [];
    for (const [at, ready] of [[0, false], [1, true], [2, true], [599_000, true], [700_000, false], [700_001, false]] as const) { clock = at; seen.push([pass(ready) === null, calls()]); }
    return say(seen) === say([[false, 1], [true, 2], [true, 2], [true, 2], [false, 3], [false, 4]]) || seen; } },
  'ONE-CONNECTION': { title: 'A batch of goals starts in one connection with its whole list, and a host that is away started nothing', run: root => {
    const start = (name: string, body: string) => {
      const at = join(root, name), hop = join(at, 'ssh'), log = join(at, 'calls'), work = join(at, 'work'); mkdirSync(at, { recursive: true });
      writeFileSync(hop, `#!/bin/bash\necho call >> ${shellQuote(log)}\nfor cmd; do :; done\n${body}\n`); chmodSync(hop, 0o755);
      const base = loadFleetConductorPolicy(), goals = [{ id: 'CELL-1', goal: `one 'quoted' "line"\n두 번째 줄 $HOME`, files: [] }];
      const { ports } = liveDeps({ input: { vars: { seatState: at, stateRoot: at } } } as never, { hostHoldReason: () => null, universe: UNIVERSE, policy: { ...base, placement: { ...base.placement, sshArgv: [hop], scpArgv: [hop], remoteWork: work } } });
      const r = ports.launch('worker-a', 'batch-1', goals as never, {}), file = join(work, 'batch-1', 'goals.json');
      return { r, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0, whole: existsSync(file) && say(JSON.parse(readFileSync(file, 'utf8'))) === say(goals) };
    };
    // Only the part that brings the list runs here: the start itself needs a checkout.
    const one = start('one', `sed '/^export PATH/,$d' | bash -s`), away = start('away', 'cat > /dev/null; echo "ssh: connect to host worker-a port 22: Operation timed out" >&2; exit 255');
    return (one.calls === 1 && one.whole && !away.r.ok && away.r.notStarted === true && away.calls === 1) || { one, away }; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = async (name: string, root: string): Promise<string | null> => { const r = await CASES[name]!.run(root); return r === true ? null : say(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `IDLE-SEATS-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = await redOf(name, join(ctx.universeRoot, name)); ctx.recorder.event('idle-seats', { ok: !red }); return red ? simWorldFailure('seats stayed empty or the share was lost', red) : { ok: true }; } }));
