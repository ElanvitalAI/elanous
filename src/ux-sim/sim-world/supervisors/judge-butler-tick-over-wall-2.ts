import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { ButlerPorts, ButlerView, TickReport } from '../../../judge-butler/body.js';
import { mailVoiceInbox } from '../../../judge-butler/live.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import { loadPrFactsCachePolicy } from '../../../kit/pr-facts/sign-cache.js';
import { judgeButlerTickWith, liveJudgeButlerIo } from '../../../loop-agent/v3/kind-runners.js';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { addItems, setItem, setWriterIf } from '../../../release-loop/checklist.js';
import { writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, diskPackFiles } from '../world-registry.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const fixtureWallSec = 2; // accelerated scene clock
const secondsToMs = 1000;
const wrapperMs = 5 * secondsToMs; // synthetic wrapper cut, later than the watchdog
// Ends a whole tick that hangs, and judges no speed: a plain tick took 5 s on a shared server, writing 4,000 cells and one tick over them 5.6 to 16 s.
// What the tick may cost is judged below, by its read counts and its own budgets.
const wholeTickMs = 50 * secondsToMs;

// Incident fixture sizes from JUDGE-BUTLER-LEASE-READ-ONCE.
const fixtureCells = 4_000;
const fixtureLeaseRows = 40_000;
const fixtureVersion = '9.0.0';
const leaseResultPrefix = 'JUDGE-LEASES ';
const packResultPrefix = 'JUDGE-PACKS ';
const cellId = (index: number) => `LEASE-FIXTURE-${index}`;

async function leaseTick(root: string) {
  for (const args of [
    ['init', '-q'],
    ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture', '--allow-empty'],
    ['update-ref', 'refs/remotes/origin/main', 'HEAD'],
  ]) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
  }
  const io = await liveJudgeButlerIo();
  const policy = io.early();
  const leasePath = join(root, 'nexus', 'cell-writer-leases.jsonl');
  const reportPath = join(butlerHome(root), 'last-tick.json');
  writeFileSync(join(root, 'config.json'), JSON.stringify({ release: { graph: { version: fixtureVersion } } }));
  const inputs = Array.from({ length: fixtureCells }, (_, index) => ({ id: cellId(index), title: 'Writer lease fixture' }));
  const added = addItems(fixtureVersion, inputs);
  if (added.errors.length) throw new Error(JSON.stringify(added.errors));
  const fallbackCell = cellId(1);
  setItem(fixtureVersion, fallbackCell, { status: 'yellow' }, 'OP');
  const writer = setWriterIf(fixtureVersion, fallbackCell, {
    expectedOwner: null, expectedWriter: null, to: 'OP', actor: 'OP', reason: 'fixture writer',
  });
  if (writer.outcome !== 'swapped') throw new Error(JSON.stringify(writer));

  const now = new Date();
  const row = (cell: string, seat: string) => ({
    cell, seat, version: fixtureVersion, worktree: root, head: 'fixture',
    startedAt: now.toISOString(), endedAt: null, lastReceiptAt: null, lastReceipt: null,
  });
  const firstRow = JSON.stringify(row(cellId(0), 'SIM-FIRST'));
  const expiredAt = new Date(now.getTime() - (writerLeaseSilenceMin() + 1) * 60 * secondsToMs).toISOString();
  const tail = [
    row(cellId(0).toLowerCase(), 'SIM-LATEST'),
    { ...row(cellId(0), 'SIM-OTHER-VERSION'), version: '8.0.0' },
    row(cellId(1), 'SIM-ENDED'),
    { ...row(cellId(1), 'SIM-ENDED'), endedAt: now.toISOString() },
    { ...row(cellId(2), 'SIM-EXPIRED'), startedAt: expiredAt },
    { ...row(cellId(3), 'SIM-RENEWED'), startedAt: expiredAt, lastReceiptAt: now.toISOString() },
  ];
  mkdirSync(join(root, 'nexus'), { recursive: true });
  const history = Array.from({ length: fixtureLeaseRows - tail.length - 1 },
    (_, index) => JSON.stringify(row(`HISTORY-${index}`, 'SIM-HISTORY')));
  writeFileSync(leasePath, [firstRow, ...history, ...tail.map(lease => JSON.stringify(lease))].join('\n') + '\n');

  // The real JSONL reader parses this unique first row once per full read.
  let reads = 0;
  const parse = JSON.parse;
  JSON.parse = (text, reviver) => {
    if (text === firstRow) reads++;
    return parse(text, reviver);
  };
  let observation = {};
  let prepStarted: number | undefined;
  let prepSec: number | undefined;
  try {
    await judgeButlerTickWith({
      ...io,
      voiceLlm: () => null,
      liveContext: async (_now, opts) => {
        const ctx = await io.liveContext(now, {
          ...opts,
          mark: (name, sub) => {
            if (name === 'collect.prep') prepStarted ??= performance.now();
            if (name === 'collect.prs' && prepStarted !== undefined) prepSec ??= (performance.now() - prepStarted) / secondsToMs;
            opts.mark?.(name, sub);
          },
        });
        try {
          const seats = [cellId(0), fallbackCell, cellId(2), cellId(3)].map(id => ctx.view.cells.find(c => c.id === id)?.writerSeat ?? null);
          const collectReads = reads;
          const unchanged = ctx.ports.readCell?.(cellId(0))?.writerSeat;
          const unchangedReads = reads;
          appendFileSync(leasePath, JSON.stringify(row(cellId(0), 'SIM-CHANGED')) + '\n');
          const changed = ctx.ports.readCell?.(cellId(0))?.writerSeat;
          const changedReads = reads;
          unlinkSync(leasePath);
          const missing = ctx.ports.readCell?.(fallbackCell)?.writerSeat;
          const removedSeat = ctx.ports.readCell?.(cellId(0))?.writerSeat ?? null;
          observation = { cells: ctx.view.cells.length, seats, collectReads, unchanged, unchangedReads, changed, changedReads, missing, removedSeat };
          return ctx;
        } catch (e) { ctx.close(); throw e; }
      },
    })({ stateRoot: root });
  } finally { JSON.parse = parse; }
  const report = parse(readFileSync(reportPath, 'utf8'));
  console.log(`${leaseResultPrefix}${JSON.stringify({ ...observation, leaseRows: fixtureLeaseRows, at: report.at, partial: report.partial ?? false,
    prepSec, collectBudgetSec: policy.collect_budget_sec })}`);
}

