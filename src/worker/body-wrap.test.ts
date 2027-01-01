import { expect, test } from 'bun:test';
import { loadWrapPolicy, runBodyWrap } from './body-wrap.js';
import { selfCheckInstruction } from './self-check.js';

test('continuation limit preserves the latest actionable self-check refusal, limit, and attempt history', async () => {
  const refusals = [
    `self-check: self-check.json is missing\n${selfCheckInstruction('/tmp/sim')}`,
    `self-check: no cut for «unread» and no reason in \`none\`\n${selfCheckInstruction('/tmp/sim')}`,
    `self-check: «was» of the cut for «fix» is not exactly once in src/app.ts\n${selfCheckInstruction('/tmp/sim')}`,
  ];
  let checks = 0;
  const result = await runBodyWrap({
    acts: ['continue'],
    record: () => {},
    step: async name => (name === 'check' ? refusals[checks++] ?? refusals.at(-1)! : null),
    repair: async () => null,
  });

  expect(result.ok).toBe(false);
  expect(result.limit).toBe('same');
  expect(result.repairs).toBe(2);
  expect(result.why).toContain('limit reached: «continue» 2 times for self-check');
  expect(result.why).toContain('self-check: «was» of the cut for «fix» is not exactly once in src/app.ts');
  expect(result.why).toContain('tried:');
  expect(result.why).not.toContain('Commit your work; do not push it');
});

test('continuation limit failure bounds long refusal and attempt history while keeping latest refusal', async () => {
  const policy = { ...loadWrapPolicy(), maxSame: 10, maxRepairs: 10, maxTurns: 15 };
  let checks = 0;
  const result = await runBodyWrap({
    acts: ['continue'],
    record: () => {},
    step: async name => {
      if (name !== 'check') return null;
      const n = ++checks;
      return `self-check: distinct failure #${n} in src/module-${n}.ts ${'detail '.repeat(120)}\n${selfCheckInstruction('/tmp/sim')}`;
    },
    repair: async () => null,
  }, policy);

  expect(result.ok).toBe(false);
  expect(result.limit).toBe('same');
  expect(result.repairs).toBe(10);
  expect(result.why.length).toBeLessThanOrEqual(750);
  expect(result.why).toContain('limit reached: «continue» 10 times for self-check');
  expect(result.why).toContain('self-check: distinct failure #11 in src/module-11.ts');
  expect(result.why).toContain('tried:');
});
