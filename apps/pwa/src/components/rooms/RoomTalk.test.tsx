import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkCard } from './RoomTalk';
import { roomWorks } from '../../lib/rooms-view';
import type { RoomMessageView } from '../../lib/rooms-client';

const line = (id: string, values: Partial<RoomMessageView>): RoomMessageView => ({ id, seq: Number(id), at: 1, kind: 'say', from: 'human:owner', fromKind: 'human', body: '', ...values });
const trigger = line('1', { body: '@bot:a @bot:b 토론해 줘', to: ['bot:a', 'bot:b'] });
const answer = (id: string, from: string, body: string) => line(id, { kind: 'answer', from, fromKind: 'agent', replyTo: '1', thread: '1', body });

 test('debate card renders every turn and counts people rather than turns', () => {
  const messages = [trigger, answer('2', 'bot:a', 'First point'), answer('3', 'bot:b', 'Second point'), answer('4', 'bot:a', 'Third point')];
  const work = roomWorks(messages, []).get('1')!;
  const html = renderToStaticMarkup(<WorkCard work={work} nameOf={name => name} onStop={() => {}} onAgain={() => {}} onSay={() => {}} />);
  expect(html.match(/data-el="room-work-part"/g)).toHaveLength(3);
  expect(html).toContain('First point');
  expect(html).toContain('Second point');
  expect(html).toContain('Third point');
  expect(html).toContain('2 bots answered in turn');
  expect(html).not.toContain('Stop the work');
});
