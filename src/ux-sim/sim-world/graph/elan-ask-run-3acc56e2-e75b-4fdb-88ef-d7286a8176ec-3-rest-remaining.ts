import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { buildMakeDocOutput, unpackMakeDocEnvelope } from '../../../../scripts/graph-units/verbs-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-3ACC56E2-E75B-4FDB-88EF-D7286A8176EC-3-REST-REMAINING',
  title: 'Verb graph formats and direct Weave execution',
  async run(ctx) {
    const checkout = join(ctx.universeRoot, 'checkout');
    try {
      mkdirSync(checkout, { recursive: true });
      cpSync(join(repo, 'src'), join(checkout, 'src'), { recursive: true });
      cpSync(join(repo, 'scripts'), join(checkout, 'scripts'), { recursive: true });
      cpSync(join(repo, 'graphs'), join(checkout, 'graphs'), { recursive: true });
      for (const file of ['package.json', 'tsconfig.json']) cpSync(join(repo, file), join(checkout, file));
      for (const dir of ['node_modules', 'apps', 'bin', 'plugins', 'policies', 'catalog', 'packages', 'docs', 'config', 'assets']) if (existsSync(join(repo, dir))) symlinkSync(join(repo, dir), join(checkout, dir));
      const files = ['graphs/units/verbs/make-doc.yaml', 'graphs/units/verbs/verify.yaml', 'graphs/units/verbs/research.yaml', 'graphs/work/research-report.yaml'];
      for (const form of ['weave', 'old-form']) {
        if (form === 'old-form') for (const file of files) {
          const path = join(checkout, file);
          writeFileSync(path, oldFormText(readFileSync(path, 'utf8'), join(repo, file)));
        }
        const result = spawnSync(process.execPath, ['test', 'scripts/graph-units/verbs/headless-goal-loop.test.ts', 'scripts/graph-units/verbs-envelope.test.ts'], { cwd: checkout, encoding: 'utf8', timeout: 120_000, maxBuffer: 10_000_000 });
        const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
        ctx.recorder.event('focused-tests', { form, status: result.status, output: output.slice(-500) });
        assert.equal(result.status, 0, `${form} focused tests: ${output.slice(-2000)}`);
        assert.match(output, /\b10 pass\b/);
        assert.match(output, /\b0 fail\b/);
      }
      const graph = join(repo, 'graphs/units/verbs/make-doc.yaml');
      const graphText = readFileSync(graph, 'utf8');
      assert.match(graphText, /^apiVersion: elanous\.dev\/graph\/v2/m);
      const result = await runGraph(graph, {
        input: { ask: 'Write a report', prior: { evidence: { source: 'synthetic-source' } } },
        deps: { root: ctx.universeRoot, runBash: async (body, options) => {
          const path = options.env?.ELANOUS_GRAPH_CONTEXT;
          if (!path) throw new Error('missing graph context');
          const context = JSON.parse(readFileSync(path, 'utf8'));
          let value: unknown;
          if (body.includes('make-doc-input')) value = unpackMakeDocEnvelope(context.input);
          else if (body.includes('headless-goal-loop.ts')) value = { outcome: 'done', result: 'synthetic draft', evidence: { draft: 'synthetic' } };
          else if (body.includes('make-doc-output')) value = buildMakeDocOutput(context);
          else throw new Error(`unexpected recipe: ${body}`);
          return { stdout: JSON.stringify(value), stderr: '', exitCode: 0 };
        } },
      });
      assert.deepEqual(result.nodes.map(node => node.nodeId), ['prepare', 'document-draft', 'done']);
      const terminalOutput = result.nodes[2]!.output;
      if (typeof terminalOutput !== 'string') throw new Error(`expected string output, got ${typeof terminalOutput}`);
      const terminal = JSON.parse(terminalOutput);
      assert.deepEqual(terminal, { result: 'synthetic draft', evidence: { source: 'synthetic-source', draft: 'synthetic' } });
      ctx.recorder.event('direct-weave', { graph: 'verb-make-doc', nodes: result.nodes.map(node => node.nodeId), terminal });

      const oldDir = join(ctx.universeRoot, 'old');
      mkdirSync(oldDir, { recursive: true });
      const oldMakeDoc = join(oldDir, 'make-doc.yaml');
      writeFileSync(oldMakeDoc, oldFormText(graphText, graph));
      copyFileSync(join(repo, 'graphs/units/verbs/recipes.yaml'), join(oldDir, 'recipes.yaml'));
      for (const [form, path] of [['weave', graph], ['old', oldMakeDoc]] as const) {
        const observed: string[] = [];
        const run = await runGraph(path, {
          input: { ask: 'Write a report', context: {}, prior: { result: 'earlier', evidence: { source: 'fixture' } } },
          deps: {
            root: join(ctx.universeRoot, `state-${form}`),
            runBash: async (body, options) => {
              observed.push(body);
              if (body.includes('headless-goal-loop.ts')) return { stdout: JSON.stringify({ outcome: 'done', result: 'draft complete', evidence: { draft: 'fixture' } }), stderr: '', exitCode: 0 };
              const mode = body.includes('make-doc-input') ? 'make-doc-input' : body.includes('make-doc-output') ? 'make-doc-output' : '';
              if (!mode) throw new Error(`Unexpected recipe: ${body}`);
              const child = spawnSync(process.execPath, [join(repo, 'scripts/graph-units/verbs-envelope.ts'), mode], { env: { ...process.env, ...options.env }, encoding: 'utf8', timeout: 30_000 });
              if (child.error || child.status !== 0) throw new Error(`envelope ${mode} failed: ${child.error?.message ?? child.stderr}`);
              return { stdout: child.stdout, stderr: child.stderr, exitCode: child.status };
            },
          },
        });
        const terminalNode = run.nodes.at(-1);
        const envelopeResult = terminalNode?.output ? JSON.parse(String(terminalNode.output)) : null;
        ctx.recorder.event('direct-run-envelope', { form, status: run.status, result: envelopeResult, recipes: observed });
        if (run.status !== 'done' || envelopeResult?.result !== 'draft complete' || envelopeResult?.evidence?.draft !== 'fixture' || envelopeResult?.evidence?.source !== 'fixture' || envelopeResult?.evidence?.['prior-result'] !== 'earlier' || observed.length !== 3) {
          return simWorldFailure(`${form} direct execution did not preserve the envelope`, JSON.stringify({ status: run.status, result: envelopeResult, recipes: observed }));
        }
      }

      writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
      const weave = join(ctx.universeRoot, 'weave.yaml');
      const old = join(ctx.universeRoot, 'old.yaml');
      writeFileSync(weave, `apiVersion: elanous.dev/graph/v2\ngraph: { id: scene-weave, version: 1.0.0, layer: flow, purpose: direct-run }\nentry: classify\nterminal: [done, failed]\nnodes:\n  - { id: classify, type: classify }\n  - { id: done, type: gate }\n  - { id: failed, type: gate }\nedges:\n  - { from: classify, on: outcome, map: { ok: done, fail: failed } }\n`);
      writeFileSync(old, `graph_id: scene-old\nversion: 1\nentry_node: classify\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: classify, kind: classify, recipe: none, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: classify, on: outcome, map: { ok: done, fail: failed } }\n`);
      const input = { arguments: 'evidence', classify: { input: '$ARGUMENTS', classes: ['EXTEND'] } };
      for (const file of [weave, old]) {
        let calls = 0;
        const state = await runGraph(file, { input, quiet: true, deps: { root: ctx.universeRoot, callLLM: async () => { calls++; return 'EXTEND'; } } });
        const output = JSON.parse(String(state.nodes[0]?.output));
        ctx.recorder.event('direct-run', { file, status: state.status, path: state.path, calls, output });
        if (state.status !== 'done' || JSON.stringify(state.path) !== '["classify","done"]' || calls !== 1 || output.verdict !== 'EXTEND' || output.ok !== true)
          return { ok: false, reason: 'Direct graph execution differs', diff: JSON.stringify({ file, status: state.status, path: state.path, calls, output }) };
      }
      let rejected = false;
      try { await runGraph(join(ctx.universeRoot, 'missing.yaml'), { quiet: true, deps: { root: ctx.universeRoot } }); } catch { rejected = true; }
      if (!rejected) return { ok: false, reason: 'Missing graph was accepted', diff: 'expected read failure' };
      return { ok: true, summary: 'focused tests pass and both graph files execute with preserved outputs' };
    } catch (error) {
      return simWorldFailure(String(error), 'verb graph format or direct execution failed');
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  },
}];
