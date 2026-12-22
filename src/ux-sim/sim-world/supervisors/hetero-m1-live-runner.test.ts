import { graphSubagentDoor } from '../../../graph-runner/body-handler.js';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runM1, idleM1Tab } from '../../../../scripts/hetero-m1-live.js';
import { runGraph, readGraphRun } from '../../../graph-runner/runner.js';
import type { GraphRunOptions } from '../../../graph-runner/runner-types.js';
import { taDecideHandler } from '../../../graph-runner/ta-decide-make-handlers.js';
import { taRememberHandler } from '../../../graph-runner/ta-remember-handler.js';
import { createTaExecuteHandler } from '../../../graph-runner/ta-execute-handler.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import { researchUnitOutput } from '../../../../scripts/graph-units/verbs/research.js';
import { plainDraft, plainGate, plainReview } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { buildMakeDocOutput, buildVerifyEnvelope, buildVerifyOutput, unpackMakeDocEnvelope } from '../../../../scripts/graph-units/verbs-envelope.js';
import { resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';

// GOAL-HETERO-M1-LIVE-RUNNER-V2-PROOF: invoke the actual runner. Only bodies and external effects are fake;
// shipped graphs, context validation, make/verify handoffs, memory, persisted receipts and M1 joins are real.
// Mutation: remove params.context at the child spawn door; this same scene loses the seven child receipts.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd): n/a, no new process owner.
test('supervisors/GOAL-HETERO-M1-LIVE-RUNNER-V2-PROOF: twenty-one receipts and verify reaches done', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm1-runner-'));
  const lines: string[] = [];
  const inputs: Record<string, any>[] = [];
  let delivered = 0;
  const graphDeps: GraphRunOptions['deps'] = {
    root, memoryIdentity: { memberId: 'synthetic-member', universe: 'test', provenance: 'sim' },
    inProcessHandlers: { 'ta-decide': taDecideHandler, 'ta-remember': taRememberHandler,
      'ta-execute': createTaExecuteHandler({ executors: { 'trigger.revive': request => {
        expect(request.undo).toMatchObject({ action: 'trigger.retire' });
        expect(request.prior).toEqual({ ready: true });
        return { ok: true, result: 'Synthetic trigger revived', evidence: { applied: true }, undo: request.undo };
      } } }) },
    async runBash(command, options) {
      const ctx = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
      let value: unknown;
      if (command.includes('/verbs/watch.ts')) value = await watchUnitOutput(ctx.input);
      else if (command.includes('/verbs/research.ts')) value = await researchUnitOutput(ctx.input.ask, async topic => ({
        topic, skill: 'OmniSearch', ok: true, output: 'Synthetic source https://example.org/source', metadata: {}, startedAt: '', finishedAt: '', durationMs: 0,
      }));
      else if (command.includes('make-doc-input')) value = unpackMakeDocEnvelope(ctx.input);
      else if (command.includes('make-doc-output')) value = buildMakeDocOutput(ctx);
      else if (command.includes('verify-envelope')) {
        expect(ctx.input.context.handoff_ref.manifestPath).toBe(ctx.input.context.handoff_in);
        value = buildVerifyEnvelope(ctx);
      } else if (command.includes('verify-output ')) value = buildVerifyOutput(ctx, ctx.nodeId);
      else if (command.includes('headless-goal-loop.ts')) value = await plainDraft(ctx, ctx.outputs.prepare.goal, {
        brain: async (_prompt, cwd) => { writeFileSync(join(cwd, 'fixture.md'), '# Ready'); return { ok: true, reply: 'Fixture written' }; },
      });
      else if (command.includes('verify-stage.ts')) value = ctx.nodeId === 'gate' ? plainGate(ctx)
        : await plainReview(ctx, ctx.input.ask, { brain: async () => ({ ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"Fixture checked"}' }) });
      else throw new Error('Unexpected recipe: ' + command);
      return { exitCode: 0, stdout: JSON.stringify(value), stderr: '' };
    },
  };
  async function unit(command: readonly string[]) {
    const input = JSON.parse(command[command.indexOf('--input') + 1]!);
    inputs.push(input);
    return runGraph(command[command.indexOf('run') + 1]!, { input, quiet: true, routeGraphEvents: false, deps: graphDeps,
      ...(command.includes('--launch-key') ? { launchKey: command[command.indexOf('--launch-key') + 1] } : {}) });
  }
  try {
    await runM1({ configDir: root, universe: 'test', from: 'sim' }, {
      log: line => lines.push(line), graphDeps,
      subagentDoor: graphSubagentDoor(async (_args, opts) => {
        const tools = opts.buildChildToolCatalog!(opts.cwd!);
        const result = await tools.dispatch(tools.specs[0]!.name, {});
        return { output: JSON.stringify(result) };
      }, { available: () => false } as any, {}, () => 0),
      cli: async () => { throw new Error('Injected body ports must not spawn CLI'); },
      hand: {
        async open(request) { delivered++; await unit(request.command); return { pane: 'synthetic-pane', delivered: true }; },
        async status(pane) { return { pane, state: 'idle', lastOutputAgoSec: 0 } as any; },
        async readRun(graph, id) {
          try { return readGraphRun(graph, id, root); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
        },
        now: () => performance.now(), wait: async () => {},
      },
      childHost: {
        git() { throw new Error('Plain fixture must not use git'); }, rssBytes: () => null,
        start(command) {
          const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
          setTimeout(async () => {
            try { child.stdout.emit('data', Buffer.from(JSON.stringify(await unit(command)) + '\n')); child.emit('close', 0); }
            catch (error) { child.stderr.emit('data', Buffer.from(String(error))); child.emit('close', 1); }
          }, 0);
          return child as unknown as ChildProcess;
        },
      },
    });
    expect(delivered).toBe(7);
    expect(inputs).toHaveLength(14);
    expect(lines.filter(line => line.endsWith('receipt=done'))).toHaveLength(21);
    expect(lines.at(-1)).toContain('M1 complete: 21/21');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('world selection refuses busy, absent, ambiguous and unregistered panes', () => {
  const at = new Date().toISOString();
  const actors = foldWorld([{ event: 'world-actor', at, by: 'sim', actor: {
    id: 'pane:synthetic', kind: 'pane', mode: 'owner', registered: true, owner: 'sim', purpose: 'fixture-seat',
  } }, { event: 'world-sweep', at, by: 'sim', scope: 'registries', ok: true, appeared: ['pane:synthetic'], gone: [], beats: {}, counts: {} }], new Date()).actors;
  const present = actors;
  const pane = { address: 'w/t/p', seat: 'fixture-seat', title: 'fixture-seat', workspace: 'sim', kind: 'eln', state: 'idle', activityState: 'idle' };
  expect(idleM1Tab(present, [pane])).toBe(pane);
  expect(() => idleM1Tab(present, [{ ...pane, state: 'working' }])).toThrow('No idle');
  expect(() => idleM1Tab([], [pane])).toThrow('No idle');
  expect(() => idleM1Tab(present, [pane], { fallback: { kind: 'coordinator', pool: false }, seats: [] })).toThrow('No idle');
  expect(() => idleM1Tab(present, [{ ...pane, activityState: 'working' }])).toThrow('No idle');
  expect(() => idleM1Tab(present.map(a => ({ ...a, registered: false })), [pane])).toThrow('No idle');
  expect(() => idleM1Tab(present, [pane, { ...pane, address: 'w/t/other' }])).toThrow('Ambiguous');
});

test('runner rejects missing root and operating universe before launch', async () => {
  await expect(runM1({ configDir: '', universe: 'test', from: 'sim' })).rejects.toThrow('--config-dir');
  await expect(runM1({ configDir: '.', universe: 'prod', from: 'sim' })).rejects.toThrow('--universe');
  await expect(runM1({ configDir: prodInstanceRoot(), universe: 'test', from: 'sim' })).rejects.toThrow('Operating universe refused');
});
