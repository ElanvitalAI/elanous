// SCENE-AUTHOR-E761275137C173E97752C1BC — a car that leaves the train names why.
// Reviewed fix #48398 @86d0806df0041200dfca51c7e2044553c406ff38: runLandTrain tells onCarLeft the
// outcome, and serveQueue writes that outcome as reason on train.car-left. codeOf then keeps a
// landing out of the refusal count and codes a divert as train.car-left:diverted. A row with no
// reason counted every departure, including landings, as one refusal.
// Real entry point: serveQueue → runLandTrain (graphs/land/train.yaml) with the shipped land-train
// policy. Synthetic cars and fake git/check ports only. The disabling mutation deletes `reason`
// from the ledger line in src/land-graph/train/queue.ts and reloads that module; the same events
// must then fail this scene. No shadow mode.
// 칸: TRAIN-CAR-LEFT-NO-REASON · SCENE-AUTHOR-E761275137C173E97752C1BC
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { QueueLine, ServeDeps } from '../../../land-graph/train/queue.js';
import { codeOf, type RefusalTable, type Row } from '../../../land-graph/train/refusals.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const policyPath = new URL('../../../../graphs/policies/land-train.yaml', import.meta.url);
const situationsPath = new URL('../../../../graphs/land/train-situations.yaml', import.meta.url);
const queueSourcePath = join(import.meta.dir, '../../../land-graph/train/queue.ts');

/** The live run that held a diverted car's files until the whole train ended (12-12 train.jsonl). */
const LIVE_RUN_ID = 'mxj8crb2';

type Departure = { event: 'train.car-left'; pr: number; outcome: string; reason: string; freed: number; aboard: number[] };

const car = (pr: number, file: string): Car => ({
  pr, head: pr.toString(16).padStart(40, 'a'), files: [file],
  changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true,
});

function ports(situations: ReturnType<typeof parseTrainSituations>): TrainPorts {
  let main = 1;
  return {
    async main() { return main.toString(16).padStart(40, 'c'); },
    freshness: {
      async inspect(item) {
        // #1 is behind on its own file and its refreshed merge fails pre-tsc → diverted.
        // #2 and #3 have not been touched by main → they board.
        return { base: 'b'.repeat(40), behind: item.pr === 1 ? 4 : 0, ageH: 1, conflict: false, touched: item.pr === 1 ? 2 : 0 };
      },
      async pretsc(item) {
        return item.pr === 1
          ? { verdict: 'red', detail: 'TSC_ERR src/x.ts' }
          : { verdict: 'green', detail: 'pretsc green' };
      },
      divert() {},
    },
    async build(_base, train) { return { commit: 'd'.repeat(40), merged: [...train], conflicts: [] }; },
    async check() { return { verdict: 'green', detail: 'combined green', signature: '' }; },
    async land(item) { main += 1; return { landed: true, detail: 'landed', mergeSha: item.head.slice(0, 12) }; },
    now: () => 0,
    ledger() {},
    situations: () => situations,
    history: () => [],
  };
}

const REASONED_LINE = "deps.ledger({ event: 'train.car-left', pr, outcome, reason: outcome, freed: freed.length, aboard: [...aboard] });";
const STRIPPED_LINE = "deps.ledger({ event: 'train.car-left', pr, freed: freed.length, aboard: [...aboard] });";

type QueueModule = typeof import('../../../land-graph/train/queue.js');

/**
 * Load serveQueue. `stripReason` is the disabling mutation: a temp copy of queue.ts drops outcome and
 * reason from the ledger line, then the real module loader imports that copy. The product file is not
 * rewritten. The copy sits next to queue.ts so its relative imports resolve.
 */
