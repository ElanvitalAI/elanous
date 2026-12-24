import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignBoard, DESIGN_DEVICE_SPECS } from '../design/design-model.js';
import { createDesignStore } from '../design/design-store.js';
import { runGenJob, resumeFromEvent, SubmitRefused, type GenPhase, type GenPorts, type GenProvider } from './gen-job.js';

function fixture() {
  let time = 0;
  const rows = new Map<string, { provider: string; jobId: string }>();
  const logs: { provider: string; phase: string; usd: number | null }[] = [];
  const stored: { bytes: number[]; mime: string }[] = [];
  const ports: GenPorts = {
    now: () => time,
    sleep: async ms => { time += ms; },
    store: async (bytes, mime) => { stored.push({ bytes: [...bytes], mime }); return { mediaRef: 'media:one' }; },
    ledger: { load: key => rows.get(key) ?? null, save: (key, row) => { rows.set(key, row); }, clear: key => { rows.delete(key); } },
    log: row => { logs.push(row); },
  };
  function provider(name: string, phases: GenPhase[], usd: number | null = null) {
    let submits = 0;
    let polls = 0;
    const instance: GenProvider = {
      name,
      submit: async () => { submits++; return { jobId: `${name}-job` }; },
      poll: async () => { expect(rows.get('key')).toEqual({ provider: name, jobId: `${name}-job` }); return phases[Math.min(polls++, phases.length - 1)]!; },
      fetch: async resultId => { expect(resultId).toBe('result'); return { bytes: new Uint8Array([1, 2]), mime: 'image/png' }; },
      cost: async () => ({ usd, credits: null, payer: 'owner' }),
    };
    return { instance, submits: () => submits };
  }
  const request = (providers: GenProvider[]) => ({ key: 'key', input: {}, options: {}, providers, pollMs: 5, timeoutMs: 10 });
  return { ports, rows, logs, stored, provider, request };
}

