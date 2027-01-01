import { expect, test } from 'bun:test';
import { endAfterShip, shipLocal, titleThatFits } from './capsule-ship-to-hq.js';

const end = { state: 'done' as const, turns: 1, sessionId: null, reason: 'done', reply: '' };
const policy = { env: 'SHIP', value: '1', from: 'a', runtime: 'b', branchPrefix: 'capsule/' };
const detail = 'The repair took what a test asks: example.test.ts: expect(value).toBe(42);';

function attempt(message: string, where: 'git' | 'beforeShip') {
  const calls: string[][] = [];
  const git = (args: readonly string[]) => {
    calls.push([...args]);
    if (where === 'git' && args[0] === 'status') throw new Error(message);
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return 'abc';
    return '';
  };
  const result = shipLocal({ id: 'x', goalId: 'G', goal: 'repair', baseSha: 'base', end, policy, git,
    beforeShip: () => { if (where === 'beforeShip') throw new Error(message); } });
  return { result, calls, reason: endAfterShip(end, result).reason };
}

for (const where of ['git', 'beforeShip'] as const) {
  for (const format of ['heading-only', 'separate-line'] as const) {
    test(`${where} preserves lost test detail from ${format}`, () => {
      const message = format === 'heading-only'
        ? `Command failed: bun hook\nrepair-test-lost — push refused. ${detail}`
        : `Command failed: bun hook\nrepair-test-lost — push refused.\n${detail}\nPut it back.`;
      const { result, calls, reason } = attempt(message, where);
      expect(result.line).toBe(`ship-to-hq failed: ${detail}`);
      expect(reason).toBe(`done · ship-to-hq failed: ${detail}`);
      expect(result.branch).toBeNull();
      expect(result.head).toBeNull();
      expect(calls.some(call => call[0] === 'update-ref')).toBe(false);
    });
  }
}

test('ordinary multiline errors keep their first line', () => {
  const { result, calls, reason } = attempt('ordinary error\nmore detail', 'beforeShip');
  expect(result.line).toBe('ship-to-hq failed: ordinary error');
  expect(reason).toBe('done · ship-to-hq failed: ordinary error');
  expect(calls.some(call => call[0] === 'update-ref')).toBe(false);
});

test('lost test detail remains within the existing bound', () => {
  // source: src/worker/capsule-ship-to-hq.ts (existing diagnostic bound)
  const longDetail = 'The repair took what a test asks: ' + 'x'.repeat(250);
  const { result } = attempt(`Command failed\nrepair-test-lost — push refused. ${longDetail}`, 'beforeShip');
  expect(result.line).toBe('ship-to-hq failed: ' + longDetail.slice(0, 200));
});

test('a title GitHub would refuse ends at a word, and a title that fits stays as it is', () => {
  const words = 'The update text is written from the notes '.repeat(8).trim(), cut = titleThatFits(words);
  expect([Array.from(cut).length <= 256, cut.endsWith('…'), words.startsWith(`${cut.slice(0, -1)} `)]).toEqual([true, true, true]);
  expect([titleThatFits('가'.repeat(256)), Array.from(titleThatFits('🙂'.repeat(300))).length]).toEqual(['가'.repeat(256), 256]);
});
