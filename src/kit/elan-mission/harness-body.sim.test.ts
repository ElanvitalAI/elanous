// ELAN-MISSION-VIA-HARNESS-GRAPH — the harness graph as an Elan's body (real runGraph over graphs/journey/ta-journey.yaml · real
// autopsy@1 unit with the real classify-failure kit handler · failure-route.yaml real · unit nodes answered by a scripted world).
// Every expectation is a literal (rule 11).
//   BODY-HAPPY        entry → author → author-dialogue → dispatch-pod → si → harvest → land → reflect → green → remember → done
//   BODY-RECOVER      si dies transient → autopsy@1 = recover → recover → dispatch-pod → si → … → done
//   BODY-DERAIL       land refused stale-head → autopsy@1 = land-repair → derail-repair → land → … → done
//   BODY-HUMAN        a hand-raise with no root cause → autopsy@1 = needs-human → the body ends at needs-human
//   BODY-SUP-DOWN     run-doctor down → the Elan supervises as captain (fallback recorded · the graph's supervisors ref)
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { graphDocument } from '../../graph-v2/graph-document.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { parse } from 'yaml';
import { runHarnessBody, worldBodyYaml, type BodyWorld } from './harness-body.js';

let root = '';
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'harness-body-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const SUCCESS: Record<string, string> = { si: 'pr-opened', recover: 'rerun' };
const world = (fail: Record<string, { times: number; outcome: string; death: { kind: 'run-died' | 'land-refused' | 'hand-raise'; cls: string | null } }> = {}): { w: BodyWorld; seen: string[] } => {
  const seen: string[] = []; const n = new Map<string, number>();
  return { seen, w: (node) => {
    seen.push(node);
    const k = (n.get(node) ?? 0) + 1; n.set(node, k);
    const f = fail[node];
    if (f && k <= f.times) return { outcome: f.outcome, death: f.death, summary: `${node} failed` };
    return { outcome: SUCCESS[node] ?? 'done', minutes: 1, calls: 1 };
  } };
};
const run = (w: BodyWorld, supervisorUp = true, runId = 'b-1') =>
  runHarnessBody({ root, runId, ask: 'fix the bug', context: { world: { name: 'sim' } }, supervisorUp, elan: 'elan-dev-mission-1', world: w });

test('BODY-HAPPY: one Elan body walks the whole harness graph to done', async () => {
  const s = world();
  const r = await run(s.w);
  expect(r.outcome).toBe('done');
  expect(r.ok).toBe(true);
  expect(r.path).toEqual(['entry', 'author', 'author-dialogue', 'dispatch-pod', 'si', 'harvest', 'land', 'reflect', 'green', 'remember', 'done']);
  expect(r.autopsies).toEqual([]);
  expect(r.supervisor).toEqual({ declared: 'loop:run-doctor@1', acting: 'loop:run-doctor@1', fallback: null });
  expect(r.calls).toBe(10);
}, 60_000); // not-policy: test timeout of a real runGraph run

test('BODY-RECOVER: si dies transient → autopsy@1 recover → recover → dispatch-pod → si again → done', async () => {
  const s = world({ si: { times: 1, outcome: 'aborted', death: { kind: 'run-died', cls: 'transient' } } });
  const r = await run(s.w);
  expect(r.outcome).toBe('done');
  expect(r.path).toEqual(['entry', 'author', 'author-dialogue', 'dispatch-pod', 'si', 'autopsy', 'recover', 'dispatch-pod', 'si', 'harvest', 'land', 'reflect', 'green', 'remember', 'done']);
  expect(r.autopsies).toEqual(['si → recover']);
}, 60_000); // not-policy: test timeout of a real runGraph run

test('BODY-DERAIL: land refused stale-head → autopsy@1 land-repair → derail-repair → land again → done', async () => {
  const s = world({ land: { times: 1, outcome: 'failed', death: { kind: 'land-refused', cls: 'stale-head' } } });
  const r = await run(s.w);
  expect(r.outcome).toBe('done');
  expect(r.path).toEqual(['entry', 'author', 'author-dialogue', 'dispatch-pod', 'si', 'harvest', 'land', 'autopsy', 'derail-repair', 'land', 'reflect', 'green', 'remember', 'done']);
  expect(r.autopsies).toEqual(['land → land-repair']);
}, 60_000); // not-policy: test timeout of a real runGraph run

test('BODY-HUMAN: an unclassifiable hand-raise → needs-human ends the body (no guess)', async () => {
  const s = world({ dispatch: { times: 0, outcome: 'done', death: { kind: 'run-died', cls: null } }, si: { times: 9, outcome: 'parked', death: { kind: 'hand-raise', cls: null } } });
  const r = await run(s.w);
  expect(r.outcome).toBe('needs-human');
  expect(r.ok).toBe(false);
  expect(r.autopsies).toEqual(['si → needs-human']);
  expect(r.summary).toBe('si failed');
}, 60_000); // not-policy: test timeout of a real runGraph run

test('BODY-SUP-DOWN: run-doctor down → the Elan supervises as captain · the graph names the captain', async () => {
  const s = world();
  const r = await run(s.w, false, 'b-down');
  expect(r.outcome).toBe('done');
  expect(r.supervisor).toEqual({ declared: 'loop:run-doctor@1', acting: 'loop:elan-dev-mission-1-captain@1', fallback: 'supervisor loop:run-doctor@1 down → the Elan elan-dev-mission-1 supervises as captain' });
  expect(readFileSync(join(root, 'elan-bodies', 'ta-journey.yaml'), 'utf8')).toContain('ref: loop:elan-dev-mission-1-captain@1');
}, 60_000); // not-policy: test timeout of a real runGraph run

test('REBUILD-PR-46358-PROOF: synthetic supervisor scene runs in both engines', async () => {
  const result = await runSimWorlds({ stateRoot: root, runId: 'split-proof', worldId: 'supervisors',
    only: 'REBUILD-PR-46358-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
  expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
    ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
  ]);
  expect(result.ok).toBe(true);
}, 120_000);

test('BODY-GRAPH: world rewrite preserves topology and the real autopsy unit', () => {
  const file = join(import.meta.dir, '../../../graphs/journey/ta-journey.yaml');
  const text = readFileSync(file, 'utf8');
  const original = graphDocument(text, file) as { edges: unknown; terminal_nodes: unknown };
  const transformed = worldBodyYaml(text, file, 'loop:scene-captain@1');
  const rewritten = parse(transformed.yaml) as { edges: unknown; terminal_nodes: unknown; supervisors: { ref: string }[]; nodes: { call?: string }[] };
  expect(rewritten.edges).toEqual(original.edges);
  expect(rewritten.terminal_nodes).toEqual(original.terminal_nodes);
  expect(rewritten.supervisors[0].ref).toBe('loop:scene-captain@1');
  expect(rewritten.nodes.some((node) => node.call === 'autopsy@1')).toBe(true);
  expect(transformed.units).toContain('si');
});
