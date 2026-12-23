// Lifecycle setsid/double-fork/sync-busy/reaper/Windows/inherited-fd: N/A; no process ownership.
// LAND-RELEASE-MUST-FIRST: release must-land PRs board before other P0 PRs, in listed order, behind their parents;
// red/held listed PRs are skipped without blocking those behind; list updates apply mid-serve; release ends it;
// an unreadable ops-values ledger keeps the usual p0-first order and logs train.must-land-unreadable.
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registerLandTrainCommand, serveLandTrain } from '../../../cli/land-train-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { boardRecordPath } from '../../../release-loop/current-board.js';
import { resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { opsLedgerPath } from '../../../kit/ops-values/store.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, parseQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

const REPO = join(import.meta.dir, '../../../..');
const HEAD = 'a'.repeat(40);

function testPolicy() {
  const p = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
  return {
    ...p,
    train: { ...p.train, maxCars: 1, minCars: 1 },
    intake: { ...p.intake, workers: 1, window: 12, idleSec: 0.01, holdBackoffSec: 10 },
  };
}

function makeCar(pr: number, opts: { stackParent?: number; p0?: boolean; score?: number } = {}): Car {
  return {
    pr, head: HEAD, files: [`src/part-${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `receipt-${pr}`,
    leverage: { score: opts.score ?? 10, reasons: [], p0: opts.p0 ?? false },
    ...(opts.stackParent ? { stackParent: opts.stackParent } : {}),
  };
}

async function runCli(stateRoot: string, ledgerFile: string, args: string[]): Promise<string[]> {
  const out: string[] = [];
  const land = new Command('land');
  registerLandTrainCommand(land, {
    paths: () => ({ stateRoot, ledgerFile, repo: REPO, seatState: stateRoot }) as never,
    now: () => Date.UTC(2026, 11, 23),
    print: (line) => { out.push(line); },
  });
  await land.parseAsync(['train', ...args], { from: 'user' });
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-RELEASE-MUST-FIRST',
  title: 'Release must-land PRs board before other P0 PRs in listed order behind their parents',
  async run(ctx) {
    // Run-twice-safe: clean any prior run artifacts under universeRoot.
    const root = join(ctx.universeRoot, 'must-first');
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    resetOpsValuesMemo();

    const stateRoot = join(root, 'state');
    const ledgerFile = join(stateRoot, 'train.jsonl');
    const queueFile = join(stateRoot, 'hq-lane.queue');
    mkdirSync(stateRoot, { recursive: true });
    const env = { ...process.env, LAND_TRAIN_REPO: REPO, LAND_TRAIN_QUEUE: queueFile, ELANOUS_PREGATE_GREEN_DIR: join(stateRoot, 'green') };
    const paths = { stateRoot, ledgerFile, repo: REPO, seatState: stateRoot, greenDir: join(stateRoot, 'green') } as never;

    // 1. Official command writes the release must-land list: [102, 101, 103] for 0.4.25.
    //    Queue has: 201 (P0, high leverage), 100 (normal parent of 101), 101 (normal child), 102 (normal, will be held/red), 103 (normal), 300 (normal).
    await runCli(stateRoot, ledgerFile, ['must', 'set', '--release', '0.4.25', '102', '101', '103', '--by', 'OP', '--why', '0.4.25 cut']);
    const shown = await runCli(stateRoot, ledgerFile, ['must', 'show', '--json']);
    assert.equal(JSON.parse(shown[0]!).prs.join(','), '102,101,103');

    let lines: QueueLine[] = parseQueue('201|p0\n101|stack-parent:#100\n100|\n102|\n103|\n300|\n');
    const setQueue = (text: string) => { lines = parseQueue(text); };
    const queue = {
      ...fileQueueStore(queueFile, `${queueFile}.lk`),
      read: () => lines,
      take: (prs: readonly number[]) => { lines = lines.filter((q) => !prs.includes(q.pr)); },
      requeue: (back: readonly QueueLine[]) => { lines = [...back, ...lines]; },
      snapshot: () => lines.map((l) => `${l.pr}|${l.note}`).join('\n'),
      transact: (update: (before: string) => string | undefined) => {
        const next = update(lines.map((l) => `${l.pr}|${l.note}`).join('\n'));
        if (next !== undefined) lines = parseQueue(next);
        return true;
      },
    };
    const rows: Record<string, unknown>[] = [];
    const landed: number[] = [];
    let release: string | null = '0.4.25';
    let releaseGate!: () => void;
    let gateUsed = false;
    const midTrainGate = new Promise<void>((r) => { releaseGate = r; });

    // C1 + E1 + U1:
    // - #102 is held on intake (review-hold) -> skipped without stopping #101 or #103.
    // - #101 has parent #100 -> #100 boards right before #101, ahead of P0 #201.
    // - While #100 is in-flight, the list changes to `0.4.25:300,103` -> #300 boards before #103 and #201!
    const policy = testPolicy();
    let ticks = 0;
    const serveA = serveLandTrain(policy, paths, {
      queue,
      currentPolicy: () => policy,
      currentRelease: () => release,
      landed: (pr) => landed.includes(pr),
      ledger: (r) => { rows.push(r); },
      resolve: async (prs) => ({
        cars: prs.filter((pr) => pr !== 102).map((pr) =>
          pr === 101 ? makeCar(101, { stackParent: 100, score: 1 })
            : pr === 201 ? makeCar(201, { p0: true, score: 999 })
            : makeCar(pr, { score: 5 })),
        skipped: prs.includes(102) ? [{ pr: 102, why: 'review hold: pending', hold: { head: HEAD } }] : [],
      }),
      runTrain: async (cars) => {
        const pr = cars[0]!.pr;
        if (pr === 100 && !gateUsed) {
          gateUsed = true;
          // U1: list changes while train (#100) is running.
          await runCli(stateRoot, ledgerFile, ['must', 'set', '--release', '0.4.25', '300', '103', '--by', 'OP', '--why', 'reorder mid-train']);
          releaseGate();
          await midTrainGate;
        }
        landed.push(pr);
        return { ...emptyTrainResult(), status: 'done', landed: [{ pr, head: HEAD, train: 1 }] };
      },
      stop: () => ++ticks > 30 || queue.read().filter((q) => q.pr !== 102).length === 0,
    }, { wait: (ms) => Bun.sleep(ms) }, undefined, env);
    await serveA;

    assert.deepEqual(landed, [100, 300, 103, 201, 101],
      'parent #100 boards before #101; mid-run update puts #300 then #103 ahead of P0 #201 and normal #101; held #102 does not block');

    // A fresh serve over `text`, where `p0` is the P0 car: the order it lands in.
    const serveOrder = async (text: string, p0: number, realBoard = false): Promise<number[]> => {
      setQueue(text);
      const order: number[] = [];
      let ticks = 0;
      await serveLandTrain(policy, paths, {
        queue, currentPolicy: () => policy, ...(realBoard ? {} : { currentRelease: () => release }), ledger: (r) => { rows.push(r); },
        resolve: async (prs) => ({ cars: prs.map((pr) => makeCar(pr, { p0: pr === p0, score: pr === p0 ? 50 : 5 })), skipped: [] }),
        runTrain: async (cars) => { const pr = cars[0]!.pr; order.push(pr); return { ...emptyTrainResult(), status: 'done', landed: [{ pr, head: HEAD, train: 1 }] }; },
        stop: () => ++ticks > 10 || queue.read().length === 0,
      }, { wait: (ms) => Bun.sleep(ms) }, undefined, env);
      return order;
    };
    // 2. After a restart the list still holds for its own release and ends with it.
    await runCli(stateRoot, ledgerFile, ['must', 'set', '--release', '0.4.25', '402', '--by', 'OP', '--why', '0.4.25 only']);
    // …also from behind more waiting PRs than one pick reads (intake.window 12)
    const crowd = Array.from({ length: 14 }, (_, i) => `${411 + i}|\n`).join('');
    assert.deepEqual((await serveOrder(`401|p0\n${crowd}402|\n`, 401)).slice(0, 2), [402, 401], 'a restarted serve keeps the list of its release');
    release = '0.4.26';
    const landedAfterRelease = await serveOrder('401|p0\n402|\n', 401);
    assert.deepEqual(landedAfterRelease, [401, 402], 'expired release list ends with 0.4.25; P0 #401 boards first in 0.4.26');

    // The current release cannot be read: the list may belong to an old one, so it orders nothing and the ledger says so.
    release = null;
    assert.deepEqual(await serveOrder('601|\n402|\n602|p0\n', 602), [602, 601, 402], 'an unknown release keeps the usual order');
    assert.ok(rows.some((r) => r.event === 'train.must-land-unreadable' && String(r.error).includes('current release unreadable')));
    rows.length = 0;

    // The same through the real board record: read, broken, absent. Only the first one orders the train.
    const before = getElanousConfigDirOverride();
    setElanousConfigDir(join(root, 'universe'));
    try {
      const board = boardRecordPath();
      mkdirSync(dirname(board), { recursive: true });
      const orderFor = async (record: string | null) => {
        rows.length = 0;
        if (record === null) rmSync(board); else writeFileSync(board, record);
        const order = await serveOrder('601|\n402|\n602|p0\n', 602, true);
        return `${order} ${rows.some((r) => r.event === 'train.must-land-unreadable')}`;
      };
      const good = JSON.stringify({ current: '0.4.25', previous: '0.4.24', flippedAt: '2026-12-23T06:00:00Z', by: 'sim', cause: 'sim', seq: 1 });
      // a broken record is not answered by the older `release.graph.version`
      const config = join(root, 'universe', 'config.json');
      writeFileSync(config, JSON.stringify({ release: { graph: { version: '0.4.25' } } }));
      const orders = [await orderFor(good), await orderFor('{broken')];
      rmSync(config);
      assert.deepEqual([...orders, await orderFor(null)], ['402,602,601 false', '602,601,402 true', '602,601,402 true']);
    } finally { if (before) setElanousConfigDir(before); else resetElanousConfigDir(); }

    // 2b. A whole window of listed PRs waits for files in flight: the listed PR and the P0 behind it board beside that train.
    release = '0.4.25';
    const blocked = Array.from({ length: 12 }, (_, i) => 711 + i);
    await runCli(stateRoot, ledgerFile, ['must', 'set', '--release', '0.4.25', '700', ...blocked.map(String), '730', '--by', 'OP', '--why', 'busy window']);
    setQueue(`${[700, ...blocked, 730].map((pr) => `${pr}|\n`).join('')}731|p0\n`);
    const beside: number[] = []; let inFlight = true; let waited = 0; let turns = 0;
    const wide = { ...policy, intake: { ...policy.intake, workers: 2 } };
    await serveLandTrain(wide, paths, {
      queue, currentPolicy: () => wide, currentRelease: () => release, ledger: (r) => { rows.push(r); },
      resolve: async (prs) => ({ cars: prs.map((pr) => ({ ...makeCar(pr), ...(pr < 730 ? { files: ['src/shared.ts'] } : {}) })), skipped: [] }),
      runTrain: async (cars) => {
        const pr = cars[0]!.pr;
        if (pr === 700) { while (beside.length < 2 && ++waited < 200) await Bun.sleep(10); inFlight = false; } else if (inFlight) beside.push(pr);
        return { ...emptyTrainResult(), status: 'done', landed: [{ pr, head: HEAD, train: 1 }] };
      },
      stop: () => ++turns > 400 || !inFlight,
    }, { wait: (ms) => Bun.sleep(ms) }, undefined, env);
    assert.deepEqual(beside, [730, 731], 'a blocked window hides neither the listed PR nor the P0 behind it');

    // 3. Unreadable ops-values ledger: keeps usual p0-first order and logs train.must-land-unreadable.
    release = '0.4.26';
    writeFileSync(opsLedgerPath(stateRoot), 'not-a-sqlite-db');
    resetOpsValuesMemo();
    const landedUnreadable = await serveOrder('501|\n502|p0\n', 502);
    assert.deepEqual(landedUnreadable, [502, 501], 'unreadable list keeps usual p0-first order');
    assert.ok(rows.some((r) => r.event === 'train.must-land-unreadable'), 'unreadable list says so in ledger');

    ctx.recorder.event('land.release-must-first', { landed, landedAfterRelease, landedUnreadable });
    return { ok: true };
  },
}];
