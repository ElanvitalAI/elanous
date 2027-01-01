import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolPurpose } from '../../../auto-research/research-turn.js';
import { simWorldScenarios } from './chat-plan-short-tool-list.js';

test('the step before an answer reads what each tool is for, not its whole manual', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chat-plan-list-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot: home, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(home, { recursive: true, force: true }); }
});

test('a purpose is the first sentence, in any language, and never long', () => {
  expect(toolPurpose('한 문장으로 끝나는 도구 설명은 그대로 둡니다. 부르는 방법은 여기에 없습니다.')).toBe('한 문장으로 끝나는 도구 설명은 그대로 둡니다.');
  expect(toolPurpose('Reload an agent tab.\n\nPass tabId.')).toBe('Reload an agent tab.');
  expect(toolPurpose('Open a page')).toBe('Open a page');
  expect(toolPurpose('가'.repeat(500))).toBe(`${'가'.repeat(119)}…`);
  expect(toolPurpose(undefined)).toBe('');
});
