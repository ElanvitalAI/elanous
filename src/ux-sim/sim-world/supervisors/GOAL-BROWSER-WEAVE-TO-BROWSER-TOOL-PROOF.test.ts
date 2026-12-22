import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import { setBrowserContract } from '../../../tool-runtime/browser-contract-runtimes.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';

const dirs: string[] = [];
afterEach(() => { setBrowserContract(null); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function scene(reply: Record<string, unknown>, args: Record<string, unknown> = {}, browser = '') {
  const root = mkdtempSync(join(tmpdir(), 'weave-browser-'));
  dirs.push(root);
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const policy = parseContractPolicy();
  const body = Object.values(policy.bodies).find(b => b.kind === 'tools' && b.session === 'machine')!;
  setBrowserContract(new BrowserContract(policy, {
    present: name => name === body.id, visitDriver: async () => null,
    now: Date.now, shotPath: () => join(root, 'shot.png'), configDir: () => root,
    runTool: async (tool, args) => { calls.push({ tool, args }); return reply; },
  }));
  const path = join(root, 'upload.yaml');
  writeFileSync(path, `apiVersion: elanous.dev/graph/v2
graph: { id: upload-proof, version: 1.0.0, layer: flow, purpose: Submit a prepared upload form }
entry: upload
nodes:
  - id: upload
    type: store
    requires: web.browser@1
    with: { action: click, args: ${JSON.stringify({ selector: '[data-el="upload-submit"]', ...args })} }
    ${browser}
edges:
  - { from: upload, on: outcome, map: { done: done, failed: failed, needs-human: failed } }
terminal: [done, failed]
`);
  writeFileSync(join(root, 'recipes.yaml'), '{}');
  const state = await runGraph(path, { runId: 'upload-run', deps: { root } });
  return { state, calls, receipts: new StepLedger(root, parseWorldPolicy()).list(), body };
}

test('C1/U1: real Weave upload step calls the browser door and persists a correlated verb receipt', async () => {
  const s = await scene({ ok: true, output: 'private form value' });
  expect(s.state.status).toBe('done');
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0]).toEqual({ tool: s.body.kind === 'tools' ? s.body.actions.click : '',
    args: { selector: '[data-el="upload-submit"]', runId: 'upload-run', actorId: 'upload' } });
  expect(s.receipts).toHaveLength(1);
  expect(s.receipts[0]).toMatchObject({ run: 'upload-run', actorId: 'upload', action: 'click', tool: 'browser_act', status: 'ok' });
  expect(JSON.stringify(s.state)).toContain(s.receipts[0]!.id);
  expect(JSON.stringify(s.state)).not.toContain('private form value');
});

test('E1: failure and handoff cannot become a successful upload receipt', async () => {
  for (const [reply, status] of [
    [{ ok: false, code: 'refused', output: 'private failure' }, 'failed'],
    [{ ok: true, handoff: { mode: 'handed-off' } }, 'waiting'],
  ] as const) {
    const s = await scene(reply);
    expect(s.calls).toHaveLength(1);
    expect(s.receipts[0]?.status).toBe(status);
    expect(s.state.status).toBe('failed');
    expect(s.state.nodes.find(n => n.nodeId === 'upload')?.output).toContain(status === 'waiting' ? 'needs-human' : 'failed');
  }
});
// E2–E7: process lifecycle cases are n/a; this adapter launches no processes.

test('profile selection cannot silently fall back to the shared browser', async () => {
  for (const [args, browser] of [
    [{ profile: 'upload-box' }, ''],
    [{}, 'browser: { profile: upload-box, session: human }'],
  ] as const) {
    const s = await scene({ ok: true }, args, browser);
    expect(s.calls).toHaveLength(0);
    expect(s.receipts).toHaveLength(0);
    expect(s.state.status).not.toBe('done');
  }
});
