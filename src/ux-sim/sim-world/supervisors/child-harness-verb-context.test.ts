import { simCli } from '../../in-process-cli.js';
import { createSqliteGraphMemoryBinding, readNodeMemory } from '../../../graph-runner/memory-scopes.js';
import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { runGraph, type GraphRunState } from '../../../graph-runner/runner.js';
import { taDecideHandler } from '../../../graph-runner/ta-decide-make-handlers.js';
import { taRememberHandler } from '../../../graph-runner/ta-remember-handler.js';
import { createTaExecuteHandler } from '../../../graph-runner/ta-execute-handler.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import { researchUnitOutput } from '../../../../scripts/graph-units/verbs/research.js';
import { defaultInvoker } from '../../../research-bridge/invoke.js';
import { plainDraft, plainGate, plainReview } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { buildMakeDocOutput, buildVerifyEnvelope, buildVerifyOutput, unpackMakeDocEnvelope } from '../../../../scripts/graph-units/verbs-envelope.js';

// GOAL-CHILD-HARNESS-VERB-CONTEXT-PROOF: synthetic effects enter the real fleet spawn door.
// Only process transport, search provider, document brain and operational effect are synthetic.
// Payload construction, shipped graphs/handlers, memory, validation, receipts and handoffs are real.
test('seven child verb receipts; missing fields and unavailable memory leave explicit terminal refusals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'child-verbs-'));
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  let searchCalls = 0;
  let effects = 0;
  let handoff: Record<string, unknown> = {};
  const observed: GraphRunState[] = [];
  const receipts: string[] = [];
  const contexts: Record<string, Record<string, unknown>> = {
    watch: { condition: { kind: 'watch', watch: 'file-exists:' + join(root, 'observed.txt') } },
    research: { tools: ['OmniSearch'] },
    decide: { options: [{ key: 'ship', requires: ['ready'] }] },
    make: { goal: 'Write the fixture document' },
    execute: { action: 'fixture', undo: { action: 'restore' } },
    verify: {},
    remember: { write: [{ key: 'fixture', text: 'Persisted lesson' }] },
  };
  mkdirSync(join(root, 'plain'));
  writeFileSync(join(root, 'observed.txt'), 'ready');
  async function trial(verb: string, missing = false) {
    const id = `${verb}-${missing ? 'missing' : 'complete'}`;
    const stateRoot = join(root, id, 'state');
    const workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: id, repo: join(root, 'plain'), universe: 'test' }),
      stateRoot, configDir: stateRoot,
    }, loadElanWorkdirPolicy());
    let run: GraphRunState | undefined;
    let failure: unknown;
    const host: ChildHarnessHost = {
      git() { throw new Error('Plain verb must not call git'); }, rssBytes: () => null,
      start(argv, _cwd, env) {
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(async () => {
          try {
            const input = JSON.parse(argv[argv.indexOf('--input') + 1]!);
            if (verb !== 'research') expect(input.prior).toEqual({ ready: true });
            const graph = argv[argv.indexOf('run') + 1]!;
            run = await runGraph(graph, { input, quiet: true, routeGraphEvents: false, deps: {
              root: stateRoot,
              ...(!missing ? { memoryIdentity: { memberId: 'synthetic-member', universe: 'test' as const, provenance: 'sim' as const } } : {}),
              inProcessHandlers: { 'ta-decide': taDecideHandler, 'ta-remember': taRememberHandler, 'ta-execute': createTaExecuteHandler({ executors: { fixture: request => {
                effects++; expect(request.prior).toEqual({ ready: true });
                return { ok: true, result: 'applied', evidence: { applied: true }, undo: request.undo };
              } } }) },
              async runBash(command, options) {
                const ctx = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
                let value: unknown;
                if (command.includes('/verbs/watch.ts')) value = await watchUnitOutput(ctx.input);
                else if (command.includes('/verbs/research.ts')) value = await researchUnitOutput(ctx.input.ask, async topic => {
                  const result = await defaultInvoker('omni-crawl', topic, undefined, undefined, join(root, 'absent-skills'), async query => {
                    searchCalls++; expect(query).toBe(ctx.input.ask);
                    return { output: 'Fixture source https://example.org/source', metadata: { totalHits: 1, perEngine: {}, merge: 'interleave' } };
                  });
                  return { ...result, topic, skill: 'OmniSearch', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), durationMs: 0 };
                });
                else if (command.includes('make-doc-input')) value = unpackMakeDocEnvelope(ctx.input);
                else if (command.includes('make-doc-output')) value = buildMakeDocOutput(ctx);
                else if (command.includes('verify-envelope')) value = buildVerifyEnvelope(ctx);
                else if (command.includes('verify-output ')) value = buildVerifyOutput(ctx, ctx.nodeId);
                else if (command.includes('headless-goal-loop.ts')) {
                  value = await plainDraft(ctx, ctx.outputs.prepare.goal, { brain: async (prompt, cwd) => {
                    expect(prompt).toContain('Write the fixture document');
                    if (!missing) writeFileSync(join(cwd, 'draft.md'), '# Fixture document');
                    return { ok: true, reply: 'Finished turn' };
                  } });
                  if (!missing) handoff = { ...(value as { evidence: Record<string, unknown> }).evidence, artifacts: env.ELANOUS_ELAN_ARTIFACTS };
                } else if (command.includes('verify-stage.ts')) value = ctx.nodeId === 'gate' ? plainGate(ctx)
                  : await plainReview(ctx, ctx.input.ask, { brain: async () => ({ ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"Checked fixture"}' }) });
                else throw new Error(`Unexpected recipe: ${command}`);
                return { exitCode: 0, stdout: JSON.stringify(value), stderr: '' };
              },
            } });
            observed.push(run);
            child.stdout.emit('data', Buffer.from(JSON.stringify(run) + '\n'));
          } catch (error) { failure = error; child.stderr.emit('data', Buffer.from(String(error))); }
          child.emit('close', failure ? 1 : 0);
        }, 0);
        return child as unknown as ChildProcess;
      },
    };
    const driver = createChildHarnessFleetDriver(host, { afterDone: null });
    const context = missing && verb !== 'make' ? {} : { ...contexts[verb] };
    if (verb === 'verify' && !missing) Object.assign(context, { artifacts: handoff.artifacts, handoff_in: handoff.handoff, handoff_ref: handoff.handoff_ref });
    const capsule = await driver.spawn({ goal: missing && verb === 'research' ? ' ' : 'Handle the fixture request', owner: 'sim', params: {
      repo: join(root, 'plain'), workdir, deliverable: 'document', verb, context, prior: { ready: true },
    } }, policy, () => {});
    await driver.cleanup!(capsule.ref, policy);
    if (failure) throw failure;
    expect(run).toBeDefined();
    expect(run!.status).not.toBe('running');
    if (!missing) {
      expect(driver.end(capsule.ref), JSON.stringify({ verb, end: driver.end(capsule.ref), reason: run?.reason })).toMatchObject({ state: 'done' });
      expect(run!.path.at(-1)).toBe('done');
      const ref = driver.handoff(capsule.ref)!;
      expect(ref).toBeTruthy();
      const receipt = JSON.parse(readFileSync(join(ref.artifactsDir, `verb.${verb}.json`), 'utf8'));
      expect(receipt.runId).toBe(run!.runId);
      receipts.push(receipt.verb);
      if (verb === 'remember') {
        const binding = createSqliteGraphMemoryBinding({ root: stateRoot,
          identity: { memberId: 'synthetic-member', universe: 'test', provenance: 'sim' } });
        expect((await readNodeMemory(binding, run!.graphId, run!.runId)).map(row => row.text)).toContain('Persisted lesson');
      }
    } else {
      expect(run!.path.at(-1)).not.toBe('done');
      const detail = JSON.stringify(run);
      expect(detail).toContain(({ research: 'input missing: ask', watch: 'context.condition', decide: 'context.options', execute: 'context.undo',
        make: 'the maker wrote no document', remember: 'verified member session', verify: 'no handoff' } as Record<string, string>)[verb]!);
      if (verb === 'make') expect(run!.reason).toContain('the maker wrote no document');
    }
  }
  try {
    for (const verb of Object.keys(contexts)) await trial(verb);
    expect(receipts).toEqual(Object.keys(contexts));
    expect(searchCalls).toBe(1); expect(effects).toBe(1);
    for (const verb of ['watch', 'research', 'decide', 'execute', 'verify', 'make', 'remember']) await trial(verb, true);
    expect(effects).toBe(1);
    expect(observed).toHaveLength(14);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);


test('remember CLI without a member session writes a failed terminal instead of leaving no run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'child-remember-cli-'));
  try {
    const result = await simCli(['graph', 'run', 'graphs/units/verbs/remember.yaml', '--json',
      '--input', JSON.stringify({ ask: 'Remember the fixture', context: { key: 'fixture' }, prior: {} })],
      { stateRoot: root, cwd: process.cwd(), allowPaths: [['graph', 'run']] });
    const state = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
    expect(result.exitCode).toBe(1);
    expect(state.status).toBe('failed');
    expect(state.path).toEqual(['remember', 'failed']);
    expect(state.reason).toContain('verified member session');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
