import { readFileSync } from 'node:fs';
import { findHostPathLiterals } from '../../../../scripts/ratchets/host-path-literals.js';
import { simWorldScenarios as diskScenes } from './room-reads-the-work-disk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62164-PROOF',
  title: 'Work disk probes obey the host path ratchet',
  async run(ctx) {
    const file = 'src/kit/resource-facts/capacity.ts';
    const source = readFileSync(new URL('../../../kit/resource-facts/capacity.ts', import.meta.url), 'utf8');
    const line = source.split('\n').find(row => row.startsWith('export const WORK_DISK_FREE_KB ='));
    if (!line) return { ok: false, diff: 'work disk probe missing' };
    const violations = findHostPathLiterals('', [], { [file]: { before: source.replace(line, ''), after: source } });
    if (violations.length) return { ok: false, diff: `host path ratchet rejected work disk probe: ${violations[0]?.text}` };
    return diskScenes[0]!.run(ctx);
  },
}];
