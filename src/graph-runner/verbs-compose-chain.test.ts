// VERBS-COMPOSE-CHAIN (0.4.12 P1 · T3):
// Runs graphs/sim/compose-research-to-remember.yaml end-to-end through the production runGraph
// (research -> decide -> make-code -> verify -> remember -> done) and verifies the simulation
// receipt across all 5 verb subgraph unit calls + failure short-circuit behavior.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { runGraph, validateUnitCalls } from './runner.js';

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'verbs-compose-chain-'));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function setupComposeSimWorld(root: string, opts: { verifyOutcome?: 'pass' | 'fail' } = {}): string {
  const unitsDir = join(root, 'units');
  mkdirSync(unitsDir, { recursive: true });
  const srcVerbs = join(process.cwd(), 'graphs/units/verbs');
  copyFileSync(join(srcVerbs, 'research.yaml'), join(unitsDir, 'verb-research.yaml'));
  copyFileSync(join(srcVerbs, 'decide.yaml'), join(unitsDir, 'verb-decide.yaml'));
  copyFileSync(join(srcVerbs, 'make-code.yaml'), join(unitsDir, 'make-code.yaml'));
  copyFileSync(join(srcVerbs, 'verify.yaml'), join(unitsDir, 'verb-verify.yaml'));
  copyFileSync(join(srcVerbs, 'remember.yaml'), join(unitsDir, 'verb-remember.yaml'));

  const gateOutcome = opts.verifyOutcome ?? 'pass';
  writeFileSync(
    join(unitsDir, 'recipes.yaml'),
    `research:
  command: 'printf ''{"outcome":"done","result":{"facts":["fact-1"],"sources":["https://example.invalid/doc"]},"evidence":{"method":"sim-research"}}\\n'''
decide:
  prompt: 'decide'
verify-envelope:
  command: 'printf ''{"outcome":"gate","worktree":"/tmp/sim","changed-files":["src/a.ts"],"diff":"+a","review-intent":"sim","must-fix":[],"gate-log":""}\\n'''
gate-baseline:
  command: 'printf ''{"outcome":"${gateOutcome}","passed":${gateOutcome === 'pass'},"gate-log":"sim-gate-${gateOutcome}"}\\n'''
pr-reviewer:
  command: 'printf ''{"outcome":"pass","verdict":"pass","must-fix":[],"review_summary":"sim-review-pass"}\\n'''
headless-goal-loop:
  command: 'printf ''{"outcome":"failed","diff":"","must-fix":[],"evidence":{"sim":true}}\\n'''
verify-output-done:
  command: 'printf ''{"result":{"verified":true},"evidence":{"method":"sim-verify"}}\\n'''
verify-output-rework:
  command: 'printf ''{"result":{"verified":false},"evidence":{"method":"sim-verify-rework"}}\\n'''
verify-output-needs-human:
  command: 'printf ''{"result":{"verified":false},"evidence":{"method":"sim-verify-hitl"}}\\n'''
verify-output-failed:
  command: 'printf ''{"result":{"verified":false},"evidence":{"method":"sim-verify-failed"}}\\n'''
`,
    'utf8',
  );
  writeFileSync(join(root, 'recipes.yaml'), '{}\n', 'utf8');
  const graphPath = join(root, 'compose-research-to-remember.yaml');
  copyFileSync(join(process.cwd(), 'graphs/sim/compose-research-to-remember.yaml'), graphPath);
  return graphPath;
}

describe('VERBS-COMPOSE-CHAIN (T3): research -> decide -> make-code -> verify -> remember', () => {
  test('executes all 5 verb subgraph units end-to-end in one run and records a complete simulation receipt', async () => {
    const graphPath = setupComposeSimWorld(workDir);
    const parsed = parseGraphTemplateYaml(readFileSync(graphPath, 'utf8'), graphPath);
    expect(parsed.errors).toEqual([]);
    const resolved = validateUnitCalls(parsed.template!, graphPath);
    expect([...resolved.keys()]).toEqual(['research', 'decide', 'make-code', 'verify', 'remember']);

    const order: string[] = [];
    const state = await runGraph(graphPath, {
      runId: 't3-compose-sim-1',
      input: {
        ask: 'Add unit verification for compose chain',
        context: { repo: 'elanous-sim' },
        prior: {},
      },
      deps: {
        root: workDir,
        callLLM: async () => {
          order.push('decide');
          return JSON.stringify({
            outcome: 'done',
            result: { decision: 'proceed-to-make-code' },
            evidence: { method: 'sim-decide' },
          });
        },
        inProcessHandlers: {
          'make-code-harness-say': async () => {
            order.push('make-code');
            return {
              ok: true,
              outcome: 'launched',
              result: { childRunId: 'sim-harness-1', branch: 'sim/compose' },
              evidence: { method: 'sim-make-code' },
            };
          },
          'ta-remember': async () => {
            order.push('remember');
            return {
              ok: true,
              outcome: 'done',
              result: { remembered: true, key: 't3-lesson' },
              evidence: { method: 'sim-remember', storeId: 'mem-sim-1' },
            };
          },
        },
      },
    });

    expect(state.status).toBe('done');
    expect(state.path).toEqual(['research', 'decide', 'make-code', 'verify', 'remember', 'done']);
    expect(order).toEqual(['decide', 'make-code', 'remember']);

    // Structured simulation receipt across all 5 verb subgraph unit calls.
    const receipt = (state.unitCalls ?? []).map((u) => ({
      node: u.node,
      unit: u.unit,
      version: u.version,
      exit: u.exit,
    }));
    expect(receipt).toEqual([
      { node: 'research', unit: 'verb-research', version: 1, exit: 'done' },
      { node: 'decide', unit: 'verb-decide', version: 1, exit: 'done' },
      { node: 'make-code', unit: 'make-code', version: 1, exit: 'launched' },
      { node: 'verify', unit: 'verb-verify', version: 1, exit: 'done' },
      { node: 'remember', unit: 'verb-remember', version: 1, exit: 'done' },
    ]);
  });

  test('verify failure short-circuits before remember and routes cleanly to failed terminal', async () => {
    const graphPath = setupComposeSimWorld(workDir, { verifyOutcome: 'fail' });
    let rememberCalls = 0;

    const state = await runGraph(graphPath, {
      runId: 't3-compose-sim-fail',
      input: {
        ask: 'Negative test: verify fails',
        context: { repo: 'elanous-sim' },
        prior: {},
      },
      deps: {
        root: workDir,
        callLLM: async () =>
          JSON.stringify({
            outcome: 'done',
            result: { decision: 'proceed' },
            evidence: { method: 'sim-decide' },
          }),
        inProcessHandlers: {
          'make-code-harness-say': async () => ({
            ok: true,
            outcome: 'launched',
            result: { childRunId: 'sim-harness-fail' },
            evidence: { method: 'sim-make-code' },
          }),
          'ta-remember': async () => {
            rememberCalls += 1;
            return { ok: true, outcome: 'done', result: {}, evidence: {} };
          },
        },
      },
    });

    expect(rememberCalls).toBe(0);
    expect(state.path).toEqual(['research', 'decide', 'make-code', 'verify', 'failed']);
    expect(state.unitCalls?.map((u) => [u.node, u.exit])).toEqual([
      ['research', 'done'],
      ['decide', 'done'],
      ['make-code', 'launched'],
      ['verify', 'rework'],
    ]);
  });
});
