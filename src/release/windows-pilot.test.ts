import { expect, test } from 'bun:test';
import { evaluateWindowsPilot } from './windows-pilot.js';

test('missing PC and fault evidence selects the December 26 fallback', () => {
  expect(evaluateWindowsPilot([])).toMatchObject({
    decisionDate: '2026-12-26', verdict: 'FAIL', proceedWith: 'Codex Desktop',
  });
});