async function loadQueue(stripReason: boolean): Promise<{ queue: QueueModule; release(): void }> {
  if (!stripReason) return { queue: await import('../../../land-graph/train/queue.js'), release() {} };
  const source = readFileSync(queueSourcePath, 'utf8');
  if (!source.includes(REASONED_LINE)) throw new Error('disabling mutation: the reasoned car-left ledger line is not in queue.ts');
  // Next to the real module so relative imports resolve. The caller deletes it after the serve returns.
  const copy = join(import.meta.dir, '../../../land-graph/train', `queue-no-reason-${process.pid}.ts`);
  writeFileSync(copy, source.replace(REASONED_LINE, STRIPPED_LINE));
  try {
    const queue = await import(pathToFileURL(copy).href) as QueueModule;
    return { queue, release() { rmSync(copy, { force: true }); } };
  } catch (error) {
    rmSync(copy, { force: true });
    throw error;
  }
}

/** One serve: #1 diverts, #2 lands on the same run, #3 boards on the freed file before that run ends. */
async function departures(root: string, policy: LandTrainPolicy, queue: QueueModule): Promise<{ rows: Record<string, unknown>[]; order: string[] }> {
  mkdirSync(root, { recursive: true });
  const situations = parseTrainSituations(readFileSync(situationsPath, 'utf8'));
  const cars = [car(1, 'src/x.ts'), car(2, 'src/y.ts'), car(3, 'src/x.ts')];
  let lines: QueueLine[] = queue.parseQueue('1\n2\n3');
  const ledger: Record<string, unknown>[] = [];
  const order: string[] = [];
  const running = new Set<string>();
  let picks = 0;
  const hold = Promise.withResolvers<void>();
  const open = setTimeout(() => hold.resolve(), 3000);
  const deps: ServeDeps = {
    queue: {
      read: () => lines,
      take: (prs) => { lines = lines.filter((line) => !prs.includes(line.pr)); },
      requeue: () => {},
    },
    resolve: async (prs) => ({ cars: cars.filter((item) => prs.includes(item.pr)), skipped: [] }),
    ledger: (event) => {
      ledger.push(event);
      // The serve picks again only after idle_sec. A departure opens that gap immediately.
      if (event.event === 'train.car-left') hold.resolve();
    },
    async runTrain(train, hooks) {
      const name = train.map((item) => item.pr).join(',');
      order.push(`start ${name}`);
      running.add(name);
      try {
        return await runLandTrain(train, ports(situations), policy, { root: join(root, name.replace(/,/g, '-')), ...hooks });
      } finally {
        running.delete(name);
        order.push(`end ${name}`);
      }
    },
    async wait() {
      picks += 1;
      if (picks === 1) await hold.promise;
      await Bun.sleep(1);
    },
    stop: () => (lines.length === 0 && running.size === 0) || picks >= 80,
  };
  try {
    await queue.serveQueue(deps, policy);
  } finally {
    clearTimeout(open);
    hold.resolve();
  }
  return { rows: ledger.filter((event) => event.event === 'train.car-left'), order };
}

const EXPECTED: Departure[] = [
  { event: 'train.car-left', pr: 1, outcome: 'diverted', reason: 'diverted', freed: 1, aboard: [2] },
  { event: 'train.car-left', pr: 2, outcome: 'landed', reason: 'landed', freed: 1, aboard: [] },
  { event: 'train.car-left', pr: 3, outcome: 'landed', reason: 'landed', freed: 1, aboard: [] },
];

function codes(rows: readonly Record<string, unknown>[], table: RefusalTable): (string | null)[] {
  return rows.map((row) => codeOf(row as Row, table)?.code ?? null);
}

