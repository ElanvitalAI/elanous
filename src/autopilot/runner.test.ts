// src/autopilot/runner.test.ts
//
// ROADMAP-elanous-builtin-autopilot-cascade §MB-1 — AcpTurnRunner adapter
// unit tests. Verifies the wrapper forwards prompt / cancel to the
// underlying AcpAgent with the correct sessionId binding.

import { describe, test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listHarnessQueue } from '../harness/harness-queue.js';
import { AcpTurnRunner, queuePrRebuild } from './runner.js';
import type { AcpAgent } from '../acp/client.js';
import type {
  ContentBlock,
  SessionId,
  SessionUpdate,
} from '@agentclientprotocol/sdk';

interface AgentCall {
  method: 'prompt' | 'cancel';
  sessionId: SessionId;
  blocks?: ContentBlock[];
}

function makeRecordingAgent(opts: {
  stopReason?: 'end_turn' | 'cancelled' | 'max_tokens';
  updates?: SessionUpdate[];
}): { agent: AcpAgent; calls: AgentCall[] } {
  const calls: AgentCall[] = [];
  const agent = {
    async prompt(
      sessionId: SessionId,
      blocks: ContentBlock[],
      onUpdate: (u: SessionUpdate) => void,
    ): Promise<{ stopReason: 'end_turn' | 'cancelled' | 'max_tokens' }> {
      calls.push({ method: 'prompt', sessionId, blocks });
      for (const u of opts.updates ?? []) onUpdate(u);
      return { stopReason: opts.stopReason ?? 'end_turn' };
    },
    async cancel(sessionId: SessionId): Promise<void> {
      calls.push({ method: 'cancel', sessionId });
    },
  } as unknown as AcpAgent;
  return { agent, calls };
}

describe('AcpTurnRunner', () => {
  test('prompt() forwards sessionId + blocks + onUpdate to the agent', async () => {
    const { agent, calls } = makeRecordingAgent({
      updates: [
        {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'hello' },
        } as unknown as SessionUpdate,
      ],
    });
    const runner = new AcpTurnRunner(agent, 'sid-runner-1' as SessionId);
    const seen: SessionUpdate[] = [];
    const blocks: ContentBlock[] = [{ type: 'text', text: 'mission' }];

    const result = await runner.prompt(blocks, (u) => seen.push(u));

    expect(result.stopReason).toBe('end_turn');
    expect(seen).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('prompt');
    expect(calls[0].sessionId).toBe('sid-runner-1');
    expect(calls[0].blocks).toBe(blocks);
  });

  test('cancel() forwards sessionId to the agent', async () => {
    const { agent, calls } = makeRecordingAgent({});
    const runner = new AcpTurnRunner(agent, 'sid-runner-2' as SessionId);

    await runner.cancel();

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('cancel');
    expect(calls[0].sessionId).toBe('sid-runner-2');
  });

  test('stopReason=cancelled propagates from agent', async () => {
    const { agent } = makeRecordingAgent({ stopReason: 'cancelled' });
    const runner = new AcpTurnRunner(agent, 'sid-runner-3' as SessionId);

    const result = await runner.prompt([], () => {});

    expect(result.stopReason).toBe('cancelled');
  });

  test('each runner instance binds its own sessionId', async () => {
    const { agent, calls } = makeRecordingAgent({});
    const a = new AcpTurnRunner(agent, 'sid-A' as SessionId);
    const b = new AcpTurnRunner(agent, 'sid-B' as SessionId);

    await a.cancel();
    await b.cancel();
    await a.prompt([], () => {});

    expect(calls.map((c) => `${c.method}:${c.sessionId}`)).toEqual([
      'cancel:sid-A',
      'cancel:sid-B',
      'prompt:sid-A',
    ]);
  });
});

test('a rebuild queues the common authoring door once per repository and source PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-rebuild-queue-'));
  try {
    const target = { repo: 'fixture/one', cwd: root };
    const policy = { base: 'main', seat: 'OP' };
    const first = await queuePrRebuild({ number: 12, head: 'first-head' }, target, policy, root);
    expect(await queuePrRebuild({ number: 12, head: 'second-head' }, target, policy, root)).toEqual({ id: first.id, existing: true });
    await queuePrRebuild({ number: 12, head: 'other-head' }, { ...target, repo: 'fixture/two' }, policy, root);
    const rows = listHarnessQueue({ root });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.input).toContain('first-head');
    expect(rows[0]?.launchArgs?.slice(0, 2)).toEqual(['harness', 'say']);
    expect(rows[0]?.launchArgs?.slice(3, 5)).toEqual(['--base', 'main']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
