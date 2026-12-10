// RAIL-PARK-RESUME-1 — registered-service park/resume through the real CLI handlers.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const SERVICE = 'mission-worker';
const WORK = 'mission-12';
const VERSION = 'build-before-install';
const CHECKPOINT = 'checkpoints/mission-12/4';

interface HandlerBody {
  readonly ok?: boolean;
  readonly effect?: string;
  readonly work?: { readonly state?: string; readonly workId?: string; readonly receipt?: { readonly kind?: string } | null };
}

async function call(configDir: string, args: readonly string[]): Promise<HandlerBody> {
  const result = await simCli(['--config-dir', configDir, 'rail', 'service', ...args], {
    mode: 'spawn',
    stateRoot: configDir,
    configRoot: configDir,
    allowPaths: [['rail', 'service', 'park'], ['rail', 'service', 'resume']],
    timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) throw new Error(`${args.join(' ')} exited ${result.exitCode}: ${result.stderr}`);
  return JSON.parse(result.stdout) as HandlerBody;
}

/** Drive the registered handlers in one temporary universe and record the main baseline. */
export async function observeParkResume(seed: number): Promise<{
  baseline: string;
  kept: boolean;
  receipted: boolean;
  outsideHeld: boolean;
}> {
  const configDir = mkdtempSync(join(tmpdir(), `rail-park-resume-${seed}-`));
  try {
    const parked = await call(configDir, ['park', '--service', SERVICE, '--work', WORK, '--version', VERSION, '--epoch', '4', '--checkpoint', CHECKPOINT]);
    const baseline = JSON.stringify(parked.work);
    const failure = join(configDir, 'failure.json');
    writeFileSync(failure, JSON.stringify({
      schema: 'rail-park@1', service: SERVICE, workId: WORK, startedVersion: VERSION,
      epoch: 4, checkpointRef: CHECKPOINT, kind: 'requeue',
    }));
    const failed = await call(configDir, ['resume', failure]);
    const replay = await call(configDir, ['resume', failure]);
    const outside = join(configDir, 'outside.json');
    writeFileSync(outside, JSON.stringify({
      schema: 'rail-park@1', service: SERVICE, workId: 'mission-other', startedVersion: VERSION,
      epoch: 4, checkpointRef: CHECKPOINT, kind: 'requeue',
    }));
    const held = await call(configDir, ['resume', outside]);
    return {
      baseline,
      kept: failed.effect === 'applied' && failed.work?.workId === WORK && failed.work.state === 'requeued' && failed.work.receipt?.kind === 'requeue',
      receipted: replay.effect === 'duplicate' && replay.work?.state === 'requeued',
      outsideHeld: held.effect === 'held',
    };
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-PARK-RESUME',
  title: 'Registered-service work survives a failure receipt and an outside input stays put',
  async run(ctx) {
    const observed = await observeParkResume(ctx.seed);
    ctx.recorder.event('rail-park-resume', { seed: ctx.seed, kept: observed.kept, receipted: observed.receipted, outsideHeld: observed.outsideHeld });
    if (observed.baseline && observed.kept && observed.receipted && observed.outsideHeld) return { ok: true };
    return { ok: false, reason: 'work-lost', diff: JSON.stringify(observed) };
  },
}];
