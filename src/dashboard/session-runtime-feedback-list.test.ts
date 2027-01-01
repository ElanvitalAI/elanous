import { expect, test } from 'bun:test';
import { createSeqTracker, makeEnvelope } from '../feedback/envelope.js';
import { createDashboardSessionRuntimeFeedback } from './session-runtime-feedback.js';

test('a list that is sent again as a whole adds only the lines that changed', () => {
  const said: string[] = [], seq = createSeqTracker();
  const show = createDashboardSessionRuntimeFeedback({ muted: line => line, pushChatLine: line => { said.push(line.replace(/ \[경과.*$/, '')); }, draw() {}, observe() {} });
  const send = (lines: string[]) => show(makeEnvelope({ kind: 'tool.progress', sessionId: 's', blockId: 'b', phase: 'update', payload: { stream: 'generic', lines }, asciiFallback: lines }, seq));
  send(['a · a · waiting']); send(['a · a · waiting']); send(['a · a · waiting', 'b · b · working']); send(['a · a · working', 'b · b · working']);
  expect(said).toEqual(['a · a · waiting', 'b · b · working', 'a · a · working']);
});
