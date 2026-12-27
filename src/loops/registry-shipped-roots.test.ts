// Every shipped loop graph declares a root the registry accepts. An off-list root is dropped silently
// (graph-invalid-root) and the trigger never fires — 12-05 fleet-conductor `root: DSP` cut the fleet supply to 0.
import { readGraphFile } from '../graph-v2/graph-document.js';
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
  const doc = readGraphFile(join(repo, 'graphs', 'triggers', 'fleet-conductor.yaml')) as { loop: { root: string; owner: string } };
  expect(doc.loop.root).toBe('조율자');
  expect(doc.loop.owner).toBe('DSP');
});

// LOOP-DUP-GRAPHID (12-07): graphs/ops/codex-mirror.yaml ⊕ graphs/triggers/codex-mirror.yaml shared one graph_id and the
// registry refused the whole list (`eln loop list` · `loop status DSP|BRD|COS` red for ~40h). The registry now isolates a
// clash, but a shipped clash still drops a live loop — so the lane refuses it here, naming both files.
test('every shipped loop graph has a unique graph_id', () => {
  // refuse = two graphs the registry would list (loop.trigger with cron or events) on one id · info = a latent twin whose
  // other copy has no trigger yet (today graphs/ops/guardian.yaml ⊕ the agent-built graphs/triggers/guardian.yaml — the
  // supervisor ontology already marks ops/guardian.yaml for retirement).
  const listed = new Map<string, string[]>();
  const headed = new Map<string, string[]>();
  for (const file of yamlFiles(join(repo, 'graphs'))) {
    let doc: unknown;
    try { doc = parseYaml(readFileSync(file, 'utf8')); } catch { continue; }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) continue;
    const { graph_id: graphId, loop } = doc as { graph_id?: unknown; loop?: unknown };
    if (typeof graphId !== 'string' || !loop || typeof loop !== 'object' || Array.isArray(loop)) continue;
    const at = relative(repo, file);
    headed.set(graphId, [...(headed.get(graphId) ?? []), at]);
    const trigger = (loop as { trigger?: { cron?: unknown; events?: unknown } }).trigger;
    if (typeof trigger?.cron === 'string' || (Array.isArray(trigger?.events) && trigger.events.length)) listed.set(graphId, [...(listed.get(graphId) ?? []), at]);
  }
  const twins = (m: Map<string, string[]>) => [...m].filter(([, files]) => files.length > 1).map(([id, files]) => `${id}: ${files.sort().join(' · ')}`);
  const latent = twins(headed).filter(line => !twins(listed).includes(line));
  if (latent.length) console.log(`[info] latent loop graph_id twins (one copy has no trigger): ${latent.join(' | ')}`);
  expect(listed.size).toBeGreaterThan(0);
  expect(twins(listed)).toEqual([]);
});
