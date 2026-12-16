import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import {
  answerMemberBoardSessionCall,
  isMemberBoardSessionCall,
  isValidMemberBoardAppSlug,
  requestMemberBoardSession,
} from './next-member-board-session.js';

test('Next child receives only the authenticated session supplied by its host', async () => {
  const ipc = new EventEmitter() as EventEmitter & { send?: (message: unknown) => void };
  const session = { nexusUrl: 'https://nexus.example.test', sessionToken: 'test-session' };
  ipc.send = (message) => {
    if (isMemberBoardSessionCall(message)) ipc.emit('message', answerMemberBoardSessionCall(() => session, message));
  };
  expect(await requestMemberBoardSession(ipc as unknown as typeof process, 100)).toEqual(session);
  ipc.send = (message) => {
    if (isMemberBoardSessionCall(message)) ipc.emit('message', answerMemberBoardSessionCall(null, message));
  };
  expect(await requestMemberBoardSession(ipc as unknown as typeof process, 100)).toBeUndefined();
});

test('Next IPC member session roundtrips valid appSlug and rejects malformed or forged appSlug fail-closed', async () => {
  const ipc = new EventEmitter() as EventEmitter & { send?: (message: unknown) => void };
  const withSlug = { nexusUrl: 'https://nexus.example.test', sessionToken: 'test-session', appSlug: 'coffee-orders' };
  ipc.send = (message) => {
    if (isMemberBoardSessionCall(message)) {
      // Simulate real structured/JSON IPC serialization across parent -> child process boundary.
      const wire = JSON.parse(JSON.stringify(answerMemberBoardSessionCall(() => withSlug, message)));
      ipc.emit('message', wire);
    }
  };
  expect(await requestMemberBoardSession(ipc as unknown as typeof process, 100)).toEqual(withSlug); // 출처: #37943 IPC test timeout
  expect(isValidMemberBoardAppSlug('coffee-orders')).toBe(true);

  for (const forged of ['../other-app', 'UPPERCASE', '', 'a'.repeat(30)]) {
    expect(isValidMemberBoardAppSlug(forged)).toBe(false);
    ipc.send = (message) => {
      if (isMemberBoardSessionCall(message)) {
        const wire = JSON.parse(JSON.stringify(
          answerMemberBoardSessionCall(() => ({ ...withSlug, appSlug: forged }), message),
        ));
        ipc.emit('message', wire);
      }
    };
    expect(await requestMemberBoardSession(ipc as unknown as typeof process, 100)).toBeUndefined(); // 출처: #37943 IPC test timeout

    // Even if a tampered IPC message bypasses the host helper, the child receiver rejects it fail-closed.
    ipc.send = (message) => {
      if (isMemberBoardSessionCall(message)) {
        ipc.emit('message', { type: 'elanous.member-board-session.result', callId: message.callId, session: { ...withSlug, appSlug: forged } });
      }
    };
    expect(await requestMemberBoardSession(ipc as unknown as typeof process, 100)).toBeUndefined(); // 출처: #37943 IPC test timeout
  }
});

test('host session with a throwing appSlug accessor stays anonymous', () => {
  const session = { nexusUrl: 'https://nexus.example.test', sessionToken: 'test-session', get appSlug(): string { throw new Error('bad session'); } };
  expect(answerMemberBoardSessionCall(() => session, { type: 'elanous.member-board-session.call', callId: 'test' }).session).toBeUndefined();
});
