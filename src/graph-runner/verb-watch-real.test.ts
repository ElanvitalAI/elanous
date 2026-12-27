// VERB-WATCH-REAL: verifies that graphs/units/verbs/watch.yaml evaluates real observation/condition
// predicates (replacing the old empty gate) and routes success (done) and failure (failed / rework / needs-human) exits.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { runGraph, validateUnitCalls } from './runner.js';
import { defaultConditionProbes } from '../loops/trigger-conditions.js';
import { watchUnitOutput } from '../../scripts/graph-units/verbs/watch.js';

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'verb-watch-real-'));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function createWatchCallerGraph(root: string): string {
  // The caller is a text of this test; the part it calls is the shipped graphs/units/verbs/watch.yaml with its shipped recipe.
  // A copy of a Weave part in a temp folder is not ours for the runner, so the test runs the real file and says the caller is made by us.
  writeFileSync(join(root, 'recipes.yaml'), '{}\n', 'utf8');
  const parent = join(root, 'parent.yaml');
  writeFileSync(
    parent,
    `graph_id: verb-watch-caller
version: 1
entry_node: invoke
terminal_nodes: [done, rework, needs-human, failed]
nodes:
  - node_id: invoke
    kind: subgraph
    recipe: none
    max_visits: 1
    call: verb-watch@1
    budget: { inner_steps: 2 }
    contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence] }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: rework, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: needs-human, kind: hitl, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: observe, recipe: none, max_visits: 1 }
edges:
  - from: invoke
    on: outcome
    map: { done: done, rework: rework, needs-human: needs-human, failed: failed }
`,
    'utf8',
  );
  return parent;
}

describe('VERB-WATCH-REAL: real observation & condition evaluation + success/failure exits', () => {
  test('watch.yaml declares an observe node wired to cmd:watch (no longer an empty gate)', () => {
    const watchPath = join(process.cwd(), 'graphs/units/verbs/watch.yaml');
    const parsed = parseGraphTemplateYaml(readFileSync(watchPath, 'utf8'), watchPath);
    expect(parsed.errors).toEqual([]);
    const watchNode = parsed.template!.nodes.find((n) => n.nodeId === 'watch');
    expect(watchNode?.kind).toBe('observe');
    expect(watchNode?.recipe).toBe('cmd:watch');
  });

  test('watchUnitOutput evaluates real json-field and file-exists predicates cleanly for success and failure exits', async () => {
    const receiptPath = join(workDir, 'receipt.json');
    writeFileSync(receiptPath, JSON.stringify({ verdict: 'PASS', sha: 'abc123' }), 'utf8');

    const probes = defaultConditionProbes();

    // Success: json-field matches -> done
    const metJson = await watchUnitOutput({
      ask: 'check rehearsal verdict',
      context: { condition: { kind: 'json-field', path: receiptPath, field: 'verdict', equals: 'PASS' } },
      prior: {},
    }, probes);
    expect(metJson.outcome).toBe('done');
    expect(metJson.result.met).toBe(true);
    expect(metJson.evidence.predicateKind).toBe('json-field');

    // Success: COND-WATCH grammar in ask (`file-exists:<path>`) -> done
    const metFile = await watchUnitOutput({ ask: `file-exists:${receiptPath}`, context: {}, prior: {} }, probes);
    expect(metFile.outcome).toBe('done');
    expect(metFile.result.met).toBe(true);

    // Failure: json-field mismatch -> failed (default) and rework (when onUnmet=rework)
    const unmetFail = await watchUnitOutput({
      ask: 'check verdict',
      context: { condition: { kind: 'json-field', path: receiptPath, field: 'verdict', equals: 'FAIL' } },
      prior: {},
    }, probes);
    expect(unmetFail.outcome).toBe('failed');
    expect(unmetFail.result.met).toBe(false);

    const unmetRework = await watchUnitOutput({
      ask: 'check verdict',
      context: {
        condition: { kind: 'json-field', path: receiptPath, field: 'verdict', equals: 'FAIL' },
        onUnmet: 'rework',
      },
      prior: {},
    }, probes);
    expect(unmetRework.outcome).toBe('rework');
    expect(unmetRework.result.met).toBe(false);

    // Fail-closed when no condition or watch target is given
    const missing = await watchUnitOutput({ ask: 'vague prose without condition', context: {}, prior: {} }, probes);
    expect(missing.outcome).toBe('failed');
    expect(missing.result.met).toBe(false);
    expect(missing.result.unknown).toBe(true);
  });

  test('unreadable JSON watch is unknown rather than an unmet observation', async () => {
    const path = join(workDir, 'missing.json');
    const input = { context: { condition: { kind: 'json-field', path, field: 'status', equals: 'ready' } } };
    expect((await watchUnitOutput(input)).result.unknown).toBe(true);
    writeFileSync(path, '{broken', 'utf8');
    expect((await watchUnitOutput(input)).result.unknown).toBe(true);
    writeFileSync(path, '{"status":"waiting"}', 'utf8');
    expect((await watchUnitOutput(input)).result.unknown).toBeUndefined();
  });

  test('last read time is attached only to successful observations', async () => {
    const path = join(workDir, 'time.json');
    const condition = { kind: 'json-field', path, field: 'status', equals: 'ready' };
    const probes = { ...defaultConditionProbes(), now: () => new Date('2026-01-02T03:04:05.000Z') };
    const unread = await watchUnitOutput({ context: { condition } }, probes);
    expect(unread.result.lastReadAt).toBeUndefined();
    writeFileSync(path, '{"status":"waiting"}');
    const read = await watchUnitOutput({ context: { condition } }, probes);
    expect(read.result.lastReadAt).toBe('2026-01-02T03:04:05.000Z');
    expect(read.evidence.lastReadAt).toBe('2026-01-02T03:04:05.000Z');
    const partial = await watchUnitOutput({ context: { condition: { kind: 'any', of: [condition, { ...condition, path: join(workDir, 'absent') }] } } }, probes);
    expect(partial.result.unknown).toBe(true);
    expect(partial.result.lastReadAt).toBeUndefined();
  });

  test('production runGraph executes verb-watch@1 subgraph for both done and failed exits', async () => {
    const parent = createWatchCallerGraph(workDir);
    const parsed = parseGraphTemplateYaml(readFileSync(parent, 'utf8'), parent);
    expect(parsed.errors).toEqual([]);
    const resolved = validateUnitCalls(parsed.template!, parent);
    expect(resolved.get('invoke')?.template.graphId).toBe('verb-watch');

    const marker = join(workDir, 'ready.flag');
    writeFileSync(marker, 'ok\n', 'utf8');

    // Met condition -> done exit
    const passRun = await runGraph(parent, {
      runId: 'watch-pass-run',
      input: {
        ask: `file-exists:${marker}`,
        context: {},
        prior: {},
      },
      madeByUs: true,
      deps: { root: workDir },
    });
    expect(passRun.status).toBe('done');
    expect(passRun.unitCalls?.[0]?.exit).toBe('done');

    // Unmet condition (nonexistent file) -> failed exit
    const missingFile = join(workDir, 'does-not-exist.flag');
    const failRun = await runGraph(parent, {
      runId: 'watch-fail-run',
      input: {
        ask: `file-exists:${missingFile}`,
        context: {},
        prior: {},
      },
      madeByUs: true,
      deps: { root: workDir },
    });
    expect(failRun.unitCalls?.[0]?.exit).toBe('failed');
  });
});
