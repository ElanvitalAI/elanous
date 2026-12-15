// LAND-TICK-FAIL-REASON-VISIBLE: the tick recipe wrapper — a real child (`bun -e`) → ONE result line (literal) · the wrapper exits 0.
// Expectations are literal strings (independent of the product's constants).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runGraph } from '../src/graph-runner/runner.js';
import { TailBuffer } from './graph-cmd-outcome.js';

const REPO = resolve(import.meta.dir, '..');
const WRAPPER = join(import.meta.dir, 'graph-cmd-outcome.ts');
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** Run the wrapper over a real `bun -e <code>` child → its exit code and its stdout line. */
function wrap(code: string): { rc: number | null; line: string } {
  const r = Bun.spawnSync([process.execPath, WRAPPER, '--', process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' });
  return { rc: r.exitCode, line: r.stdout.toString().trim() };
}

describe('graph-cmd-outcome over a real child', () => {
  test('rc 0 → {"outcome":"ok"} (the child\'s own stdout is discarded, as the old `>/dev/null` did)', () => {
    expect(wrap(`console.log('{"outcome":"ok","n":7}')`)).toEqual({ rc: 0, line: '{"outcome":"ok"}' });
  });
  test('rc 3 with stderr → the rc and the last stderr line', () => {
    expect(wrap(`console.log('{"n":1}'); console.error('loading queue'); console.error('boom: GH_REPO unset'); process.exitCode = 3`))
      .toEqual({ rc: 0, line: '{"outcome":"fail","rc":3,"why":"exit 3: boom: GH_REPO unset"}' });
  });
  test('rc 4 with empty stderr → the exit code alone, never «no reason»', () => {
    expect(wrap('process.exitCode = 4')).toEqual({ rc: 0, line: '{"outcome":"fail","rc":4,"why":"exit 4"}' });
  });
  test('empty stderr but a text line on stdout → that line (a JSON summary is skipped)', () => {
    expect(wrap(`console.log('queue unavailable'); console.log('{"outcome":"fail"}'); process.exitCode = 1`))
      .toEqual({ rc: 0, line: '{"outcome":"fail","rc":1,"why":"exit 1: queue unavailable"}' });
  });
  test('a signal death says the signal', () => {
    expect(wrap(`process.kill(process.pid, 'SIGKILL')`)).toEqual({ rc: 0, line: '{"outcome":"fail","rc":null,"why":"killed by SIGKILL"}' });
  });
  test('no command → a fail line that says the usage, still rc 0', () => {
    const r = Bun.spawnSync([process.execPath, WRAPPER], { stdout: 'pipe', stderr: 'pipe' });
    expect({ rc: r.exitCode, line: r.stdout.toString().trim() })
      .toEqual({ rc: 0, line: '{"outcome":"fail","rc":null,"why":"graph-cmd-outcome: usage: graph-cmd-outcome.ts -- <command> [args…]"}' });
  });
});

test('the four tick recipes run their command through the wrapper (graphs/triggers/recipes.yaml)', () => {
  const recipes = parseYaml(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command?: string }>;
  expect(['gate-desk-dispatch', 'gate-desk-agent-tick', 'land-graph-tick', 'land-steward-tick'].map(id => recipes[id]?.command)).toEqual([
    'bun "$ELANOUS_GRAPH_DIR/../../scripts/graph-cmd-outcome.ts" -- bun "$ELANOUS_GRAPH_DIR/../../bin/elanous.mjs" job dispatch --json',
    'bun "$ELANOUS_GRAPH_DIR/../../scripts/graph-cmd-outcome.ts" -- bun "$ELANOUS_GRAPH_DIR/../../bin/elanous.mjs" loop agent gate-desk tick --json',
    'bun "$ELANOUS_GRAPH_DIR/../../scripts/graph-cmd-outcome.ts" -- bun "$ELANOUS_GRAPH_DIR/../../bin/elanous.mjs" land graph tick --json',
    'bun "$ELANOUS_GRAPH_DIR/../../scripts/graph-cmd-outcome.ts" -- bun "$ELANOUS_GRAPH_DIR/../../bin/elanous.mjs" land steward tick --json',
  ]);
});

test('runner: a tick node behind the wrapper fails with its why as the run reason (was «no-reason: … routed to failed»)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-cmd-outcome-'));
  dirs.push(root);
  const graph = join(root, 'tick.yaml');
  writeFileSync(graph, [
    'graph_id: graph-cmd-outcome-sim',
    'version: 1',
    'entry_node: tick',
    'terminal_nodes: [done, failed]',
    'nodes:',
    "  - { node_id: tick, kind: agent, recipe: 'cmd:tick', max_visits: 1 }",
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
    'edges:',
    '  - { from: tick, on: outcome, map: { ok: done, fail: failed, error: failed } }',
    '',
  ].join('\n'));
  const child = join(root, 'child.ts');
  writeFileSync(child, "console.error('land graph: ledger locked'); process.exitCode = 3;\n");
  writeFileSync(join(root, 'recipes.yaml'), `tick:\n  command: ${JSON.stringify(`"${process.execPath}" "${WRAPPER}" -- "${process.execPath}" "${child}"`)}\n`);
  const state = await runGraph(graph, { runId: 'cmd-outcome-1', quiet: true, deps: { root: join(root, 'state') } });
  expect(state.status).toBe('failed');
  expect(state.reason).toBe('tick: exit 3: land graph: ledger locked');
});

// review core#7.1: the wrapper keeps only the tail of each stream.
describe('bounded output', () => {
  test('TailBuffer keeps the last bytes only and drops the cut first line', () => {
    const tail = new TailBuffer(8);
    tail.push(Buffer.from('{"big":'));
    tail.push(Buffer.from('1}\nab\ncd\n'));
    expect(tail.size).toBe(8);
    expect(tail.text()).toBe('ab\ncd\n');
    const whole = new TailBuffer(64);
    whole.push(Buffer.from('one\ntwo\n'));
    expect(whole.text()).toBe('one\ntwo\n');
  });
  test('a child louder than the tail on both streams → the why is still its last stderr line', () => {
    const rows = 64;
    expect(wrap(`const l = 'x'.repeat(1023) + '\\n'; for (let i = 0; i < ${rows}; i++) { process.stdout.write(l); process.stderr.write(l); } process.stderr.write('final: disk full\\n'); process.exitCode = 2`))
      .toEqual({ rc: 0, line: '{"outcome":"fail","rc":2,"why":"exit 2: final: disk full"}' });
  });
});
