import { mock } from 'bun:test';
import type { WorkerCensus } from '../../../worker/census.js';

const [root, nowText, censusText, stop] = process.argv.slice(2);
if (!root || !nowText || !censusText || !stop) throw Error('Missing child arguments');
const fs = await import('node:fs');
const append = fs.appendFileSync;
mock.module('node:fs', () => ({
  ...fs,
  appendFileSync: (...args: Parameters<typeof append>) => {
    let target = false;
    if (String(args[0]).endsWith('failure-inbox.jsonl')) {
      const revision = JSON.parse(String(args[1])) as { evidence?: string };
      const evidence = revision.evidence ? JSON.parse(revision.evidence) as { episodeId?: string } : {};
      const worker = stop === 'before' ? 'worker-twin-b' : 'worker-stop-after';
      target = evidence.episodeId?.includes(`worker:${worker}`) ?? false;
    }
    if (target && stop === 'before') process.exit(77);
    append(...args);
    if (target && stop === 'after') process.exit(77);
  },
}));
const { runResidentPulse } = await import('../../../guardian-agent/pulse.js');
const { fileMemory } = await import('../../../judge-butler/memory.js');
const census = JSON.parse(censusText) as WorkerCensus;
runResidentPulse({
  stateRoot: root, now: new Date(Number(nowText)), memory: fileMemory(root), onlySub: 'patrol',
  probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [],
  refreshFuel: () => {}, supervisors: () => [], post: () => 1, census: () => census,
  heavy: () => { throw Error('unexpected heavy pulse'); }, beat: () => {},
});
