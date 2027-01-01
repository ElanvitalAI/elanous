// RUN-FAILURE-REASON (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04): a run that ends at its failure terminal always says why.
// Expectations are literal strings (independent of the product's constants).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { childFailureLine, childFailureWhy, clipWhy, failedRunReason, failureWhyIdentity, parseFailureWhyMax, parseFailureWhyTailBytes } from './failure-reason.js';
import { runGraph } from './runner.js';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('failedRunReason (pure)', () => {
  test('the last failing node and its recorded reason', () => {
    expect(failedRunReason([
      { nodeId: 'repair', ok: true, output: '{"outcome":"ok"}' },
      { nodeId: 'collect', ok: false, reason: 'Error: GitHub repository unknown outside a git checkout — set GH_REPO' },
      { nodeId: 'failed', ok: true },
    ], 'failed')).toBe('collect: Error: GitHub repository unknown outside a git checkout — set GH_REPO');
  });
  test('a failing node without reason/error falls back to its output why, then to an explicit no-reason marker', () => {
    expect(failedRunReason([{ nodeId: 'judge', ok: false, output: 'noise\n{"outcome":"fail","why":"queue empty"}' }], 'failed')).toBe('judge: queue empty');
    expect(failedRunReason([{ nodeId: 'judge', ok: false, output: '{"outcome":"fail"}' }], 'failed')).toBe('no-reason: node judge failed without a reason');
  });
  test('no failing record: the node that routed to the terminal (outcome fail with exit 0) is named, with its why if any', () => {
    expect(failedRunReason([{ nodeId: 'check', ok: true, output: '{"outcome":"fail","why":"3 PRs refused"}' }, { nodeId: 'failed', ok: true }], 'failed')).toBe('check: 3 PRs refused');
    expect(failedRunReason([{ nodeId: 'check', ok: true, output: '{"outcome":"fail"}' }], 'failed')).toBe('no-reason: node check routed to failed (outcome fail) without a reason');
    expect(failedRunReason([], 'failed')).toBe('no-reason: run ended at failed before any node ran');
  });
  test('GRAPH-FAIL-DETAIL-LOST: a failing step may say why in `detail`, and the detail of an ok step is never the cause', () => {
    expect(failedRunReason([
      { nodeId: 'install', ok: true, output: '{"outcome":"fail","detail":"approved-desired-changed\\n  retry"}' },
      { nodeId: 'unlock', ok: true, output: '{"outcome":"ok","detail":"lock released"}' },
    ], 'failed')).toBe('install: approved-desired-changed retry');
  });
  test('TRIGGER-HEALTH-1208 scene: a cleanup node routed to failed — the earlier node whose outcome sent the run there is named', () => {
    // res-burst-lease 12-07: route → pool_pick → pool_start {"outcome":"fail"} (exit 0) → fail (marks host failed · ok) → failed.
    // The card said «no-reason: node fail routed to failed (outcome ok)» ten times; the cause was pool_start on a deleted VM.
    expect(failedRunReason([
      { nodeId: 'route', ok: true, output: '{"outcome":"none"}' },
      { nodeId: 'pool_pick', ok: true, output: '{"outcome":"picked","host":"aws3"}' },
      { nodeId: 'pool_start', ok: true, output: '{"outcome":"fail","why":"aws3: not in the cloud-vm map"}' },
      { nodeId: 'fail', ok: true, output: '{"outcome":"ok"}' },
      { nodeId: 'failed', ok: true },
    ], 'failed')).toBe('pool_start: aws3: not in the cloud-vm map');
    // rail 12-07: update-all {"outcome":"fail"} without a why → unlock-fail ok → failed: the outcome and the path are named.
    expect(failedRunReason([
      { nodeId: 'lock', ok: true, output: '{"outcome":"ok"}' },
      { nodeId: 'update-all', ok: true, output: '{"outcome":"fail"}' },
      { nodeId: 'unlock-fail', ok: true, output: '{"outcome":"ok"}' },
    ], 'failed')).toBe('update-all: outcome fail (no reason given) → unlock-fail → failed');
    // nothing upstream said fail: the explicit marker stays.
    expect(failedRunReason([
      { nodeId: 'lock', ok: true, output: '{"outcome":"ok"}' },
      { nodeId: 'unlock-fail', ok: true, output: '{"outcome":"ok"}' },
    ], 'failed')).toBe('no-reason: node unlock-fail routed to failed (outcome ok) without a reason');
  });
  test('GRAPH-RUN-REASON-SAYS-HOW-OFTEN: repeated same-identity failures of the same node include (<n> times in this run)', () => {
    expect(failedRunReason([
      { nodeId: 'push', ok: false, reason: 'exit 1: type error (pid 101 in /tmp/run-aaa11111)' },
      { nodeId: 'repair', ok: true, output: '{"outcome":"ok"}' },
      { nodeId: 'push', ok: false, reason: 'exit 1: type error (pid 202 in /tmp/run-bbb22222)' },
      { nodeId: 'repair', ok: true, output: '{"outcome":"ok"}' },
      { nodeId: 'push', ok: false, reason: 'exit 1: type error (pid 303 in /tmp/run-ccc33333)' },
      { nodeId: 'failed', ok: true },
    ], 'failed')).toBe('push: exit 1: type error (pid 303 in /tmp/run-ccc33333) (3 times in this run)');
    // outcome-routed failures (ok: true with a failure outcome) are counted too, including when cleanup follows
    expect(failedRunReason([
      { nodeId: 'push', ok: true, output: '{"outcome":"fail","why":"type error 12ms"}' },
      { nodeId: 'push', ok: true, output: '{"outcome":"fail","why":"type error 45ms"}' },
      { nodeId: 'cleanup', ok: true, output: '{"outcome":"ok"}' },
      { nodeId: 'failed', ok: true },
    ], 'failed')).toBe('push: type error 45ms (2 times in this run)');
    // different reason or different node is not counted; no-reason keeps no count
    expect(failedRunReason([
      { nodeId: 'other', ok: false, reason: 'type error' },
      { nodeId: 'push', ok: false, reason: 'network error' },
      { nodeId: 'push', ok: false, reason: 'type error' },
    ], 'failed')).toBe('push: type error');
    expect(failedRunReason([
      { nodeId: 'push', ok: false },
      { nodeId: 'push', ok: false },
    ], 'failed')).toBe('no-reason: node push failed without a reason');
  });
});

