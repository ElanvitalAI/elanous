// SIM-PACK-WITH-AGENT (0.4.13 P1) — verifies plugin.yaml `scenes:` pointer compilation,
// guardian plugin exemplar scenes, post-install auto sim verification via `eln plugin add`,
// and fail-closed rejection on path traversal or failing bundled scenes.
import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { compilePluginYaml, readPluginYamlGeneratedManifest } from '../core/plugin-yaml.js';
import { manifestPluginScenes, runBundledPluginScenes } from './plugin-scenes.js';
import { registerPluginCommands } from '../../cli/plugin-cli.js';

const REPO = resolve(import.meta.dir, '../../..');
const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SIM-PACK-WITH-AGENT — plugin.yaml scenes: pointer & post-install auto sim verification', () => {
  test('exemplar guardian plugin declares scenes: in plugin.yaml, matches generated plugin.json, and runs green', () => {
    const guardianDir = join(REPO, 'plugins', 'guardian');
    const compiled = compilePluginYaml(guardianDir);
    const committed = readFileSync(join(guardianDir, 'plugin.json'), 'utf8');
    expect(compiled).toBe(committed);
    expect(readPluginYamlGeneratedManifest(guardianDir)).toBeDefined();

    const declared = manifestPluginScenes(guardianDir);
    expect(declared.pluginId).toBe('guardian');
    expect(declared.scenes).toEqual(['scenes/guardian-install-smoke.json']);

    const report = runBundledPluginScenes(guardianDir, { seed: 1 });
    expect(report.ok).toBe(true);
    expect(report.sceneCount).toBe(1);
    expect(report.passedCount).toBe(1);
    expect(report.failedCount).toBe(0);
    expect(report.scenes[0]?.sceneId).toBe('guardian-install-smoke');
    expect(report.scenes[0]?.verdict).toBe('pass');
  });

  test('compilePluginYaml rejects path-escaping or missing scenes pointers', () => {
    const tree = mkdtempSync(join(tmpdir(), 'sim-pack-bad-scene-'));
    temps.push(tree);
    for (const d of ['graphs/loop-agents/run-doctor', 'graphs/triggers', 'plugins/run-doctor']) {
      cpSync(join(REPO, d), join(tree, d), { recursive: true });
    }
    const pluginDir = join(tree, 'plugins', 'run-doctor');
    const yamlPath = join(pluginDir, 'plugin.yaml');
    const baseYaml = readFileSync(yamlPath, 'utf8');

    writeFileSync(yamlPath, `${baseYaml}\nscenes:\n  - ../outside.json\n`, 'utf8');
    expect(() => compilePluginYaml(pluginDir)).toThrow('unsafe graph asset');

    writeFileSync(yamlPath, `${baseYaml}\nscenes:\n  - scenes/does-not-exist.json\n`, 'utf8');
    expect(() => compilePluginYaml(pluginDir)).toThrow('graph asset not found');
  });

  test('eln plugin add automatically runs bundled scenes and reports sim-verify event', async () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'sim-pack-cli-add-'));
    temps.push(sandbox);
    const stateRoot = join(sandbox, 'state');
    mkdirSync(stateRoot, { recursive: true });

    // A standalone scene pack does not compete with installed loop agents at admission.
    const pluginDir = join(sandbox, 'plugins', 'scene-fixture');
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, 'plugin.yaml'), [
      'apiVersion: elanous.dev/plugin/v2', 'id: scene-fixture', 'name: Scene fixture',
      'version: 1.0.0', 'capabilities: []', 'graphs: [graphs/run.yaml]',
    ].join('\n') + '\n');
    mkdirSync(join(pluginDir, 'graphs'));
    writeFileSync(join(pluginDir, 'graphs', 'run.yaml'), 'apiVersion: elanous.dev/graph/v2\ngraph:\n  id: scene-fixture\n  purpose: Fixture graph for bundled scene verification\nnodes: []\n');
    writeFileSync(join(pluginDir, 'plugin.ts'), 'export default {}');
    mkdirSync(join(pluginDir, 'scenes'), { recursive: true });
    writeFileSync(
      join(pluginDir, 'scenes', 'doctor-smoke.json'),
      JSON.stringify({
        schema: 1,
        id: 'doctor-install-smoke',
        title: 'Auto-run scene on plugin add',
        steps: [
          { id: 'observe', action: 'observe', expectStatus: 'ok' },
          { id: 'verify', action: 'verify', expectStatus: 'ok' },
        ],
      }, null, 2),
      'utf8',
    );
    const yamlPath = join(pluginDir, 'plugin.yaml');
    writeFileSync(yamlPath, `${readFileSync(yamlPath, 'utf8')}\nscenes:\n  - scenes/doctor-smoke.json\n`, 'utf8');
    writeFileSync(join(pluginDir, 'plugin.json'), compilePluginYaml(pluginDir), 'utf8');

    const prevState = process.env.ELANOUS_STATE_DIR;
    const prevExit = process.exitCode;
    const chunks: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.env.ELANOUS_STATE_DIR = stateRoot;
    process.exitCode = 0;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;

    try {
      const program = new Command();
      program.exitOverride();
      registerPluginCommands(program);
      await program.parseAsync(['plugin', 'add', pluginDir, '--yes', '--json'], { from: 'user' });

      expect({ code: process.exitCode, events: chunks.join('') }).toMatchObject({ code: 0 });
      const events = chunks
        .join('')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as { event?: string; ok?: boolean; total?: number; passed?: number });
      const simVerify = events.find((ev) => ev.event === 'sim-verify');
      expect(simVerify).toBeDefined();
      expect(simVerify?.ok).toBe(true);
      expect(simVerify?.passed).toBe(1);
      expect(simVerify?.total).toBe(1);
    } finally {
      process.stdout.write = origWrite;
      if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevState;
      process.exitCode = prevExit ?? 0;
    }
  });
});
