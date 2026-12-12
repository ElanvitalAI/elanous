import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { gitAt } from '../../../git-fs/smart-run.js';
import { debug } from '../../../debug/log.js';
import type { LogRecord } from '../../../mss/logging/record.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './repair-lane-git-timeout-under-load.js';
import { simCli } from '../../in-process-cli.js';

// origin/main 67df551a RED, with a 20 ms child timeout:
// Expected: "git timeout 20 · fetch origin"
// Received: ""
// Mutation RED (transient changed to failed): reason "fetch-timeout".
// Process bounds: graphs/policies/kit-host-exec.yaml and hq-git-offload.yaml.
const hostPolicy = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/kit-host-exec.yaml'), 'utf8')) as { min_timeout_ms: number; exec_timeout_ms: number };
const timeout = hostPolicy.min_timeout_ms;
const suiteTimeout = (parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/hq-git-offload.yaml'), 'utf8')) as { mirror_seed: { fetch_timeout_ms: number } }).mirror_seed.fetch_timeout_ms;

test('gitAt preserves a confirmed timeout on both spawn paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'git-timeout-'));
  const path = process.env.PATH;
  try {
    writeFileSync(join(dir, 'git'), '#!/bin/sh\nexec /usr/bin/tail -f /dev/null\n');
    chmodSync(join(dir, 'git'), 0o755);
    process.env.PATH = `${dir}:${path}`;
    expect(gitAt(dir, { timeoutMs: timeout })(['fetch', 'origin']).stderr).toBe(`git timeout ${timeout} · fetch origin`);
    expect(gitAt(dir)(['fetch', 'origin'], { timeoutMs: timeout, env: {} }).stderr).toBe(`git timeout ${timeout} · fetch origin`);
    writeFileSync(join(dir, 'git'), '#!/bin/sh\nkill -TERM $$\n');
    const killed = gitAt(dir)(['fetch', 'origin'], { timeoutMs: timeout, env: {} });
    expect(killed.status).toBeNull();
    expect(killed.timedOut).toBeUndefined();
    expect(killed.stderr).not.toContain('git timeout');
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('real repair lane: timeout retries, ordinary failures stay failed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-lane-timeout-'));
  const logs: LogRecord[] = [];
  const unregister = debug.registerSink({ name: 'repair-timeout-sim', emit: record => logs.push(record) });
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = { world: 'supervisors', scenarioId: 'REPAIR-LANE-GIT-TIMEOUT-UNDER-LOAD', seed: 1, engine: 'legacy', universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.kind)).toEqual(['repair-lane-git-timeout-under-load']);
    const rows = (events[0]!.data as { rows: Array<{ op: string; first: string; why: string; next: string }> }).rows;
    expect(rows.find(row => row.op === 'push')).toMatchObject({ first: 'failed', why: 'push refused: injected-failure', next: 'repaired' });
    const timeouts = logs.filter(r => r.category === 'repair-lane' && r.event === 'transient').map(r => r.data as { operation: string; why: string; next: string });
    expect([...new Set(timeouts.map(r => r.operation))].sort()).toEqual(['fetch', 'worktree']);
    expect(timeouts.every(r => r.why.startsWith(`git timeout ${timeout} · `) && r.next === 'retry next tick')).toBe(true);
  } finally { unregister(); rmSync(root, { recursive: true, force: true }); }
}, hostPolicy.exec_timeout_ms);

test('registered scene runs in isolated tree CLI for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-lane-cli-'));
  const home = process.env.HOME;
  process.env.HOME = root;
  try {
    for (const seed of [1, 2, 3]) {
      const runId = `repair-timeout-${seed}`;
      const result = await simCli(['sim', 'world', 'run', 'supervisors', '--only', 'REPAIR-LANE-GIT-TIMEOUT-UNDER-LOAD', '--seed', String(seed), '--run-id', runId],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: hostPolicy.exec_timeout_ms });
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
      if (result.exitCode !== 0) throw new Error(JSON.stringify({ stdout: result.stdout, stderr: result.stderr, summary }));
      expect(result.exitCode).toBe(0);
      expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict])).toEqual([['REPAIR-LANE-GIT-TIMEOUT-UNDER-LOAD', 'pass']]);
    }
  } finally { process.env.HOME = home; rmSync(root, { recursive: true, force: true }); }
}, suiteTimeout);
