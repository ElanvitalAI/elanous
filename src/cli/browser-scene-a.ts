import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { bindRecipeBridge } from '../tool-runtime/desktop-browser-runtimes.js';
import policy from '../../graphs/policies/browser-real-device.yaml';

// This is an operator attestation, not an automated browser measurement. Bind it to
// the current desktop launch and reject old observations before returning metrics.
const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

export function registerSceneA(browser: Command, log: (s: string) => void, exit: (n: number) => void) {
  browser.command('scene-a')
    .description('Read a recent operator-observed Scene A for the connected desktop (does not run the scene)')
    .option('--json', 'Output JSON')
    .option('--observations <file>', 'Operator observation JSON; or set ELANOUS_SCENE_A_OBSERVATIONS')
    .option('--instance <name>', 'Desktop discovery file name')
    .addHelpText('after', `\nObservation JSON: {"launch":"<desktop launch>","observedAt":<epoch ms>,"completed":true,"canaries":0,"seconds":1,"taps":0,"handleVerified":true}. Record actual observations only; valid for five minutes and only for that desktop launch. No receipt is written by this command.\n`)
    .action(async opts => {
      try {
        const path = opts.observations || process.env.ELANOUS_SCENE_A_OBSERVATIONS;
        if (!path) throw new Error('Provide operator observations with --observations or ELANOUS_SCENE_A_OBSERVATIONS');
        const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Scene A observations');
        const o = value as Record<string, unknown>;
        const now = Date.now();
        if (!Number.isSafeInteger(policy.scene_a_observation_max_age_ms) || policy.scene_a_observation_max_age_ms <= 0 ||
            !count(o.observedAt) || o.observedAt > now || now - o.observedAt > policy.scene_a_observation_max_age_ms ||
            typeof o.launch !== 'string' || !o.launch || typeof o.completed !== 'boolean' ||
            !count(o.canaries) || !count(o.seconds) || !count(o.taps) || typeof o.handleVerified !== 'boolean') {
          throw new Error('Invalid or stale Scene A observations');
        }
        const state = await bindRecipeBridge(opts.instance)('desktop_browser_state', { rehearsal: true });
        if (state.ok !== true || state.packaged !== true || state.launch !== o.launch) throw new Error('Observations do not match the connected packaged desktop launch');
        log(JSON.stringify({ completed: o.completed, canaries: o.canaries, seconds: o.seconds, taps: o.taps, handleVerified: o.handleVerified }));
      } catch (error) {
        const reason = error instanceof Error && /^(Provide operator|Invalid or stale|Invalid Scene A|Observations do not match)/.test(error.message)
          ? error.message : 'Scene A observations or desktop unavailable';
        log(JSON.stringify({ ok: false, reason }));
        exit(1);
      }
    });
}
