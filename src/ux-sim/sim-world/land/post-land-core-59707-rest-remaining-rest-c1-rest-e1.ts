// Preserve the delivered standby selection and probe classification through their real entry points.
import { join } from 'node:path';
import { simWorldScenarios as remaining } from './post-land-core-59707-rest-remaining.js';
import { simWorldScenarios as c1 } from './post-land-core-59707-rest-remaining-rest-c1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-59707-REST-REMAINING-REST-C1-REST-E1',
  title: 'Existing standby readiness and mirror failure classification remain intact',
  async run(ctx) {
    // These existing scenes drive liveReadinessIo and runDrill with independent literal checks.
    // Separate universes keep their synthetic ledgers and readiness records independent.
    const previous = remaining.find(s => s.id === 'POST-LAND-CORE-59707-REST-REMAINING');
    if (!previous) return simWorldFailure('C1-missing-scene', 'The delivered standby selection scene is missing');
    const previousResult = await previous.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'remaining') });
    if (!previousResult.ok) return simWorldFailure(`C1: ${previousResult.diff}`, previousResult.reason);

    const delivered = c1.find(s => s.id === 'POST-LAND-CORE-59707-REST-REMAINING-REST-C1');
    if (!delivered) return simWorldFailure('E1-missing-scene', 'The delivered mirror classification scene is missing');
    const deliveredResult = await delivered.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'c1') });
    if (!deliveredResult.ok) return simWorldFailure(`E1: ${deliveredResult.diff}`, deliveredResult.reason);
    ctx.recorder.event('preserved-standby-behavior', { selection: 'passed', classification: 'passed' });
    return { ok: true };
  },
}];
