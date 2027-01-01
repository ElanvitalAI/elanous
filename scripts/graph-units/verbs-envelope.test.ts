import { expect, test } from 'bun:test';
import { oldFormText } from '../../src/graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../../src/graph-runner/runner';
import { parseGraphTemplateYaml } from '../../src/self-implement/graph-yaml';
import { buildMakeDocOutput, buildVerifyEnvelope, buildVerifyOutput, unpackMakeDocEnvelope } from './verbs-envelope';

const dir = new URL('../../graphs/units/verbs/', import.meta.url);

test('verb unit YAML declares versioned contracts and all exits without invoking a runner', () => {
  for (const form of ['weave', 'old'] as const) {
    const readForm = (file: string) => {
      const url = new URL(file, dir);
      const path = fileURLToPath(url);
      const raw = readFileSync(url, 'utf8');
      return { path, source: form === 'old' ? oldFormText(raw, path) : raw };
    };
    const sourceFor = (file: string) => readForm(file).source;
    for (const file of ['make-doc.yaml', 'verify.yaml']) {
    expect(parseGraphTemplateYaml(sourceFor(file), file, fileURLToPath(new URL(file, dir))).errors).toEqual([]);
      const { path, source } = readForm(file);
      expect(parseGraphTemplateYaml(source, file, path).errors).toEqual([]);
    }
    const makeDocFile = readForm('make-doc.yaml');
    const makeDoc = parseGraphTemplateYaml(makeDocFile.source, 'make-doc.yaml', makeDocFile.path).template!;
  expect(makeDoc.graphId).toBe('verb-make-doc');
    expect(makeDoc.graphId).toBe('verb-make-doc');
  expect(makeDoc.version).toBe(1);
    expect(makeDoc.version).toBe(1);
  expect(makeDoc.unit?.inputs).toEqual(['ask', 'context', 'prior']);
    expect(makeDoc.unit?.inputs).toEqual(['ask', 'context', 'prior']);
  expect(makeDoc.unit?.outputs).toEqual(['result', 'evidence']);
    expect(makeDoc.unit?.outputs).toEqual(['result', 'evidence']);
  expect(makeDoc.unit?.exits).toEqual(['done', 'rework', 'needs-human', 'failed']);
    expect(makeDoc.unit?.exits).toEqual(['done', 'rework', 'needs-human', 'failed']);
  expect(makeDoc.nodes.find(node => node.nodeId === 'failed')).toMatchObject({ kind: 'observe', recipe: 'cmd:make-doc-output' });
    expect(makeDoc.nodes.find(node => node.nodeId === 'failed')).toMatchObject({ kind: 'observe', recipe: 'cmd:make-doc-output' });
    const verifyFile = readForm('verify.yaml');
    const verify = parseGraphTemplateYaml(verifyFile.source, 'verify.yaml', verifyFile.path).template!;
  expect(verify.graphId).toBe('verb-verify');
    expect(verify.graphId).toBe('verb-verify');
  expect(verify.version).toBe(1);
    expect(verify.version).toBe(1);
  expect(verify.unit?.inputs).toEqual(['ask', 'context', 'prior']);
    expect(verify.unit?.inputs).toEqual(['ask', 'context', 'prior']);
  expect(verify.unit?.outputs).toEqual(['result', 'evidence']);
    expect(verify.unit?.outputs).toEqual(['result', 'evidence']);
  expect(verify.unit?.exits).toEqual(['done', 'rework', 'needs-human', 'failed']);
    expect(verify.unit?.exits).toEqual(['done', 'rework', 'needs-human', 'failed']);
  expect(verify.edges.find(edge => edge.from === 'review')?.map).toEqual({ pass: 'done', fail: 'rework-loop', rework: 'rework', 'needs-human': 'needs-human', failed: 'failed' });
    expect(verify.edges.find(edge => edge.from === 'review')?.map).toEqual({ pass: 'done', fail: 'rework-loop', rework: 'rework', 'needs-human': 'needs-human', failed: 'failed' });
  expect(verify.nodes.find(node => node.nodeId === 'failed')).toMatchObject({ kind: 'observe', recipe: 'cmd:verify-output-failed' });
    expect(verify.nodes.find(node => node.nodeId === 'failed')).toMatchObject({ kind: 'observe', recipe: 'cmd:verify-output-failed' });
  }
});

