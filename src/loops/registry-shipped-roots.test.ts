// Every shipped loop graph declares a root the registry accepts. An off-list root is dropped silently
// (graph-invalid-root) and the trigger never fires — 12-05 fleet-conductor `root: DSP` cut the fleet supply to 0.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { LOOP_ROOTS } from './registry.js';

const repo = resolve(import.meta.dir, '..', '..');

function yamlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return yamlFiles(path);
    return /\.ya?ml$/.test(entry.name) ? [path] : [];
  });
}

test('every shipped loop graph header root is one the loop registry accepts', () => {
  const offList: string[] = [];
  let checked = 0;
  for (const file of yamlFiles(join(repo, 'graphs'))) {
    let doc: unknown;
    try { doc = parseYaml(readFileSync(file, 'utf8')); } catch { continue; }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) continue;
    const { graph_id: graphId, loop } = doc as { graph_id?: unknown; loop?: unknown };
    if (typeof graphId !== 'string' || !loop || typeof loop !== 'object' || Array.isArray(loop)) continue;
    const root = (loop as { root?: unknown }).root;
    if (root == null) continue;
    checked++;
    if (!(LOOP_ROOTS as readonly string[]).includes(String(root))) offList.push(`${relative(repo, file)}: root ${String(root)}`);
  }
  expect(checked).toBeGreaterThan(0);
  expect(offList).toEqual([]);
});

test('fleet conductor stays registered under the coordinator root', () => {
  const doc = parseYaml(readFileSync(join(repo, 'graphs', 'triggers', 'fleet-conductor.yaml'), 'utf8')) as { loop: { root: string; owner: string } };
  expect(doc.loop.root).toBe('조율자');
  expect(doc.loop.owner).toBe('DSP');
});
