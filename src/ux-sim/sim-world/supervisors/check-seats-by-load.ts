// CHECK-SEATS-BY-LOAD: exercise the real release-traffic actuator against isolated devices.
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { probeHost } from '../../../kit/resource-facts/host-probe.js';
import { liveFacts } from '../../../loops/trigger-facts.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import { runTrafficNode, trafficHostsOf, type TrafficDeps } from '../../../res-graphs/release-traffic.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECK-SEATS-BY-LOAD', title: 'Release traffic responds to measured host load',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const world = (name: string, load: number | null, releaseHost = 'msb1', owner = 'REL') => {
      const slots: Record<string, number> = { [releaseHost]: 5, 'aws1': 5 };
      const cards: string[] = []; const recipients: string[] = [];
      let measurement = load;
      let readable = true;
      let clock = new Date('2026-12-25T06:00:00Z');
      let version: string | null = '0.4.28';
      const deps: TrafficDeps = {
        root: join(ctx.universeRoot, name), live: true,
        now: () => clock,
        facts: () => ({ 'release.version': version, 'release.cutAt': '2026-12-25T06:00:00Z', 'release.publishAt': '2026-12-25T08:00:00Z', 'res.lease.aws1.live': true }),
        hosts: () => trafficHostsOf(releaseHost, 'aws1'), hostLoad: () => measurement,
        hostUp: () => true, getSlots: h => { if (!readable && h === releaseHost) throw new Error('fixture read failed'); return slots[h] ?? null; },
        setSlots: (h, n) => { slots[h] = n; return true; }, requestCapacity: () => 'ok',
        updateAll: () => true, card: (body, to) => { cards.push(body); recipients.push(to); }, owner: () => owner,
      };
      return { slots, cards, recipients, tick: () => runTrafficNode({ input: { stage: 'live', window: name, vars: { stateRoot: join(ctx.universeRoot, name), seatState: join(ctx.universeRoot, name) } } }, deps), measure: (v: number | null) => { measurement = v; }, at: (s: string) => { clock = new Date(s); }, release: (s: string | null) => { version = s; }, readFails: () => { readable = false; } };
    };
    const idle = world('idle', 0); idle.tick(); idle.tick();
    check('idle at cut', idle.slots['msb1'], 5);
    const busy = world('busy', 4); busy.tick(); busy.tick();
    check('busy at cut', busy.slots['msb1'], 1);
    busy.measure(0); busy.tick();
    check('recovery restores baseline', busy.slots['msb1'], 5);
    const unknown = world('unknown', null); const unknownResult = unknown.tick(); unknown.tick();
    check('unreadable load keeps slots', unknown.slots['msb1'], 5);
    check('unreadable load is not success', unknownResult.outcome, 'fail');
    check('unreadable load alerts once', unknown.cards.filter(card => card.includes('Cannot read load')).length, 1);
    unknown.measure(0); unknown.tick(); unknown.measure(null); unknown.tick();
    check('a new unreadable episode alerts again', unknown.cards.filter(card => card.includes('Cannot read load')).length, 2);
    const boundary = world('boundary', 1); boundary.tick();
    check('at the guardian overload limit retains slots', boundary.slots['msb1'], 5);
    const unreadSlots = world('slots-read-failure', 4); unreadSlots.readFails();
    check('failed slot read is not success', [unreadSlots.tick().outcome, unreadSlots.slots['msb1'], unreadSlots.cards.length], ['fail', 5, 1]);
    const other = world('other-host', 4, 'server-b', 'OWNER-B'); other.tick();
    check('another host uses its own cap', other.slots['server-b'], 1);
    const otherUnknown = world('other-unknown', null, 'server-c', 'OWNER-C'); otherUnknown.tick();
    check('another owner receives the warning', [otherUnknown.slots['server-c'], otherUnknown.recipients], [5, ['OWNER-C']]);
    const corrupt = world('corrupt', 4);
    const corruptPath = join(ctx.universeRoot, 'corrupt', 'release-traffic', '_host-load.json');
    mkdirSync(join(ctx.universeRoot, 'corrupt', 'release-traffic'), { recursive: true });
    writeFileSync(corruptPath, '{broken');
    check('broken controller state fails closed', [corrupt.tick().outcome, corrupt.slots['msb1'], readFileSync(corruptPath, 'utf8')], ['fail', 5, '{broken']);
    check('broken controller state alerts owner', corrupt.cards.length, 1);
    const timeline = world('timeline', 4);
    timeline.release(null); timeline.at('2026-12-25T00:00:00Z'); timeline.tick();
    check('overload with no release', timeline.slots['msb1'], 1);
    timeline.release('0.4.28'); timeline.at('2026-12-25T01:00:00Z'); timeline.tick();
    check('overload before window', timeline.slots['msb1'], 1);
    timeline.at('2026-12-25T06:00:00Z'); timeline.tick();
    check('overload at cut', timeline.slots['msb1'], 1);
    timeline.release(null); timeline.at('2026-12-25T12:00:00Z'); timeline.tick();
    check('overload after release', timeline.slots['msb1'], 1);
    timeline.measure(0); timeline.tick();
    check('recovery after release restores baseline', timeline.slots['msb1'], 5);
    const legacy = world('legacy', 4);
    legacy.slots['msb1'] = 1;
    const legacyDir = join(ctx.universeRoot, 'legacy', 'release-traffic');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, '0.4.28.json'), JSON.stringify({ version: '0.4.28', phase: 'reserve', adopted: [], baseline: { 'msb1': 3 }, applied: { 'msb1': 1 }, cards: [], leaseRequested: false, updateAll: 'pending' }));
    legacy.tick(); legacy.release(null); legacy.measure(0); legacy.tick();
    check('old release-state baseline survives migration', legacy.slots['msb1'], 3);
    // The shipped trigger registry must call the production node again, even without a release.
    const pollRoot = join(ctx.universeRoot, 'poll-state'), pollSeat = join(ctx.universeRoot, 'poll-seat');
    const repo = join(import.meta.dir, '../../../..');
    const db = openTriggerRegistry(pollRoot);
    let pollTime = new Date('2026-12-25T00:00:00Z'), pollLoad = 0;
    const pollSlots: Record<string, number> = { 'server-a': 5, absorb: 5 };
    const probes = (): ConditionProbes => ({ now: () => pollTime, watch: async () => null, mtimeMs: () => null, readJson: () => undefined, readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null });
    try {
      registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/release-traffic.yaml'), repo), { now: pollTime });
      const tick = async () => tickTriggers(db, {
        now: () => pollTime, probes: probes(), vars: { stateRoot: pollRoot, seatState: pollSeat },
        runGraph: async (_decl, input, runId) => {
          const deps: TrafficDeps = { root: join(pollSeat, 'RES/graph-state'), live: true, now: () => pollTime,
            facts: () => liveFacts(pollRoot, pollSeat, pollTime), hosts: () => trafficHostsOf('server-a', 'absorb'), hostLoad: () => pollLoad,
            hostUp: () => true, getSlots: h => pollSlots[h] ?? null, setSlots: (h, n) => { pollSlots[h] = n; return true; },
            requestCapacity: () => 'ok', updateAll: () => true, card: () => {}, owner: () => 'REL' };
          const result = runTrafficNode({ input: { stage: 'live', window: input.window, vars: { stateRoot: pollRoot, seatState: pollSeat } } }, deps);
          return result.outcome === 'ok' ? { status: 'done', runId } : { status: 'failed', runId, error: String(result.why) };
        },
        postCard: async () => 'fixture-card', scheduleAction: async () => {},
      });
      await tick(); check('trigger idle', pollSlots['server-a'], 5);
      pollLoad = 4; pollTime = new Date('2026-12-25T00:01:00Z'); await tick();
      check('trigger deduplicates the same interval', pollSlots['server-a'], 5);
      pollTime = new Date('2026-12-25T00:05:00Z'); await tick();
      check('trigger detects overload without release', pollSlots['server-a'], 1);
      pollLoad = 0; pollTime = new Date('2026-12-25T00:10:00Z'); await tick();
      check('trigger detects recovery without release', pollSlots['server-a'], 5);
    } finally { db.close(); }
    // Real host probe, fake SSH: a timeout or a malformed answer cannot become an idle measurement.
    for (const [name, answer] of [
      ['timeout', { status: null, stdout: '', stderr: '' }],
      ['broken', { status: 0, stdout: '8\nnot-a-load\n1024\n1024\n', stderr: '' }],
      ['empty', { status: 0, stdout: '8\n\n1024\n1024\n', stderr: '' }],
    ] as const) {
      const ssh = (() => answer) as unknown as typeof spawnSync;
      const reading = probeHost('fixture-remote', { ssh, tailnetPresence: () => 'unknown' });
      const w = world(name, reading.load1 === null || reading.ncpu === null ? null : reading.load1 / reading.ncpu);
      w.tick();
      check(`${name} keeps slots`, w.slots['msb1'], 5);
      check(`${name} alerts`, w.cards.filter(card => card.includes('Cannot read load')).length, 1);
    }
    // Exercise a Windows-shaped answer through the shipped SSH parser, not a simulated load calculation.
    const winSsh = (() => ({ status: 0, stdout: '8\r\n0.50\r\n1048576\r\n2048\r\n', stderr: '' })) as unknown as typeof spawnSync;
    const win = probeHost('windows-fixture', { ssh: winSsh, windows: true, tailnetPresence: () => 'unknown' });
    check('Windows probe', [win.reachable, win.ncpu, win.load1], [true, 8, 0.5]);

    // Each child enters the real node and uses a shared file as its external config device.
    // One child pauses inside the actuator so the other process meets the live lock.
    const processRoot = join(ctx.universeRoot, 'processes');
    mkdirSync(processRoot, { recursive: true });
    const moduleUrl = pathToFileURL(join(import.meta.dir, '../../../res-graphs/release-traffic.ts')).href;
    const worker = join(processRoot, 'worker.ts');
    writeFileSync(worker, `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTrafficNode, trafficHostsOf } from ${JSON.stringify(moduleUrl)};
const root = process.argv[2], mode = process.argv[3];
const file = join(root, 'slots.json'), started = join(root, 'started'), resume = join(root, 'resume');
const deps = { root, live: true, now: () => new Date('2026-12-25T06:00:00Z'),
  facts: () => ({ 'release.version': '0.4.28', 'release.cutAt': '2026-12-25T06:00:00Z', 'release.publishAt': '2026-12-25T08:00:00Z', 'res.lease.absorb.live': true }),
  hosts: () => trafficHostsOf('server-a', 'absorb'), hostLoad: () => mode === 'idle' ? 0 : 4, hostUp: () => true,
  getSlots: h => JSON.parse(readFileSync(file, 'utf8'))[h] ?? null,
  setSlots: (h, n) => { const slots = JSON.parse(readFileSync(file, 'utf8')); slots[h] = n; slots.writes = (slots.writes ?? 0) + 1; writeFileSync(file, JSON.stringify(slots));
    if (mode === 'crash') process.exit(73);
    if (mode === 'pause') { writeFileSync(started, 'ready'); while (!existsSync(resume)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
    return true; },
  requestCapacity: () => 'ok', updateAll: () => true, card: () => {}, owner: () => mode === 'normal' ? 'OWNER-B' : 'OWNER-A' };
const result = runTrafficNode({ input: { stage: 'live', window: 'process', vars: { stateRoot: root, seatState: root } } }, deps);
console.log(JSON.stringify(result));
`);
    const start = (root: string, mode: string) => Bun.spawn([process.execPath, worker, root, mode], { stdout: 'pipe', stderr: 'pipe' });
    const childResult = async (child: ReturnType<typeof start>) => ({ code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() });
    const shared = join(processRoot, 'shared'); mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, 'slots.json'), JSON.stringify({ 'server-a': 3, absorb: 5 }));
    const first = start(shared, 'pause');
    const deadline = Date.now() + 15_000; // fixture process startup bound, not a product performance assertion
    while (!existsSync(join(shared, 'started')) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    if (!existsSync(join(shared, 'started'))) {
      writeFileSync(join(shared, 'resume'), 'resume');
      const result = await childResult(first);
      return simWorldFailure(`first process did not enter its actuator: ${result.err}`);
    }
    // A long live actuator must not lose its lock merely because its marker is old.
    utimesSync(join(shared, 'release-traffic', '.lock'), new Date(0), new Date(0));
    const second = await childResult(start(shared, 'normal'));
    check('busy is not reported as success', [JSON.parse(second.out).outcome, existsSync(join(shared, 'loops', 'release-traffic.jsonl'))], ['fail', false]);
    writeFileSync(join(shared, 'resume'), 'resume');
    const finished = await childResult(first);
    check('simultaneous process result', [finished.code, second.code, JSON.parse(second.out).why], [0, 0, 'another run holds the lock (single-flight)']);
    const simultaneous = JSON.parse(readFileSync(join(shared, 'slots.json'), 'utf8'));
    check('simultaneous process slots and writes', [simultaneous['server-a'], simultaneous.writes], [1, 1]);
    const crashed = join(processRoot, 'crashed'); mkdirSync(crashed, { recursive: true });
    writeFileSync(join(crashed, 'slots.json'), JSON.stringify({ 'server-a': 3, absorb: 5 }));
    check('interrupted actuator exit', (await childResult(start(crashed, 'crash'))).code, 73);
    utimesSync(join(crashed, 'release-traffic', '.lock'), new Date(0), new Date(0));
    const resumed = await childResult(start(crashed, 'normal'));
    check('restart after interrupted write', resumed.code, 0);
    const saved = JSON.parse(readFileSync(join(crashed, 'release-traffic', '_host-load.json'), 'utf8'));
    check('restart preserves original slots', [saved.baseline['server-a'], saved.applied['server-a'], saved.pending ?? null], [3, 1, null]);
    const audit = readFileSync(join(crashed, 'release-traffic', 'audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    check('restart records interrupted write once', audit.filter(row => row.host === 'server-a' && row.to === 1).length, 1);
    const recovered = await childResult(start(crashed, 'idle'));
    const afterRecovery = JSON.parse(readFileSync(join(crashed, 'slots.json'), 'utf8'));
    check('restart then load recovery restores original slots once', [recovered.code, afterRecovery['server-a'], afterRecovery.writes], [0, 3, 2]);
    ctx.recorder.event('check-seats-by-load', { idle: idle.slots['msb1'], recovered: busy.slots['msb1'], unknown: unknown.slots['msb1'] });
    return failures.length ? simWorldFailure(failures.join(' | ')) : { ok: true };
  },
}];