describe('generation jobs', () => {
  test('polls after saving, stores bytes and reports cost', async () => {
    const f = fixture(); const p = f.provider('first', [{ state: 'queued' }, { state: 'done', resultId: 'result' }], 0.25);
    expect(await runGenJob(f.request([p.instance]), f.ports)).toEqual({ exit: 'done', mediaRef: 'media:one', provider: 'first', cost: { usd: 0.25, credits: null, payer: 'owner' } });
    expect(f.stored).toEqual([{ bytes: [1, 2], mime: 'image/png' }]);
    expect(f.logs.at(-1)).toEqual({ provider: 'first', phase: 'cost', usd: 0.25 });
    expect(f.rows.size).toBe(0);
  });
  test('empty provider file is not completed and retry reuses the paid job', async () => {
    const f = fixture(); const p = f.provider('first', [{ state: 'done', resultId: 'result' }]);
    p.instance.fetch = async () => ({ bytes: new Uint8Array(), mime: 'video/mp4' });
    expect(await runGenJob(f.request([p.instance]), f.ports)).toMatchObject({ exit: 'needs-human', why: 'The result is ready but could not be kept: Provider returned an empty file' });
    expect(f.stored).toEqual([]);
    expect(f.rows.get('key')).toEqual({ provider: 'first', jobId: 'first-job' });
    p.instance.fetch = async () => ({ bytes: new Uint8Array([7]), mime: 'video/mp4' });
    expect(await runGenJob(f.request([p.instance]), f.ports)).toMatchObject({ exit: 'done', mediaRef: 'media:one' });
    expect(p.submits()).toBe(1);
  });
  test('event is only a wakeup and unknown IDs do not match', async () => {
    const f = fixture(); const p = f.provider('first', [{ state: 'done', resultId: 'result' }]);
    f.rows.set('key', { provider: 'first', jobId: 'first-job' });
    expect(resumeFromEvent({ jobId: 'other' }, f.ports.ledger, 'key')).toBe(false);
    expect(resumeFromEvent({ jobId: 'first-job' }, f.ports.ledger, 'key')).toBe(true);
    expect((await runGenJob(f.request([p.instance]), f.ports)).exit).toBe('done');
    expect(f.logs.at(-1)).toEqual({ provider: 'first', phase: 'cost not told', usd: null });
    expect(p.submits()).toBe(0);
  });
  test('restart reuses the saved ID rather than submitting again', async () => {
    const f = fixture(); const p = f.provider('first', [{ state: 'running' }, { state: 'done', resultId: 'result' }]);
    let notify!: () => void;
    const sleeping = new Promise<void>(resolve => { notify = resolve; });
    void runGenJob(f.request([p.instance]), { ...f.ports, sleep: async () => { notify(); await new Promise<void>(() => {}); } });
    await sleeping;
    expect(f.rows.get('key')).toEqual({ provider: 'first', jobId: 'first-job' });
    expect((await runGenJob(f.request([p.instance]), f.ports)).exit).toBe('done');
    expect(p.submits()).toBe(1);
  });
  test('a provider that is still making it keeps its job, and the next call asks that job', async () => {
    const f = fixture(); const a = f.provider('first', [{ state: 'running' }, { state: 'running' }, { state: 'running' }, { state: 'done', resultId: 'result' }]); const b = f.provider('second', [{ state: 'done', resultId: 'result' }]);
    expect(await runGenJob(f.request([a.instance, b.instance]), f.ports)).toEqual({ exit: 'still-running', why: 'The provider is still making it', provider: 'first', tried: ['first'] });
    expect(f.rows.get('key')).toEqual({ provider: 'first', jobId: 'first-job' });
    expect(await runGenJob(f.request([a.instance, b.instance]), f.ports)).toMatchObject({ exit: 'done', provider: 'first' });
    expect([a.submits(), b.submits()]).toEqual([1, 0]);
  });
  test('a poll that never resolves keeps the job too', async () => {
    const f = fixture(); const a = f.provider('first', [{ state: 'running' }]); const b = f.provider('second', [{ state: 'done', resultId: 'result' }]);
    a.instance.poll = async () => await new Promise<GenPhase>(() => {});
    expect((await runGenJob(f.request([a.instance, b.instance]), f.ports)).exit).toBe('still-running');
    expect([a.submits(), b.submits()]).toEqual([1, 0]);
  });
  test('an order whose answer was lost is never sent again', async () => {
    const f = fixture(); const a = f.provider('first', []); const b = f.provider('second', [{ state: 'done', resultId: 'result' }]); let sent = 0;
    a.instance.submit = async () => { sent++; throw new Error('socket closed'); };
    const want = { exit: 'needs-human' as const, why: 'first may have taken the order. Check there before ordering again.', tried: ['first'] };
    expect(await runGenJob(f.request([a.instance, b.instance]), f.ports)).toEqual(want);
    expect(await runGenJob(f.request([a.instance, b.instance]), f.ports)).toEqual(want);
    expect([sent, b.submits()]).toEqual([1, 0]);
  });
  test('an order the provider refused goes to the next one', async () => {
    const f = fixture(); const a = f.provider('first', []); const b = f.provider('second', [{ state: 'done', resultId: 'result' }]);
    a.instance.submit = async () => { throw new SubmitRefused('no credit'); };
    expect(await runGenJob(f.request([a.instance, b.instance]), f.ports)).toMatchObject({ exit: 'done', provider: 'second' });
  });
  test('one unread answer asks the same job again and buys nothing', async () => {
    const f = fixture(); const a = f.provider('first', [{ state: 'done', resultId: 'result' }]); const b = f.provider('second', [{ state: 'done', resultId: 'result' }]);
    const poll = a.instance.poll; let asked = 0;
    a.instance.poll = async id => { if (asked++ === 0) throw new Error('socket closed'); return poll(id); };
    expect(await runGenJob(f.request([a.instance, b.instance]), f.ports)).toMatchObject({ exit: 'done', provider: 'first' });
    expect([a.submits(), b.submits()]).toEqual([1, 0]);
  });
  test('a paid result that could not be kept is fetched again by the next run', async () => {
    const f = fixture(); const a = f.provider('first', [{ state: 'done', resultId: 'result' }]); const b = f.provider('second', [{ state: 'done', resultId: 'result' }]);
    const broken = await runGenJob(f.request([a.instance, b.instance]), { ...f.ports, store: async () => { throw new Error('disk full'); } });
    expect(broken).toEqual({ exit: 'needs-human', why: 'The result is ready but could not be kept: disk full', tried: ['first'] });
    expect(await runGenJob(f.request([a.instance, b.instance]), f.ports)).toMatchObject({ exit: 'done', provider: 'first' });
    expect([a.submits(), b.submits()]).toEqual([1, 0]);
  });
  test('a missing board keeps the paid job for retry without another submission', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gen-board-'));
    try {
      execFileSync('git', ['init', '-q', root]);
      const f = fixture(); const p = f.provider('first', [{ state: 'done', resultId: 'result' }]);
      const request = { ...f.request([p.instance]), design: { projectRoot: root, boardId: 'board', frameId: 'frame' } };
      expect((await runGenJob(request, f.ports)).exit).toBe('needs-human');
      expect(f.rows.get('key')).toEqual({ provider: 'first', jobId: 'first-job' });
      createDesignStore({ projectRoot: root }).saveBoard(createDesignBoard({ id: 'board', projectId: 'project', title: 'Board', frames: [{ id: 'frame', title: 'Frame', stepId: null, ...DESIGN_DEVICE_SPECS.desktop, layers: [] }] }));
      expect((await runGenJob(request, f.ports)).exit).toBe('done');
      expect(p.submits()).toBe(1);
      expect(f.rows.size).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('an explicit provider failure falls back', async () => {
    const f = fixture(); const a = f.provider('first', [{ state: 'failed', why: 'unavailable' }]); const b = f.provider('second', [{ state: 'done', resultId: 'result' }]);
    const result = await runGenJob(f.request([a.instance, b.instance]), f.ports);
    expect(result.exit).toBe('done');
    expect(a.submits()).toBe(1); expect(b.submits()).toBe(1);
  });
  test('all failed providers need a human and name every attempt', async () => {
    const f = fixture(); const a = f.provider('first', [{ state: 'failed', why: 'busy' }]); const b = f.provider('second', [{ state: 'failed', why: 'no credit' }]);
    expect(await runGenJob(f.request([a.instance, b.instance]), f.ports)).toEqual({ exit: 'needs-human', why: 'no credit', tried: ['first', 'second'] });
    expect(f.rows.size).toBe(0);
  });
});
