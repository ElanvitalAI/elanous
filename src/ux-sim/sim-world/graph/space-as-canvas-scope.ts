import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadGraphPublishPolicy } from '../../../graph-runner/graph-publish.js';
import { applyCanvasEdit } from '../../../graph-v2/author/apply-history.js';
import { readSpacePolicyLockHistory, setSpacePolicyLock } from '../../../graph-v2/space-scope-lock.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const guarded = (id: string, extra: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: test }
entry: start
allow: { skills: [safe${extra}] }
policy: { hitl: [approve] }
nodes:
  - { id: start, type: gate }
  - id: approve
    type: hitl
    hitl:
      options:
        - { key: y, exit: approved }
        - { key: N, exit: rejected, default: true }
edges:
  - { from: start, on: outcome, map: { ok: approve, failed: failed } }
  - { from: approve, on: outcome, map: { approved: done, rejected: failed } }
terminal: [done, failed]
`;
const loosened = (id: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: test }
entry: start
allow: { skills: [safe, extra] }
policy: { hitl: [] }
nodes:
  - { id: start, type: gate }
edges:
  - { from: start, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPACE-AS-CANVAS-SCOPE',
  title: 'A space lock refuses a member edit loosening it (apply ⊕ publish) until the space admin unlocks it — history names the admin',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadGraphPublishPolicy();
    const store = join(root, policy.ledgerSubdir);
    mkdirSync(store, { recursive: true });
    const id = `sim-${ctx.seed}`;
    const admin = { id: `person:space-admin-${ctx.seed}`, role: 'admin' as const };
    const member = { id: `person:member-${ctx.seed}`, role: 'member' as const };
    const locked = setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['approve'], allow: { skills: ['safe'] } }, why: 'synthetic company lock' });
    if (!locked.ok) return { ok: false, diff: JSON.stringify(locked) };
    // U1: the member's canvas edit (remove the HITL, widen skills) is refused by the apply checks…
    const refused = applyCanvasEdit({ baseYaml: guarded(id, ''), nextYaml: loosened(id), by: member.id, why: 'drop approval' }, { root, policy });
    const refusedBySpace = !refused.ok && refused.error === 'checks_failed' && refused.issues.some(issue => issue.check === 'space-lock' && issue.path.endsWith('/policy/hitl'));
    // …and the same graph cannot be published around the canvas either.
    const graph = join(root, `${id}.yaml`);
    writeFileSync(graph, loosened(id));
    const published = await simCli(['--test', '--config-dir', root, 'graph', 'publish', graph, '--json'], {
      mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['graph', 'publish']],
    });
    const publishDenied = published.exitCode !== 0 && published.stdout.includes('/policy/hitl');
    // E1: a member cannot unlock; the space admin can, and the same member edit applies next time in the same space.
    const memberUnlock = setSpacePolicyLock({ store, actor: member, lock: null, why: 'member tries to unlock' });
    const unlock = setSpacePolicyLock({ store, actor: admin, lock: null, why: 'synthetic unlock' });
    const applied = applyCanvasEdit({ baseYaml: guarded(id, ''), nextYaml: loosened(id), by: member.id, why: 'drop approval' }, { root, policy });
    const history = readSpacePolicyLockHistory(store);
    const unlockedBy = !memberUnlock.ok && unlock.ok && history.at(-1)?.action === 'unlock' && history.at(-1)?.by === admin.id;
    ctx.recorder.event('space.policy.apply', { refusedBySpace, publishDenied, applied: applied.ok, unlockedBy });
    return refusedBySpace && publishDenied && applied.ok && unlockedBy
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ refused, published: published.stdout.slice(0, 400), applied, history }) };
  },
}];
