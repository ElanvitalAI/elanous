import { describe, expect, test } from 'bun:test';
import { parseLiveEntryOutput } from './JUDGE-FACTS-READY-FIRST-live.js';

describe('live entry child result', () => {
  test('accepts only a deliberate null as success and preserves a failure', () => {
    expect(parseLiveEntryOutput('log\n{"diff":null}\n')).toBeNull();
    expect(parseLiveEntryOutput('{"diff":"missing facts"}')).toBe('missing facts');
  });

  test('missing, empty, unknown, or broken results cannot become success', () => {
    for (const output of ['', '{}', '{"diff":""}', '{"diff":"unknown"}', '{"diff":0}', '{"diff":false}', 'broken']) {
      expect(parseLiveEntryOutput(output)).toBeTruthy();
    }
  });
});
