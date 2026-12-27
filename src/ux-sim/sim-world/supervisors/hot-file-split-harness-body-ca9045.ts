import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { graphDocument } from '../../../graph-v2/graph-document.js';
import { harnessBodyPath, runHarnessBody, worldBodyYaml } from '../../../kit/elan-mission/harness-body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-46358-PROOF',
  title: 'Harness body retains graph and world boundaries after responsibility split',
  async run(ctx) {
    const file = harnessBodyPath('graphs/journey/ta-journey.yaml');
    const text = readFileSync(file, 'utf8');
    const original = graphDocument(text, file) as { edges: unknown; terminal_nodes: unknown };
    const transformed = worldBodyYaml(text, file, 'loop:scene-captain@1');
    const rewritten = parse(transformed.yaml);
    const failures: string[] = [];
    if (JSON.stringify(original.edges) !== JSON.stringify(rewritten.edges)) failures.push('edges changed');
    if (JSON.stringify(original.terminal_nodes) !== JSON.stringify(rewritten.terminal_nodes)) failures.push('terminals changed');
    if (rewritten.supervisors[0].ref !== 'loop:scene-captain@1') failures.push('captain not installed');
    const autopsy = rewritten.nodes.find((n: { call?: string }) => n.call === 'autopsy@1');
    if (!autopsy) failures.push('real autopsy was replaced');
    if (!transformed.units.includes('si')) failures.push('world units missing si');
    const seen: string[] = [];
    const result = await runHarnessBody({ root: join(ctx.universeRoot, 'body'), runId: 'scene', ask: 'fix a bug',
      context: { world: { name: 'synthetic' } }, supervisorUp: false, elan: 'scene',
      world(node, visit, input) {
        seen.push(`${node}:${visit}`);
        if (input.ask !== 'fix a bug' || (input.context.world as { name: string }).name !== 'synthetic') failures.push('world context lost');
        if (node === 'si') return { outcome: 'parked', death: { kind: 'hand-raise', cls: null }, summary: 'need a human', minutes: 2, calls: 3 };
        return { outcome: 'done', minutes: 1, calls: 1 };
      },
    });
    if (result.outcome !== 'needs-human' || result.ok || result.summary !== 'need a human') failures.push('human boundary changed');
    if (JSON.stringify(result.autopsies) !== JSON.stringify(['si → needs-human'])) failures.push('autopsy route changed');
    if (result.supervisor.acting !== 'loop:scene-captain@1' || !result.supervisor.fallback) failures.push('supervisor fallback changed');
    if (!seen.includes('si:1') || result.minutes !== seen.length + 1 || result.calls !== seen.length + 2) failures.push('world accounting changed');
    ctx.recorder.event('harness-body.boundaries', { path: result.path, autopsies: result.autopsies, seen, failures });
    return failures.length ? simWorldFailure(failures.join('; '), 'harness-body-boundary-failed') : { ok: true };
  },
}];
