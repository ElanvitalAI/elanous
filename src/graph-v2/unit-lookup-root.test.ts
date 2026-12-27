// GRAPH-V2-UNIT-LOOKUP-ROOT — lowering's unit lookup does not depend on the process cwd.
// E1: the same lowering from cwd = repository root and from an empty folder → the same verdict (errors · graph hash) for
// every repository v2 graph and for one synthetic caller per repository unit (budget inferred · exit map checked),
// and the root run takes less than twice the empty-folder run (it used to index the whole checkout per call).
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { serverImportDoors } from './import-doors.js';
import { lowerGraphV2 } from './lower.js';

const REPO = resolve(import.meta.dir, '../..');
const startCwd = process.cwd();
const dirs: string[] = [];
afterEach(() => {
  process.chdir(startCwd);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function yamlFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return yamlFiles(path);
    return /\.ya?ml$/u.test(name) ? [path] : [];
  });
}

/** Every repository v2 graph ⊕ one synthetic caller per repository unit (all exits mapped · only the first mapped). */
function scenes(): Array<{ label: string; source: string; sourceSha: string }> {
  const files = [...yamlFiles(join(REPO, 'graphs')), ...yamlFiles(join(REPO, 'plugins'))].sort();
  const out: Array<{ label: string; source: string; sourceSha: string }> = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const label = file.slice(REPO.length + 1);
    const sourceSha = createHash('sha256').update(text).digest('hex').slice(0, 16);
    if (/^apiVersion:\s*elanous\.dev\/graph\/v2\s*$/mu.test(text)) { out.push({ label, source: text, sourceSha }); continue; }
    let doc: { graph_id?: unknown; version?: unknown; unit?: { exits?: unknown } } | null;
    try { doc = parseYaml(text) as typeof doc; } catch { continue; }
    if (!doc || typeof doc.graph_id !== 'string' || !doc.unit) continue;
    const exits = Array.isArray(doc.unit.exits) ? doc.unit.exits.filter((exit): exit is string => typeof exit === 'string') : [];
    for (const variant of ['all-exits', 'first-exit'] as const) {
      const mapped = variant === 'all-exits' ? exits : exits.slice(0, 1);
      out.push({ label: `${label}#${variant}`, sourceSha, source: stringifyYaml({
        apiVersion: 'elanous.dev/graph/v2',
        graph: { id: `call-${doc.graph_id}`, version: '1.0.0', layer: 'flow', purpose: 'unit lookup parity' },
        entry: 'n',
        nodes: [{ id: 'n', type: 'execute', call: `${doc.graph_id}@^${String(doc.version)}` }],
        edges: [{ from: 'n', on: 'outcome', map: Object.fromEntries(mapped.map((exit) => [exit, exit === 'done' ? 'done' : 'failed'])) }],
        terminal: ['done', 'failed'],
      }) });
    }
  }
  return out;
}

function verdicts(list: ReadonlyArray<{ label: string; source: string }>): { ms: number; byLabel: Record<string, { errors: string[]; hash: string | null }> } {
  const started = performance.now();
  const byLabel: Record<string, { errors: string[]; hash: string | null }> = {};
  for (const scene of list) {
    const lowered = lowerGraphV2(scene.source, { label: scene.label });
    byLabel[scene.label] = { errors: lowered.errors.map((issue) => `${issue.path}: ${issue.message}`), hash: lowered.ledgerExtensions?.graphHash ?? null };
  }
  return { ms: performance.now() - started, byLabel };
}

