// The original scenes drive the real doors with fake external devices. Keep their assertions and add literal receipt checks here.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as noGit } from '../elan/elan-body-no-git.js';
import { simWorldScenarios as document } from '../elan/elan-document-body-github-down.js';
import { simWorldScenarios as coreUnion } from '../elan-organ/union-real-impl.js';
import { simWorldScenarios as edgeUnion } from '../elan-organ/union-real-impl-edge-e2.js';
import { simWorldScenarios as coordinator } from './COORD-OP-REQUEST-NO-REPLY.js';
import { simWorldScenarios as release } from './release-line-bump.js';
import type { SimWorldScenario } from '../types.js';

const scenarios = [...noGit, ...document, ...coreUnion, ...edgeUnion, ...coordinator, ...release];
const ids = ['ELAN-BODY-CRASH', 'ELAN-BODY-NO-GIT', 'ELAN-DOCUMENT-BODY-GITHUB-DOWN', 'ORGAN-BARE-REPO',
  'ORGAN-BLOCKED-ROUTE', 'RELEASE-LINE-BUMP', 'M5-UNION-REAL-IMPL-RUN-V3-EDGE-E2',
  'GOAL-M5-UNION-REAL-IMPL-RUN-V3-PROOF', 'COORD-OP-REQUEST-NO-REPLY'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-ELAN-AND-UNION', title: 'Nine organ, union and coordinator scenes',
  async run(ctx) {
    for (const id of ids) {
      const scene = scenarios.find(s => s.id === id);
      if (!scene) return { ok: false, reason: 'missing-scene', diff: id };
      const root = join(ctx.universeRoot, id); mkdirSync(root, { recursive: true });
      const outcome = await scene.run({ ...ctx, scenarioId: id, universeRoot: root });
      if (!outcome.ok) return { ok: false, reason: id, diff: outcome.diff };
      // Each union's successful run really has five measured child-harness bodies, not merely five successful verbs.
      if (id.includes('UNION-REAL-IMPL')) {
        const rows = readFileSync(join(root, 'none', 'union-receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const receipt = rows.find(row => row.kind === 'union-impl');
        if (receipt?.memberBodies?.['child-harness'] !== 5 || receipt.members?.length !== 5 ||
            receipt.members.some((member: { member?: string }) => member.member !== 'child-harness'))
          return { ok: false, reason: 'union-member-bodies', diff: JSON.stringify(receipt?.memberBodies) };
      }
    }
    for (const [file, key] of [
      ['elan/organ-repo-route.json', 'elan/ORGAN-BARE-REPO'],
      ['elan/organ-repo-route.json', 'elan/ORGAN-BLOCKED-ROUTE'],
      ['supervisors/RELEASE-LINE-BUMP.json', 'supervisors/RELEASE-LINE-BUMP'],
    ]) {
      const table = JSON.parse(readFileSync(resolve(import.meta.dir, '../../worlds/expect', file!), 'utf8'));
      if (table.entries[key!]?.expect !== 'green') return { ok: false, reason: 'missing-green-expectation', diff: key! };
    }
    return { ok: true };
  },
}];