export function runLeaseTickFixture(root: string) {
  // NODE_ENV is dropped (not set to undefined): the PWA env pass declares it as a required literal union.
  const env: Record<string, string | undefined> = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' };
  delete env.NODE_ENV;
  const child = spawnSync(process.execPath, [import.meta.path, root, 'leases'], {
    cwd: root, encoding: 'utf8', timeout: wholeTickMs, killSignal: 'SIGKILL', env: env as NodeJS.ProcessEnv,
  });
  if (child.status !== 0) throw new Error(child.stderr || String(child.error ?? child.signal));
  const line = child.stdout.split('\n').find(line => line.startsWith(leaseResultPrefix));
  if (!line) throw new Error('Lease tick produced no observation');
  return JSON.parse(line.slice(leaseResultPrefix.length));
}

async function packTick(root: string) {
  const worlds = ['fixture-alpha', 'fixture-beta'] as const;
  const shardCount = 32; // A synthetic multi-shard pack for each world.
  const packRoot = join(root, 'worlds');
  for (const world of worlds) {
    const dir = join(packRoot, 'packs', world);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < shardCount; i++) {
      writeFileSync(join(dir, `shard-${i}.yaml`), JSON.stringify({
        schema: 1, world, scenarios: [{ id: `SCENE-${i}`, module: 'src/ux-sim/sim-world/supervisors/judge-butler-tick-over-wall-2.ts' }],
      }));
    }
  }
  const now = new Date();
  const cells: ButlerView['cells'] = Array.from({ length: fixtureCells }, (_, i) => ({
    id: `PACK-FIXTURE-${i}-E4`, status: 'yellow',
    title: `완료 경계 증거 명령: eln sim run ${worlds[i % worlds.length]}/SCENE-${i % shardCount}`,
  }));
  const io = await liveJudgeButlerIo();
  const policy = io.early();
  const e4Cap = policy.e4_runs_per_tick!;
  const view: ButlerView = { now, version: fixtureVersion, cells, prFacts: new Map(), holds: [], blocks: [], hands: [] };

  // This runs in a disposable child. Redirect only the pack filesystem boundary;
  // The body uses the normal evidenceCommandOf → parser → resolver chain.
  const { spyOn } = await import('bun:test');
  const packReads = [0, 0];
  let registryReads = 0;
  const read = fs.readFileSync;
  const list = fs.readdirSync;
  const exists = fs.existsSync;
  const stat = fs.statSync;
  const lstat = fs.lstatSync;
  const redirect = (path: unknown): unknown => {
    if (path === DEFAULT_SIM_WORLD_PACK_ROOT) return packRoot;
    if (typeof path === 'string' && path.startsWith(DEFAULT_SIM_WORLD_PACK_ROOT + sep))
      return packRoot + path.slice(DEFAULT_SIM_WORLD_PACK_ROOT.length);
    return path;
  };
  const spies = [
    spyOn(diskPackFiles, 'exists').mockImplementation(path => exists(redirect(path) as string)),
    spyOn(fs, 'existsSync').mockImplementation(path => exists(redirect(path) as typeof path)),
    spyOn(fs, 'statSync').mockImplementation(((path, ...args) =>
      Reflect.apply(stat, fs, [redirect(path), ...args])) as typeof stat),
    spyOn(fs, 'lstatSync').mockImplementation(((path, ...args) =>
      Reflect.apply(lstat, fs, [redirect(path), ...args])) as typeof lstat),
    spyOn(fs, 'readdirSync').mockImplementation(((path, ...args) => {
      const target = redirect(path);
      if (target === join(packRoot, 'packs')) registryReads++;
      return Reflect.apply(list, fs, [target, ...args]);
    }) as typeof list),
    spyOn(fs, 'readFileSync').mockImplementation(((path, ...args) => {
      const target = redirect(path);
      for (const [i, world] of worlds.entries()) {
        if (target === join(packRoot, 'packs', world, 'shard-0.yaml')) packReads[i]!++;
      }
      return Reflect.apply(read, fs, [target, ...args]);
    }) as typeof read),
  ];
  try {
    const byId = new Map(cells.map(cell => [cell.id, cell]));
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set<number>(), readCell: id => byId.get(id) ?? null,
      sign: id => { throw new Error(`Unexpected sign of unsigned E4 fixture ${id}`); },
      freshFacts: () => view.prFacts, expireHolds: () => [], post: () => null,
      answerHand: () => null, escalateHand: () => null,
    };
    await judgeButlerTickWith({
      ...io,
      voiceLlm: () => null, smart: async () => null, phaseBegin: () => null, recovery: () => null,
      beat: () => {}, liveWaitCells: async () => null, journalRollup: async () => {},
      liveContext: () => {
        const store = new MsgStore(join(root, 'messages.db'), { addressBook: null, cosDoor: null, readers: null });
        return { view, ports, store, inbox: mailVoiceInbox(store), stateRoot: root, close: () => store.close() };
      },
    })({ stateRoot: root });
    const report = JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as TickReport & {
      budget: { phases: Record<string, number>; signWindowSec: number };
    };
    console.log(packResultPrefix + JSON.stringify({
      cells: cells.length, classified: e4Cap + report.e4.cap + report.e4.noCommand,
      noCommand: report.e4.noCommand, packReads, registryReads, partial: report.partial ?? false,
      bodySec: report.budget.phases.body, bodyBudgetSec: report.budget.signWindowSec,
    }));
  } finally { for (const spy of spies) spy.mockRestore(); }
}