describe('runner: the run state carries the reason (the trigger registry error column reads it)', () => {
  test('landing-heal shape: collect exits 1 with a stderr line → status failed · reason «collect: …set GH_REPO» (was undefined → «ended at failed»)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'run-failure-reason-'));
    dirs.push(root);
    const graph = join(root, 'graph.yaml');
    writeFileSync(graph, [
      'graph_id: run-failure-reason-sim',
      'version: 1',
      'entry_node: repair',
      'terminal_nodes: [done, failed]',
      'nodes:',
      "  - { node_id: repair, kind: agent, recipe: 'cmd:repair', max_visits: 1 }",
      "  - { node_id: collect, kind: observe, recipe: 'cmd:collect', max_visits: 1 }",
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: repair, on: outcome, map: { ok: collect, fail: collect, error: collect } }',
      '  - { from: collect, on: outcome, map: { ok: done, fail: failed } }',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'recipes.yaml'), [
      'repair:',
      `  command: 'echo ''{"outcome":"ok"}'''`,
      'collect:',
      "  command: 'echo \"Error: GitHub repository unknown outside a git checkout — set GH_REPO\" >&2; exit 1'",
      '',
    ].join('\n'));
    const state = await runGraph(graph, { runId: 'reason-sim-1', quiet: true, deps: { root: join(root, 'state') } });
    expect(state.status).toBe('failed');
    expect(state.path.at(-1)).toBe('failed');
    expect(state.reason).toContain('collect: ');
    expect(state.reason).toContain('set GH_REPO');
  });
});

