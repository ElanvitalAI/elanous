import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { videoJob } from '../../kit/compute-grant/client.js';
import { registerVideoGenJob, seatVideoProvider } from './genjob-video.js';
import { emptyGraphCapabilityRegistry } from '../capabilities.js';
import { runGraph } from '../runner.js';
import { handleGraphApprovals } from '../../nexus/api/graph-approvals.js';

test('the runner carries the video provider’s unquoted price to the approval route without ordering', async () => {
  const root = mkdtempSync(join(tmpdir(), 'video-approval-'));
  try {
    const graph = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(graph, `graph_id: video-cost\nversion: 1\nentry_node: task\nterminal_nodes: [done]\nnodes:\n  - { node_id: task, kind: capability, recipe: none, requires: generation.video@1, max_visits: 1, input: {} }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: task, to: done }\n`);
    const provider = seatVideoProvider(root, async () => { throw new Error('must not order'); });
    const ports = { now: () => 0, sleep: async () => {}, store: async () => ({ mediaRef: '' }), ledger: { load: () => null, save() {}, clear() {} }, log() {} };
    const timing = { pollMs: 1, timeoutMs: Number(true) }; // not-policy: no provider invocation during this test
    const registry = registerVideoGenJob(emptyGraphCapabilityRegistry(), provider, ports, timing);
    const logs: unknown[] = [];
    const state = await runGraph(graph, { runId: 'one', quiet: true, deps: { root, capabilityProviders: registry, log: (event, data) => { if (event === 'approval-pending') logs.push(data); } } });
    expect(state.status).toBe('awaiting-approval');
    expect(state.pending?.priceBeforeOrder).toBe('unknown');
    expect(JSON.stringify(logs)).not.toContain('Make this video');
    const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals/video-cost/one'), { root, authorize: () => true });
    expect(await response.json()).toMatchObject({ items: [{ priceBeforeOrder: 'unknown' }] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('video seat provider orders once and recovers the same request after interruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'video-seat-'));
  try {
    mkdirSync(join(root, 'compute-grant'));
    writeFileSync(join(root, 'compute-grant', 'seats.json'), JSON.stringify({ seats: [{ grant: 'g', jobs: [videoJob], until: '2099-01-01', relay: 'https://relay.test', token: 'secret' }] }));
    writeFileSync(join(root, 'image.png'), 'image');
    let submits = 0, recoveries = 0;
    const transport = async (url: string, init?: RequestInit) => {
      if (url.endsWith('/run')) { submits++; return Response.json({ error: { code: 'run-failed' }, request_id: 'req-1' }, { status: 502 }); }
      if (url.endsWith('/recover')) {
        recoveries++;
        expect(JSON.parse(String(init?.body)).request_id).toBe('req-1');
        return recoveries === 1 ? new Response('', { status: 202 }) : Response.json({ ok: true, output: { videoUrl: 'https://relay.test/v1/grant/files/video' } });
      }
      return new Response('video fixture');
    };
    const provider = seatVideoProvider(root, transport);
    const job = await provider.submit({ ask: 'pan', imagePath: 'image.png' }, {});
    expect(job.jobId).toBe('request:req-1');
    expect(await provider.poll(job.jobId)).toEqual({ state: 'running' });
    const done = await provider.poll(job.jobId);
    expect(done.state).toBe('done');
    if (done.state !== 'done') throw new Error('not done');
    expect(Buffer.from((await provider.fetch(done.resultId)).bytes).toString()).toBe('video fixture');
    expect(readFileSync(join(root, 'video-generation', 'provider', 'tour.mp4'), 'utf8')).toBe('video fixture');
    expect(submits).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
