// The repository portion of OPEN-PR-FILES-CACHE-RETIRE; HQ cron is outside this universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectDispatcherInputs, runEntranceDispatchShadow } from '../../../steward/entrance-dispatch-shadow.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-PR-FILES-CACHE-RETIRE',
  title: 'The shadow ignores the retired file, reports unknown on stale data, and repair fixtures use generic names',
  async run(ctx) {
    const root = ctx.universeRoot!;
    const hq = join(root, 'hq');
    const feeder = join(hq, 'seat-state', 'OP', 'feeder');
    mkdirSync(feeder, { recursive: true });
    writeFileSync(join(feeder, 'openpr-OP.json'), '{"stale":true,"files":["src/foo.ts"]}');
    const inputs = collectDispatcherInputs(hq, join(root, 'home'));
    const cacheIgnored = !inputs.some(input => input.name === 'open-pr-files' || input.path.endsWith('/openpr-OP.json'));
    const shadow = runEntranceDispatchShadow({ hqRoot: hq, home: join(root, 'home') });
    const shadowIgnoresCache = !shadow.inputDigests.some(d => d.name === 'open-pr-files');
    const shadowUnknownNotNoOverlap = shadow.decisionRecord.inputs.openPullRequests.state === 'unknown'
      && shadow.decisionRecord.reason === 'input-unknown'
      && shadow.decisionRecord.unknownInputs.includes('openPullRequests')
      && !JSON.stringify(shadow).toLowerCase().includes('no overlap');
    const testSource = readFileSync(new URL('../../../domains/schedule-repair.sim.test.ts', import.meta.url), 'utf8');
    const genericFixtures = !testSource.includes('open-pr-files-cache') && testSource.includes('generic-failing-job');
    ctx.recorder.event('repository-retirement', {
      cacheIgnored,
      shadowIgnoresCache,
      shadowUnknownNotNoOverlap,
      genericFixtures,
      hqCron: 'not-measured',
    });
    if (!cacheIgnored || !shadowIgnoresCache) {
      return simWorldFailure('retired openpr-OP.json was still read by dispatcher inputs', JSON.stringify({ cacheIgnored, shadowIgnoresCache }));
    }
    if (!shadowUnknownNotNoOverlap) {
      return simWorldFailure('stale data did not report unknown without no-overlap claim', JSON.stringify(shadow.decisionRecord));
    }
    if (!genericFixtures) {
      return simWorldFailure('schedule-repair.sim.test.ts still uses retired cache fixture name', JSON.stringify({ genericFixtures }));
    }
    return { ok: true };
  },
}];
