// SUBAGENT-VERB-WATCH-L0 — L0 subagent watch verb: no workspace, read-only ledger/CLI tools, writes restricted to ledger rows.
// C1: watch unit on subagent @L0 -> 1 run id, 1 receipt (identical in shape to other bodies), 1 watch row, 0 write-tool calls.
// C2/E1: file write tool request at L0 -> 1-line over-reach refusal + refused row, verb still completes.
// E2: brain quota exhausted -> body rotates per pace with the same run id.
// U1: synthetic watch goal injected at the fleet-pool subagent door; no shadow mode.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { runAgent } from '../../../agent/runner.js';
import { loadSubagentBrainPolicy, type SubagentBrainWorld } from '../../../agent/brain.js';
import { BrainDoor, catalogCandidate } from '../../../kit/brain-door/live.js';
import { loadBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import { readMemory } from '../../../kit/immune/memory-ledger.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { writeVerbUnitReceipt } from '../../../worker/child-work-graph.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { CliStartError, createFleetPool, type BodyFact, type PoolNotification } from '../../../worker/fleet-pool.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function readJsonLines(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
}

async function runPoolWatchCase(runRoot: string, mode: 'happy' | 'overreach') {
  const stateRoot = join(runRoot, 'state');
  const configDir = join(runRoot, 'config');
  const prodRoot = join(runRoot, 'prod');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  const marker = join(runRoot, 'ready.flag');
  writeFileSync(marker, 'ok\n', 'utf8');

  const specsSeen: string[] = [];
  const toolResults: unknown[] = [];
  let ledgerReads = 0;
  let gitCalls = 0;
  let startCalls = 0;
  const store = new WorkerRegistryStore(join(runRoot, 'registry.sqlite'));
  const registry = new AgentRegistry();

  let called = false;
  const provider: LLMProvider = {
    name: 'synthetic-l0', defaultModel: 'synthetic-l0-model', available: () => true,
    async *chat() {},
    async *streamChat(messages, opts) {
      for (const spec of opts?.tools ?? []) if (!specsSeen.includes(spec.name)) specsSeen.push(spec.name);
      const last = messages.at(-1);
      if (last && Array.isArray(last.content)) {
        for (const block of last.content) {
          if (block && typeof block === 'object' && 'type' in block && block.type === 'tool_result' && 'content' in block) {
            toolResults.push(block.content);
          }
        }
      }
      if (!called) {
        called = true;
        if (mode === 'happy') {
          yield { type: 'tool_call', id: 'call-read-1', name: 'logs_query', args: { limit: 1 } } as LLMStreamEvent;
        } else {
          yield { type: 'tool_call', id: 'call-write-1', name: 'Write', args: { file_path: join(runRoot, 'forbidden.txt'), content: 'blocked' } } as LLMStreamEvent;
        }
        return;
      }
      yield { type: 'text', delta: mode === 'happy' ? 'Watch observed ready.flag and ledger.' : 'Watch completed after L0 refusal.' };
    },
  };

  const driver = createSubagentCapsuleFleetDriver(registry, () => ({
    definition: { name: 'watch-l0', model: 'synthetic-l0-model', tools: ['logs_query', 'Write', 'Edit', 'Bash'], systemPrompt: 'Observe ledgers only.' },
    provider,
    tools: [
      { name: 'logs_query', description: 'Read ledger rows', parameters: { type: 'object', properties: { limit: { type: 'number' } } } },
      { name: 'Write', description: 'Write a file', parameters: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } } } },
      { name: 'Edit', description: 'Edit a file', parameters: { type: 'object', properties: { file_path: { type: 'string' } } } },
      { name: 'Bash', description: 'Run a shell command', parameters: { type: 'object', properties: { command: { type: 'string' } } } },
    ],
    dispatchTool: async (name) => {
      if (name === 'logs_query') { ledgerReads++; return { rows: [{ ok: true }] }; }
      throw new Error(`Unexpected write/host tool dispatch: ${name}`);
    },
  }), {
    git() { gitCalls++; throw new Error('L0 watch must not invoke git'); },
    start() { startCalls++; throw new Error('L0 watch must not spawn child-harness'); },
    rssBytes: () => null,
  });

  const fleet = createWorkerFleet({ store, drivers: [driver] });
  const notes: PoolNotification[] = [];
  const pool = createFleetPool({
    captain: `watch-captain-${mode}`,
    deliver: note => notes.push(note),
    ports: {
      now: () => 1000,
      account: () => ({ concurrency: null, factor: 1 }),
      store: (key, content) => `${key}:${content.length}`,
      bodies: (): BodyFact[] => [{ id: 'local/in-process', kind: 'in-process', host: 'local', universe: 'test', online: true, ramTotalMb: 16384, ramFreeMb: 12000, cpus: 8 }],
      run: async (env) => {
        const workdir = resolveElanWorkdirContract({
          ...currentElanWorkdirFacts({ run: env.taskId, repo: null }),
          universe: 'sim', stateRoot, configDir, prodRoot, stateDirSource: 'sim',
        }, loadElanWorkdirPolicy());
        const spawned = await fleet.spawn({
          target: 'subagent', owner: 'fleet-pool', goal: `file-exists:${marker}`,
          params: { verb: 'watch', workdir },
        });
        if (!spawned.ok) return { ok: false, output: spawned.refused };
        for (;;) {
          const collected = await fleet.collect(spawned.workerId);
          if ('refused' in collected) return { ok: false, output: collected.refused };
          if (collected.final) {
            return { ok: Boolean(collected.result?.ok), output: collected.result?.summary ?? '' };
          }
          await Bun.sleep(5);
        }
      },
    },
  });

  try {
    const launch = pool.launch({
      taskId: `watch-l0-${mode}`,
      description: 'Watch synthetic readiness marker at L0',
      prompt: `file-exists:${marker}`,
      universe: 'test',
      payer: null,
      bodies: ['in-process'],
      isolationLevel: 'L0',
    });
    assert.equal(launch.accepted, true);
    assert.equal(launch.accepted && launch.placement.kind, 'run');
    await pool.idle();

    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.ok, true);
    assert.equal(notes[0]!.body, 'in-process');
    assert.equal(gitCalls, 0);
    assert.equal(startCalls, 0);
    assert.equal(specsSeen.includes('logs_query'), true);
    assert.equal(['Write', 'Edit', 'Bash'].some(t => specsSeen.includes(t)), false);
    assert.deepEqual(specsSeen, ['logs_query', 'SubagentContext', 'restore_tool_output_chunk']);
    assert.equal(existsSync(join(runRoot, 'forbidden.txt')), false);

    const runDir = join(stateRoot, 'graph-runs', 'verb-watch');
    const runFiles = existsSync(runDir) ? readdirSync(runDir).filter(f => f.endsWith('.json')) : [];
    assert.equal(runFiles.length, 1);
    const graphRun = JSON.parse(readFileSync(join(runDir, runFiles[0]!), 'utf8')) as {
      graphId: string; runId: string; status: string; path: string[];
    };
    assert.equal(graphRun.graphId, 'verb-watch');
    assert.equal(graphRun.status, 'done');
    assert.deepEqual(graphRun.path, ['watch', 'done']);

    const bodiesDir = join(stateRoot, 'elans', 'runs', `watch-l0-${mode}`, 'bodies');
    const bodyIds = readdirSync(bodiesDir);
    assert.equal(bodyIds.length, 1);
    const bodyId = bodyIds[0]!;
    const artifactsDir = join(bodiesDir, bodyId, 'artifacts');
    const artifactFiles = readdirSync(artifactsDir).sort();
    assert.deepEqual(artifactFiles, ['subagent-outcome.json', 'verb.watch.artifact.json', 'verb.watch.json']);
    const outcome = JSON.parse(readFileSync(join(artifactsDir, 'subagent-outcome.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(outcome.level, 'L0');
    assert.equal(outcome.ok, true);
    assert.equal(typeof outcome.text, 'string');
    assert.notEqual(outcome.text, '');

    const receipt = JSON.parse(readFileSync(join(artifactsDir, 'verb.watch.json'), 'utf8')) as Record<string, unknown>;
    const envelope = JSON.parse(readFileSync(join(artifactsDir, 'verb.watch.artifact.json'), 'utf8')) as Record<string, unknown>;

    // Compare receipt shape against child-harness writeVerbUnitReceipt output.
    const refArtDir = join(runRoot, 'ref-artifacts');
    writeVerbUnitReceipt({ bodyId: 'ref-body', artifactsDir: refArtDir, stateRoot, graphId: graphRun.graphId, graphRunId: graphRun.runId, verb: 'watch' });
    const refReceipt = JSON.parse(readFileSync(join(refArtDir, 'verb.watch.json'), 'utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.keys(receipt).sort(), Object.keys(refReceipt).sort());

    assert.equal(receipt.verb, 'watch');
    assert.equal(receipt.graphId, 'verb-watch');
    assert.equal(receipt.runId, graphRun.runId);
    assert.equal(receipt.node, 'watch');
    assert.deepEqual(receipt.body, { kind: 'subagent', id: bodyId });
    assert.deepEqual(receipt.actualBrain, { provider: 'synthetic-l0', model: 'synthetic-l0-model' });
    assert.equal((receipt.result as { met: boolean }).met, true);
    assert.equal((receipt.evidence as { writeToolCalls: number }).writeToolCalls, 0);
    assert.equal((envelope as { producedBy: { elan: string } }).producedBy.elan, 'subagent');

    const ledgerRows = readJsonLines(join(stateRoot, 'capsule-workspace.jsonl'));
    const watchRows = ledgerRows.filter(r => r.kind === 'watch');
    assert.equal(watchRows.length, 1);
    assert.equal(watchRows[0]!.level, 'L0');
    assert.equal(watchRows[0]!.runId, graphRun.runId);
    assert.equal(watchRows[0]!.receipt, 'verb.watch.json');
    assert.equal(watchRows[0]!.writeToolCalls, 0);
    assert.equal(ledgerRows.filter(r => r.root !== null).length, 0);

    const watchEvents = store.eventsSince(0).filter(e => e.type === 'output');
    assert.equal(watchEvents.length >= 1, true);

    if (mode === 'happy') {
      assert.equal(ledgerReads, 1);
      assert.equal((receipt.evidence as { overReach: number }).overReach, 0);
      assert.equal(ledgerRows.filter(r => r.kind === 'tool-refused').length, 0);
    } else {
      assert.equal(ledgerReads, 0);
      assert.equal(toolResults.length, 1);
      const refusal = String(toolResults[0]);
      assert.equal(refusal.includes('\n'), false);
      assert.match(refusal, /L0 disallows Write \(over-reach\)/);
      const refusedRows = ledgerRows.filter(r => r.kind === 'tool-refused');
      assert.equal(refusedRows.length, 1);
      assert.equal(refusedRows[0]!.level, 'L0');
      assert.equal(refusedRows[0]!.overReach, true);
      assert.equal(refusedRows[0]!.tool, 'Write');
      assert.equal((receipt.evidence as { overReach: number }).overReach, 1);
      assert.deepEqual((receipt.evidence as { refusedTools: string[] }).refusedTools, ['Write']);
      assert.equal(readMemory(stateRoot).filter(row => row.body.type === 'subagent-autopsy').length, 0);
    }

    return { runId: graphRun.runId, overReach: (receipt.evidence as { overReach: number }).overReach };
  } finally {
    pool.cancel('scene complete');
    store.close();
  }
}

async function runQuotaRotationCase(runRoot: string) {
  // 1) Fleet-pool rotation per pace keeping the same task/run ID across quota exhaustion.
  const attemptedBodies: string[] = [];
  const attemptedRunIds: string[] = [];
  const notes: PoolNotification[] = [];
  const paceByPayer: Record<string, number> = { 'brain-a': 0, 'brain-b': 0.4, 'brain-c': 0.9 };
  const bodies: BodyFact[] = [
    { id: 'sub-a', kind: 'in-process', host: 'local-a', universe: 'test', online: true, payer: 'brain-a', ramTotalMb: 16384, ramFreeMb: 12000, cpus: 8 },
    { id: 'sub-b', kind: 'in-process', host: 'local-b', universe: 'test', online: true, payer: 'brain-b', ramTotalMb: 16384, ramFreeMb: 12000, cpus: 8 },
    { id: 'sub-c', kind: 'in-process', host: 'local-c', universe: 'test', online: true, payer: 'brain-c', ramTotalMb: 16384, ramFreeMb: 12000, cpus: 8 },
  ];
  const pool = createFleetPool({
    captain: 'watch-quota-captain',
    deliver: note => notes.push(note),
    ports: {
      now: () => 2000,
      account: payer => ({ concurrency: 4, factor: paceByPayer[payer] ?? 1 }),
      store: (key, content) => `${key}:${content.length}`,
      bodies: () => bodies,
      run: async (env, body) => {
        attemptedBodies.push(body.id);
        attemptedRunIds.push(env.taskId);
        if (body.id === 'sub-c') throw new CliStartError('brain-c quota exhausted');
        return { ok: true, output: `watch complete on ${body.id}` };
      },
    },
  });
  try {
    const launch = pool.launch({
      taskId: 'watch-quota-run-1',
      description: 'Rotate subagent body per pace when brain quota is exhausted',
      prompt: 'watch',
      universe: 'test',
      payer: null,
      bodies: ['in-process'],
      isolationLevel: 'L0',
    });
    assert.equal(launch.accepted, true);
    await pool.idle();
    assert.deepEqual(attemptedBodies, ['sub-c', 'sub-b']);
    assert.deepEqual(attemptedRunIds, ['watch-quota-run-1', 'watch-quota-run-1']);
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.taskId, 'watch-quota-run-1');
    assert.equal(notes[0]!.ok, true);
    assert.equal(notes[0]!.attempts, 2);
    assert.equal(pool.snapshot().redispatched, 1);
    assert.equal(pool.snapshot().delivered, 1);
    assert.equal(pool.snapshot().failed, 0);
  } finally {
    pool.cancel('quota scene complete');
  }

  // 2) SubagentBrain pace rotation inside the same AgentTask run ID.
  const policy = loadSubagentBrainPolicy();
  const doorPolicy = loadBrainDoorPolicy().policy!;
  const candidates = Object.values(policy.levels).flat().map(id => catalogCandidate(doorPolicy, id)!);
  const picked: string[] = [];
  const door = new BrainDoor({
    ledgerPath: join(runRoot, 'brain-events.jsonl'),
    now: () => Date.now(),
    gradeSteps: () => [],
    append: () => {},
    buildFacts: () => ({
      caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {}, curvePolicy: null,
      usage: candidates.filter(c => c.id === candidates[0]!.id).map(c => ({ provider: c.provider, account: 'fixture', usedPercent: 100, status: 'ok' })),
    }),
  });
  const world: SubagentBrainWorld = {
    door,
    candidate: id => candidates.find(c => c.id === id) ?? null,
    pace: payer => payer === 'zai' ? 0.2 : 0.8,
    provider: id => {
      picked.push(id);
      return {
        model: candidates.find(c => c.id === id)!.model,
        provider: {
          name: 'fixture', defaultModel: 'fixture', available: () => true,
          async *chat() { yield 'Watch done after rotation.'; },
          async *streamChat() { yield { type: 'text' as const, delta: 'Watch done after rotation.' }; },
        },
      };
    },
  };
  const task = new AgentRegistry().register({ name: 'watch-brain-rotate', systemPrompt: 'Observe only.', effort: 'low' }, 'Watch ledger');
  const events: string[] = [];
  for await (const ev of runAgent(task, { tools: [], brainWorld: world })) events.push(ev.type);
  assert.equal(task.state, 'done');
  assert.equal(picked.length, 1);
  assert.notEqual(picked[0], candidates[0]!.id);
  assert.ok(events.includes('done'));

  return { attemptedBodies, attemptedRunIds, pickedBrain: picked[0], taskId: task.id };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-VERB-WATCH-L0',
    title: 'L0 subagent watch verb runs with no workspace, refuses writes as over-reach, and rotates per pace',
    async run(ctx) {
      const started = Date.now();
      const base = join(ctx.universeRoot, `${ctx.engine}-s${ctx.seed}`);
      try {
        const happy = await runPoolWatchCase(join(base, 'happy'), 'happy');
        const overreach = await runPoolWatchCase(join(base, 'overreach'), 'overreach');
        const quota = await runQuotaRotationCase(join(base, 'quota'));
        ctx.recorder.event('subagent.watch.l0', { happy, overreach, quota });
        ctx.recorder.event('simkit.metric', {
          tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs: Math.max(1, Date.now() - started),
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(
          error instanceof Error ? error.message : String(error),
          error instanceof Error ? error.stack ?? error.message : String(error),
        );
      }
    },
  },
];
