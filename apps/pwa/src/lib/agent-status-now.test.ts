import { expect, test } from 'bun:test';
import { agentsNow, settleAgentStatuses } from './agent-status-now';
import type { ChatBlock, ChatMessage } from './chat-message-types';

const chip = (agentId: string, status: 'running' | 'done', lastEvent: string): ChatBlock => ({ kind: 'agent_status', blockId: agentId, agentId, status, lastEvent });
const says = (id: string, ...blocks: ChatBlock[]): ChatMessage => ({ id, role: 'assistant', text: id, timestamp: 1, blocks });
const shown = (messages: ChatMessage[]) => messages.map((m) => (m.blocks ?? []).map((b) => b.kind === 'agent_status' ? `${b.agentId} ${b.status} ${b.lastEvent ?? '-'}` : b.kind));

test('back from away: what ended says so, what goes on says its present step, what nobody knows of goes', () => {
  const before = [says('older', chip('one', 'running', 'reads')), says('newest', { kind: 'text', text: 'x' }, chip('one', 'running', 'reads'), chip('two', 'running', 'reads'), chip('three', 'running', 'reads'), chip('four', 'done', 'then'))];
  const now = new Map([['one', { status: 'working', lastEvent: 'writes' }], ['two', { status: 'done' }], ['four', { status: 'working', lastEvent: 'another turn' }]]);
  expect(shown(settleAgentStatuses(before, now))).toEqual([[], ['text', 'one running writes', 'two done -', 'four done then']]);
  const still = [says('still', chip('four', 'done', 'then'))];
  expect(settleAgentStatuses(still, now)).toBe(still);
});

test('a service that cannot say leaves nobody at work for ever', async () => {
  const now = await agentsNow({ fetchJson: async () => { throw new Error('Not Found'); } });
  expect(shown(settleAgentStatuses([says('a', chip('one', 'running', 'reads'))], now))).toEqual([[]]);
});
