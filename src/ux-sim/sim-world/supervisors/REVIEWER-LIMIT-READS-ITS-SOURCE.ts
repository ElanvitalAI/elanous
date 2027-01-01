import { join } from 'node:path';
import { world } from './review-loop.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEWER-LIMIT-READS-ITS-SOURCE',
  title: 'GitHub limits do not count against the reviewer',
  async run(ctx) {
    const cases = [
      { part: 'C1', text: 'GitHub API error\nrequest failed\nrate limit exceeded', expected: 0 },
      { part: 'E1', text: 'reviewer API error\nrequest failed\nrate limit exceeded', expected: 1 },
      { part: 'U1', text: 'GitHub API error\nrequest failed\nrate limit exceeded', expected: 0 },
    ];
    const failures: string[] = [];
    for (const c of cases) {
      try {
        const w = world({ universeRoot: join(ctx.universeRoot, c.part) }, { prs: [43001], cap: 1, codex: 'L3', claude: true, gemini: true, grok: false, outcome: () => ({ kind: 'log', text: c.text }) });
        await w.tick(0);
        await w.tick(5);
        const reviewer = w.spawned[0]?.reviewer;
        const actual = reviewer ? w.state().overload[reviewer]?.streak ?? 0 : null;
        if (w.spawned.length !== 1 || actual !== c.expected) failures.push(`${c.part} expected one real review and overload ${c.expected}, observed reviews ${w.spawned.length} and overload ${actual}`);
      } catch (e) { failures.push(`${c.part} expected a completed real review tick, observed ${String(e)}`); }
    }
    return failures.length ? { ok: false, reason: 'review limit source mismatch', diff: failures.join('\u2028') } : { ok: true };
  },
}];
