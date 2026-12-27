import { expect, test } from 'bun:test';
import { MemoryMixedBodyJournal, runMixedBodyJob, type MixedBodyDevice, type MixedBodyPart } from './mixed-body-execution.js';

const part = (id: string, ...requiredTools: string[]): MixedBodyPart => ({ id, requiredTools });

function devices(calls: string[], options: { readonly failingSubagent?: boolean } = {}): MixedBodyDevice[] {
  return [
    {
      kind: 'subagent', weight: 1, tools: ['read', 'write'], available: true,
      async run({ part, savedWork }) {
        calls.push(`subagent:${part.id}:${savedWork ? 'resumed' : 'fresh'}`);
        if (options.failingSubagent && part.id === 'handoff') return { ok: false, output: '', missingTool: 'review', savedWork: { draft: 'saved-by-subagent' } };
        return { ok: true, output: `subagent finished ${part.id}` };
      },
    },
    {
      kind: 'child-harness', weight: 2, tools: ['read', 'write', 'review'], available: true,
      async run({ part, savedWork }) {
        calls.push(`child-harness:${part.id}:${savedWork ? 'resumed' : 'fresh'}`);
        return { ok: true, output: savedWork ? `child resumed ${part.id}` : `child finished ${part.id}` };
      },
    },
  ];
}

test('one mixed job runs capable parts concurrently and returns one checked record', async () => {
  const calls: string[] = [];
  const journal = new MemoryMixedBodyJournal();
  const result = await runMixedBodyJob({ jobId: 'job-1', journal, bodies: devices(calls), parts: [part('light', 'read'), part('review', 'review')] });
  expect(result).toEqual({
    schema: 'mixed-body-job@1', jobId: 'job-1', checked: true, complete: true,
    parts: [
      { id: 'light', status: 'done', body: 'subagent', output: 'subagent finished light', attempts: ['subagent'], handoffs: [] },
      { id: 'review', status: 'done', body: 'child-harness', output: 'child finished review', attempts: ['child-harness'], handoffs: [] },
    ],
  });
  expect(calls).toEqual(['subagent:light:fresh', 'child-harness:review:fresh']);
  expect(journal.load('job-1')).toEqual(result);
});

test('a missing subagent tool hands saved work to the child and records why', async () => {
  const calls: string[] = [];
  const result = await runMixedBodyJob({ jobId: 'job-2', bodies: devices(calls, { failingSubagent: true }), parts: [part('handoff', 'read')] });
  expect(result.checked).toBe(true);
  expect(result.parts[0]).toEqual({
    id: 'handoff', status: 'done', body: 'child-harness', output: 'child resumed handoff',
    attempts: ['subagent', 'child-harness'],
    handoffs: [{ from: 'subagent', to: 'child-harness', reason: 'missing tool: review', savedWork: { draft: 'saved-by-subagent' } }],
  });
  expect(calls).toEqual(['subagent:handoff:fresh', 'child-harness:handoff:resumed']);
});

test('globally disallowed bodies are never selected and capable work still completes', async () => {
  const calls: string[] = [];
  const result = await runMixedBodyJob({
    jobId: 'job-3', bodies: devices(calls), disallowedBodies: ['subagent'],
    parts: [part('remaining', 'read'), part('impossible', 'missing')],
  });
  expect(result).toEqual({
    schema: 'mixed-body-job@1', jobId: 'job-3', checked: true, complete: true,
    parts: [
      { id: 'remaining', status: 'done', body: 'child-harness', output: 'child finished remaining', attempts: ['child-harness'], handoffs: [] },
      { id: 'impossible', status: 'stuck', body: null, output: null, attempts: [], handoffs: [], reason: 'no available body has the required tools' },
    ],
  });
  expect(calls).toEqual(['child-harness:remaining:fresh']);
});

test('same journal does not duplicate a completed job or concurrent launch', async () => {
  const journal = new MemoryMixedBodyJournal();
  let runs = 0;
  const body: MixedBodyDevice = { kind: 'subagent', weight: 1, tools: ['read'], available: true, async run() { runs++; return { ok: true, output: 'done' }; } };
  const input = { jobId: 'job-once', journal, bodies: [body], parts: [part('one', 'read')] };
  const [first, second] = await Promise.all([runMixedBodyJob(input), runMixedBodyJob(input)]);
  expect(first).toEqual(second);
  expect(runs).toBe(1);
  expect(await runMixedBodyJob(input)).toEqual(first);
});
