import type { Command } from 'commander';
import { CliUserError } from './cli-user-error.js';
import type { Stage } from '../kit/stage-slots/policy.js';

interface OverrideOptions {
  why: string;
  until: string;
  floor?: string;
  stepDown?: string;
  ghMinShareLeft?: string;
}

function numeric(raw: string): number {
  if (!raw.trim()) throw new CliUserError('A slot or budget value cannot be blank');
  return Number(raw);
}

export function registerStageSlotsCommand(pipeline: Command, deps: {
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  report?: (line: string) => void;
} = {}): void {
  const slots = pipeline.command('stage-slots').description('Queue depth, median wait in minutes and latest slot changes')
    .option('--window <duration>', 'Lookback in minutes, hours or days (default from stage-slots policy)')
    .option('--state-root <dir>', 'State root (default: this instance)')
    .action(async opts => {
      const nowMs = (deps.now?.() ?? new Date()).getTime();
      (deps.report ?? console.log)((await import('./stage-slots-cli.js')).stageSlotsTable(opts, nowMs));
    });

  slots.command('override <stage>').description('OP or GUARDIAN only. Replace a stage decision until expiry. Omitted fields use policy defaults.')
    .requiredOption('--why <reason>', 'Reason for the temporary change')
    .requiredOption('--until <duration>', 'Positive duration such as 30m or 2h')
    .option('--floor <slots>', 'Minimum slots within available room')
    .option('--step-down <slots>', 'Decrease per step or "proportional"')
    .option('--gh-min-share-left <fraction>', 'Minimum remaining GitHub lane share for growth (0 to 1)')
    .action(async (stage: Stage, o: OverrideOptions) => {
      const { callerSeat } = await import('../kit/mail-route/sender.js');
      const actor = callerSeat(deps.env);
      if (actor !== 'OP' && actor !== 'GUARDIAN') throw new CliUserError('Stage overrides require an OP or GUARDIAN seat');
      const { parseUntil } = await import('../kit/op-phase/index.js');
      const { recordStageSlotsOverride } = await import('../kit/stage-slots/live.js');
      const now = deps.now?.() ?? new Date();
      const until = /^\d+[hm]$/u.test(o.until) ? parseUntil(o.until, now) : null;
      if (!until || !Number.isFinite(new Date(until).getTime()) || until <= now.getTime()) throw new CliUserError('Use a positive --until duration such as 30m or 2h');
      const row = {
        actor, stage, reason: o.why.trim(), at: now.toISOString(), expiresAt: new Date(until).toISOString(),
        ...(o.floor !== undefined && { floor: numeric(o.floor) }),
        ...(o.stepDown !== undefined && { stepDown: o.stepDown === 'proportional' ? null : numeric(o.stepDown) }),
        ...(o.ghMinShareLeft !== undefined && { ghMinShareLeft: numeric(o.ghMinShareLeft) }),
      } as const;
      try {
        recordStageSlotsOverride(row, { stateRoot: slots.opts().stateRoot, now });
      } catch (error) {
        throw new CliUserError(error instanceof Error ? error.message : String(error));
      }
      (deps.report ?? console.log)(JSON.stringify(row));
    });
}
