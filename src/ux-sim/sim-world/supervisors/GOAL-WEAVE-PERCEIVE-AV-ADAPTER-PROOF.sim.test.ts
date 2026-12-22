import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { executeKitNode } from '../../../graph-runner/kit-node-kinds.js';
import { getNodeKind, registerCoreKinds } from '../../../graph-kinds/registry.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { PerceptionMeter } from '../../../kit/perceive-av/meter.js';
import type { PerceptionIO } from '../../../kit/perceive-av/runtime.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
// Synthetic owned 30-second demo: opening slide → completed action. No live capture or paid transport.
const demo = { consent: 'own', kind: 'video', duration: 30, file_id: 'file-own-demo',
  frames: [{ at: 0, mime: 'image/png', data: 'aW1hZ2U=' }, { at: 30, mime: 'image/png', data: 'ZG9uZQ==' }] };
const expected = [{ start: 0, end: 3, description: 'Opening slide', confidence: 0.9 },
  { start: 27, end: 30, description: 'Action completed', confidence: 0.8 }];
function scene() {
  const root = mkdtempSync(join(tmpdir(), 'perceive-av-')); roots.push(root);
  mkdirSync(join(root, 'graphs/policies'), { recursive: true });
  const policy = parse(readFileSync(resolve('graphs/policies/multimodal-perception.yaml'), 'utf8'));
  const save = () => writeFileSync(join(root, 'graphs/policies/multimodal-perception.yaml'), stringify(policy)); save();
  let paid = 0, frames = 0;
  const io: PerceptionIO = {
    policy: () => parse(readFileSync(join(root, 'graphs/policies/multimodal-perception.yaml'), 'utf8')),
    secret: async id => { expect(id).toBe(policy.api.secret); return 'synthetic-vault-token'; },
    frames: async (_p, recording) => { frames++; expect(recording.kind).toBe('frames'); expect(recording.file_id).toBeUndefined(); return JSON.stringify(expected); },
    fetch: (async (_url, init) => {
      paid++;
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe(catalogRouteModelId(policy.api.route));
      expect(body.service_tier).toBe('default');
      expect(body.max_output_tokens).toBe(policy.api.output_tokens);
      expect(body.input[0].content[1]).toEqual({ type: 'input_video_reference', execution: 'server', file_id: demo.file_id });
      expect(body.tools).toEqual([{ type: 'video_read', execution: 'server' }]);
      return Response.json({ usage: { input_tokens: 120, output_tokens: 80 },
        output: [{ content: [{ type: 'output_text', text: JSON.stringify(expected) }] }] });
    }) as PerceptionIO['fetch'],
  };
  const run = (inputs = demo) => executeKitNode({ kitName: 'perceive-av', inputs, root, stateRoot: root, artifactsDir: root, perceptionIO: io });
  return { root, policy, save, io, run, calls: () => ({ paid, frames }) };
}

test('C1 U1: real Weave entry; two policy providers return the same timecoded shape', async () => {
  registerCoreKinds();
  expect(getNodeKind('workflow', 'perceive:av')?.run).toEqual({ kit: { name: 'perceive-av' } });
  const s = scene();
  const first = await s.run();
  expect(first.result).toMatchObject({ provider: 'subscription', audio_supported: false, events: expected });
  s.policy.chain = ['responses', 'human']; s.save();
  const second = await s.run();
  expect(second.result).toMatchObject({ provider: 'responses', audio_supported: true, events: expected });
  const meter = new PerceptionMeter(s.root);
  try { expect(meter.db.query('SELECT state,input_tokens,output_tokens,cost FROM calls').get()).toEqual({
    state: 'settled', input_tokens: 120, output_tokens: 80,
    cost: (120 * s.policy.api.input_usd_per_million + 80 * s.policy.api.output_usd_per_million) / 1_000_000 }); }
  finally { meter.close(); }
  expect(s.calls()).toEqual({ paid: 1, frames: 1 });
});

test('C2 E1 E2: shared near-cap reservation survives reopen and refuses before transport, then uses frames', async () => {
  const s = scene(); s.policy.chain = ['responses', 'human']; s.save();
  const meter = new PerceptionMeter(s.root);
  expect(meter.reserve('another-application', s.policy.monthly_cap_usd, s.policy.monthly_cap_usd - 0.01)).toBeString(); meter.close();
  const result = await s.run();
  expect(result.result).toMatchObject({ provider: 'subscription', audio_supported: false, events: expected,
    reasons: ['Monthly multimodal budget would be exceeded; paid call refused'] });
  expect(s.calls()).toEqual({ paid: 0, frames: 1 });
});

