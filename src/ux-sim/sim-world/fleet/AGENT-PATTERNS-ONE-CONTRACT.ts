import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { compileUnionMap } from '../../../kit/union-spec/map-reduce.js';
import { compileUnionPipeline } from '../../../kit/union-spec/teammates.js';
import { runPattern, choosePattern, type PatternRecord } from '../../../kit/union-spec/run.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario } from '../types.js';

const fixtures = [
  { pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }, { name: 'check', body: 'checker' }] },
  { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a', 'b'] }, shardSize: 1, maxShards: 2 }, reduce: { strategy: 'concat' } },
  { pattern: 'handoff', agents: [{ name: 'a', body: 'maker', scope: 'first' }, { name: 'b', body: 'checker', scope: 'second' }], first: 'a', maxHandoffs: 2 },
  { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
  { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 3, decide: 'consensus' },
  { pattern: 'blackboard', tasks: ['a'], workers: [{ name: 'a', body: 'maker' }], claimFor: '1m' },
];
const doc = (topology: unknown) => stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'scene' }, spec: {
  goal: 'test', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 },
} });
const expected: Record<string, string> = {
  'graphs/unions/schema-smoke.yaml': 'd1204a1ff4ca7a0a2657196a094c0418929bdab89c146d02daabb8fbf0ca8f2d',
  'graphs/unions/templates/code-pipeline.yaml': '574056558e6fd40713af64968338e3ef71238e0339280c6d0a1ea01ae78af58d',
  'graphs/unions/templates/facts.yaml': 'd3b1645944cc6c76cf0578329ddfdfe7c066548ce3eaa25d0153aed58935031e',
  'graphs/unions/templates/judged-vote.yaml': '6994c4afcceb787fd642194aef6c026fbf795538068c8e8d0a13c740957347bf',
  'graphs/unions/templates/research-three-ways.yaml': 'e213fd21047e6ef1f2d51b7b35ca48194714773adeeb9458582210f317894dee',
};
function refuse(t: unknown) { const result = parseUnionSpec(doc(t)); assert.ok(Array.isArray(result)); assert.ok(result.length && result.every(r => r.line && r.line > 0)); }
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGENT-PATTERNS-ONE-CONTRACT', title: 'Six patterns share one Union door',
  async run(ctx) {
    for (const t of fixtures) {
      assert.ok(!Array.isArray(parseUnionSpec(doc(t))), t.pattern);
      refuse({ ...t, unknown: true }); refuse({ ...t, model: 'model-name' }); refuse({ ...t, server: 'server-name' });
    }
    for (const [i, field] of [[1, 'maxShards'], [2, 'maxHandoffs'], [3, 'maxRounds'], [4, 'maxTurns'], [5, 'claimFor']] as const) {
      const t = structuredClone(fixtures[i]!) as any;
      if (i === 1) delete t.map[field]; else delete t[field];
      refuse(t);
    }
    refuse({ ...fixtures[3], verify: { body: 'maker', checks: ['tests'] } });
    refuse({ ...fixtures[4], members: Array.from({ length: 4 }, (_, i) => ({ name: String(i), body: 'maker' })) });
    const files = [...new Bun.Glob('graphs/unions/**/*.yaml').scanSync()].sort();
    assert.ok(files.length);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (file.endsWith('/recipes.yaml')) { assert.deepEqual(source.trim(), '{}'); continue; }
      if (file.includes('/weave/')) { assert.deepEqual(parseGraphTemplateYaml(source, file).errors, []); continue; }
      const spec = parseUnionSpec(source); assert.ok(!Array.isArray(spec), file);
      const plan = spec.spec.topology.pattern === 'pipeline' ? compileUnionPipeline(spec) : compileUnionMap(spec, { items: ['fixture'] });
      assert.equal(createHash('sha256').update(JSON.stringify(plan)).digest('hex'), expected[file], file);
    }
    assert.deepEqual(Object.keys(expected).sort(), files.filter(f => !f.includes('/weave/')).sort());
    for (const topology of fixtures.slice(0, 2)) {
      const spec = parseUnionSpec(doc(topology)); assert.ok(!Array.isArray(spec));
      const records: PatternRecord[] = []; let launches = 0;
      const ports = { now: () => 1, record: (r: PatternRecord) => { records.push(r); }, launch: async () => { launches++; return { ok: true, output: 'synthetic' }; } };
      const result = await runPattern(spec, ports);
      assert.equal(result.endReason, 'done'); assert.ok(launches > 0); assert.deepEqual(records, [result]);
      const abort = new AbortController(); abort.abort(); launches = 0;
      const cancelled = await runPattern(spec, { ...ports, signal: abort.signal });
      assert.equal(cancelled.endReason, 'cancelled'); assert.equal(launches, 0);
    }
    // Cancellation during a first stage must not launch the next stage.
    const ordered = parseUnionSpec(doc(fixtures[0])); assert.ok(!Array.isArray(ordered));
    const controller = new AbortController(); let started = 0; const records: PatternRecord[] = [];
    const cancelled = await runPattern(ordered, { now: () => 1, signal: controller.signal, record: r => { records.push(r); },
      async launch() { started++; controller.abort(); return { ok: true, output: 'a secret must not enter the record' }; } });
    assert.equal(started, 1); assert.equal(cancelled.endReason, 'cancelled'); assert.equal(records.length, 1);
    assert.ok(!JSON.stringify(cancelled).includes('secret'));
    const groupChat = parseUnionSpec(doc(fixtures[4])); assert.ok(!Array.isArray(groupChat));
    const chat = await runPattern(groupChat, { now: () => 0, record() {}, async launch() { return { ok: true, output: '{"answer":"nothing new","newFacts":[]}' }; } });
    assert.deepEqual(chat.debate, { reason: 'nothing-new', turns: 2, stopReason: 'nothing new after the chair took its turn' });
    const facts = [{ fixedOrder: true }, { independentParts: true }, { needsExpert: true }, { clearPassTest: true }, { competingExplanations: true }, { sharedBoard: true }];
    assert.deepEqual(facts.map(f => choosePattern(f).pattern), fixtures.map(f => f.pattern));
    assert.ok(facts.every(f => choosePattern(f).reason)); assert.equal(choosePattern({}).pattern, 'orchestrator-workers');
    ctx.recorder.event('contract', { patterns: fixtures.length, files: files.length, seed: ctx.seed });
    return { ok: true };
  },
}];
