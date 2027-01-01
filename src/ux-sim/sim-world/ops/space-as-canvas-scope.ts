import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyCanvasEdit } from '../../../graph-v2/author/apply-history.js';
import { readSpacePolicyLockHistory, setSpacePolicyLock } from '../../../graph-v2/space-scope-lock.js';
import { getActiveGraphVersion, loadGraphPublishPolicy, publishGraphVersion } from '../../../graph-runner/graph-publish.js';
import { publishGraphTemplate } from '../../../self-implement/graph-template-publication.js';
import type { SimWorldScenario } from '../types.js';

const guarded = `apiVersion: elanous.dev/graph/v2
graph: { id: example, version: 1.0.0, layer: flow, purpose: test }
entry: start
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
const loose = `apiVersion: elanous.dev/graph/v2
graph: { id: example, version: 1.0.0, layer: flow, purpose: test }
entry: start
policy: { hitl: [] }
nodes:
  - { id: start, type: gate }
edges:
  - { from: start, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`;
const allowedGraph = `apiVersion: elanous.dev/graph/v2
graph: { id: allowed, version: 1.0.0, layer: flow, purpose: test }
entry: start
allow: { skills: [safe] }
nodes:
  - { id: start, type: gate }
edges:
  - { from: start, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`;
const template = (version: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: template, version: ${version}, layer: unit, purpose: test }
cap: L3
supervisors:
  - { ref: "loop:steward@1", role: primary, scope: template, authority: [repair] }
entry: start
allow: { skills: [safe, extra] }
policy: { hitl: [] }
nodes:
  - { id: start, type: store, requires: store.read@1, with: { op: list, collection: test } }
edges:
  - { from: start, on: outcome, map: { ok: done } }
terminal: [done]
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPACE-AS-CANVAS-SCOPE-OPS',
  title: 'Company space scopes template publication and locks graph policies',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'company');
    const other = join(ctx.universeRoot, 'other-company');
    mkdirSync(root, { recursive: true });
    mkdirSync(other, { recursive: true });
    const policy = loadGraphPublishPolicy();
    const store = join(root, policy.ledgerSubdir);
    const admin = { id: 'person:admin', role: 'admin' as const };
    const member = { id: 'person:member', role: 'member' as const };
    const checks: { name: string; ok: boolean }[] = [];
    const check = (name: string, ok: boolean) => { checks.push({ name, ok }); ctx.recorder.event('space-scope.check', { name, ok }); };
    check('admin locks hitl', setSpacePolicyLock({ store, actor: admin, lock: { hitl: ['approve'] }, why: 'Require approval' }).ok);
    const edit = { baseYaml: guarded, nextYaml: loose, by: member.id, why: 'Remove approval' };
    const rejected = applyCanvasEdit(edit, { root, policy });
    check('member hitl edit rejected by apply', !rejected.ok && rejected.error === 'checks_failed' && rejected.issues.some(i => i.check === 'space-lock' && i.path.endsWith('/policy/hitl')));
    check('member cannot unlock', !setSpacePolicyLock({ store, actor: member, lock: null, why: 'Remove lock' }).ok);
    check('admin unlocks', setSpacePolicyLock({ store, actor: admin, lock: null, why: 'Remove lock' }).ok);
    check('same edit applies after unlock', applyCanvasEdit(edit, { root, policy }).ok);
    check('history identifies admin unlock', JSON.stringify(readSpacePolicyLockHistory(store).map(r => [r.action, r.by])) === JSON.stringify([['lock', 'person:admin'], ['unlock', 'person:admin']]));
    check('admin locks allow list', setSpacePolicyLock({ store, actor: admin, lock: { allow: { skills: ['safe'] } }, why: 'Limit skills' }).ok);
    const expanded = allowedGraph.replace('[safe]', '[safe, extra]');
    const allowEdit = applyCanvasEdit({ baseYaml: allowedGraph, nextYaml: expanded, by: member.id, why: 'Expand permissions' }, { root, policy });
    check('member allow expansion rejected by apply', !allowEdit.ok && allowEdit.error === 'checks_failed' && allowEdit.issues.some(i => i.check === 'space-lock' && i.path.endsWith('/allow/skills')));
    const graphFile = join(other, 'graph.yaml');
    writeFileSync(graphFile, expanded);
    check('same graph publishes in another space', publishGraphVersion({ root: other, graphFile }).ok && getActiveGraphVersion('allowed', other) !== null);
    const file = join(root, 'template.yaml');
    writeFileSync(file, template('1.0.0'));
    let error = '';
    try { publishGraphTemplate({ root, path: file, candidateSource: template('2.0.0'), reason: 'Publish template', evidenceRunIds: ['run'], supervisorRef: 'loop:steward@1', policy: { maxAgeMs: 1 } }); }
    catch (e) { error = String(e); }
    check('template publication uses company lock', error.includes('/allow/skills') && readFileSync(file, 'utf8') === template('1.0.0'));
    const failed = checks.filter(c => !c.ok).map(c => c.name);
    return failed.length ? { ok: false, reason: failed[0] ?? 'Checks failed', diff: failed.join(', ') } : { ok: true };
  },
}];