test('make-doc envelope adapts context metadata and uses ask for a missing or blank goal', () => {
  const prior = { draft: 'existing' };
  expect(unpackMakeDocEnvelope({ ask: 'Document the feature', context: {
    goal: '  ', worktree: '/tmp/tree', branch: 'ux/docs', 'review-intent': 'docs only',
    'head-sha': 'abc123', 'base-branch': 'main',
  }, prior })).toEqual({ goal: 'Document the feature', worktree: '/tmp/tree', branch: 'ux/docs',
    'review-intent': 'docs only', 'head-sha': 'abc123', 'base-branch': 'main', prior });
  expect(unpackMakeDocEnvelope({ ask: 'minimal' })).toEqual({ goal: 'minimal', worktree: null, branch: null,
    'review-intent': 'minimal', 'head-sha': null, 'base-branch': null, prior: null });
});

test('make-doc exit emits every declared output with nulls for unproduced values', () => {
  expect(buildMakeDocOutput({ input: {}, outputs: { 'document-draft': { summary: 'drafted' } } }))
    .toEqual({ result: 'drafted', evidence: {} });
  expect(buildMakeDocOutput({ input: { prior: { result: 'previous', evidence: { source: 'prior-proof' } } }, outputs: { 'document-draft': {} } }))
    .toEqual({ result: null, evidence: { source: 'prior-proof', 'prior-result': 'previous' } });
  expect(buildMakeDocOutput({ input: { prior: { evidence: { retained: 'old-proof' } }, evidence: { context: 'input-proof' } }, outputs: {
    'document-draft': { evidence: { draft: 'new-proof' } },
  } })).toEqual({ result: null, evidence: { retained: 'old-proof', context: 'input-proof', draft: 'new-proof' } });
  expect(buildMakeDocOutput({ input: { prior: { result: 'keep-me' }, evidence: { 'prior-result': 'input-overwrite' } }, outputs: {
    'document-draft': { evidence: { 'prior-result': 'draft-overwrite' } },
  } }).evidence).toMatchObject({ 'prior-result': 'keep-me' });
});

test('verify adapts the shared ask/context/prior envelope and defaults safely', () => {
  expect(buildVerifyEnvelope({ input: { ask: 'verify this change', context: { start_at: 'review', worktree: '/tmp/tree' }, prior: { result: { diff: 'patch' }, evidence: { 'gate-log': 'prior-gate.log' } } }, outputs: {} })).toEqual({
    outcome: 'review', worktree: '/tmp/tree', 'changed-files': null, diff: 'patch',
    'review-intent': 'verify this change', 'must-fix': null, 'gate-log': 'prior-gate.log',
  });
  expect(buildVerifyEnvelope({ input: { ask: 'verify', context: { start_at: 'unknown' } }, outputs: {} }).outcome).toBe('gate');
  expect(buildVerifyEnvelope({ input: { ask: 'Review this change', context: {} }, outputs: {} })['review-intent']).toBe('Review this change');
  expect(buildVerifyEnvelope({ input: { ask: 'New request', context: {}, prior: { evidence: { 'review-intent': 'old request' } } }, outputs: {} })['review-intent']).toBe('New request');
});

