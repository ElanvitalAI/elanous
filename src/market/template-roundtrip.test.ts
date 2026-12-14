import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateIndexKeyPair } from './signed-index.js';
import { installTemplateBundle, publishTemplateBundle } from './template.js';
import { templateGraphYaml, templateLayoutYaml, templateAgentYaml, writeTemplateDir } from './template-fixtures.js';

const sha256hex = (bytes: string): string => createHash('sha256').update(bytes, 'utf8').digest('hex');

const GRAPH_YAML = templateGraphYaml('kanban');
const writeTemplate = (dir: string, provider: string): void => writeTemplateDir(dir, { id: 'kanban', provider });

test('a published template bundle installs into another universe with the same graph hash', () => {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'template-roundtrip-'));
  try {
    const marketDir = join(work, 'market');
    const sourceDir = join(work, 'universe-a', '_templates', 'kanban');
    const universeB = join(work, 'universe-b');
    writeTemplate(sourceDir, 'office-sim');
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
    expect(readFileSync(join(installedDir, 'graph.layout.yaml'), 'utf8')).toBe(templateLayoutYaml('kanban'));
    expect(readFileSync(join(installedDir, 'agent.yaml'), 'utf8')).toBe(templateAgentYaml('office-sim'));
    expect(sha256hex(readFileSync(join(installedDir, 'graph.yaml'), 'utf8'))).toBe(expectedGraphHash);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('a template naming a missing provider returns the missing-provider card and installs nothing', () => {
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'template-roundtrip-'));
  try {
    const marketDir = join(work, 'market');
    const sourceDir = join(work, 'universe-a', '_templates', 'stargate');
    const universeB = join(work, 'universe-b');
    writeTemplate(sourceDir, 'quantum-sim');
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
