import { deepStrictEqual, ok } from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { defaultNodeKindCatalogPath, loadNodeKindCatalog } from '../../../graph-kinds/catalog.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-NODE-KINDS-2B2EFE',
  title: 'Node kind modules preserve the ordered catalog and reject cycles',
  async run(ctx) {
    const source = dirname(defaultNodeKindCatalogPath());
    const dir = join(ctx.universeRoot, 'graphs', 'catalog');
    mkdirSync(dir, { recursive: true });
    cpSync(join(source, '../units'), join(dir, '../units'), { recursive: true });
    const path = join(dir, 'node-kinds.yaml');
    const manifest = readFileSync(defaultNodeKindCatalogPath(), 'utf8');
    writeFileSync(path, manifest);
    const { kind_modules, ...header } = parse(manifest);
    deepStrictEqual(kind_modules, ['node-kinds-core.yaml', 'node-kinds-kit.yaml', 'node-kinds-flow.yaml']);
    const lines = manifest.split('\n').length - 1;
    ok(lines < 256, 'Manifest must be shorter than the original catalog');
    const kinds = kind_modules.flatMap((name: string) => {
      const text = readFileSync(join(source, name), 'utf8');
      writeFileSync(join(dir, name), text);
      const leaf = parse(text);
      deepStrictEqual(Object.keys(leaf), ['kinds']);
      ctx.recorder.event('catalog.module', { name, lines: text.split('\n').length - 1 });
      return leaf.kinds;
    });

    const split = loadNodeKindCatalog(path);
    deepStrictEqual(split.errors, []);
    ok(split.catalog);
    deepStrictEqual(split.catalog.kinds.map(row => row.kind), [
      'prompt', 'agent', 'decision', 'classify', 'judge', 'capability', 'git', 'observe',
      'kit:receipt', 'kit:host-pick', 'kit:reap', 'kit:mail-route', 'kit:trigger-lock',
      'kit:secret-lease', 'kit:cos-capacity', 'kit:land-enqueue', 'kit:brain-supply',
      'kit:bottleneck-doctor', 'kit:chaos-drill', 'kit:phase-guard', 'kit:git-ref-hygiene',
      'code-body', 'gate', 'hitl', 'subgraph', 'fan-out', 'memory', 'autopsy@1', 'recover@1',
    ]);
    writeFileSync(path, stringify({ ...header, kinds }));
    deepStrictEqual(loadNodeKindCatalog(path), split);

    writeFileSync(path, manifest);
    writeFileSync(join(dir, 'node-kinds-flow.yaml'), 'kind_modules: [node-kinds.yaml]\n');
    deepStrictEqual(loadNodeKindCatalog(path), {
      catalog: null, errors: [`${path}: node-kinds-flow.yaml: expected only a kinds list`],
    });
    ctx.recorder.event('catalog.verified', { lines, rows: kinds.length, modules: kind_modules.length });
    return { ok: true };
  },
}];
