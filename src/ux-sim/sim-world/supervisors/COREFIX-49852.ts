import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeEvidenceDemand } from '../../../kit/stage-slots/judge-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49852',
  title: 'Duplicate facts waiting retains the oldest evidence age and cap',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-01-01T12:00:00Z');
    const home = join(root, 'loop-agents/judge-butler');
    mkdirSync(home, { recursive: true });
    const queue = Array.from({ length: 4 }, (_, i) => ({ cell: `CELL-${i}`, lane: 'evidence', since: new Date(now - 30 * 60_000).toISOString() }));
    const tick = (notSigned: unknown[]) => writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: new Date(now).toISOString(), queue, notSigned }));
    const failures: string[] = [];
    const check = (part: string, actual: ReturnType<typeof judgeEvidenceDemand>) => {
      const observed = [actual?.waitingCells, actual?.queueDepth, actual?.oldestAgeMin, actual?.cap];
      const expected = [4, 4, 30, 4];
      if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part}: expected cells/depth/oldestAgeMin/cap ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    // C1: the butler's later notSigned rows name the same cells without a since.
    tick(queue.map(row => ({ cell: row.cell, why: 'Waiting for PR facts' })));
    check('C1', judgeEvidenceDemand(root, now));
    tick(queue.map(row => ({ cell: row.cell, why: 'Waiting for PR facts', since: new Date(now - 5 * 60_000).toISOString() })));
    check('C1-later-timestamp', judgeEvidenceDemand(root, now));
    tick(queue.map(row => ({ cell: row.cell, why: 'Waiting for PR facts', since: 'invalid' })));
    check('C1-invalid-timestamp', judgeEvidenceDemand(root, now));
    // E1: ordinary queue-only input remains unchanged.
    tick([]);
    check('E1', judgeEvidenceDemand(root, now));
    // U1: the shipped reader also receives the live factsWaiting argument.
    check('U1', judgeEvidenceDemand(root, now, { jobs: [], factsWaiting: queue.map(row => ({ id: row.cell })) }));
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
