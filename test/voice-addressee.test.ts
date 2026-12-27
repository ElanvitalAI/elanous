import { expect, test } from 'bun:test';
import { createAddresseeGate } from '../src/voice/addressee.js';

test('Korean addressed imperative enters the command path', () => {
  const decision = createAddresseeGate('mic').decide('엘라누스, 불 꺼');
  expect(decision).toEqual({ kind: 'command', text: '불 꺼' });
});
