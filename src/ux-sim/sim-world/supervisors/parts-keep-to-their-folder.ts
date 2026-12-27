import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeDocEnvelopes } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Partial evidence: envelope publication refuses a mixed valid/escaping list before copying anything.
// This does not establish the agent's filesystem boundary or the example graph runs.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PARTS-KEEP-TO-THEIR-FOLDER',
  title: 'Reject escaping document envelope paths before copying',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'documents');
    const workdir = join(root, 'work');
    const artifactsDir = join(root, 'artifacts');
    mkdirSync(workdir, { recursive: true });
    writeFileSync(join(workdir, 'inside.md'), 'inside');
    writeFileSync(join(root, 'outside.md'), 'outside');
    symlinkSync(join(root, 'outside.md'), join(workdir, 'link.md'));
    const provenance = { graphId: ctx.scenarioId, nodeId: ctx.scenarioId };
    for (const escaping of ['../outside.md', 'link.md']) {
      let rejected = false;
      try {
        writeDocEnvelopes({ workdir, artifactsDir, docs: ['inside.md', escaping], ...provenance });
      } catch { rejected = true; }
      if (!rejected || existsSync(artifactsDir)) return simWorldFailure(`expected ${escaping} rejected before first copy`);
    }
    const ids = writeDocEnvelopes({ workdir, artifactsDir, docs: ['inside.md'], ...provenance });
    if (ids.length !== 1 || readFileSync(join(artifactsDir, 'inside.md'), 'utf8') !== 'inside') return simWorldFailure('expected inside document copied once');
    ctx.recorder.event('document-envelope-boundary', { rejected: 2, copied: 1 });
    return { ok: true };
  },
}];