test('verify exit emits the shared result/evidence envelope and carries findings forward', () => {
  expect(buildVerifyOutput({ input: { prior: { evidence: { 'gate-log': 'prior-gate.log', 'review-summary': 'prior-review' } } }, outputs: {
    prepare: { 'gate-log': 'prepared-gate.log' },
    review: { review_summary: 'reviewed', 'must-fix': ['stale finding'] },
    'rework-loop': { must_fix: ['remaining'] }, gate: {},
  } }, 'done')).toEqual({ result: 'done', evidence: {
    'gate-log': 'prepared-gate.log', 'review-summary': 'reviewed', 'must-fix': [],
  } });
  expect(buildVerifyOutput({ input: { prior: { evidence: { preserved: 'proof', 'must-fix': ['old'] } } }, outputs: {} }, 'rework'))
    .toEqual({ result: 'rework', evidence: { preserved: 'proof', 'must-fix': ['old'], 'review-summary': null, 'gate-log': null } });
  expect(buildVerifyOutput({ input: { prior: { evidence: { 'must-fix': ['prior issue'] } } }, outputs: {
    review: { evidence: { 'must-fix': ['review issue'] } },
    'rework-loop': { evidence: { 'must-fix': ['latest rework issue'] } },
  } }, 'rework').evidence).toMatchObject({ 'must-fix': ['latest rework issue'] });
  expect(buildVerifyOutput({ input: { prior: { evidence: {} } }, outputs: {
    review: { review_summary: 'latest review' },
    'rework-loop': { evidence: { 'review-summary': 'rework review', 'gate-log': 'rework gate' } },
    gate: { 'gate-log': 'latest gate' },
  } }, 'done').evidence).toMatchObject({ 'review-summary': 'latest review', 'gate-log': 'latest gate' });
  expect(buildVerifyOutput({ input: { prior: { evidence: { 'gate-log': 'prior-gate.log' } } }, outputs: { prepare: { 'gate-log': 'prior-gate.log' } } }, 'rework'))
    .toEqual({ result: 'rework', evidence: { 'review-summary': null, 'must-fix': null, 'gate-log': 'prior-gate.log' } });
  expect(buildVerifyOutput({ input: { prior: { result: 'keep-prior', evidence: { 'prior-result': 'stale' } } }, outputs: {} }, 'failed').evidence)
    .toMatchObject({ 'prior-result': 'keep-prior' });
});