/** U1: 13 PRs leave the train over a synthetic 1-hour window with landed, diverted, culprit, and dropped outcomes. */
async function thirteenDepartures(root: string, policy: LandTrainPolicy, queue: QueueModule): Promise<Record<string, unknown>[]> {
  mkdirSync(root, { recursive: true });
  const situations = parseTrainSituations(readFileSync(situationsPath, 'utf8'));
  const cars: Car[] = Array.from({ length: 13 }, (_, idx) => {
    const pr = 100 + idx;
    return {
      ...car(pr, `src/f${idx}.ts`),
      ...(pr === 111 ? { receipt: 'RED' as const } : {}),
    };
  });
  let clockMs = 0;
  let main = 1;
  const hourPorts: TrainPorts = {
    async main() { return main.toString(16).padStart(40, 'c'); },
    freshness: {
      async inspect(item) {
        return { base: 'b'.repeat(40), behind: item.pr === 109 ? 4 : 0, ageH: 1, conflict: false, touched: item.pr === 109 ? 2 : 0 };
      },
      async pretsc(item) {
        return item.pr === 109 ? { verdict: 'red', detail: 'TSC_ERR src/f9.ts' } : { verdict: 'green', detail: 'pretsc green' };
      },
      divert() {},
    },
    async build(_base, train) { return { commit: 'd'.repeat(40), merged: [...train], conflicts: [] }; },
    async check(_commit, _main, train) {
      return train.some((item) => item.pr === 110)
        ? { verdict: 'red', detail: 'test failure', signature: 'sig-110' }
        : { verdict: 'green', detail: 'combined green', signature: '' };
    },
    async land(item) {
      if (item.pr === 112) return { landed: false, held: true, detail: 'transport unavailable' };
      if (item.pr === 111) return { landed: false, detail: 'rejected by branch protection' };
      main += 1;
      return { landed: true, detail: 'landed', mergeSha: item.head.slice(0, 12) };
    },
    now: () => clockMs,
    ledger() {},
    situations: () => situations,
    history: () => [],
  };
  let lines: QueueLine[] = queue.parseQueue(cars.map((c) => String(c.pr)).join('\n'));
  const ledger: Record<string, unknown>[] = [];
  const running = new Set<string>();
  let picks = 0;
  const deps: ServeDeps = {
    queue: {
      read: () => lines,
      take: (prs) => { lines = lines.filter((line) => !prs.includes(line.pr)); },
      requeue: () => {},
    },
    resolve: async (prs) => ({ cars: cars.filter((item) => prs.includes(item.pr)), skipped: [] }),
    ledger: (event) => { ledger.push(event); },
    async runTrain(train, hooks) {
      clockMs += 4 * 60_000;
      const name = train.map((item) => item.pr).join(',');
      running.add(name);
      try {
        return await runLandTrain(train, hourPorts, policy, { root: join(root, name.replace(/,/g, '-')), ...hooks });
      } finally {
        running.delete(name);
      }
    },
    async wait() { picks += 1; await Bun.sleep(5); },
    stop: () => (lines.length === 0 && running.size === 0) || picks >= 500,
  };
  await queue.serveQueue(deps, policy);
  return ledger.filter((event) => event.event === 'train.car-left');
}

const VALID_OUTCOMES = new Set(['landed', 'diverted', 'held', 'culprit', 'dropped']);