interface PackTickObservation {
  cells: number;
  classified: number;
  noCommand: number;
  packReads: number[];
  registryReads: number;
  partial: boolean;
  bodySec: number;
  bodyBudgetSec: number;
}

export function runPackTickFixture(root: string): PackTickObservation {
  const child = spawnSync(process.execPath, [import.meta.path, root, 'packs'], {
    cwd: root, encoding: 'utf8', timeout: wholeTickMs, killSignal: 'SIGKILL',
    env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' },
  });
  if (child.status !== 0) throw new Error(child.stderr || String(child.error ?? child.signal));
  const line = child.stdout.split('\n').find(line => line.startsWith(packResultPrefix));
  if (!line) throw new Error('Pack tick produced no observation');
  return JSON.parse(line.slice(packResultPrefix.length));
}

async function tick(root: string, mode: string) {
  setElanousConfigDir(root, 'flag');
  if (mode === 'leases') return leaseTick(root);
  if (mode === 'packs') return packTick(root);
  const io = await liveJudgeButlerIo();
  if (mode === 'blocked') {
    const policy = io.early();
    const fifo = spawnSync('mkfifo', [join(root, 'config.json')], { encoding: 'utf8' });
    if (fifo.status !== 0) throw new Error(fifo.stderr);
    await judgeButlerTickWith({
      ...io,
      processStartMs: Date.now,
      early: () => ({
        ...policy, tick_wall_budget_sec: fixtureWallSec,
        tick_finish_reserve_sec: 0, tick_report_reserve_sec: 0, tick_collect_stage_min_sec: 0,
      }),
    })({ stateRoot: root });
  } else {
    await judgeButlerTickWith(io)({ stateRoot: root });
  }
}

