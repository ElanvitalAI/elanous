import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateIndexKeyPair } from './signed-index.js';
import { installTemplateBundle, publishTemplateBundle } from './template.js';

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

const AGENT_YAML_KANBAN = [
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

const AGENT_YAML_STARGATE = [
  'apiVersion: elanous/loop-agent@3',
  'mode: task',
  'manifest:',
  '  name: stargate',
  '  version: 0.1.0',
  '  description: "Stargate sync mission elan"',
  '  requires:',
  '    executor: loop-agent@3',
  '    providers: [quantum-sim]',
  'identity:',
  '  id: stargate',
  '  rank: worker',
  '',
].join('\n');

function writeTemplate(dir: string, agent: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'graph.yaml'), GRAPH_YAML);
  writeFileSync(join(dir, 'graph.layout.yaml'), LAYOUT_YAML);
  writeFileSync(join(dir, 'agent.yaml'), agent);
}

test('a published template bundle installs into another universe with the same graph hash', () => {
  const work = mkdtempSync(join(tmpdir(), 'template-roundtrip-'));
  try {
    const marketDir = join(work, 'market');
    const sourceDir = join(work, 'universe-a', '_templates', 'kanban');
    const universeB = join(work, 'universe-b');
    writeTemplate(sourceDir, AGENT_YAML_KANBAN);
    mkdirSync(universeB, { recursive: true });
    writeFileSync(join(universeB, 'providers.yaml'), '- office-sim\n');

    const key = generateIndexKeyPair();
    const published = publishTemplateBundle({
      templateDir: sourceDir,
      outDir: marketDir,
      name: 'kanban',
      version: '1.0.0',
      market: { name: 'team-market', displayName: 'Team Market' },
      key,
    });

    const expectedGraphHash = sha256hex(GRAPH_YAML);
    expect(published.graphHash).toBe(expectedGraphHash);
    expect(published.providers).toEqual(['office-sim']);
    expect(existsSync(join(marketDir, published.artifact.key))).toBe(true);
    expect(existsSync(join(marketDir, 'templates.json'))).toBe(true);
    expect(existsSync(join(marketDir, 'templates.sig'))).toBe(true);

    const installed = installTemplateBundle({
      marketDir,
      name: 'kanban',
      version: '1.0.0',
      universeRoot: universeB,
      trustedKeys: [{ keyId: key.keyId, publicKey: key.publicKey }],
    });
    expect(installed.ok).toBe(true);
    if (!installed.ok) throw new Error(installed.reason);
    expect(installed.graphHash).toBe(expectedGraphHash);

    const installedDir = join(universeB, '_templates', 'kanban');
    expect(readFileSync(join(installedDir, 'graph.yaml'), 'utf8')).toBe(GRAPH_YAML);
    expect(readFileSync(join(installedDir, 'graph.layout.yaml'), 'utf8')).toBe(LAYOUT_YAML);
    expect(readFileSync(join(installedDir, 'agent.yaml'), 'utf8')).toBe(AGENT_YAML_KANBAN);
    expect(sha256hex(readFileSync(join(installedDir, 'graph.yaml'), 'utf8'))).toBe(expectedGraphHash);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('a template naming a missing provider returns the missing-provider card and installs nothing', () => {
  const work = mkdtempSync(join(tmpdir(), 'template-roundtrip-'));
  try {
    const marketDir = join(work, 'market');
    const sourceDir = join(work, 'universe-a', '_templates', 'stargate');
    const universeB = join(work, 'universe-b');
    writeTemplate(sourceDir, AGENT_YAML_STARGATE);
    mkdirSync(universeB, { recursive: true });
    writeFileSync(join(universeB, 'providers.yaml'), '- office-sim\n');

    const key = generateIndexKeyPair();
    publishTemplateBundle({
      templateDir: sourceDir,
      outDir: marketDir,
      name: 'stargate',
      version: '1.0.0',
      market: { name: 'team-market', displayName: 'Team Market' },
      key,
    });

    const installed = installTemplateBundle({
      marketDir,
      name: 'stargate',
      version: '1.0.0',
      universeRoot: universeB,
      trustedKeys: [{ keyId: key.keyId, publicKey: key.publicKey }],
    });
    expect(installed.ok).toBe(false);
    if (installed.ok) throw new Error('expected the missing-provider card, not a silent install');
    expect(installed.reason).toBe('missing-provider');
    expect(installed.missingProviders).toEqual(['quantum-sim']);
    expect(installed.card.kind).toBe('missing-provider');
    expect(installed.card.template).toBe('stargate');
    expect(installed.card.providers).toEqual(['quantum-sim']);
    expect(installed.card.message).toContain('quantum-sim');
    expect(existsSync(join(universeB, '_templates', 'stargate'))).toBe(false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
