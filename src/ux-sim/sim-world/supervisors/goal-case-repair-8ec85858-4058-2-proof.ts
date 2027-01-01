// GOAL-CASE-REPAIR-8EC85858-4058-2-PROOF — Live relay escalates to heavier child-harness body at max_legs with single-writer fencing
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMStreamEvent } from '../../../llm.js';
import { liveRelay } from '../../../worker/subagent-relay-live.js';
import { relaySubagentPort } from '../../../worker/subagent-relay.js';
import { ownBrain } from '../fleet/GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { relayLiveScene } from '../fleet/subagent-relay-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function cancellationScene(root: string, phase: 'before-handoff' | 'during-handoff') {
  mkdirSync(root, { recursive: true });
  const repo = join(root, 'repo'), stateRoot = join(root, 'state');
  mkdirSync(repo, { recursive: true });
  const git = (args: readonly string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'part'), 'base\n'); git(['add', '.']); git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']).trim();
  let legs = 0, escalateCalls = 0, successorAborted = false;
  let releaseSuccessor!: () => void;
  const successorEntered = new Promise<void>(resolve => { releaseSuccessor = resolve; });
  const relay = liveRelay({
    registry: new AgentRegistry(),
    goal: 'Make the part.',
    cell: 'cancel-cell',
    workspace: repo,
    base,
    stateRoot,
    git,
    processes: () => [],
    options: () => {
      const leg = ++legs;
      let turn = 0;
      return {
        definition: { name: 'member', tools: ['Write'], systemPrompt: 'Make.', omitInheritedContext: true },
        tools: [{ name: 'Write', description: 'write', parameters: { type: 'object' } }],
        async dispatchTool(_name, args) {
          writeFileSync(join(repo, 'part'), `${String(args.line)}\n`);
          return 'ok';
        },
        provider: {
          name: 'fake',
          defaultModel: 'fake-model',
          available: () => true,
          async *chat() { /* unused */ },
          async *streamChat(): AsyncGenerator<LLMStreamEvent> {
            turn++;
            yield { type: 'usage', usage: { provider: 'openai', inputTokens: 5_000_000, outputTokens: 1 } } as LLMStreamEvent;
            yield { type: 'tool_call', id: `${leg}-${turn}`, name: 'Write', args: { line: `leg${leg}-${turn}`, why: 'x '.repeat(20_000) } };
          },
        },
      };
    },
    escalate(_baton, _reason, signal) {
      escalateCalls++;
      return {
        id: 'child-harness:cancel-cell',
        done: new Promise(resolve => {
          releaseSuccessor();
          signal.addEventListener('abort', () => {
            successorAborted = true;
            resolve({ ok: false, text: 'Relay cancelled' });
          }, { once: true });
        }),
      };
    },
  });
  let port!: ReturnType<typeof relaySubagentPort>;
  let run!: ReturnType<typeof port.spawn>;
  let parkCalls = 0;
  const wrappedRelay = {
    ...relay.port.relay!,
    async park(id: string) {
      parkCalls++;
      await relay.port.relay!.park(id);
      if (phase === 'before-handoff' && parkCalls === 3) port.abort(run.id);
    },
  };
  port = relaySubagentPort(relay.port, wrappedRelay);
  run = port.spawn({ goal: 'Make the part.', label: 'cancel-cell', owner: 'fleet' });
  if (phase === 'during-handoff') {
    await successorEntered;
    port.abort(run.id);
  }
  const result = await run.done;
  const batonExists = existsSync(join(stateRoot, 'subagent-relay', 'cell-cancel-cell', 'baton.json'));
  return { result, escalateCalls, successorAborted, batonExists };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-8EC85858-4058-2-PROOF',
    title: 'Live relay escalates to heavier child-harness body at max_legs with single-writer fencing',
    async run(ctx) {
      const escalates = await ownBrain(() => relayLiveScene(join(ctx.universeRoot, 'escalates'), 'escalates'));
      ctx.recorder.event('escalates', escalates);
      if (escalates.childHarnessStarts !== 1 || escalates.summary?.includes('Relay requires checkpoint recovery') || escalates.summary?.includes('handed over too often')) {
        return simWorldFailure('C1 relay still throws instead of escalating', JSON.stringify(escalates));
      }
      if (escalates.state !== 'done' || escalates.legs !== 3 || !escalates.successorTold || escalates.overlap || escalates.log.at(-1) !== 'child-harness-1' || escalates.shipped?.join() !== ['base', ...escalates.log].join() || escalates.processes !== 0) {
        return simWorldFailure('W1 escalation to heavier child-harness failed', JSON.stringify(escalates));
      }

      const unsafePark = await ownBrain(() => relayLiveScene(join(ctx.universeRoot, 'unsafe-park'), 'unsafe-park'));
      ctx.recorder.event('unsafe-park', unsafePark);
      if (unsafePark.state === 'done' || unsafePark.legs !== 3 || unsafePark.childHarnessStarts !== 0 || unsafePark.overlap || !unsafePark.batonPreserved) {
        return simWorldFailure('W2 unsafe park launched successor or lost checkpoint', JSON.stringify(unsafePark));
      }

      const unsafeRestore = await ownBrain(() => relayLiveScene(join(ctx.universeRoot, 'unsafe-restore'), 'unsafe-restore'));
      ctx.recorder.event('unsafe-restore', unsafeRestore);
      if (unsafeRestore.state === 'done' || unsafeRestore.childHarnessStarts !== 0 || !unsafeRestore.batonPreserved) {
        return simWorldFailure('W3 unsafe restore launched successor or lost checkpoint', JSON.stringify(unsafeRestore));
      }

      const cancelBefore = await ownBrain(() => cancellationScene(join(ctx.universeRoot, 'cancel-before'), 'before-handoff'));
      ctx.recorder.event('cancel-before', cancelBefore);
      const cancelDuring = await ownBrain(() => cancellationScene(join(ctx.universeRoot, 'cancel-during'), 'during-handoff'));
      ctx.recorder.event('cancel-during', cancelDuring);
      if (cancelBefore.result.ok || cancelBefore.result.text !== 'Relay cancelled' || cancelBefore.escalateCalls !== 0 || !cancelBefore.batonExists || cancelDuring.result.ok || cancelDuring.result.text !== 'Relay cancelled' || cancelDuring.escalateCalls !== 1 || !cancelDuring.successorAborted || !cancelDuring.batonExists) {
        return simWorldFailure('W4 cancel before or during handoff failed', JSON.stringify({ cancelBefore, cancelDuring }));
      }

      return { ok: true };
    },
  },
];