test('missing key, failed vault and absent consent are explicit handoffs without paid calls', async () => {
  const s = scene(); s.policy.chain = ['responses', 'human']; s.save();
  s.io.secret = async () => undefined;
  expect((await s.run()).result).toMatchObject({ handoff: { title: 'Key missing' } });
  s.io.secret = async () => { throw Error('synthetic secret must never escape'); };
  const failed = await s.run();
  expect(failed.result).toMatchObject({ handoff: { title: 'Vault unavailable' } });
  expect(JSON.stringify(failed)).not.toContain('synthetic secret');
  expect((await s.run({ ...demo, consent: 'no' })).ok).toBe(false);
  expect(s.calls()).toEqual({ paid: 0, frames: 0 });
});

test('invalid output retains accounted cost; uncertain calls retain holds; concurrent meters cannot overspend', async () => {
  const s = scene(); s.policy.chain = ['responses', 'human']; s.save();
  s.io.fetch = (async () => { throw Error('uncertain request'); }) as PerceptionIO['fetch'];
  expect((await s.run()).ok).toBe(false);
  const a = new PerceptionMeter(s.root), b = new PerceptionMeter(s.root);
  try {
    expect(a.db.query('SELECT state FROM calls').get()).toEqual({ state: 'reserved' });
    expect(b.reserve('other-app', s.policy.monthly_cap_usd, s.policy.monthly_cap_usd)).toBeUndefined();
  } finally { a.close(); b.close(); }
  s.io.fetch = (async () => Response.json({ usage: { input_tokens: 1, output_tokens: 1 },
    output: [{ content: [{ type: 'output_text', text: '[{"start":29,"end":31,"description":"invalid","confidence":2}]' }] }] })) as PerceptionIO['fetch'];
  expect((await s.run()).ok).toBe(false);
});

test('graph YAML reaches the live node and routes absent consent to the handoff edge', async () => {
  const s = scene(), graph = join(s.root, 'perceive.yaml');
  writeFileSync(graph, stringify({ apiVersion: 'elanous.dev/graph/v2',
    graph: { id: 'perceive-av-proof', version: '1.0.0', layer: 'flow', purpose: 'Consent before perception' },
    entry: 'perceive_av', nodes: [{ id: 'perceive_av', type: 'perceive:av', with: {} }],
    edges: [{ from: 'perceive_av', on: 'outcome', map: { ok: 'failed', handoff: 'done' } }], terminal: ['done', 'failed'] }));
  const state = await runGraph(graph, { quiet: true, deps: { root: s.root,
    toolNode: { runBash: async () => { throw Error('No shell expected'); } } } });
  expect(state.nodes[0]?.output).toContain('Owned or consenting recording');
  expect(state.nodes.at(-1)?.nodeId).toBe('done');
});

test('audio uses input_audio and rejects fabricated sound support from frame-only fallback', async () => {
  const s = scene();
  s.io.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    expect(body.input[0].content[1]).toEqual({ type: 'input_audio', file_id: demo.file_id });
    expect(body.tools).toEqual([]);
    return Response.json({ usage: { input_tokens: 1, output_tokens: 1 },
      output: [{ content: [{ type: 'output_text', text: '[]' }] }] });
  }) as PerceptionIO['fetch'];
  expect((await s.run({ ...demo, kind: 'audio', frames: [] })).result).toMatchObject({
    provider: 'responses', audio_supported: true, reasons: ['Audio unsupported by subscription CLI'] });
});

// An ops-ledger change, not an application-specific cap or a code constant.
test('live ops-value overlay can stop all paid applications', async () => {
  const s = scene(); s.policy.chain = ['responses', 'human']; s.save();
  const store = OpsValueStore.open(s.root)!;
  store.set('multimodal-perception.yaml#monthly_cap_usd', 0, 'DIRECTOR', 'CEO test fixture', null, new Date().toISOString());
  store.close();
  expect((await s.run()).result).toMatchObject({ provider: 'subscription' });
  expect(s.calls()).toEqual({ paid: 0, frames: 1 });
});
