import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { lintWaitReasonsYaml, waitKey } from '../../../graph-wizard/wait-reason-lint.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GRAPH_TEMPLATES, pipelineNodeEntryConstructionViolationsInSourceTree, pipelineNodeEntryPayload } from '../../../self-implement/graph-templates.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sourceDir = resolve(import.meta.dir, '../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-C54E4F9CCD8B433279A3-REST-REMAINING',
  title: 'Pipeline node entry guard reports each bypass once',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'pipeline-entry-scene-'));
    try {
      const existing = pipelineNodeEntryConstructionViolationsInSourceTree(sourceDir);
      if (existing.length !== 0) return simWorldFailure('Production source contains direct event construction', existing.join('\n'));
      const dir = join(root, 'new-location');
      mkdirSync(dir);
      const file = join(dir, 'bypass.ts');
      const source = [
        'const logger = debug.log;',
        "logger('self-implement', 'pipeline-node-entry', { node: 'first' });",
        "wrapper('self-implement', 'pipeline-node-entry', { node: 'second' });",
        String.raw`logger('self-implement', 'pipeline\u002dnode-entry', { node: 'escaped' });`,
        "logger('self-implement', 'pipeline-node-entry', pipelineNodeEntryPayload(template, 'ok'));",
      ].join('\n');
      writeFileSync(file, source);
      const actual = pipelineNodeEntryConstructionViolationsInSourceTree(root);
      const expected = [`${file}:2`, `${file}:3`, `${file}:4`];
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('Bypass lines were missing, duplicated, or a shared payload was flagged', JSON.stringify(actual));
      const template = GRAPH_TEMPLATES['self-implement'];
      if (!template) return simWorldFailure('The existing self-implement graph is unavailable');
      const node = template.nodes.find(item => item.contract !== undefined);
      if (!node) return simWorldFailure('The existing declared node contract is unavailable');
      const payload = pipelineNodeEntryPayload(template, node.nodeId);
      if (payload.graphId !== template.graphId || payload.nodeDeclarationStatus !== 'declared' || JSON.stringify(payload.nodeContract) !== JSON.stringify(node.contract)) {
        return simWorldFailure('Existing shared payload behavior changed', JSON.stringify(payload));
      }
      ctx.recorder.event('pipeline-entry-guard', { existing: existing.length, bypassLines: [2, 3, 4], duplicates: actual.length - new Set(actual).size, sharedPayload: payload.nodeDeclarationStatus });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}, {
  id: 'GOAL-LAND-REPAIR-63774-PROOF',
  title: 'Both preview outcomes wait for the mission outcome',
  async run(ctx) {
    const path = resolve(import.meta.dir, '../../../../graphs/elan-sim-weave-play-link.yaml');
    const source = readFileSync(path, 'utf8');
    const reason = "  - { from: elan, on: outcome, map: { done: done, failed: failed }, reason: 'Terminal status must wait for the preview mission outcome' }";
    if (!source.includes(reason)) return simWorldFailure('The preview outcome edge lacks its explicit wait reason');
    const findings = lintWaitReasonsYaml(source, path);
    if (findings.length !== 0) return simWorldFailure('The preview graph has unexplained waits', JSON.stringify(findings));
    const withoutReason = source.replace(reason, '  - { from: elan, on: outcome, map: { done: done, failed: failed } }');
    const keys = lintWaitReasonsYaml(withoutReason, path).map(waitKey).sort();
    if (JSON.stringify(keys) !== JSON.stringify(['elan-sim-weave-play-link: elan -> done', 'elan-sim-weave-play-link: elan -> failed'])) {
      return simWorldFailure('Removing the reason must expose both outcome waits', JSON.stringify(keys));
    }
    ctx.recorder.event('preview-wait-reason', { explained: 2, withoutReason: keys });
    return { ok: true };
  },
}];
