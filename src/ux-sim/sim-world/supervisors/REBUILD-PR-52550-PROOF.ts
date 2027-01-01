// Rebuild of PR #52550: run each surviving scene in its own synthetic universe.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as gate } from '../guardian/gate-hosts-effective-tags.js';
import { simWorldScenarios as rate } from './GOAL-GH-SECONDARY-RATE-LIMIT-1218-PROOF.js';
import { simWorldScenarios as mail } from './GOAL-GUARDIAN-MAIL-ALIAS-REPLY-PROOF.js';
import { simWorldScenarios as hand } from './GOAL-HAND-PR-CHANGED-TSC-RED-PROOF.js';
import { simWorldScenarios as quota } from './gh-graphql-quota-triage-burst.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-52550-PROOF',
  title: 'SC-082 scene boundaries across gate hosts, quota, mail and child PRs',
  async run(ctx) {
    for (const scene of [gate[0]!, rate[0]!, mail[0]!, hand[0]!, quota[0]!]) {
      const universeRoot = join(ctx.universeRoot, scene.id);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scene.run({ ...ctx, universeRoot });
      ctx.recorder.event('rebuild-scene', { id: scene.id, result });
      if (!result.ok) return simWorldFailure(`${scene.id}: ${result.diff}`, result.reason);
    }
    return { ok: true };
  },
}];
