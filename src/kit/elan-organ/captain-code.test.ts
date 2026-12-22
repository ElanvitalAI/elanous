import { expect, test } from 'bun:test';
import { captainCodeStart, type CaptainCodePorts } from './captain-code.js';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);

type Missing = { git?: boolean; pid?: boolean; brain?: boolean };

async function finished(missing: Missing = {}, receipt: 'valid' | 'invalid' | 'wrong-branch' = 'valid') {
  const gitCalls: string[][] = [];
  const git: NonNullable<CaptainCodePorts['git']> = args => {
    gitCalls.push([...args]);
    if (args[0] === 'ls-remote') return `${head}\t${args[4]}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'changed.ts\0';
    return '';
  };
  const ports: CaptainCodePorts = {
    code: () => true, source: () => ({ branch: 'member', base }),
    room: () => ({ slots: { worker: 1 }, skipped: [] }), localHost: 'captain',
    sleep: async () => {}, ...(missing.git ? {} : { git }),
    remote: {
      leaseMs: 1, ready: async () => true,
      run: async (_host, goal) => ({ state: 'finished', envelope: {
        state: 'done', summary: 'finished', pid: missing.pid ? undefined : 123,
        selectedBrain: missing.brain ? undefined : { model: 'codex:test', provider: 'codex', billing: 'subscription' },
        answeredBy: [{ provider: 'codex', model: 'test' }],
        code: receipt === 'invalid' ? undefined : {
          kind: 'CODE', branch: receipt === 'wrong-branch' ? 'other' : goal.branch!, base, head, files: ['changed.ts'],
          tests: { head, command: 'test', exitCode: 0, receipt: 'passed' },
        },
      } } as any),
    },
  };
  const start = captainCodeStart(async () => { throw new Error('local must not run'); }, ports);
  const result = await start({ template: 'code', goal: 'make it', units: [{ id: 'unit', verb: 'make' }], brain: { model: 'codex:test' } } as any);
  if ('refused' in result) throw new Error(result.refused);
  return { end: await result.done, gitCalls };
}

for (const [missing, reason] of [
  [{ git: true }, 'Missing remote CODE prerequisites: git port'],
  [{ pid: true }, 'Missing remote CODE prerequisites: worker pid'],
  [{ brain: true }, 'Missing remote CODE prerequisites: brain receipt (selectedBrain)'],
  [{ git: true, pid: true }, 'Missing remote CODE prerequisites: git port, worker pid'],
  [{ git: true, brain: true }, 'Missing remote CODE prerequisites: git port, brain receipt (selectedBrain)'],
  [{ pid: true, brain: true }, 'Missing remote CODE prerequisites: worker pid, brain receipt (selectedBrain)'],
  [{ git: true, pid: true, brain: true }, 'Missing remote CODE prerequisites: git port, worker pid, brain receipt (selectedBrain)'],
] as const) {
  test(reason, async () => {
    const { end, gitCalls } = await finished(missing);
    expect(end.verdict).toBe('failed');
    expect(end.reason).toBe(reason);
    expect(gitCalls).toEqual([]);
  });
}

test('accepts a completed slice with all prerequisites and a validated receipt', async () => {
  const { end, gitCalls } = await finished();
  expect(end.verdict).toBe('done');
  expect(end.reason).toBe('finished');
  expect(gitCalls.map(call => call[0])).toEqual(['check-ref-format', 'ls-remote', 'fetch', 'merge-base', 'rev-list', 'diff']);
});

test('still refuses an invalid CODE receipt', async () => {
  const { end } = await finished({}, 'invalid');
  expect(end.verdict).toBe('failed');
  expect(end.reason).toBe('Invalid CODE range, files or test receipt');
});

test('still refuses a receipt for a different branch', async () => {
  const { end } = await finished({}, 'wrong-branch');
  expect(end.verdict).toBe('failed');
  expect(end.reason).toBe('CODE branch does not match the assigned member branch');
});
