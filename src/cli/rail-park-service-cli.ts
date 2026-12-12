// RAIL-PARK-RESUME-1 — registered-service park/resume handlers on the real rail CLI.
import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import {
  railParkWorkPath,
  readRailParkSnapshot,
  reconcileRailParkReceipt,
  withRailParkLedger,
  writeRailParkWork,
  type RailParkReceipt,
  type RailParkWork,
} from '../kit/stage-ledger/rail-service-adapters.js';

export interface RailParkServiceCliDeps {
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  readonly stateRoot?: string;
}

function emit(deps: RailParkServiceCliDeps, code: number, body: unknown): number {
  (deps.out ?? ((line: string) => process.stdout.write(`${line}\n`)))(JSON.stringify(body));
  return code;
}

function fail(deps: RailParkServiceCliDeps, reason: string): number {
  (deps.err ?? ((line: string) => process.stderr.write(`${line}\n`)))(`rail service: ${reason}`);
  return 2;
}

/** Park one registered service's work row in the caller's isolated store. */
export function railServicePark(
  opts: { service?: string; work?: string; version?: string; epoch?: string; checkpoint?: string },
  deps: RailParkServiceCliDeps = {},
): number {
  if (!opts.service || !opts.work || !opts.version || !deps.stateRoot) return fail(deps, 'service, work, version, and --config-dir are required');
  const epoch = Number(opts.epoch ?? '0');
  if (!Number.isSafeInteger(epoch) || epoch < 0) return fail(deps, 'epoch must be a non-negative integer');
  const { stateRoot } = deps;
  const work: RailParkWork = {
    schema: 'rail-park@1',
    service: opts.service,
    workId: opts.work,
    startedVersion: opts.version,
    epoch,
    checkpointRef: opts.checkpoint ?? null,
    state: 'parked',
    receipt: null,
  };
  try {
    const owner = withRailParkLedger(stateRoot, () => {
      const file = railParkWorkPath(stateRoot, work.service, work.workId);
      const stored = readRailParkSnapshot(stateRoot, work.workId).get(work.workId);
      if (stored) return stored.service;
      writeRailParkWork(file, work);
      return null;
    });
    if (owner !== null) return fail(deps, `work is already registered to ${owner}`);
    return emit(deps, 0, { ok: true, effect: 'parked', work });
  } catch (error) {
    return fail(deps, error instanceof Error ? error.message : String(error));
  }
}

/** Apply one receipt through the registered reconciler and persist only an applied change. */
export function railServiceResume(file: string | undefined, deps: RailParkServiceCliDeps = {}): number {
  if (!file || !deps.stateRoot) return fail(deps, 'receipt file and --config-dir are required');
  let receipt: RailParkReceipt;
  try {
    receipt = JSON.parse(readFileSync(file, 'utf8')) as RailParkReceipt;
  } catch (error) {
    return fail(deps, error instanceof Error ? error.message : String(error));
  }
  if (receipt?.schema !== 'rail-park@1' || !receipt.service || !receipt.workId) return fail(deps, 'receipt is not rail-park@1');
  const { stateRoot } = deps;
  try {
    const result = withRailParkLedger(stateRoot, () => {
      const path = railParkWorkPath(stateRoot, receipt.service, receipt.workId);
      const stored = readRailParkSnapshot(stateRoot, receipt.workId).get(receipt.workId);
      if (!stored || stored.service !== receipt.service) return null;
      const result = reconcileRailParkReceipt(stored, receipt);
      if (result.effect === 'applied') writeRailParkWork(path, result.work);
      return result;
    });
    if (!result) return emit(deps, 0, { ok: true, effect: 'held', reason: 'outside-registered-position' });
    return emit(deps, 0, { ok: true, effect: result.effect, work: result.work });
  } catch (error) {
    return fail(deps, error instanceof Error ? error.message : String(error));
  }
}

/** List every durable position, including dispositions already receipted. */
export function railServiceSnapshot(deps: RailParkServiceCliDeps = {}): number {
  const { stateRoot } = deps;
  if (!stateRoot) return fail(deps, '--config-dir is required');
  try {
    const work = withRailParkLedger(stateRoot, () => [...readRailParkSnapshot(stateRoot).values()]
      .sort((a, b) => a.workId.localeCompare(b.workId)));
    return emit(deps, 0, { ok: true, work });
  } catch (error) {
    return fail(deps, error instanceof Error ? error.message : String(error));
  }
}

export function registerRailParkServiceCommand(program: Command, deps: RailParkServiceCliDeps = {}): void {
  const rail = program.commands.find((command) => command.name() === 'rail') ?? program.command('rail');
  const service = rail.command('service').description('registered-service park and resume through the rail-park@1 reconciler');
  service.command('park')
    .requiredOption('--service <name>')
    .requiredOption('--work <id>')
    .requiredOption('--version <sha>')
    .option('--epoch <n>', 'parked epoch', '0')
    .option('--checkpoint <ref>')
    .action((opts: { service: string; work: string; version: string; epoch?: string; checkpoint?: string }) => {
      process.exitCode = railServicePark(opts, deps);
    });
  service.command('snapshot')
    .description('list stored work owners, epochs, checkpoints and receipts')
    .action(() => { process.exitCode = railServiceSnapshot(deps); });
  service.command('resume')
    .argument('<receipt>', 'rail-park@1 receipt JSON file')
    .action((file: string) => { process.exitCode = railServiceResume(file, deps); });
}
