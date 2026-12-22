import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isDeepStrictEqual } from 'node:util';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

// The child process is synthetic; spawn, catalog selection, input projection, receipt validation,
// artifact envelope and handoff are live. Handler semantics also have child-harness-verb-context.test.ts.
const verbs = ['watch', 'research', 'decide', 'remember', 'make', 'verify', 'execute'] as const;
type Fault = 'none' | 'missing-evidence' | 'missing-undo' | 'stale-run';
async function replay(ctx: SimWorldScenarioContext, verb: typeof verbs[number], fault: Fault = 'none') {
  const root = join(ctx.universeRoot, `${verb}-${fault}`);
  const repo = join(root, 'plain');
  const stateRoot = join(root, 'state');
  mkdirSync(repo, { recursive: true });
  const workdir = resolveElanWorkdirContract({
    ...currentElanWorkdirFacts({ run: 'fixture', repo, universe: 'test' }), stateRoot, configDir: stateRoot,
  }, loadElanWorkdirPolicy());
  let artifacts = '';
  let received: Record<string, unknown> = {};
  let graphFile = '';
  const driver = createChildHarnessFleetDriver({
    git() { throw new Error('A plain verb must not call git'); }, rssBytes: () => null,
    start(argv, _cwd, env) {
      artifacts = env.ELANOUS_ELAN_ARTIFACTS!;
      received = JSON.parse(argv[argv.indexOf('--input') + 1]!);
      graphFile = argv[argv.indexOf('run') + 1]!;
      const graphId = verb === 'make' ? 'verb-make-doc' : `verb-${verb}`;
      const graph = parseYaml(readFileSync(graphFile, 'utf8'));
      const output: Record<string, unknown> = { result: { value: 'fixture' }, evidence: { source: 'synthetic-child' } };
      if (verb === 'execute') output.undo = { action: 'restore-fixture' };
      if (fault === 'missing-evidence') delete output.evidence;
      if (fault === 'missing-undo') delete output.undo;
      const run = { graphId, runId: 'fixture-run', status: 'done', path: [graph.entry_node, 'done'],
        nodes: [{ nodeId: graph.entry_node, ok: true, output }] };
      const dir = join(stateRoot, 'graph-runs', graphId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'fixture-run.json'), JSON.stringify({ ...run,
        runId: fault === 'stale-run' ? 'previous-run' : run.runId }));
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      queueMicrotask(() => { child.stdout.emit('data', Buffer.from(JSON.stringify(run) + '\n')); child.emit('close', 0); });
      return child as unknown as ChildProcess;
    },
  }, { afterDone: null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const spawned = await driver.spawn({ owner: 'sim', goal: 'Handle the fixture request', params: {
    repo, workdir, deliverable: 'document', verb, context: { fixture: true }, prior: { ready: true },
  } }, policy, () => {});
  await driver.cleanup!(spawned.ref, policy);
  const end = driver.end(spawned.ref);
  ctx.recorder.event('child-harness.verb-contract', { verb, fault, end, graphFile, received });
  const receiptFile = join(artifacts, `verb.${verb}.json`);
  if (fault !== 'none') return end?.state === 'blocked' && !existsSync(receiptFile) && !driver.handoff(spawned.ref)
    ? { ok: true as const } : simWorldFailure(`Invalid ${fault} receipt accepted: ${JSON.stringify(end)}`);
  if (end?.state !== 'done' || !existsSync(receiptFile) || !driver.handoff(spawned.ref))
    return simWorldFailure(`No completed ${verb} handoff: ${JSON.stringify(end)}`);
  const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
  const inputs = verb === 'research' ? ['ask'] : ['ask', 'context', 'prior'];
  const outputs = verb === 'execute' ? ['result', 'evidence', 'undo'] : ['result', 'evidence'];
  if (!isDeepStrictEqual(Object.keys(received).sort(), [...inputs].sort())
    || !isDeepStrictEqual(receipt.contract?.inputs, inputs) || !isDeepStrictEqual(receipt.contract?.outputs, outputs)
    || !Object.keys(receipt.contract?.tools ?? {}).length
    || receipt.verb !== verb || receipt.runId !== 'fixture-run' || receipt.body.kind !== 'child-harness'
    || receipt.evidence?.source !== 'synthetic-child'
    || (verb === 'research' && receipt.contract.tools.research !== 'omni-crawl-research-write-edit-denied')
    || (verb === 'execute' && (!receipt.undo || receipt.contract.tools.execute !== 'none')))
    return simWorldFailure(`Wrong ${verb} input/tool/output contract: ${JSON.stringify(receipt)}`);
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...verbs.map(verb => ({ id: `CHILD-HARNESS-7VERBS-${verb.toUpperCase()}`, title: `${verb} capsule preserves its contract and receipt`,
    run: (ctx: SimWorldScenarioContext) => replay(ctx, verb) })),
  ...(['missing-evidence', 'missing-undo', 'stale-run'] as const).map(fault => ({
    id: `CHILD-HARNESS-7VERBS-${fault.toUpperCase()}`, title: `Child done with ${fault} is blocked without a handoff`,
    run: (ctx: SimWorldScenarioContext) => replay(ctx, 'execute', fault),
  })),
  { id: 'GOAL-CHILD-HARNESS-7VERBS-PROOF', title: 'All seven capsule contracts and malformed child edges',
    async run(ctx) {
      for (const verb of verbs) { const outcome = await replay(ctx, verb); if (!outcome.ok) return outcome; }
      for (const fault of ['missing-evidence', 'missing-undo', 'stale-run'] as const) {
        const outcome = await replay(ctx, 'execute', fault); if (!outcome.ok) return outcome;
      }
      return { ok: true };
    } },
];