test('MAKE-DOC-UNIT-EXIT-MISSING: research-report preserves the complete make-doc envelope and every terminal output', async () => {
  for (const form of ['original', 'old'] as const) {
  const root = mkdtempSync(join(tmpdir(), 'research-report-envelope-'));
  const graph = join(root, 'research-report.yaml');
  const units = join(root, 'units');
  const sourceRoot = new URL('../..', import.meta.url);
  const ask = 'Write the research report';
  const context = { worktree: '/tmp/research-report-envelope', branch: 'research/envelope', goal: 'Preserve the supplied envelope' };
  const prior = { result: 'existing research', evidence: { source: 'prior-source' } };
  const exits = ['done', 'rework', 'needs-human', 'failed'] as const;

  try {
    const oldTextForRunner = (path: string) => {
      const url = new URL(path, sourceRoot);
      const file = fileURLToPath(url);
      const original = readFileSync(file, 'utf8');
      const source = form === 'old' ? oldFormText(original, file) : original;
      return oldFormText(source, file);
    };
    mkdirSync(units, { recursive: true });
    for (const unit of ['research', 'make-doc', 'verify']) {
      writeFileSync(join(units, `verb-${unit}.yaml`), oldTextForRunner(`graphs/units/verbs/${unit}.yaml`));
    }
    writeFileSync(join(units, 'recipes.yaml'), readFileSync(new URL('graphs/units/verbs/recipes.yaml', sourceRoot), 'utf8'));
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(graph, oldTextForRunner('graphs/work/research-report.yaml'));

    const template = parseGraphTemplateYaml(readFileSync(graph, 'utf8'), graph).template!;
    for (const terminal of ['done', 'failed']) {
      expect(template.nodes.find(node => node.nodeId === terminal)?.contract?.outputs).toEqual(['result', 'evidence']);
    }

    const observedExits = new Set<string>();
    let inputMissing = 0;
    let exitMissing = 0;
    for (const selectedExit of exits) {
      let makeDocVisits = 0;
      const receivedInputs: Array<Record<string, unknown>> = [];
      const run = await runGraph(graph, {
        input: { ask, context, prior },
        deps: {
          root,
          runBash: async (body, options) => {
            const contextPath = options.env?.ELANOUS_GRAPH_CONTEXT;
            if (!contextPath) throw new Error(`missing graph context for ${body}`);
            const recipeContext = JSON.parse(readFileSync(contextPath, 'utf8')) as { graphId?: string; input?: Record<string, unknown>; outputs?: Record<string, unknown> };
            const output = (value: unknown) => ({ stdout: `${JSON.stringify(value)}\n`, stderr: '', exitCode: 0 });
            if (body.includes('verbs/research.ts')) return output({ outcome: 'done', result: 'research complete', evidence: { research: 'source' } });
            if (body.includes('make-doc-input')) {
              receivedInputs.push(recipeContext.input ?? {});
              return output(unpackMakeDocEnvelope(recipeContext.input ?? {}));
            }
            if (body.includes('headless-goal-loop.ts') && recipeContext.graphId === 'verb-make-doc') {
              makeDocVisits += 1;
              const outcome = selectedExit === 'rework' && makeDocVisits === 1 ? 'rework' : selectedExit === 'rework' ? 'done' : selectedExit;
              return output({ outcome, result: `draft-${outcome}`, evidence: { draft: outcome } });
            }
            if (body.includes('make-doc-output')) return output(buildMakeDocOutput(recipeContext as never));
            if (body.includes('verify-envelope')) return output(buildVerifyEnvelope(recipeContext as never));
            if (body.includes('verify-stage.ts gate')) return output({ outcome: 'pass', passed: true, 'gate-log': 'gate-pass' });
            if (body.includes('verify-stage.ts review')) return output({ outcome: 'pass', verdict: 'pass', 'must-fix': [], 'review-summary': 'review-pass' });
            if (body.includes('verify-output done')) return output(buildVerifyOutput(recipeContext as never, 'done'));
            throw new Error(`unexpected research-report recipe: ${body}`);
          },
        },
      });

      expect(receivedInputs).not.toHaveLength(0);
      for (const received of receivedInputs) {
        if (received.ask !== ask || JSON.stringify(received.context) !== JSON.stringify(context) || JSON.stringify(received.prior) !== JSON.stringify(prior)) inputMissing += 1;
      }
      const makeDocCalls = run.unitCalls?.filter(call => call.node === 'make-doc') ?? [];
      exitMissing += makeDocCalls.filter(call => !call.exit).length;
      for (const call of makeDocCalls) observedExits.add(call.exit);
      const makeDocOutputs = run.nodes.filter(node => node.nodeId === 'make-doc').map(node => JSON.parse(String(node.output)) as Record<string, unknown>);
      expect(makeDocOutputs).toHaveLength(makeDocCalls.length);
      for (const output of makeDocOutputs) {
        expect(output).toHaveProperty('result');
        expect(output).toHaveProperty('evidence');
      }
      for (const call of makeDocCalls) {
        const child = JSON.parse(readFileSync(join(root, 'graph-runs', 'verb-make-doc', `${call.childRunId}.json`), 'utf8')) as { nodes: Array<{ nodeId: string; output: string }> };
        const terminal = child.nodes.find(node => node.nodeId === call.exit);
        expect(JSON.parse(terminal!.output)).toEqual(expect.objectContaining({ result: expect.anything(), evidence: expect.any(Object) }));
      }
    }
    expect(observedExits).toEqual(new Set(exits));
    expect(inputMissing).toBe(0);
    expect(exitMissing).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  }
});