describe('GRAPH-V2-UNIT-LOOKUP-ROOT', () => {
  test('the daemon n8n door and lowering never list cwd or read unrelated checkout YAML', () => {
    process.chdir(REPO);
    const lists = spyOn(fs, 'readdirSync');
    const reads = spyOn(fs, 'readFileSync');
    try {
      const yaml = serverImportDoors().n8nExecuteWorkflow(JSON.stringify({
        id: 'lookup', name: 'Lookup',
        nodes: [{ id: 'run', type: 'n8n-nodes-base.executeWorkflow', typeVersion: 1, parameters: { workflowId: 'autopsy' } }],
      }));
      const lowered = lowerGraphV2(yaml);
      expect(lowered.errors).toEqual([]);
      expect(lowered.template?.nodes.find(node => node.nodeId === 'run')?.call).toBe('autopsy@^1');
      const listed = lists.mock.calls.map(([path]) => resolve(String(path)));
      expect(listed).toContain(join(REPO, 'graphs/units'));
      expect(listed).not.toContain(REPO);
      expect(listed).not.toContain(join(REPO, 'graphs'));
      expect(listed).not.toContain(join(REPO, 'plugins'));
      const yamlReads = reads.mock.calls.map(([path]) => resolve(String(path))).filter(path => /\.ya?ml$/u.test(path));
      // One unit index for import and one for lowering.
      expect(yamlReads.filter(path => path === join(REPO, 'graphs/units/autopsy.yaml'))).toHaveLength(2);
      expect(yamlReads.filter(path => path.startsWith(REPO + '/') && !path.startsWith(join(REPO, 'graphs') + '/'))).toEqual([]);
    } finally {
      lists.mockRestore();
      reads.mockRestore();
    }
  });

  test('E1: cwd = repository root vs an empty folder → the same verdict for every scene, root under twice the empty time', () => {
    const list = scenes();
    const graphs = list.filter((scene) => !scene.label.includes('#')).length;
    expect(graphs).toBeGreaterThan(0);
    expect(list.length).toBeGreaterThan(graphs); // unit callers exist too
    const empty = mkdtempSync(join(tmpdir(), 'unit-lookup-empty-'));
    dirs.push(empty);
    process.chdir(empty);
    verdicts(list.slice(0, 1)); // warm the module graph once, outside both measurements
    const fromEmpty = verdicts(list);
    process.chdir(REPO);
    const fromRoot = verdicts(list);
    process.chdir(startCwd);
    expect(fromRoot.byLabel).toEqual(fromEmpty.byLabel);
    // 출처: #45408 — the root run was ~18× the empty run (6958 ms vs 387 ms for the 20 repo graphs, 12-12); twice is the card's bound (both runs take seconds)
    expect(fromRoot.ms).toBeLessThan(fromEmpty.ms * 2);
    console.info(`[GRAPH-V2-UNIT-LOOKUP-ROOT] scenes=${list.length} (graphs ${graphs} · unit callers ${list.length - graphs}) same=${list.length} rootMs=${fromRoot.ms.toFixed(0)} emptyMs=${fromEmpty.ms.toFixed(0)}`);
  }, 300_000); // 출처: #45408 — 114 scenes × 2 cwds ≈ 54s on the remote gate host (12-12); the removed slow path took minutes

  test('today’s verdicts: every scene whose source is unchanged since the baseline lowers exactly as origin/main did from the repository root', () => {
    // unit-lookup-root.baseline.json = origin/main lower.ts (cwd-based lookup) run from the repository root, 12-12, over
    // these same scenes — the verdict this change must keep. A scene whose source file changed since is not compared.
    // `afterTheMove`: the same reading of our graph files as they stand since their move to the Weave (12-25).
    type Verdicts = Record<string, { sourceSha: string; errors: string[]; hash: string | null }>;
    const baseline = JSON.parse(readFileSync(join(import.meta.dir, 'unit-lookup-root.baseline.json'), 'utf8')) as { scenes: Verdicts; afterTheMove: { scenes: Verdicts } };
    const known = (scene: { label: string; sourceSha: string }) => [baseline.scenes[scene.label], baseline.afterTheMove.scenes[scene.label]].find((row) => row?.sourceSha === scene.sourceSha);
    const empty = mkdtempSync(join(tmpdir(), 'unit-lookup-baseline-'));
    dirs.push(empty);
    process.chdir(empty);
    const all = scenes(), list = all.filter(known);
    expect(list.length).toBeGreaterThan(all.length / 2); // most of the repository is unchanged
    const now = verdicts(list).byLabel;
    const differing = list.filter((scene) => JSON.stringify(now[scene.label]) !== JSON.stringify({ errors: known(scene)!.errors, hash: known(scene)!.hash }));
    expect(differing.map((scene) => scene.label)).toEqual([]);
    console.info(`[GRAPH-V2-UNIT-LOOKUP-ROOT] baseline compared=${list.length}/${all.length} same=${list.length - differing.length}`);
  }, 300_000); // 출처: #45408 — one pass over the baseline scenes ≈ 25s on the remote gate host (12-12)

  test('a unit that lives under plugins/ is found from any cwd (budget inferred · its exit map checked)', () => {
    const caller = (map: Record<string, string>) => stringifyYaml({
      apiVersion: 'elanous.dev/graph/v2',
      graph: { id: 'call-market-quote', version: '1.0.0', layer: 'flow', purpose: 'plugin unit lookup' },
      entry: 'q', nodes: [{ id: 'q', type: 'execute', call: 'market-quote@^1' }],
      edges: [{ from: 'q', on: 'outcome', map }], terminal: ['done', 'failed'],
    });
    const empty = mkdtempSync(join(tmpdir(), 'unit-lookup-plugin-'));
    dirs.push(empty);
    process.chdir(empty);
    expect(lowerGraphV2(caller({ done: 'done', rework: 'failed', 'needs-human': 'failed', failed: 'failed' })).errors).toEqual([]);
    expect(lowerGraphV2(caller({ done: 'done' })).errors.map((issue) => issue.path)).toEqual(['<graph-v2>/nodes/q/exit-map']);
  });
});
