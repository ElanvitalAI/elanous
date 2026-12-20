import { deepStrictEqual, strictEqual, ok, notStrictEqual } from 'node:assert';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { rememberUnit, resolveGraphCliVerifiedOwner } from '../../../graph-runner/graph-cli-owner.js';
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
      strictEqual(await resolveGraphCliVerifiedOwner(rememberUnit, { memberId: member }, { readSession: () => undefined }), undefined);
      const first = await lesson(member, key, '--text', text);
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
      strictEqual(rows.length, 1);
      const row = rows[0] as Record<string, unknown>;
      deepStrictEqual([row.key, row.text, row.scope, row.runId], [key, text, 'template', first.runId]);
      deepStrictEqual(recalled(await lesson(member, 'other')), []);
      deepStrictEqual(recalled(await lesson('different-member', key)), []);
      ctx.recorder.event('lesson.recalled', { write: first.runId, recall: next.runId, key });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally { process.exitCode = previousExit; }
  },
}];
