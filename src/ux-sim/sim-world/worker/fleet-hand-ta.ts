// SIM-WORLD worker · W-FLEET-HAND-TA (WORKER-UNIFY-V2 core · 대표 12-02 «TA 와 손탭 공존»).
// One fleet, one registry file, two worker families behind the same six calls — the supervisor never names a kind:
//   ① kind:auto through a selector port → cell A goes to a hand tab (real createElsCore + the live els reporter, fake PTY),
//      cell B goes to a TA run (real runTaWorker + real graph runner, with a command that checks its synthetic workdir contract)
//   ② steer · send: the hand tab takes both (typed now · queued as mail); the TA run refuses both with the policy's line
//   ③ observe: the TA run's own node events (build · check · done start/end) and its result; the hand tab's state from the row els writes
//   ④ hand collect while live = not final, the steered line in the screen tail · the PTY ends 0 → final, ok · TA collect = final, ok
//   ⑤ registry: exactly one row per worker (the hand tab's row is els's worker-<pane> — the fleet adopted it, wrote none)
//   ⑥ a second hand tab is stopped through the same stop → closed, failed, one `stopped` event · an ended worker refuses stop
//   ⑦ a fleet without a selector refuses kind:auto · a fresh fleet on the same file re-binds the hand row (observe · collect)
// Expectations are literals (texts · counts · node ids of this run) — never read back from the policy file.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { createLiveElsWorkerReporter } from '../../../els/worker-ledger-live.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, type FleetSpawnRequest, type WorkerFleet } from '../../../worker/fleet.js';
import { createHandFleetDriver, type HandElsRequester } from '../../../worker/fleet-hand.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { createTaFleetDriver } from '../../../worker/fleet-ta.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|[\x00-\x08\x0b-\x1f]/g;

function fakePty(id: string) {
  let alive = true;
  let screen = '';
  let code: number | null = null;
  const exits: Array<() => void> = [];
  const pty: ElsPty = {
    id,
    isAlive: () => alive,
    write: (data: string) => { screen += data.replace(ANSI, '').replace(/\r/g, '\n'); },
    writeAll: async (data: string) => { screen += data.replace(ANSI, '').replace(/\r/g, '\n'); },
    bracketedPasteEnabled: () => true,
    renderScreen: async () => screen,
    onExit: (cb) => { exits.push(cb); },
    kill: () => { alive = false; },
    exitInfo: () => ({ code, reason: code === 0 ? 'exited 0' : `exited ${code}` }),
  };
  return { pty, screen: () => screen, exit: (c: number) => { code = c; alive = false; for (const cb of exits) cb(); } };
}

const fail = (kind: string, detail: string): SimWorldScenarioOutcome => ({ ok: false, diff: `${kind}: ${detail}`, reason: kind });
const settle = () => new Promise<void>((r) => setTimeout(r, 10));

const GRAPH = `
graph_id: fleet-ta-sim
version: 1
entry_node: build
terminal_nodes: [done, failed]
nodes:
  - { node_id: build, kind: agent, recipe: 'cmd:build', max_visits: 1 }
  - { node_id: check, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: build, on: outcome, map: { ok: check, fail: failed } }
  - { from: check, on: outcome, map: { ok: done } }
`;

async function waitFor(check: () => boolean, rounds = 300): Promise<boolean> {
  for (let i = 0; i < rounds; i += 1) { if (check()) return true; await settle(); }
  return check();
}