// LAND-TICK-FAIL-REASON-VISIBLE (E1): one line why a child failed — exit code ⊕ stderr's last line · secrets masked · capped.
describe('childFailureWhy (pure · table)', () => {
  const width = 24;
  const wide = 1000;
  const token = 'ghp_' + 'SyntheticToken123456789012345';
  test.each([
    ['stderr of several lines → its last non-empty line', { rc: 3, stderr: 'loading queue\nboom: GH_REPO unset\n\n', stdout: 'progress\n' }, 'exit 3: boom: GH_REPO unset'],
    ['empty stderr → stdout\'s last line that is not JSON', { rc: 1, stderr: '  \n', stdout: 'queue unavailable\n{"outcome":"fail","n":2}\n' }, 'exit 1: queue unavailable'],
    ['both empty → the exit code alone', { rc: 4, stderr: '', stdout: '' }, 'exit 4'],
    ['only a JSON summary on stdout → the exit code alone', { rc: 2, stdout: '{"outcome":"fail"}\n' }, 'exit 2'],
    ['a secret in the line is masked', { rc: 1, stderr: `credential ${token}\n` }, 'exit 1: credential ghp_***'],
    ['signal death says the signal', { rc: null, signal: 'SIGKILL', stderr: '' }, 'killed by SIGKILL'],
    ['a deadline stop says so, then the child\'s line', { rc: null, signal: 'SIGTERM', timedOut: true, stderr: 'still waiting on gh\n' }, 'timed out · killed by SIGTERM: still waiting on gh'],
  ] as const)('%s', (_name, input, expected) => {
    expect(childFailureWhy({ ...input, max: wide })).toBe(expected);
  });
  test('a long line is cut to the cap with a trailing «…»', () => {
    expect(childFailureWhy({ rc: 2, stderr: 'abcdefghijklmnopqrstuvwxyz0123456789\n', max: width })).toBe('exit 2: abcdefghijklmno…');
    expect(clipWhy('short', width)).toBe('short');
  });
  test('the secret is masked before the cut (a cut token never leaks a longer prefix)', () => {
    expect(childFailureWhy({ rc: 1, stderr: `${token} after\n`, max: width })).toBe('exit 1: ghp_*** after');
  });
  test('childFailureLine: what the ops step uses as why · \'\' when the child said nothing', () => {
    expect(childFailureLine({ stderr: 'a\nfed snapshot: hard deadline 120s\n', stdout: 'x\n' })).toBe('fed snapshot: hard deadline 120s');
    expect(childFailureLine({ stderr: '', stdout: '' })).toBe('');
  });
  test('the cap is the shipped policy value (graphs/policies/trigger-registry.yaml failure_why.max_chars) · a broken block is refused', () => {
    const doc: unknown = parseYaml(readFileSync(join(import.meta.dir, '../../graphs/policies/trigger-registry.yaml'), 'utf8'));
    expect(parseFailureWhyMax(doc)).toBe(300);
    expect(parseFailureWhyTailBytes(doc)).toBe(16384);
    expect(() => parseFailureWhyMax({ failure_why: { max_chars: 0 } })).toThrow('failure_why.max_chars must be a positive integer');
    expect(() => parseFailureWhyMax({})).toThrow('failure_why.max_chars must be a positive integer');
  });
});

// review core#10.0: the repeat identity folds what changes between two runs of the same failure (pid · duration · ids · time).
describe('failureWhyIdentity (pure · table)', () => {
  test.each([
    ['pid · duration · lease uuid', 'exit 3: ledger locked by pid 4242 after 913 ms (lease 1b4e28ba-2fa1-11d2-883f-0016d3cca427)', 'exit #: ledger locked by pid # after # ms (lease <id>)'],
    ['another pid and duration → the same identity', 'exit 3: ledger locked by pid 81234 after 17 ms (lease 9f0c1d2e-3a4b-4c5d-8e6f-0123456789ab)', 'exit #: ledger locked by pid # after # ms (lease <id>)'],
    ['a temp dir id and a timestamp', 'gate: /private/tmp/land-k2x9q8w7/run failed at 2026-12-07T20:15:03.120Z', 'gate: /private/tmp/<id>/run failed at <time>'],
    ['plain words stay', 'land graph: ledger locked', 'land graph: ledger locked'],
  ] as const)('%s', (_name, why, identity) => {
    expect(failureWhyIdentity(why)).toBe(identity);
  });
});

test('failed terminal retains its own first-line diagnostic and exit code', () => {
  expect(failedRunReason([{ nodeId: 'failed', ok: false, exit: 7, error: 'locked file\nprivate detail' }], 'failed'))
    .toBe('failed: locked file (exit 7)');
});

test('run diagnostic redacts before truncating', () => {
  const reason = failedRunReason([{ nodeId: 'tick', ok: false, error: `token=ghp_abcdefghijklmnopqrstuvwxyz1234567890 ${'x'.repeat(700)}` }], 'failed');
  expect(reason).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
  expect(reason.length).toBeLessThanOrEqual(506);
});
