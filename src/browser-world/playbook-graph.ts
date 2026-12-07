import { resolve } from 'node:path';
import { stringify } from 'yaml';
import { runGraph, type GraphRunState } from '../graph-runner/runner.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import type { PlaybookStepResult, SitePlaybook } from './playbook-coevolve.js';

export interface PlaybookGraphEffects {
  read(): unknown | Promise<unknown>;
  distill(prompt: string, trajectory: unknown): Promise<string>;
  candidate(raw: string): SitePlaybook;
  /** Replay from a fresh simulation state for each invocation. */
  verify(playbook: SitePlaybook): Promise<PlaybookStepResult[]>;
  review(playbook: SitePlaybook): Promise<SitePlaybook | null>;
  promote(playbook: SitePlaybook, correction: boolean): void | Promise<void>;
  autopsy(stage: string, reason: string): void | Promise<void>;
}

export async function runPlaybookGraph(
  configDir: string,
  policy: { graph: string; minSuccesses: number },
  effects: PlaybookGraphEffects,
): Promise<{ state: GraphRunState; promoted: boolean }> {
  const { minSuccesses } = policy;
  if (!Number.isSafeInteger(minSuccesses) || minSuccesses < 1) throw new Error('Playbook policy requires at least one successful replay.');

  let trajectory: unknown;
  let playbook: SitePlaybook | undefined;
  let corrected = false;
  let promoted = false;
  let stage = 'read-trajectory';
  let reason = 'The trajectory could not be read.';
  const begin = (next: string, fallback: string) => { stage = next; reason = fallback; };
  const ok = (outcome = 'ok', result?: unknown) => ({ ok: true, outcome, result });
  const fail = () => ({ ok: false, outcome: 'fail', error: reason });
  const handlers: Record<string, InProcessHandler> = {
    async 'playbook-read'() {
      try { trajectory = await effects.read(); }
      catch (error) {
        if (error instanceof Error) reason = error.message;
        return fail();
      }
      return ok();
    },
    async 'playbook-verify'() {
      begin('verify', 'The playbook could not be replayed.');
      if (!playbook) return fail();
      const replays: PlaybookStepResult[][] = [];
      let successes = 0;
      for (let i = 0; i < minSuccesses; i++) {
        let steps: PlaybookStepResult[];
        try { steps = await effects.verify(structuredClone(playbook)); }
        catch (error) {
          if (error instanceof Error) reason = error.message;
          return fail();
        }
        replays.push(steps);
        const failed = steps.find(step => step.ok !== true);
        if (failed || steps.length !== playbook.steps.length) {
          reason = failed?.reason || (failed ? 'A playbook step failed during replay.' : 'Replay did not return a result for every playbook step.');
          return { ...fail(), result: { eligible: false, corrected, successes, minSuccesses, replays } };
        }
        successes++;
      }
      return ok('ok', { eligible: successes === minSuccesses, corrected, successes, minSuccesses, replays });
    },
    async 'playbook-review'() {
      begin('human', 'The playbook was declined or could not be reviewed.');
      if (!playbook) return fail();
      const review = await effects.review(structuredClone(playbook));
      if (!review) return fail();
      let revision: SitePlaybook;
      try { revision = effects.candidate(stringify(review)); }
      catch { return fail(); }
      corrected = stringify(revision) !== stringify(playbook);
      playbook = revision;
      return ok(corrected ? 'edited' : 'approved', { corrected });
    },
    async 'playbook-promote'() {
      begin('promote', 'The verified playbook could not be saved.');
      if (!playbook) return fail();
      await effects.promote(playbook, corrected);
      promoted = true;
      return ok();
    },
    async 'playbook-autopsy'() {
      await effects.autopsy(stage, reason);
      return { ...fail(), result: { stage, reason } };
    },
  };
  const state = await runGraph(resolve(import.meta.dir, '../..', policy.graph), {
    quiet: true, routeGraphEvents: false,
    deps: {
      root: configDir, inProcessHandlers: handlers,
      callLLM: async prompt => {
        begin('distill', 'The model did not produce a valid playbook.');
        try { playbook = effects.candidate(await effects.distill(prompt, trajectory)); }
        catch { throw new Error(reason); }
        // Only the validated candidate remains in memory. The raw reply may contain sensitive data.
        return JSON.stringify({ steps: playbook.steps.length });
      },
    },
  });
  return { state, promoted };
}