async function prove(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const yaml = readFileSync(policyPath, 'utf8');
  const policy = parseLandTrainPolicy(yaml);
  const table = parseTrainSituations(readFileSync(situationsPath, 'utf8')).refusals;
  if (policy.intake.releaseLeftCars !== true) {
    return { ok: false, diff: `shipped release_left_cars must be true, got ${String(policy.intake.releaseLeftCars)}` };
  }
  if (!table) return { ok: false, diff: 'shipped train-situations refusals table is missing' };
  const root = join(ctx.universeRoot, `${ctx.engine}-s${ctx.seed}`);
  const fixedLoaded = await loadQueue(false);
  const fixed = await departures(join(root, 'fixed'), policy, fixedLoaded.queue);
  const fixedCodes = codes(fixed.rows, table);
  if (fixed.order[0] !== 'start 1,2' || !fixed.order.includes('end 1,2') || !fixed.order.includes('start 3')) {
    fixedLoaded.release();
    return { ok: false, diff: `the real serve did not run both trains: ${fixed.order.join(' | ')}` };
  }
  if (!isDeepStrictEqual(fixed.rows, EXPECTED)) {
    fixedLoaded.release();
    return { ok: false, diff: `fixed: expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(fixed.rows)}` };
  }
  if (!isDeepStrictEqual(fixedCodes, ['train.car-left:diverted', null, null])) {
    fixedLoaded.release();
    return { ok: false, diff: `fixed codes: expected diverted then two non-refusals, got ${JSON.stringify(fixedCodes)}` };
  }
  const hourRows = await thirteenDepartures(join(root, 'hour13'), policy, fixedLoaded.queue);
  fixedLoaded.release();
  // E1: the held land result must release its file and be recorded without losing the outcome.
  const heldRows = hourRows.filter((row) => row.pr === 112);
  const held = heldRows[0];
  if (heldRows.length !== 1 || held?.outcome !== 'held' || held.reason !== 'held' || held.freed !== 1) {
    return { ok: false, diff: `E1 PR 112 expected one file release with outcome=held reason=held freed=1, observed ${JSON.stringify(heldRows)}` };
  }
  // U1: the 13-PR window must also contain this exact held outcome, not merely any valid outcome.
  const hourHeld = hourRows.filter((row) => row.pr === 112 && row.outcome === 'held' && row.reason === 'held');
  if (hourHeld.length !== 1) {
    return { ok: false, diff: `U1 expected one PR 112 departure with outcome=held reason=held among 13, observed ${JSON.stringify(hourRows.filter((row) => row.pr === 112))}` };
  }
  const expectedHour = new Map<number, string>([
    ...Array.from({ length: 9 }, (_, i) => [100 + i, 'landed'] as [number, string]),
    [109, 'diverted'], [110, 'culprit'], [111, 'dropped'], [112, 'held'],
  ]);
  for (const [pr, expected] of expectedHour) {
    const rows = hourRows.filter((row) => row.pr === pr);
    if (rows.length !== 1 || rows[0].outcome !== expected || rows[0].reason !== expected) {
      return { ok: false, diff: `U1 PR ${pr} expected one departure with outcome=${expected} reason=${expected}, observed ${JSON.stringify(rows)}` };
    }
  }
  const badHour = hourRows.filter((row) =>
    typeof row.reason !== 'string' || row.reason.length === 0
    || !VALID_OUTCOMES.has(String(row.outcome)) || row.outcome !== row.reason);
  const hourOutcomes = new Set(hourRows.map((row) => String(row.outcome)));
  if (hourRows.length !== 13 || badHour.length > 0
    || !hourOutcomes.has('landed') || !hourOutcomes.has('diverted')
    || !hourOutcomes.has('culprit') || !hourOutcomes.has('dropped')) {
    return { ok: false, diff: `13-PR hour expected 13 reasoned departures across landed/diverted/culprit/dropped, got count=${hourRows.length} outcomes=${JSON.stringify([...hourOutcomes])} bad=${JSON.stringify(badHour)}` };
  }
  let disabled: Awaited<ReturnType<typeof departures>>;
  let release = () => {};
  try {
    const loaded = await loadQueue(true);
    release = loaded.release;
    disabled = await departures(join(root, 'disabled'), policy, loaded.queue);
  } catch (error) {
    release();
    return { ok: false, diff: `disabling mutation did not load: ${error instanceof Error ? error.message : String(error)}` };
  }
  release();
  const disabledCodes = codes(disabled.rows, table);
  ctx.recorder.event('train.car-left-reason', {
    engine: ctx.engine,
    liveRunId: LIVE_RUN_ID,
    fix: '86d0806df004',
    fixed: fixed.rows,
    fixedCodes,
    hourOutcomes: [...hourOutcomes],
    disabled: disabled.rows,
    disabledCodes,
  });
  ctx.recorder.event('simkit.metric', { tasks: 2, completed: 1, hints: 0, calls: 2, costUsd: 0, timeMs: 0 });
  // The pre-fix row named neither outcome nor reason, so codeOf counted every departure — a landing
  // included — as the one refusal train.car-left. That is the failure this scene pins.
  const mutationFailed = disabled.rows.length === EXPECTED.length
    && disabled.rows.every((row) => row.reason === undefined && row.outcome === undefined)
    && isDeepStrictEqual(disabledCodes, ['train.car-left', 'train.car-left', 'train.car-left']);
  if (!mutationFailed) {
    return { ok: false, diff: `disabling mutation must count every departure as train.car-left, got ${JSON.stringify({ rows: disabled.rows, codes: disabledCodes })}` };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-CAR-LEFT-NO-REASON',
    title: 'A car that leaves the train names its outcome and reason at the real train entry point',
    engines: ['legacy', 'graph'],
    run: prove,
  },
];