function initFixtureRepo(dir: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('-c', 'user.name=SimKit', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
}

async function runFleet(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), `fleet-hand-ta-s${ctx.seed}-`));
  const clock = Date.parse('2026-12-02T12:00:00.000Z') + ctx.seed * 60_000;
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), () => new Date(clock));
  try {
    const graphPath = join(dir, 'fleet-ta-sim.yaml');
    writeFileSync(graphPath, GRAPH);
    initFixtureRepo(dir);
    const stateRoot = join(dir, 'test-state');
    const runtimeRoot = join(dir, 'fixture-runtime');
    const entry = join(runtimeRoot, 'bin/elanous.mjs');
    const contract = resolveElanWorkdirContract({
      run: 'sim', universe: 'sim', prodRoot: join(dir, 'prod'), stateRoot, configDir: stateRoot,
      stateDirSource: 'explicit', runtimeRoot, execPath: '/bin/echo', installed: false, installedEln: null,
      repo: dir, worktreeRoot: 'checkouts', salvageRoot: null,
      parentEnv: { PATH: '/usr/bin:/bin', LANG: 'C', SYNTHETIC_SECRET: 'do not pass' },
    }, loadElanWorkdirPolicy());
    writeFileSync(join(dir, 'recipes.yaml'), `build:
  command: |
    test -f .git &&
    test "$ELANOUS_STATE_DIR" = "${stateRoot}" &&
    test "$LANG" = C &&
    test -z "${'${SYNTHETIC_SECRET+x}'}" &&
    test "$(eln fixture)" = "${entry} --config-dir ${stateRoot} fixture"
`);
    const panes: { cwd: string; argv: readonly string[]; env?: Readonly<Record<string, string>> }[] = [];

    let stored = emptyJournal();
    const ptys: Array<ReturnType<typeof fakePty>> = [];
    const reporter = createLiveElsWorkerReporter(store, { now: () => clock, journalPaneIds: () => new Set(stored.panes.map((p) => p.id)) });
    const core = createElsCore({
      load: () => stored,
      save: (next) => { stored = next; },
      now: () => clock,
      spawn: (argv, cwd, _title, _env, _parent, env) => { panes.push({ argv, cwd, env }); const p = fakePty(`fleet-pty-${ctx.seed}-${ptys.length}`); ptys.push(p); return p.pty; },
      archiveExited: () => undefined,
      workerReporter: reporter,
    });
    const startErr = core.start();
    if (startErr) return fail('core-start', startErr.message);
    // the test universe's els: the same request shapes the socket carries, answered by the in-process core
    const els: HandElsRequester = async (r) => {
      switch (r.op) {
        case 'new': return core.newPane({ ws: r.ws, cwd: r.cwd, command: r.command, ...(r.title ? { title: r.title } : {}), ownerSeat: 'OP', ...(r.workdir ? { contractEnv: r.workdir.env } : {}) });
        case 'do': return core.do(r.pane, r.text, r.from);
        case 'send': return core.send(r.pane, r.text);
        case 'read': return core.read(r.pane);
        case 'status': return core.status(r.pane);
        case 'close': return core.close(r.pane);
      }
    };
    const drivers = [createHandFleetDriver(els), createTaFleetDriver({ emitter: null })];
    const select = (req: FleetSpawnRequest) => (req.isolation === 'isolated-session'
      ? { target: 'ta', reason: 'isolated · test-verified' } : { target: 'hand', reason: 'interactive · short' });
    const fleet: WorkerFleet = createWorkerFleet({ store, drivers, select, now: () => new Date(clock) });

    // ① one auto call per cell — the same request shape for both
    const hand = await fleet.spawn({ target: 'auto', owner: 'OP', cellId: `CELL-A${ctx.seed}`, goal: 'look at the flaky test and report',
      isolation: 'session', params: { ws: `WS-${ctx.seed}`, cwd: dir, workdir: contract } });
    const ta = await fleet.spawn({ target: 'auto', owner: 'OP', cellId: `CELL-B${ctx.seed}`, goal: 'build and check',
      isolation: 'isolated-session', params: { graph: graphPath, runId: `run-s${ctx.seed}`, workdir: contract } });
    if (!hand.ok || hand.driver !== 'hand') return fail('spawn-hand', JSON.stringify(hand));
    if (!ta.ok || ta.driver !== 'ta' || ta.workerId !== `ta:run-s${ctx.seed}`) return fail('spawn-ta', JSON.stringify(ta));
    if (hand.selection?.reason !== 'interactive · short' || ta.selection?.reason !== 'isolated · test-verified') return fail('selection', `${hand.selection?.reason} / ${ta.selection?.reason}`);
    const pane = stored.panes[0]?.id ?? '';
    if (hand.workerId !== `worker-${pane}`) return fail('hand-id', `${hand.workerId} vs pane ${pane}`);
    const status = await els({ op: 'status', pane });
    const missingStatus = await els({ op: 'status', pane: 'missing-pane' });
    if (status?.exitCode !== 0 || JSON.parse(status.message).state !== 'unknown' ||
        missingStatus?.exitCode !== 1 || !missingStatus.message.includes('unknown pane')) {
      return fail('hand-status', JSON.stringify({ status, missingStatus }));
    }

    // ② steer · send through the same calls
    const steerHand = await fleet.steer(hand.workerId, 'focus on src/worker');
    const steerTa = await fleet.steer(ta.workerId, 'focus on src/worker');
    const mail = { id: `m-${ctx.seed}`, from: 'OP', to: hand.workerId, kind: 'request' as const, priority: 'normal' as const, body: 'reply when done' };
    const sendHand = await fleet.send(hand.workerId, mail);
    const sendTa = await fleet.send(ta.workerId, { ...mail, to: ta.workerId });
    if (!steerHand.ok || !sendHand.ok) return fail('hand-ops', JSON.stringify({ steerHand, sendHand }));
    if (steerTa.ok || !steerTa.refused.includes('a TA graph run takes no mid-run input')) return fail('ta-steer', JSON.stringify(steerTa));
    if (sendTa.ok || !sendTa.refused.includes('a TA graph run has no mailbox')) return fail('ta-send', JSON.stringify(sendTa));

    // ③ observe the TA run to its end
    const taEnded = await waitFor(() => { const o = fleet.observe(ta.workerId); return 'state' in o && o.state === 'done'; });
    const taObs = fleet.observe(ta.workerId);
    if (!taEnded || !('events' in taObs)) return fail('ta-observe', JSON.stringify(taObs));
    const tools = taObs.events.filter((r) => r.event.kind === 'tool').map((r) => r.event.kind === 'tool' ? `${r.event.name}:${r.event.phase}` : '');
    if (JSON.stringify(tools) !== JSON.stringify(['build:start', 'build:end', 'check:start', 'check:end', 'done:start', 'done:end'])) return fail('ta-tools', JSON.stringify(tools));
    const taResult = taObs.events.find((r) => r.event.kind === 'result');
    if (!taResult || taResult.event.kind !== 'result' || taResult.event.ok !== true) return fail('ta-result', JSON.stringify(taResult));

    // ④ the hand tab ends 0 — collect through the same call
    const handLive = fleet.observe(hand.workerId);
    if (!('state' in handLive) || (handLive.state !== 'working' && handLive.state !== 'idle')) return fail('hand-live', JSON.stringify(handLive));
    const handMid = await fleet.collect(hand.workerId);
    if ('refused' in handMid || handMid.final || handMid.result !== null || !(handMid.tail ?? '').includes('focus on src/worker')) return fail('hand-collect-live', JSON.stringify(handMid));
    ptys[0]!.exit(0);
    await settle();
    const handOut = await fleet.collect(hand.workerId);
    const taOut = await fleet.collect(ta.workerId);
    if ('refused' in handOut || !handOut.final || handOut.result?.ok !== true || handOut.state !== 'done') return fail('hand-collect', JSON.stringify(handOut));
    if ('refused' in taOut || !taOut.final || taOut.result?.ok !== true || taOut.state !== 'done') return fail('ta-collect', JSON.stringify(taOut));

    // ⑤ one registry row per worker
    const rows = store.listWorkers().map((w) => `${w.id}:${w.actualState}`).sort();
    const wantRows = [`ta:run-s${ctx.seed}:done`, `worker-${pane}:done`].sort();
    if (JSON.stringify(rows) !== JSON.stringify(wantRows)) return fail('rows', JSON.stringify(rows));

    // ⑥ stop through the same door · an ended worker refuses stop
    const second = await fleet.spawn({ target: 'hand', owner: 'OP', cellId: `CELL-C${ctx.seed}`, params: { ws: `WS-${ctx.seed}`, cwd: dir, runtime: 'codex' } });
    if (!second.ok) return fail('spawn-second', JSON.stringify(second));
    const stopped = await fleet.stop(second.workerId, 'cell moved to TA');
    const again = await fleet.stop(ta.workerId, 'late');
    if (!stopped.ok || store.getWorker(second.workerId)?.actualState !== 'failed') return fail('stop', JSON.stringify(stopped));
    if (store.eventsSince(0).filter((e) => e.type === 'stopped' && e.workerId === second.workerId).length !== 1) return fail('stop-event', 'stopped events != 1');
    if (again.ok || !again.refused.includes('already ended (done) — stop refused')) return fail('stop-ended', JSON.stringify(again));

    // ⑦ no selector → kind:auto refused · a fresh fleet on the same file re-binds the hand row
    const bare = createWorkerFleet({ store, drivers, now: () => new Date(clock) });
    const auto = await bare.spawn({ target: 'auto', owner: 'OP', params: {} });
    if (auto.ok || !auto.refused.startsWith('kind:auto needs the worker selector')) return fail('auto-refused', JSON.stringify(auto));
    const reobs = bare.observe(hand.workerId);
    const recollect = await bare.collect(hand.workerId);
    if (!('state' in reobs) || reobs.driver !== 'hand' || reobs.state !== 'done') return fail('rebind-observe', JSON.stringify(reobs));
    if ('refused' in recollect || recollect.result?.ok !== true) return fail('rebind-collect', JSON.stringify(recollect));
    if (fleet.ledgerErrors !== 0) return fail('ledger', `ledgerErrors=${fleet.ledgerErrors}`);

    const launched = panes[0];
    if (!launched?.cwd.startsWith(join(dir, 'checkouts', 'hand-')) ||
        launched.argv.join(' ') !== `/bin/echo ${entry} --config-dir ${stateRoot}` ||
        launched.env?.ELANOUS_STATE_DIR !== stateRoot || launched.env.LANG !== 'C' ||
        Object.hasOwn(launched.env, 'SYNTHETIC_SECRET')) return fail('hand-workdir', JSON.stringify(launched));
    ctx.recorder.event('ELAN-WORKDIR-CONTRACT-HANDS-TA', { universe: 'sim', hand: 'contract applied', ta: 'contract checked by graph' });
    ctx.recorder.event('fleet-hand-ta:run', { seed: ctx.seed, engine: ctx.engine, hand: hand.workerId, ta: ta.workerId, taTools: tools.length, rows: rows.length });
    return { ok: true };
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'W-FLEET-HAND-TA',
    title: 'one fleet · same six calls: kind:auto sends cell A to a hand tab and cell B to a TA graph run · TA refuses steer/send with the policy line · TA node events build/check + result · hand exit → collect final with the steered line · one registry row each (hand row adopted from els) · stop through the same door · no selector → auto refused · a fresh fleet re-binds the hand row',
    run: runFleet,
  },
];
