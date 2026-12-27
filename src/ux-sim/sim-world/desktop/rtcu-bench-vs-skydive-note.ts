import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as operationalProofs } from './RTCU-DEMO-SCENE-4-SIM-GREEN.js';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-BENCH-VS-SKYDIVE-NOTE',
  title: 'Coevolution and Skydive note',
  async run(ctx) {
    const path = fileURLToPath(new URL('../../../../docs/conductor/RTCU-BENCH-VS-SKYDIVE-NOTE.md', import.meta.url));
    let note: string;
    try { note = readFileSync(path, 'utf8'); }
    catch { return simWorldFailure('note missing', 'Read the completed note'); }
    const required = ['preliminary phase 2', 'RTCU 0.4.24', 'S8 scenario bundle', 'benchmark and support', 'TC', 'owner remains unassigned', 'supply-driven', 'two-way relationship', 'both directions', 'no consent means no connection'];
    if (required.some(text => !note.includes(text)) || /\b(speed|faster|slower|latency)\b/i.test(note))
      return simWorldFailure('note missing required context or contains a speed comparison', 'Cover the distinction and context without a speed comparison');
    ctx.recorder.event('note-checked', { path: 'docs/conductor/RTCU-BENCH-VS-SKYDIVE-NOTE.md' });
    // The existing scene drives host failover, the vision planner and consent
    // authorization through their production doors with synthetic devices.
    const universeRoot = join(ctx.universeRoot, 'operational-edges');
    mkdirSync(universeRoot, { recursive: true });
    const result = await operationalProofs[0]!.run({ ...ctx, universeRoot });
    if (!result.ok) return result;
    return { ok: true };
  },
}];
