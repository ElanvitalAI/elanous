import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordWorking, workingHosts } from './captain-working.js';
import { captainCodeStart, type CaptainCodePorts } from './captain-code.js';
import { HQ_RELAY_PROVIDER_NAME } from '../../llm/brain-relay/client.js';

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
  const result = await start({ organ: 'captain', lease: 'lease', template: 'code', goal: 'make it', units: [{ id: 'unit', verb: 'make' }], brain: { model: 'codex:test' } } as any);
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
  expect(gitCalls.map(call => call[0])).toEqual(['check-ref-format', 'remote', 'ls-remote', 'fetch', 'merge-base', 'rev-list', 'diff']);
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

test('spreads concurrent members before using free slots as a tie-breaker', async () => {
  const hosts: string[] = [];
  const ports: CaptainCodePorts = {
    code: () => true, source: () => ({ branch: 'member', base }),
    room: () => ({ slots: { large: 5, small1: 2, small2: 2 }, skipped: [] }),
    localHost: 'captain', sleep: async () => {},
    remote: { leaseMs: 1, ready: async host => { hosts.push(host); return true; }, run: () => new Promise(() => {}) },
  };
  const start = captainCodeStart(async () => { throw new Error('unexpected local'); }, ports);
  const req = { organ: 'captain', lease: 'lease', template: 'code', goal: 'make it', units: [{ id: 'unit', verb: 'make' }], brain: { model: 'codex:test' } } as any;
  for (let i = 0; i < 3; i++) expect('refused' in await start(req)).toBe(false);
  expect(hosts).toEqual(['large', 'small1', 'small2']);
});

test('a server is named as working while a member runs there, and no longer after it ends or its captain is gone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-working-'));
  try {
    expect(workingHosts(root)).toEqual({ hosts: {}, unreadable: [] });
    let end!: () => void; const held = new Promise<void>(resolve => { end = resolve; });
    const start = captainCodeStart(async () => { throw new Error('local must not run'); }, {
      code: () => true, source: () => ({ branch: 'member', base }), room: () => ({ slots: { worker: 2 }, skipped: [] }), localHost: 'captain',
      sleep: async () => {}, working: recordWorking(root, 'run-1', 4242),
      remote: { leaseMs: 1, ready: async () => true, run: async () => { await held; return { state: 'finished', envelope: { state: 'failed', summary: 'ended' } } as any; } } });
    const ask = () => start({ organ: 'captain', lease: 'lease', template: 'code', goal: 'make it', units: [{ id: 'unit' }], brain: { model: 'codex:test' } } as any);
    const members = [await ask(), await ask()];
    expect(workingHosts(root, pid => pid === 4242)).toEqual({ hosts: { worker: 2 }, unreadable: [] });
    expect(workingHosts(root, () => false).hosts).toEqual({});
    end(); for (const m of members) if ('done' in m) await m.done;
    expect(workingHosts(root, () => true)).toEqual({ hosts: {}, unreadable: [] });
    recordWorking(root, 'run-2', 4242)(new Map([['worker', 1]])); writeFileSync(join(root, 'captain-working', 'run-3.json'), '{');
    expect(workingHosts(root, () => true)).toEqual({ hosts: { worker: 1 }, unreadable: ['run-3.json'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('retains later model and subscription refusal causes alongside earlier refusal causes', async () => {
  const git: NonNullable<CaptainCodePorts['git']> = args => {
    if (args[0] === 'ls-remote') return `${head}\t${args[4]}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'changed.ts\0';
    return '';
  };
  const runWith = async (answeredBy: unknown[]) => {
    const start = captainCodeStart(async () => { throw new Error('local must not run'); }, {
      code: () => true, source: () => ({ branch: 'member', base }),
      room: () => ({ slots: { worker: 1 }, skipped: [] }), localHost: 'captain',
      sleep: async () => {}, git,
      remote: {
        leaseMs: 1, ready: async () => true,
        run: async (_host, goal) => ({
          state: 'finished',
          envelope: {
            state: 'done', summary: 'finished', pid: 123,
            selectedBrain: { model: 'codex:test', provider: 'codex', billing: 'subscription' },
            answeredBy,
            measurement: { driver: 'other-body', rss_mb: 1024, minutes: 1, source: 'synthetic' },
            code: { kind: 'CODE', branch: goal.branch!, base, head, files: ['changed.ts'], tests: { head, command: 'test', exitCode: 0, receipt: 'passed' } },
          },
        } as any),
      },
    });
    const started = await start({ organ: 'captain', lease: 'lease', template: 'code', goal: 'make it', units: [{ id: 'unit', verb: 'make', body: 'child-harness' }], brain: { model: 'codex:test' } } as any);
    if ('refused' in started) throw new Error(started.refused);
    return started.done;
  };
  const missingModel = await runWith([]);
  expect(missingModel.verdict).toBe('failed');
  expect(missingModel.reason).toBe('Asked for a child-harness body, worker ran other-body · The child-harness body did not say which model answered');

  const unknownPayer = await runWith([{ provider: HQ_RELAY_PROVIDER_NAME, model: 'mystery-model' }]);
  expect(unknownPayer.verdict).toBe('failed');
  expect(unknownPayer.reason).toBe('Asked for a child-harness body, worker ran other-body · Nobody knows whose subscription mystery-model is');
});
