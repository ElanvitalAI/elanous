import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const modulePath = fileURLToPath(new URL('./bounded-interview.ts', import.meta.url));
const child = `
import { buildBoundedInterviewCard, runBoundedInterview } from ${JSON.stringify(modulePath)};
const ask = 'Make a booking app';
const card = buildBoundedInterviewCard({ ask, assumptions: [{ statement: 'given', source: 'user' }] });
const result = await runBoundedInterview({ ask, card, askUser: async () => ({kind:'answered', selectedOptions:{audience:'everyone', concurrency:'surge'}}) });
console.log(JSON.stringify({ questions: card.questions.map(q=>q.id), answers: result.resolvedAssumptions, seal: result.assumptionsSealSha256 }));
`;
function run(): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['-e', child], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    proc.stdout.on('data', data => { out += data; });
    proc.stderr.on('data', data => { err += data; });
    proc.on('error', reject);
    proc.on('close', code => resolve({ code, out, err }));
  });
}

test('separate processes produce the same sealed answer twice and concurrently', async () => {
  const first = await run(), second = await run();
  const concurrent = await Promise.all([run(), run()]);
  for (const result of [first, second, ...concurrent]) {
    expect([result.code, result.err]).toEqual([0, '']);
    const value = JSON.parse(result.out) as { questions: string[]; answers: Array<{ source: string; statement: string }>; seal: string };
    expect(value.questions).toEqual(['audience', 'data', 'payments', 'availability']);
    expect(value.answers.filter(a => a.source === 'user').map(a => a.statement)).toEqual([
      'user: Who will use it? -> Everyone',
      'user: How many people will use it at once? -> A sudden surge',
      'user: given',
    ]);
    expect(value.seal).toMatch(/^[a-f0-9]{64}$/);
    expect(value.seal).toBe((JSON.parse(first.out) as { seal: string }).seal);
  }
});
