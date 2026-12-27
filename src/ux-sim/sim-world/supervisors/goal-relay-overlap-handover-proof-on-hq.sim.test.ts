import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { SIMKIT_ENV } from '../../simkit/isolation.js';
import { simWorldScenarios } from './goal-relay-overlap-handover-proof-on-hq.js';

test('GOAL-RELAY-OVERLAP-HANDOVER-PROOF-ON-HQ runs green through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'relay-overlap-hq-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-RELAY-OVERLAP-HANDOVER-PROOF-ON-HQ',
      seeds: [1],
      engine: 'graph',
      isolate: 'inline',
      parent,
      publish: () => null,
      sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n')).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 60_000);

test('E1: failure in the middle of C3 cleans up in finally and runs green again in the same process', async () => {
  const scenario = simWorldScenarios[0]!;
  const root = mkdtempSync(join(tmpdir(), 'relay-overlap-e1-'));
  const prevBase = process.env[SIMKIT_ENV.portBase];
  const prevCount = process.env[SIMKIT_ENV.portCount];
  const s1 = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
  const s2 = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
  const s3 = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
  const basePort = s1.port!;
  // Use 3 consecutive ports? Better: allocate a port block via SimKit's port base or free ports
  s1.stop(true);
  s2.stop(true);
  s3.stop(true);
  const block: number[] = [];
  for (let i = 0; i < 3; i++) {
    const srv = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
    block.push(srv.port!);
    srv.stop(true);
  }
  void basePort;
  // Run first with a broken C3 condition (e.g. non-existent/readonly universeRoot or injected fetch failure on C3? No, use real scene with clean universeRoot twice, and verify mid-run failure by hooking global fetch for C3 handover check!)
  const realFetch = globalThis.fetch;
  let injected = false;
  try {
    process.env[SIMKIT_ENV.portBase] = String(block[0]!);
    process.env[SIMKIT_ENV.portCount] = '16';
    // Inject a failure specifically on the C3 handover yield 401 probe
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!injected && url.includes('/v1/brain/relay/handover/yield') && (!init?.headers || !(init.headers as Record<string, string>).authorization)) {
        injected = true;
        throw new Error('injected C3 handover door failure');
      }
      return realFetch(input, init);
    }) as typeof fetch;

    const events1: unknown[] = [];
    const res1 = await scenario.run({
      seed: 1,
      scenarioId: scenario.id,
      universeRoot: join(root, 'run1'),
      recorder: { event: (_t: unknown, d: unknown) => events1.push(d), step: () => {} } as never,
    } as never);
    expect(res1.ok).toBe(false);
    expect(injected).toBe(true);

    // Restore fetch and re-run in the SAME process: must be green and nothing left open from run1
    globalThis.fetch = realFetch;
    const res2 = await scenario.run({
      seed: 2,
      scenarioId: scenario.id,
      universeRoot: join(root, 'run2'),
      recorder: { event: () => {}, step: () => {} } as never,
    } as never);
    expect(res2.ok).toBe(true);
  } finally {
    globalThis.fetch = realFetch;
    if (prevBase === undefined) delete process.env[SIMKIT_ENV.portBase];
    else process.env[SIMKIT_ENV.portBase] = prevBase;
    if (prevCount === undefined) delete process.env[SIMKIT_ENV.portCount];
    else process.env[SIMKIT_ENV.portCount] = prevCount;
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
