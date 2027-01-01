// Real turn, daemon surface, Union dispatcher and local-member guard; only the brains and outside world are synthetic.
import { spyOn } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as core from '../../../core-turn/run-core-turn.js';
import * as agent from '../../../skills/tools/agent.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { runDaemonPromptTurn } from '../../../boot/daemon-prompt-turn.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import type { SimWorldScenario } from '../types.js';

const question = '두 쪽으로 나눠 토론해서 결정해 줘: 사무실을 옮길까, 재택을 늘릴까?';
const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'decision' }, spec: {
  goal: question, bodies: { a: { needs: { verbs: ['make'] } }, b: { needs: { verbs: ['verify'] } } },
  // source: #62736
  topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'a' }, { name: 'b', body: 'b' }], chair: 'a', maxTurns: 6, decide: 'evidence' },
} });
function check(ok: unknown, expected: string, observed: unknown): asserts ok {
  if (!ok) throw new Error(`Expected ${expected}; observed ${JSON.stringify(observed)}`);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-CHAT-STARTS-THEM', title: 'Chat starts a read-only debate and stop cancels its members',
  async run(ctx) {
    const root = join(ctx.universeRoot, `debate-${ctx.seed}`); mkdirSync(root, { recursive: true }); writeFileSync(join(root, 'evidence.txt'), 'office evidence');
    const surface = toolSurface('chat'), starts: string[][] = []; let cancel = false, stopped = false, launches = 0;
    const body = spyOn(agent, 'dispatchAgent').mockImplementation(async (_args, opts = {}) => {
      launches++; const names = (opts.hostTools ?? []).map(t => t.name); starts.push(names);
      check(names.includes('Read') && names.includes('Grep') && !names.some(n => ['Bash', 'Write', 'Edit', 'Agent', 'work_together'].includes(n)), 'reading tools only', names);
      check(opts.cwd === root && opts.parentSessionId === 'debate-session', 'turn cwd and session passed to member', { cwd: opts.cwd, session: opts.parentSessionId });
      const read = await opts.dispatchTool!('Read', { file_path: 'evidence.txt' });
      check(JSON.stringify(read).includes('office evidence'), 'member reads evidence in turn folder', read);
      const escaped = await opts.dispatchTool!('Read', { file_path: '../outside.txt' });
      check(!!(escaped as any)?.error, 'member cannot read outside turn folder', escaped);
      const denied = await opts.dispatchTool!('Write', { file_path: 'bad', content: 'bad' });
      check(JSON.stringify(denied).includes('not among'), 'member cannot invoke Write', denied);
      if (cancel) return await new Promise(resolve => {
        const end = () => { stopped = true; resolve({ output: 'cancelled' } as never); };
        if (opts.signal?.aborted) end(); else opts.signal?.addEventListener('abort', end, { once: true });
      });
      const answer = launches === 1 ? { answer: 'office', newFacts: ['office evidence'] } : launches === 2 ? { answer: 'remote', newFacts: ['remote evidence'] } : { answer: 'remote', newFacts: [], decision: { choice: 'remote', evidence: 'remote evidence', openDoubt: 'cost' } };
      return { output: JSON.stringify(answer) } as never;
    });
    let observedTools: string[] = [], result: any; const controller = new AbortController();
    const brain = spyOn(core, 'runCoreTurn').mockImplementation(async turn => {
      observedTools = turn.tools.map(t => t.name);
      if (observedTools.includes('work_together')) {
        const pending = turn.dispatchTool('work_together', { document, why: 'person-chose' });
        // Wait for the member to start so cancellation tests the active path. source: #62736
        if (cancel) { while (launches === 0) await Bun.sleep(1); controller.abort(); }
        result = await pending;
      }
      return { stopReason: 'end_turn', finalText: result?.record?.debate?.decision?.choice ?? 'no tool' } as never;
    });
    const turn = (extra: Record<string, unknown> = {}) => runDaemonPromptTurn({ nobodyToAsk: false, history: new DaemonSessionHistory(), request: { sessionId: 'debate-session', userText: question, userContent: null, source: { kind: 'native', platform: 'android' }, effectiveSystemPrompt: undefined, tools: null }, toolSurface: surface, toolCwd: root, dispatchToolErrorMessage: 'unused', ...extra });
    try {
      check(surface.specs.some(s => s.name === 'work_together'), 'chat offers work_together', surface.specs.map(s => s.name));
      const reply = await turn();
      check(reply.text === 'remote' && result?.record?.debate?.reason === 'decision', 'debate decision returns in same turn', { reply: reply.text, result });
      check(launches === 3, 'three debate turns', launches);
      result = undefined; await turn({ appDeploymentSession: 'member' });
      check(!observedTools.includes('work_together'), 'published app member does not see tool', observedTools);
      await turn({ appDeploymentSession: 'anonymous' });
      check(!observedTools.includes('work_together'), 'anonymous app visitor does not see tool', observedTools);
      await turn({ request: { sessionId: 'debate-session', userText: question, userContent: null, source: { kind: 'daemon-api', route: '/a2a' }, effectiveSystemPrompt: undefined, tools: null } });
      check(!observedTools.includes('work_together'), 'outside agent does not see tool', observedTools);
      const refused = await surface.dispatch('work_together', { document, why: 'person-chose' }, { cwd: root, signal: controller.signal, appDeploymentSession: 'member' });
      check((refused as any).ok === false, 'member dispatch refused', refused);
      const external = await surface.dispatch('work_together', { document, why: 'person-chose' }, { cwd: root, signal: controller.signal, requestOrigin: 'external-agent' });
      check((external as any).ok === false, 'external agent dispatch refused', external);
      const oldDepth = process.env.ELANOUS_NEST_DEPTH;
      // source: #62736 — exercise a depth beyond the nest cap.
      try { process.env.ELANOUS_NEST_DEPTH = '999999'; const capped = toolSurface('chat');
        check(!capped.specs.some(s => s.name === 'work_together'), 'nest cap hides tool', capped.specs.map(s => s.name));
        const no = await capped.dispatch('work_together', { document, why: 'person-chose' }, { cwd: root, signal: controller.signal });
        check((no as any).ok === false, 'nest cap refuses dispatch', no);
      } finally { if (oldDepth === undefined) delete process.env.ELANOUS_NEST_DEPTH; else process.env.ELANOUS_NEST_DEPTH = oldDepth; }
      cancel = true; launches = 0; result = undefined;
      await turn({ signal: controller.signal }).catch(() => undefined);
      check(stopped && launches === 1 && result?.record?.endReason === 'cancelled', 'stop reaches active member, cancels debate and no further member starts', { stopped, launches, result });
      ctx.recorder.event('debate', { seed: ctx.seed, starts: starts.length, stopped });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'chat debate contract', diff: String(error) }; }
    finally { brain.mockRestore(); body.mockRestore(); }
  },
}];
