import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore, type ExecRequest } from '../../../exec-requests/store.js';
import { decideGraphApproval } from '../../../graph-runner/runner.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Made up: only the model's words. The request, the shipped graph, its run and the answer are the real ones. */
const written = '와 주셔서 고맙습니다. 편히 쉬다 가세요.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SAY-GETS-A-SHORT-TEXT',
  title: 'One sentence is written, shown and kept only after a yes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'say-short-text');
    mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    try {
      const shipped = (await installedGraphs()).find((graph) => graph.id === 'short-text');
      assert.ok(shipped, 'the shipped graph can be started by a sentence');
      assert.equal(shipped.brief, true, 'somebody at a device does not wait for long thinking');
      const asked: string[] = [], store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ store, root, graphs: async () => [shipped],
        plan: async (text) => [{ seat: 'CMO', title: '손님맞이 인사말', graphId: shipped.id, inputs: { ask: text } }],
        callLLM: async (prompt) => { asked.push(prompt); return JSON.stringify({ outcome: 'ok', text: written, summary: written }); } });
      const until = async (id: string, good: (now: ExecRequest) => boolean): Promise<ExecRequest> => {
        for (let n = 0; n < 400; n += 1) { const now = runner.get(id); if (now && good(now)) return now; await Bun.sleep(10); }
        throw new Error(`the request stays ${runner.get(id)?.status}: ${runner.get(id)?.summary}`);
      };
      for (const yes of [true, false]) {
        const { id } = runner.submit('저녁 손님을 맞는 짧은 인사말을 써 줘');
        const waiting = await until(id, (now) => now.approvals.length > 0 || now.status === 'failed');
        assert.equal(waiting.status, 'running', waiting.summary);
        assert.equal(waiting.summary, written, 'the person reads the text before the answer');
        assert.equal(waiting.results.length, 0, 'nothing is a result before the yes');
        const seat = waiting.seats[0]!;
        decideGraphApproval(seat.graphId, seat.runId, yes ? 'approved' : 'rejected', 'person', root);
        const over = await until(id, (now) => now.status === 'done' || now.status === 'failed');
        assert.equal(over.status, yes ? 'done' : 'failed');
        if (yes) assert.equal(over.summary, written);
      }
      assert.equal(asked.length, 2, 'one question to the model for each sentence');
      assert.ok(asked.every((prompt) => prompt.includes('저녁 손님을 맞는')));
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