if (import.meta.main) await tick(process.argv[2]!, process.argv[3]!);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-TICK-OVER-WALL-2',
  title: 'A stalled collect records its phase and the next tick carries PR facts',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'judge-wall-'));
    try {
      const child = (mode: string, cutMs: number) => spawnSync(process.execPath, [import.meta.path, root, mode], {
        cwd: repo, encoding: 'utf8', timeout: cutMs, killSignal: 'SIGKILL',
        env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' },
      });
      const report = join(butlerHome(root), 'last-tick.json');
      const read = () => JSON.parse(readFileSync(report, 'utf8'));
      const blocked = child('blocked', wrapperMs);
      let killed;
      try { killed = read(); }
      catch { return { ok: false, reason: 'watchdog-report-missing', diff: String(blocked.stderr) }; }
      ctx.recorder.event('judge-butler.watchdog', { signal: blocked.signal, ...killed });
      if (blocked.signal !== 'SIGKILL' || killed.killedBy !== 'wall-watchdog' || killed.partial !== true
        || killed.deferred?.[0] !== 'collect.prep' || !(killed.budget?.phases?.['collect.prep'] > 0)
        || !(killed.budget.tickSec <= fixtureWallSec)) {
        return { ok: false, reason: 'watchdog-report-invalid', diff: JSON.stringify(killed) };
      }
      unlinkSync(join(root, 'config.json'));
      const recovered = child('recovered', wholeTickMs);
      if (recovered.status !== 0) return { ok: false, reason: 'recovery-child-failed', diff: String(recovered.stderr) };
      const next = read();
      // After a cut round the collecting goes on for the policy's short time only (JUDGE-KEEPS-WHAT-IT-CHECKED).
      const shortCollectSec = loadPrFactsCachePolicy().cutCollectSec, policyCollectSec = (await liveJudgeButlerIo()).early().collect_budget_sec!;
      ctx.recorder.event('judge-butler.recovered', { prevKilled: next.prevKilled, budget: next.budget });
      if (!(next.prevKilled?.phase === 'collect.prep' && next.prevKilled?.sec > 0
        && next.deferred?.includes('collect.fresh') && next.budget?.collectHardSec === shortCollectSec && shortCollectSec < policyCollectSec && !next.killedBy)) {
        return { ok: false, reason: 'recovery-report-invalid', diff: JSON.stringify(next) };
      }

      const leaseRoot = mkdtempSync(join(root, 'large-leases-'));
      const started = Date.now();
      const leases = runLeaseTickFixture(leaseRoot);
      ctx.recorder.event('judge-butler.large-leases', leases);
      if (leases.cells !== fixtureCells || leases.leaseRows !== fixtureLeaseRows || leases.collectReads !== 1
        || leases.partial !== false || !(Date.parse(leases.at) >= started)
        || !(leases.prepSec >= 0 && leases.prepSec < leases.collectBudgetSec)) {
        return { ok: false, reason: 'large-lease-tick-invalid', diff: JSON.stringify(leases) };
      }
      const packs = runPackTickFixture(mkdtempSync(join(root, 'large-packs-')));
      ctx.recorder.event('judge-butler.large-packs', { ...packs });
      if (packs.cells !== fixtureCells || packs.classified !== fixtureCells || packs.noCommand !== 0 ||
          packs.registryReads !== 1 || packs.packReads.join(',') !== '1,1' || packs.partial || !(packs.bodySec < packs.bodyBudgetSec)) {
        return { ok: false, reason: 'large-pack-tick-invalid', diff: JSON.stringify(packs) };
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
