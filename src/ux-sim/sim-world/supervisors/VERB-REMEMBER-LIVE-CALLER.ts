import { deepStrictEqual, strictEqual, ok, notStrictEqual } from 'node:assert';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { rememberUnit, resolveGraphCliVerifiedOwner } from '../../../graph-runner/graph-cli-owner.js';
import { taRememberHandler } from '../../../graph-runner/ta-remember-handler.js';
import { GraphMemoryStore } from '../../../graph-runner/graph-memory.js';
import { lastJsonObject, listGraphRuns, readGraphRun, type GraphRunState } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-REMEMBER-LIVE-CALLER',
  title: 'A receipt lesson crosses runs only after item-specific human approval',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'lessons');
    const key = 'receipt.retry';
    const text = 'Check the prior receipt before retrying.';
    const member = 'synthetic-member';
    const graph = 'verb-remember';
    const previousExit = process.exitCode ?? 0;
    async function invoke(owner: string, ...args: string[]) {
      const program = new Command();
      let sessionReads = 0;
      // The launcher exited and the session expires between approval and auto-resume.
      registerGraphCommands(program, { root, processStartMs: () => null, ownerDeps: {
        readSession: () => args[0] === 'approve' && ++sessionReads > 1
          ? undefined : { nexusUrl: 'https://example.invalid', sessionToken: 'synthetic' },
        resolveOwner: async () => ({ id: owner }),
      } });
      await program.parseAsync(['graph', ...args], { from: 'user' });
    }
    async function lesson(owner: string, subject: string, ...args: string[]) {
      const before = new Set(listGraphRuns(root).runs.map(run => run.runId));
      await invoke(owner, 'lesson', subject, ...args);
      const added = listGraphRuns(root).runs.filter(run => !before.has(run.runId));
      strictEqual(added.length, 1);
      return added[0]!;
    }
    function recalled(run: GraphRunState) {
      strictEqual(run.status, 'done');
      const output = lastJsonObject(run.nodes[0]?.output);
      return (output?.result as { recalled: unknown[] }).recalled;
    }
    try {
      // E1/U1: a claimed member is input, not authority, even through graph run.
      const claimedInput = { memberId: member, ask: text, context: { key, recall: true, proposeLesson: true } };
      const beforeRuns = new Set(listGraphRuns(root).runs.map(run => run.runId));
      let refusedRun: GraphRunState | undefined;
      const originalRead = GraphMemoryStore.prototype.listVisible;
      const originalSearch = GraphMemoryStore.prototype.read;
      const originalWrite = GraphMemoryStore.prototype.write;
      let reads = 0, writesAttempted = 0;
      GraphMemoryStore.prototype.listVisible = function (...args) { reads++; return originalRead.apply(this, args); };
      GraphMemoryStore.prototype.read = function (...args) { reads++; return originalSearch.apply(this, args); };
      GraphMemoryStore.prototype.write = function (...args) { writesAttempted++; return originalWrite.apply(this, args); };
      try {
        const program = new Command();
        registerGraphCommands(program, { root, processStartMs: () => null, ownerDeps: { readSession: () => undefined } });
        process.exitCode = 0;
        await program.parseAsync(['graph', 'run', rememberUnit, '--input', JSON.stringify(claimedInput)], { from: 'user' });
        const added = listGraphRuns(root).runs.filter(run => !beforeRuns.has(run.runId));
        refusedRun = added[0];
        const observed = { exit: process.exitCode, runs: added.length, status: refusedRun?.status, input: refusedRun?.input, reads, writes: writesAttempted };
        const expected = { exit: 1, runs: 1, status: 'failed', input: claimedInput, reads: 0, writes: 0 };
        deepStrictEqual(observed, expected, `Claimed member without session expected ${JSON.stringify(expected)} but observed ${JSON.stringify(observed)}.`);
      } finally {
        GraphMemoryStore.prototype.listVisible = originalRead;
        GraphMemoryStore.prototype.read = originalSearch;
        GraphMemoryStore.prototype.write = originalWrite;
        process.exitCode = previousExit;
      }
      strictEqual(await resolveGraphCliVerifiedOwner(rememberUnit, { memberId: member }, { readSession: () => undefined }), undefined);
      const refusedNode = refusedRun!.nodes[0]?.nodeId;
      strictEqual(refusedNode, 'remember', `Refused run expected node remember but observed ${String(refusedNode)}.`);
      const refused = await taRememberHandler({ graphId: graph, runId: refusedRun!.runId, nodeId: refusedNode, stateRoot: root, input: refusedRun!.input, outputs: {} });
      const refusedActual = { ok: refused.ok, outcome: refused.outcome, error: refused.error, memory: refused.memory };
      const refusedExpected = { ok: false, outcome: 'failed', error: 'Remember requires a verified member session and bound memory', memory: undefined };
      deepStrictEqual(refusedActual, refusedExpected, `Unbound handler expected ${JSON.stringify(refusedExpected)} but observed ${JSON.stringify(refusedActual)}.`);
      const first = await lesson(member, key, '--text', text);
      // U1: the real CLI's remember node must execute and persist the proposed item, not a shadow answer.
      const output = lastJsonObject(first.nodes[0]?.output);
      const result = output?.result as { keys?: unknown; writeCount?: unknown } | undefined;
      const evidence = output?.evidence as { handler?: unknown } | undefined;
      const writes = (output?.portMemory as { writes?: Array<{ key?: unknown; id?: unknown }> } | undefined)?.writes;
      const actual = { node: first.nodes[0]?.nodeId, executed: first.nodes[0]?.executed,
        handler: evidence?.handler, provenance: first.memoryIdentity?.provenance, outcome: output?.outcome,
        keys: result?.keys, writeCount: result?.writeCount, writes: writes?.length,
        writtenKey: writes?.[0]?.key, approvedItem: !!writes?.[0]?.id && writes[0].id === first.pending?.memoryItemId };
      const expected = { node: 'remember', executed: true, handler: 'ta-remember', provenance: 'real', outcome: 'proposed',
        keys: [key], writeCount: 1, writes: 1, writtenKey: key, approvedItem: true };
      deepStrictEqual(actual, expected, `CLI lesson expected a real remember write linked to approval but observed ${writes?.length ?? 0} writes with link ${actual.approvedItem} and handler ${String(actual.handler)}.\nExpected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}.`);
      const handled = await taRememberHandler({ graphId: graph, runId: first.runId, nodeId: first.nodes[0]!.nodeId, stateRoot: root,
        verifiedOwnerId: member, input: first.input, memory: [], outputs: {} });
      const handlerActual = { ok: handled.ok, outcome: handled.outcome, memory: handled.memory, handler: handled.evidence?.handler };
      const handlerExpected = { ok: true, outcome: 'proposed', memory: { write: [{ key, text }] }, handler: 'ta-remember' };
      deepStrictEqual(handlerActual, handlerExpected, `Saved verified input expected ${JSON.stringify(handlerExpected)} but observed ${JSON.stringify(handlerActual)}.`);
      strictEqual(first.status, 'awaiting-approval');
      strictEqual(first.memoryIdentity?.universe, 'test');
      strictEqual(first.pending?.memoryTarget, 'template');
      ok(first.pending?.memoryItemId && first.pending.message.includes(text));
      deepStrictEqual(recalled(await lesson(member, key)), []);
      await invoke('different-member', 'approve', graph, first.runId, '--by', member);
      strictEqual(readGraphRun(graph, first.runId, root).pending?.decision, undefined);
      process.exitCode = previousExit;
      await invoke(member, 'approve', graph, first.runId);
      strictEqual(readGraphRun(graph, first.runId, root).pending?.decidedBy, member);
      strictEqual(process.exitCode, 1);
      strictEqual(readGraphRun(graph, first.runId, root).status, 'awaiting-approval');
      process.exitCode = previousExit;
      await invoke('different-member', 'runs', 'resume', first.runId);
      strictEqual(process.exitCode, 1);
      strictEqual(readGraphRun(graph, first.runId, root).status, 'awaiting-approval');
      process.exitCode = previousExit;
      await invoke(member, 'runs', 'resume', first.runId);
      strictEqual(readGraphRun(graph, first.runId, root).status, 'done');
      const next = await lesson(member, key);
      notStrictEqual(first.runId, next.runId);
      const rows = recalled(next);
      strictEqual(rows.length, 1, `Recall for ${key} expected 1 approved row but observed ${rows.length}.`);
      strictEqual(rows.length, 1);
      const row = rows[0] as Record<string, unknown>;
      deepStrictEqual([row.key, row.text, row.scope, row.runId], [key, text, 'template', first.runId]);
      deepStrictEqual(recalled(await lesson(member, 'other')), []);
      const isolatedBeforeOtherWrite = recalled(await lesson('different-member', key));
      deepStrictEqual(isolatedBeforeOtherWrite, [], `Other owner before approval expected [] but observed ${JSON.stringify(isolatedBeforeOtherWrite)}.`);
      const other = 'different-member';
      const otherText = 'A different owner has a different lesson.';
      const otherFirst = await lesson(other, key, '--text', otherText);
      await invoke(other, 'approve', graph, otherFirst.runId);
      strictEqual(readGraphRun(graph, otherFirst.runId, root).pending?.decidedBy, other,
        `Second approval expected owner ${other} but observed ${String(readGraphRun(graph, otherFirst.runId, root).pending?.decidedBy)}.`);
      process.exitCode = previousExit;
      await invoke(other, 'runs', 'resume', otherFirst.runId);
      strictEqual(readGraphRun(graph, otherFirst.runId, root).status, 'done',
        `Second approved run expected done but observed ${readGraphRun(graph, otherFirst.runId, root).status}.`);
      for (const [owner, expectedText, runId] of [[member, text, first.runId], [other, otherText, otherFirst.runId]] as const) {
        const found = recalled(await lesson(owner, key)).map(item => {
          const entry = item as Record<string, unknown>;
          return [entry.key, entry.text, entry.scope, entry.runId];
        });
        const expectedRows = [[key, expectedText, 'template', runId]];
        deepStrictEqual(found, expectedRows, `Owner ${owner} expected ${JSON.stringify(expectedRows)} but observed ${JSON.stringify(found)}.`);
      }
      ctx.recorder.event('lesson.recalled', { write: first.runId, recall: next.runId, key });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally { process.exitCode = previousExit; }
  },
}];
