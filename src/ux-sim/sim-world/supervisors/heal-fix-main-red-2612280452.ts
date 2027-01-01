import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installableMainPath, saveIncident } from '../../../land-graph/train/main-red-state.js';
import { mainRedStatePath } from '../../../kit/silence-sources/index.js';
import { simWorldScenarios as recovery } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-MAIN-RED-2612280452',
  title: 'Main RED keeps the signal while independent work proceeds',
  async run(ctx) {
    // Drive the existing full queue, ratchet, conductor and landing-rail scenario.
    const result = await recovery[0]!.run(ctx);
    if (!result.ok) return result;
    const root = join(ctx.universeRoot, 'expiry');
    const old = 'a'.repeat(40), red = 'b'.repeat(40);
    const failure = 'RATCHET_TEST (fail) fixture-failure';
    const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
    saveIncident(root, { status: 'green', head: old, checkedAt: '2026-12-28T00:00:00.000Z', failingChecks: [] });
    const observe = (checkedAt: string) => saveIncident(root, { status: 'red', head: red, checkedAt, redSince: '2026-12-28T00:01:00.000Z', failingChecks: ['ratchet', failure], ratchetNames: ['fixture-failure'] });
    observe('2026-12-28T00:01:00.000Z');
    const initial = read(installableMainPath(root));
    observe('2026-12-28T00:30:59.999Z');
    const before = read(installableMainPath(root));
    observe('2026-12-28T00:31:00.000Z');
    const after = read(installableMainPath(root));
    const signal = read(mainRedStatePath(root));
    ctx.recorder.event('expiry', { initial, before, after, signal });
    if (initial.head !== old || before.head !== old || after.head !== red)
      return { ok: false, reason: 'known failure hold did not expire at 30 minutes', diff: JSON.stringify({ initial, before, after }) };
    if (signal.status !== 'red' || signal.head !== red || JSON.stringify(signal.failingChecks) !== JSON.stringify(['ratchet', failure]))
      return { ok: false, reason: 'expiry lost the failure signal', diff: JSON.stringify(signal) };
    return { ok: true };
  },
}];
