// Preserve the original cell's checks and exercise the existing real relay pacing scene.
// This is partial evidence: the minute-limit notice and shipped entry point are not covered.
import { simWorldScenarios as minute } from './relay-free-member-minute-limit.js';
import { simWorldScenarios as monthly } from './relay-month-limit-slows.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-RELAY-FREE-MEMBER-MINUTE-LIMIT',
  title: 'Relay limits retain their checks and monthly pacing reports its end',
  async run(ctx) {
    const original = await minute[0]!.run(ctx);
    if (!original.ok) return original;
    return monthly[0]!.run(ctx);
  },
}];
