// TEMPLATE-PUBLISH-INSTALL — Template publish and cross-universe install
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). run() drives the real template-bundle market code
// (publishTemplateBundle / installTemplateBundle in src/market/template.ts) against fake universe devices in
// ctx.universeRoot and checks each done-when line against independent literals.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { generateIndexKeyPair } from '../../../market/signed-index.js';
import { installTemplateBundle, publishTemplateBundle } from '../../../market/template.js';
import type { SimWorldScenario } from '../types.js';

const sha256hex = (bytes: string): string => createHash('sha256').update(bytes, 'utf8').digest('hex');

const GRAPH_YAML = [
  'apiVersion: elanous.dev/graph/v2',
  'graph:',
  '  id: kanban',
  '  version: 1.0.0',
  '  layer: flow',
  '  purpose: "Kanban board mission"',
  'entry: start',
  'nodes:',
  '  - id: start',
  '    kind: gate',
  '    recipe: none',
  'terminal: [done]',
  'edges: []',
  '',
].join('\n');

const LAYOUT_YAML = [
  'apiVersion: elanous.dev/graph-layout/v1',
  'graph: kanban@0123456789ab',
  'nodes:',
  '  start: { x: 40, y: 80 }',
  '  done: { x: 40, y: 160 }',
  '',
].join('\n');

const AGENT_YAML = [
  'apiVersion: elanous/loop-agent@3',
  'mode: task',
  'manifest:',
  '  name: kanban',
  '  version: 0.1.0',
  '  description: "Kanban board mission elan"',
  '  requires:',
  '    executor: loop-agent@3',
  '    providers: [office-sim]',
  'identity:',
  '  id: kanban',
  '  rank: worker',
  '',
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TEMPLATE-PUBLISH-INSTALL',
    title: "Template publish and cross-universe install",
    async run(ctx) {
      const root = ctx.universeRoot;
      const sourceDir = join(root, 'universe-a', '_templates', 'kanban');
      const marketDir = join(root, 'market');
      const universeB = join(root, 'universe-b');
      mkdirSync(sourceDir, { recursive: true });
      mkdirSync(universeB, { recursive: true });
      writeFileSync(join(sourceDir, 'graph.yaml'), GRAPH_YAML);
      writeFileSync(join(sourceDir, 'graph.layout.yaml'), LAYOUT_YAML);
      writeFileSync(join(sourceDir, 'agent.yaml'), AGENT_YAML);
      writeFileSync(join(universeB, 'providers.yaml'), '- office-sim\n');

      const key = generateIndexKeyPair();
      const published = publishTemplateBundle({
        templateDir: sourceDir,
        outDir: marketDir,
        name: 'kanban',
        version: '1.0.0',
        market: { name: 'sim-market', displayName: 'Sim Market' },
        key,
      });
      const expectedGraphHash = sha256hex(GRAPH_YAML);
      ctx.recorder.event('template.published', {
        template: 'kanban',
        version: '1.0.0',
        graphHash: published.graphHash,
        providers: published.providers,
      });
      if (published.graphHash !== expectedGraphHash) {
        return { ok: false, diff: `published graphHash ${published.graphHash} != independent sha256 ${expectedGraphHash}`, reason: 'published graph hash does not match the source graph.yaml v2 content' };
      }

      const installed = installTemplateBundle({
        marketDir,
        name: 'kanban',
        version: '1.0.0',
        universeRoot: universeB,
        trustedKeys: [{ keyId: key.keyId, publicKey: key.publicKey }],
      });
      if (!installed.ok) {
        return { ok: false, diff: `install refused: ${installed.reason} ${installed.missingProviders.join(',')}`, reason: 'install into universe-b refused' };
      }

      const installedDir = join(universeB, '_templates', 'kanban');
      const installedGraph = readFileSync(join(installedDir, 'graph.yaml'), 'utf8');
      const installedLayout = readFileSync(join(installedDir, 'graph.layout.yaml'), 'utf8');
      const installedAgent = readFileSync(join(installedDir, 'agent.yaml'), 'utf8');
      const installedFileHash = sha256hex(installedGraph);
      if (installedGraph !== GRAPH_YAML || installedLayout !== LAYOUT_YAML || installedAgent !== AGENT_YAML) {
        return { ok: false, diff: 'installed components differ from the published literals', reason: 'component content mismatch after install' };
      }
      if (installed.graphHash !== expectedGraphHash || installedFileHash !== expectedGraphHash) {
        return { ok: false, diff: `installed graph hash ${installed.graphHash} / file ${installedFileHash} != expected ${expectedGraphHash}`, reason: 'installed graph hash does not match the original' };
      }
      ctx.recorder.event('template.installed', {
        template: 'kanban',
        version: '1.0.0',
        graphHash: installed.graphHash,
        components: 3,
      });
      return { ok: true };
    },
  },
];
