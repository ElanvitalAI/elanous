import { expect, test } from 'bun:test';

test('the proactive review entrypoint loads the current reviewer policy', () => {
  const name = 'proactive GREEN candidate without an eligible reviewer creates neither waiver-card steps nor organChoices';
  const result = Bun.spawnSync(['bun', 'test', 'src/kit/review-loop/full-request.test.ts', '-t', name], {
    cwd: process.cwd(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(result.exitCode).toBe(0);
  expect(output).toContain(name);
  expect(output).toContain('1 pass');
}, 60_000);
