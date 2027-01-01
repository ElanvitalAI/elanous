// PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-E1 — preserve the shipped money-key behavior.
// Use the delivered scene's real CLI entry path and pin its externally visible result
// with independent literals; no product behavior is reimplemented here.
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { moneyScene } from './GOAL-OPS-VALUES-MONEY-KEYS-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-E1',
  title: 'Previously delivered money-key behavior remains intact when the remaining piece is added',
  async run(ctx) {
    try {
      // Real entry point: moneyScene drives registerOpsValueCommands and the
      // ops-value CLI against the isolated universe state.
      const previousExitCode = process.exitCode;
      const previousState = process.env.ELANOUS_STATE_DIR;
      process.exitCode = 0;
      process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
      setElanousConfigDir(ctx.universeRoot);
      const result = await moneyScene(ctx.universeRoot);
      resetElanousConfigDir();
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousState;
      process.exitCode = previousExitCode;

      // Independent literal compatibility check for C1. These values describe
      // the already-shipped behavior and are not read from product code.
      if (result.cap !== 2800000 || result.fallback !== 5600000 || result.refused !== 6) {
        return simWorldFailure(`compatibility result ${JSON.stringify(result)}`);
      }
      ctx.recorder.event('promise-kept-ops-values-money-keys-rest-remaining-rest-e1.verified', {
        compatibility: 'PROMISE-KEPT-OPS-VALUES-MONEY-KEYS',
        cap: 2800000,
        fallback: 5600000,
        refused: 6,
        preserved: true,
      });
      return { ok: true };
    } catch (error) {
      const detail = error instanceof Error ? (error.stack ?? error.message).replace(/\s+/gu, ' ') : String(error);
      return simWorldFailure(`scene error: ${detail}`);
    }
  },
}];
