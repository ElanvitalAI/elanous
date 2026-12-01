// GLM-HAND-FIRST-TURN (12-01 23:3x P0): plugins/elanous-mail/plugin.json shipped `sideEffects: "write"`, the manifest
// parser threw inside buildReplTools, and every Next TUI child turn died in 0.6 s before any LLM request.
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createPluginRouteAdapter } from './route-adapter.js';
import { parsePluginManifest } from './manifest.js';

const repoPlugins = resolve(import.meta.dir, '../../../plugins');

test('every shipped plugin.json parses (a bad manifest must not reach an install)', () => {
  const failures: string[] = [];
  for (const name of readdirSync(repoPlugins)) {
    const file = join(repoPlugins, name, 'plugin.json');
    if (!existsSync(file)) continue;
    try { parsePluginManifest(JSON.parse(readFileSync(file, 'utf8'))); }
    catch (error) { failures.push(`${name}: ${String(error)}`); }
  }
  expect(failures).toEqual([]);
});

test('elanous-mail write tools declare sideEffects "mutating"', () => {
  const raw = JSON.parse(readFileSync(join(repoPlugins, 'elanous-mail', 'plugin.json'), 'utf8')) as {
    contributes: { aiTools: Array<{ name: string; route: { sideEffects: string } }> };
  };
  const byName = Object.fromEntries(raw.contributes.aiTools.map((tool) => [tool.name, tool.route.sideEffects]));
  expect(byName).toEqual({ mail_inbox: 'read-only', mail_ack: 'mutating', mail_reply: 'mutating', mail_post: 'mutating' });
});

test('one malformed plugin is skipped; the adapter still builds and exposes the good plugin', () => {
  const root = mkdtempSync(join(tmpdir(), 'route-adapter-bad-'));
  try {
    mkdirSync(join(root, 'broken'));
    writeFileSync(join(root, 'broken', 'plugin.json'), JSON.stringify({
      id: 'broken', name: 'Broken', version: '0.0.1',
      contributes: { aiTools: [{ name: 'broken_tool', description: 'x', handler: 'native:broken',
        route: { triggers: ['a'], examples: ['b'], sideEffects: 'write', risk: 'low', cost: 'cheap', requiresConfirm: false } }] },
    }));
    mkdirSync(join(root, 'good'));
    writeFileSync(join(root, 'good', 'plugin.json'), JSON.stringify({
      id: 'good', name: 'Good', version: '0.0.1',
      contributes: { aiTools: [{ name: 'good_tool', description: 'ok', handler: 'native:good_core',
        route: { triggers: ['a'], examples: ['b'], sideEffects: 'read-only', risk: 'low', cost: 'cheap', requiresConfirm: false } }] },
    }));
    const adapter = createPluginRouteAdapter({ pluginRoot: root, dispatchCore: async () => null });
    const names = adapter.hostTools([]).map((tool) => tool.name);
    expect(names).toContain('good_tool');
    expect(names).not.toContain('broken_tool');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
