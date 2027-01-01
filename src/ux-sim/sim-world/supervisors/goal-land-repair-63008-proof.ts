import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { simWorldScenarios as jobs } from '../nexus/apps-job-scheduled.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63008-PROOF',
  title: 'Scheduled jobs and the existing chat copy timer coexist',
  async run(ctx) {
    const registry = parse(readFileSync('graphs/policies/setinterval-registry.yaml', 'utf8')) as { entries: { file: string; count: number; status: string }[] };
    for (const file of ['src/app-run/schedule.ts', 'src/cli/chat-copy-run.ts']) {
      const matches = registry.entries.filter(entry => entry.file === file);
      if (matches.length !== 1 || matches[0]?.count !== 1 || matches[0]?.status !== 'registered') {
        return simWorldFailure('Expected both timer registrations exactly once', JSON.stringify({ file, matches }));
      }
    }
    return await jobs[0]!.run(ctx);
  },
}];
