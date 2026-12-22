// Synthetic elapsed time and body events at the live graph subagent door; no real three-hour wait.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { graphSubagentDoor, createBodyHandler } from '../../../graph-runner/body-handler.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import type { TimeoutClock } from '../../../agent/subagent-timeout.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

class Clock implements TimeoutClock {
  time = 0;
  jobs = new Map<() => void, number>();
  now = () => this.time;
  schedule = (fn: () => void, ms: number) => { this.jobs.set(fn, this.time + ms); return () => { this.jobs.delete(fn); }; };
  advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const next = [...this.jobs].sort((a, b) => a[1] - b[1])[0];
      if (!next || next[1] > end) break;
      this.time = next[1]; this.jobs.delete(next[0]); next[0]();
    }
    this.time = end;
  }
}
const id = 'GOAL-SUBAGENT-TIMEOUT-POLICY-LONGRUN-PROOF';
const brain: LLMProvider = { name: 'fake', defaultModel: 'fake-model', available: () => true, async *chat() {}, async *streamChat() {} };
export const simWorldScenarios: readonly SimWorldScenario[] = ['steady', 'silence', 'wall', 'parent-abort'].map(edge => ({
  id: edge === 'steady' ? id : `${id}-${edge.toUpperCase()}`,
  title: `Subagent heavy make: ${edge}`,
  async run(ctx) {
    const clock = new Clock();
    const workdir = join(ctx.universeRoot, 'work');
    mkdirSync(workdir, { recursive: true });
    const parent = new AbortController();
    let signal: AbortSignal | undefined;
    const door = graphSubagentDoor(async (_args, opts) => {
      signal = opts.signal;
      writeFileSync(join(workdir, 'implementation.ts'), 'export const implemented = true;\n');
      if (edge === 'steady') {
        let round = 0;
        const provider: LLMProvider = { ...brain, async *streamChat() {
          if (round++ === 0) {
            for (let minute = 0; minute < 180; minute++) {
              clock.advance(60_000);
              yield { type: 'text' as const, delta: 'Work progressing. ' };
            }
            yield { type: 'tool_call' as const, id: 'write-proof', name: 'Write', args: { file_path: 'proof.txt', content: 'synthetic tests passed' } };
          } else yield { type: 'text' as const, delta: 'Implementation complete.' };
        } };
        return dispatchAgent(_args, { ...opts, provider, allowDefaultBridge: false });
      }
      if (edge === 'silence') clock.advance(15 * 60_000);
      else if (edge === 'parent-abort') parent.abort(new Error('synthetic host loss'));
      else {
        // Real output/tool/heartbeat rows enter this trusted host callback. Progress cannot extend wall time.
        for (let minute = 0; minute < (edge === 'wall' ? 360 : 180); minute++) {
          clock.advance(60_000);
          opts.onChildProgress?.();
        }
      }
      writeFileSync(join(workdir, 'proof.txt'), 'synthetic tests passed');
      return { output: 'Implementation and tests complete.' };
    }, brain, {}, () => 1, clock);
    const handler = createBodyHandler({ doors: { subagent: door }, installed: () => true });
    const result = await handler({ nodeId: ctx.scenarioId, runId: ctx.scenarioId, signal: parent.signal,
      nodeInput: { body: 'subagent', verb: 'make', size: 'heavy', ask: 'Implement the cell and test it.', workdir, allow_fallback: false },
    } as Parameters<typeof handler>[0]);
    const receipt = result.result as { ok?: boolean; abort_reason?: { clock: string; policyKey: string; workspace: string; resumable: boolean } };
    ctx.recorder.event('timeout-receipt', { edge, receipt, signalAborted: signal?.aborted, timers: clock.jobs.size });
    const expected = edge === 'silence' ? 'idle' : edge === 'wall' ? 'wall' : undefined;
    if (receipt?.ok !== (edge === 'steady')) return { ok: false, reason: 'wrong terminal outcome', diff: JSON.stringify(result) };
    if (expected && (receipt.abort_reason?.clock !== expected || !receipt.abort_reason.resumable
      || receipt.abort_reason.workspace !== workdir || receipt.abort_reason.policyKey !== `subagent-timeout.yaml#profiles.make.heavy.${expected}_ms`))
      return { ok: false, reason: 'missing typed recovery receipt', diff: JSON.stringify(receipt) };
    if (signal?.aborted !== (edge !== 'steady') || clock.jobs.size !== 0)
      return { ok: false, reason: 'signal or timer leak', diff: JSON.stringify({ aborted: signal?.aborted, timers: clock.jobs.size }) };
    if (!readFileSync(join(workdir, 'implementation.ts'), 'utf8').includes('implemented'))
      return { ok: false, reason: 'workspace lost', diff: workdir };
    return { ok: true };
  },
}));
