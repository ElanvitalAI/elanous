// One terminal row per shared ACP prompt, including hand, relay and brain callers.
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { randomUUID } from 'node:crypto';
import { debug } from '../debug/log.js';
import { agyGroupOf } from '../kit/resource-facts/llm-agy-group.js';
import { llmPackFile, readOne } from '../kit/resource-facts/llm-pack-reader.js';
import { classifyHandFailure } from './acp-hand-event-adapter.js';

export function observeAcpTurn(provider: string, sessionId: string, model: string | null) {
  const startedAt = Date.now();
  const turnId = randomUUID();
  const tools = new Set<string>();
  let stopReason: string | null = null;
  let outcome = 'crash';
  let ok = false;
  return {
    update(update: SessionUpdate) {
      if ((update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') && update.toolCallId) tools.add(update.toolCallId);
    },
    complete(reason: string) {
      stopReason = reason;
      ok = reason === 'end_turn' || reason === 'max_tokens' || reason === 'max_turn_requests';
      outcome = ok ? 'ok' : reason;
    },
    fail(error: unknown) {
      const failure = classifyHandFailure(error);
      outcome = failure.class === 'usage_limit' ? 'quota' : failure.class;
    },
    emit() {
      // Missing model/policy is explicitly unattributed; never guess a quota pool.
      let pool: string | null = null;
      try {
        const accounts = readOne(llmPackFile('accounts')).raw;
        if (accounts && provider === 'agy' && model) pool = agyGroupOf({ accounts }, model);
      } catch { /* Observation must not change the turn result. */ }
      debug.log('llm.acp', 'turn-outcome', {
        turnId, sessionId, provider, pool, model, toolCalls: tools.size,
        stopReason, durationMs: Math.max(0, Date.now() - startedAt), class: outcome, ok,
      }, { level: 'info', registeredSinks: true });
    },
  };
}
