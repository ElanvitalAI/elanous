// App continuation contract. The injected transport is local to the scene; no real app is driven.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAsideCapabilityProvider } from '../../../graph-runner/capability-providers/aside.js';
import * as worker from '../../../nexus/worker-registry/browser-worker.js';
import { summarizeMovedJobs } from '../../../browser-world/moved-jobs.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASIDE-CONTROLS-AN-APP-WHEN-SKYDIVE-CANNOT',
  title: 'An unreadable app job continues only with consent and safety intact',
  async run(ctx) {
    // Preserve the pre-existing provider regression check alongside the new app claims.
    const dir = join(ctx.universeRoot, 'fake-aside');
    mkdirSync(dir, { recursive: true });
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = `${dir}:${oldPath ?? ''}`;
      for (const answer of ['', '   ']) {
        const response = JSON.stringify({ sessionId: 'fake-session', outcome: 'success', answer, links: [] });
        writeFileSync(join(dir, 'aside'), `#!/bin/sh\nprintf '%s\\n' '${response}'\n`);
        chmodSync(join(dir, 'aside'), 0o755);
        const result = await createAsideCapabilityProvider()({ graphId: ctx.scenarioId, runId: ctx.scenarioId, nodeId: ctx.scenarioId, input: { task: 'read the document' }, outputs: {} });
        assert.equal(result.ok, false);
        assert.equal(result.outcome, 'failed');
      }
    } finally {
      process.env.PATH = oldPath;
      rmSync(dir, { recursive: true, force: true });
    }
    // Exercise the coordinator with a scripted transport. This does not prove a live MCP
    // connection, per-action safety enforcement, or desktop stop-key integration.
    const continueAppJob = (worker as unknown as Record<string, unknown>).continueAppJob as
      ((input: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined;
    assert.equal(typeof continueAppJob, 'function', 'app continuation must be exposed by the worker');
    let starts = 0;
    const calls: string[][] = [];
    const base = {
      app: 'Text Editor', jobId: `job-${ctx.seed}`, root: ctx.universeRoot,
      reason: 'no-readable-parts', approved: true, platform: 'darwin', asideAvailable: true, asideEnabled: true,
      stepResult: 'not-started', signal: new AbortController().signal,
      runAside: async (args: string[]) => { starts++; calls.push(args); return 'The document is ready.'; },
    };
    const run = (changes: Record<string, unknown> = {}) => continueAppJob!({ ...base, ...changes });
    const result = await run();
    assert.equal(result.ok, true);
    assert.match(String(result.output), /continued in Aside/i);
    assert.match(String(result.output), /no-readable-parts/);
    assert.match(String(result.output), /The document is ready/);
    assert.deepEqual(calls[0]?.slice(0, 4), ['mcp', '--computer-use', '--app', 'Text Editor']);
    for (const missing of [{ approved: false }, { asideEnabled: false }, { asideAvailable: false }, { platform: 'linux' }]) {
      const before = starts;
      const refused = await run(missing);
      assert.equal(refused.ok, false);
      assert.ok(String(refused.output).trim().length > 0);
      assert.equal(String(refused.output).trim().split('\n').length, 1);
      assert.equal(starts, before);
    }
    for (const reason of ['password', 'payment', 'sending', 'deleting', 'administrator-window', 'stop-key']) {
      const before = starts;
      assert.equal((await run({ reason })).ok, false, reason);
      assert.equal(starts, before, reason);
    }
    const before = starts;
    assert.equal((await run({ stepResult: 'unknown' })).ok, false);
    assert.equal(starts, before, 'an unknown step must not be repeated');
    assert.equal(summarizeMovedJobs(ctx.universeRoot).find(row => String(row.reason) === 'no-readable-parts')?.count, 1);

    const controller = new AbortController();
    let stopped = false;
    const pending = run({ signal: controller.signal, runAside: async (_args: string[], signal: AbortSignal) => {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => { stopped = true; resolve(); }, { once: true }));
      return 'late answer';
    } });
    await new Promise(resolve => setTimeout(resolve, 0));
    controller.abort();
    assert.equal((await pending).ok, false);
    assert.equal(stopped, true, 'stop reaches the running process');
    return { ok: true };
  },
}];
