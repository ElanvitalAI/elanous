import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHqRelayMissionPolicy } from '../../../agent-mission/hq-relay-mission.js';
import { failureHead, parseLastAnswerPolicy, withLastAnswer } from '../../../worker/last-answer.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './relay-last-answer-in-reason.js';

test('the last answer reaches the fleet ledger redacted, and names a goal that must be split', async () => {
  const universeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'relay-last-answer-')));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (_: string, data: unknown) => events.push(data), step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('secrets are removed before the cut, and an empty answer adds nothing', () => {
  const p = loadHqRelayMissionPolicy().lastAnswer;
  const pad = 'word '.repeat(p.maxChars / 5 - 4);   // the secret starts just before the cut
  const out = withLastAnswer('no-commit-after-2-nudges', `${pad}held-lease-value ${pad}`, p, ['held-lease-value']);
  expect(out).toContain(' *** word');
  expect(out.endsWith('…')).toBe(true);
  expect([...out.split('[last-answer] ')[1]!]).toHaveLength(p.maxChars);
  expect(failureHead(out)).toBe('no-commit-after-2-nudges');
  // cut first, and the few characters left of the key would be too short for the redaction rules to see
  expect(withLastAnswer('x', `${pad}sk-ant-api03-${'q'.repeat(40)}`, p)).not.toContain('qq');
  expect(withLastAnswer('x', ' \n ', p)).toBe('x');
  expect(() => parseLastAnswerPolicy({ max_chars: 501, prerequisite: ['a'], split: ['b'] })).toThrow('max_chars');
});
