// The repository portion of OPEN-PR-FILES-CACHE-RETIRE; HQ cron is outside this universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectDispatcherInputs } from '../../../steward/entrance-dispatch-shadow.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-PR-FILES-CACHE-RETIRE',
  title: 'The shadow ignores the retired file and repair fixtures use generic names',
  async run(ctx) {
    const root = ctx.universeRoot!;
    const hq = join(root, 'hq');
    const feeder = join(hq, 'seat-state', 'OP', 'feeder');
    mkdirSync(feeder, { recursive: true });
    writeFileSync(join(feeder, 'openpr-OP.json'), '{"stale":true}');
    const inputs = collectDispatcherInputs(hq, join(root, 'home'));
    const cacheIgnored = !inputs.some(input => input.name === 'open-pr-files' || input.path.endsWith('/openpr-OP.json'));
    const testSource = readFileSync(new URL('../../../domains/schedule-repair.sim.test.ts', import.meta.url), 'utf8');
    const genericFixtures = !testSource.includes('open-pr-files-cache') && testSource.includes('generic-failing-job');
    ctx.recorder.event('repository-retirement', { cacheIgnored, genericFixtures, hqCron: 'not-measured' });
    return cacheIgnored && genericFixtures ? { ok: true } : simWorldFailure('repository retirement incomplete', JSON.stringify({ cacheIgnored, genericFixtures }));
  },
}];
