// LAND-URGENT-ORDER-DOOR: release-order command and the next eligible train pick.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerLandTrainCommand, serveLandTrain } from '../../../cli/land-train-cli.js';
import { readMustLandList } from '../../../land-graph/train/must-land.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, pickTrain, type ServeDeps } from '../../../land-graph/train/queue.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { livePaths } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-URGENT-ORDER-DOOR', title: 'Release order records a reason',
  async run(ctx) {
    const root = ctx.universeRoot;
    const ledger = join(root, 'land-graph/train.jsonl');
    const out: string[] = [];
    const land = new Command('land');
    const promoted = Date.parse('2026-12-24T08:00:00Z');
    registerLandTrainCommand(land, { paths: () => ({ stateRoot: root, ledgerFile: ledger }) as never, now: () => promoted, env: { NODE_ENV: 'test' }, print: line => out.push(line) });
    await land.parseAsync(['train', 'must', 'set', '45113', '--release', '0.4.27', '--by', 'OP', '--why', 'Production outage', '--json'], { from: 'user' });
    let rows: Record<string, unknown>[];
    try { rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)); }
    catch (e) { return simWorldFailure(`order ledger unreadable: ${String(e)}`); }
    ctx.recorder.event('order', { rows, out });
    if (!rows.some(row => row.event === 'train.must-land-set' && row.by === 'OP' && row.why === 'Production outage' && JSON.stringify(row.prs) === '[45113]')) return simWorldFailure('explicit actor and reason not recorded');
    const file = join(root, 'land-graph/train/queue');
    mkdirSync(join(root, 'land-graph/train'), { recursive: true });
    writeFileSync(file, '45114|normal\n45113|normal\n');
    const queue = fileQueueStore(file);
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const car = (pr: number): Car => ({ pr, head: pr.toString(16).padStart(40, 'a'), files: [`src/ux-sim/fixture-${pr}.test.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN/fixture' });
    const deps = { queue, mustLandList: () => readMustLandList(root, '0.4.27')?.prs ?? null,
      resolve: async (prs: readonly number[]) => ({ cars: prs.map(car), skipped: [] }), ledger: () => {} } as unknown as ServeDeps;
    const picked = await pickTrain(deps, policy, new Set(), new Set());
    ctx.recorder.event('picked', { prs: picked.map(c => c.pr) });
    if (picked[0]?.pr !== 45113) return simWorldFailure(`promoted PR was not first: ${picked.map(c => c.pr).join(',')}`);
    let clock = promoted + 3599999, waits = 0;
    const observedAt: number[] = [];
    const env = { ...process.env, LAND_TRAIN_REPO: root, LAND_TRAIN_QUEUE: file, ELANOUS_PREGATE_GREEN_DIR: join(root, 'green') };
    const paths = { ...livePaths(env), seatState: root, stateRoot: root, ledgerFile: ledger };
    const github = { listPrs: async () => [], prNow: async () => null, heads: () => new Map<number, string>(), head: () => null,
      view: async (pr: number) => { observedAt.push(clock); if (pr !== 45113) throw new Error('unexpected PR'); return { ok: true, stdout: Buffer.from('{"state":"closed","merged_at":"2026-12-24T08:42:00Z"}') }; } };
    await serveLandTrain(policy, paths, { queue, now: () => clock, stop: () => waits >= 1,
      ledger: () => {}, resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('unexpected train'); } },
      { wait: async () => { waits++; clock += policy.intake.idleSec * 1000; } }, github, env);
    if (JSON.stringify(observedAt) !== '[1798102829999]') return simWorldFailure(`service observation time incorrect: ${JSON.stringify(observedAt)}`);
    rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (!rows.some(row => row.event === 'train.urgent-outcome' && row.pr === 45113 && row.by === 'OP' && row.why === 'Production outage' && row.outcome === 'landed' && row.mergedAt === '2026-12-24T08:42:00Z')) return simWorldFailure('promotion and one-hour outcome not together');
    const bad = new Command('land');
    registerLandTrainCommand(bad, { paths: () => ({ stateRoot: root, ledgerFile: ledger }) as never, env: { NODE_ENV: 'test' }, print: () => {} });
    const before = process.exitCode;
    const oldError = console.error;
    const errors: string[] = [];
    try {
      process.exitCode = 0;
      console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
      await bad.parseAsync(['train', 'must', 'set', '45114', '--release', '0.4.27', '--why', '   ', '--json'], { from: 'user' });
      if (process.exitCode !== 1 || !errors.some(e => e.includes('explicit reason is required'))) return simWorldFailure('blank reason was accepted');
    } finally { console.error = oldError; process.exitCode = before; }
    return { ok: true };
  },
}];
