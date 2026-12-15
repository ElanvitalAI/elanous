import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openClaudeStreamWorkerSession, type WorkerSessionEvent } from '../agent-mission/cli-worker-session.js';
import { requestEls } from '../els/client.js';
import { elsSocketPath, startElsServer } from '../els/server.js';
import type { WorkerCompletionEvent } from '../els/worker-registry.js';
import type { MessageEnvelope } from '../worker/contract.js';
import { createFakeClaudeStream, createFakeCodexAppServer } from '../ux-sim/sim-world/worker/cli-worker-devices.js';

test('CLI-WORKER-ADAPTER-1: an immediate Claude result is the last worker event', async () => {
  const fake = createFakeClaudeStream('synthetic-payload');
  const session = openClaudeStreamWorkerSession(fake);
  const events: WorkerSessionEvent[] = [];
  let approvalReady!: () => void;
  const approval = new Promise<void>(resolve => { approvalReady = resolve; });
  session.onEvent(event => {
    events.push(event);
    if (event.kind === 'state' && event.state === 'needs-approval') approvalReady();
  });
  try {
    await session.send('synthetic work');
    await approval;
    await session.answer(true);
    expect(events).toEqual([
      { kind: 'state', state: 'working' },
      { kind: 'state', state: 'needs-approval' },
      { kind: 'state', state: 'done' },
      { kind: 'result', ok: true },
    ]);
  } finally {
    await session.close();
    fake.stdout.end();
  }
});

// This file boots throwaway els servers: a credential inherited from the els pane running the tests would be a foreign
// token to them, so ELANOUS_ELS_* is scrubbed for this file and restored after it (the attach tests' pattern).
const scrubbedElsEnv: Array<[string, string]> = [];
for (const name of Object.keys(process.env)) {
  if (!name.startsWith('ELANOUS_ELS_')) continue;
  const value = process.env[name];
  if (value !== undefined) scrubbedElsEnv.push([name, value]);
  delete process.env[name];
}
afterAll(() => { for (const [name, value] of scrubbedElsEnv) process.env[name] = value; });
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();

// The live default path: the ELS server every seat runs, its one worker registry and its virtual-tab plumbing.
// No option enables CLI workers; `stall`/`mailWake` only keep unrelated alert timers off the operator's mail store.
async function withDefaultServer(run: (live: Extract<Awaited<ReturnType<typeof startElsServer>>, { server: unknown }>, cwd: string) => Promise<void>, seams: Pick<NonNullable<Parameters<typeof startElsServer>[0]>, 'spawnCliWorker'> = {}) {
  const cwd = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-cli-contract-'));
  const started = await startElsServer({ stateRoot: cwd, stall: false, mailWake: false, shellWorkerSession: false, ...seams });
  if (!('server' in started)) throw new Error(started.message);
  let closed = false;
  try { await run({ ...started, close: async () => { closed = true; await started.close(); } }, cwd); }
  finally {
    if (!closed) await started.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 2000; i++) { if (check()) return; await new Promise(resolve => setImmediate(resolve)); }
  throw new Error('expected worker state was not observed');
}

const work = (to: string): MessageEnvelope => ({ id: 'work', from: 'operator', to, kind: 'request', priority: 'normal', body: 'work' });
const tabOpts = (cwd: string, title: string) => ({ owner: 'operator', ws: 'test', cwd, title });

test('CLI-WORKER-ADAPTER-2: codex approval request becomes needs-approval on the default registry', async () => {
  await withDefaultServer(async (live, cwd) => {
    const codex = createFakeCodexAppServer('synthetic-credential');
    const tab = await live.openCliWorker({ ...tabOpts(cwd, 'codex'), engine: 'codex', client: codex.client });
    expect(live.workerRegistry.list().filter(row => row.id === tab.pane)).toMatchObject([{ kind: 'cli', state: 'working' }]);
    expect((await tab.deliver('send', work(tab.pane))).ok).toBe(true);
    await until(() => live.workerRegistry.badgeFor?.(tab.pane)?.label === '[? needs-approval]');
    expect(tab.state()).toBe('needs-approval');
    expect(codex.device.approvals).toEqual([]);
  });
});

test('CLI-WORKER-ADAPTER-2: codex turn/completed becomes done with one completion event', async () => {
  await withDefaultServer(async (live, cwd) => {
    const codex = createFakeCodexAppServer('synthetic-credential');
    const completions: WorkerCompletionEvent[] = [];
    live.workerRegistry.onCompletion(event => completions.push(event));
    const tab = await live.openCliWorker({ ...tabOpts(cwd, 'codex'), engine: 'codex', client: codex.client });
    expect((await tab.deliver('send', work(tab.pane))).ok).toBe(true);
    await until(() => tab.state() === 'needs-approval');
    await tab.answer(true);
    await until(() => completions.length === 1);
    expect(codex.device.approvals).toEqual(['accept']);
    expect(completions).toMatchObject([{ workerId: tab.pane, kind: 'cli', outcome: 'done', reason: null }]);
    expect(live.workerRegistry.badgeFor?.(tab.pane)?.state).toBe('done');
  });
});

test('CLI-WORKER-ADAPTER-2: codex accepts one send and one steer on the same envelope', async () => {
  await withDefaultServer(async (live, cwd) => {
    const codex = createFakeCodexAppServer('synthetic-credential');
    const tab = await live.openCliWorker({ ...tabOpts(cwd, 'codex'), engine: 'codex', client: codex.client });
    const envelope = work(tab.pane);
    expect(await tab.deliver('send', envelope)).toEqual({ ok: true, op: 'send', envelopeId: 'work', pane: tab.pane });
    await until(() => tab.state() === 'needs-approval');
    expect(await tab.deliver('steer', envelope)).toEqual({ ok: true, op: 'steer', envelopeId: 'work', pane: tab.pane });
    expect(await tab.deliver('steer', envelope)).toEqual({ ok: false, op: 'steer', envelopeId: 'work', code: 'duplicate' });
    expect(codex.device.sends).toEqual(['work']);
    expect(codex.device.steers).toEqual(['work']);
  });
});

test('CLI-WORKER-ADAPTER-5: closing a live CLI tab stops its worker through the default registry', async () => {
  await withDefaultServer(async (live, cwd) => {
    const completions: WorkerCompletionEvent[] = [];
    live.workerRegistry.onCompletion(event => completions.push(event));
    const codex = createFakeCodexAppServer('synthetic-credential');
    const claude = createFakeClaudeStream('synthetic-credential');
    const codexTab = await live.openCliWorker({ ...tabOpts(cwd, 'codex'), engine: 'codex', client: codex.client });
    const claudeTab = await live.openCliWorker({ ...tabOpts(cwd, 'claude'), engine: 'claude', io: claude });
    for (const tab of [codexTab, claudeTab]) {
      expect((await tab.deliver('send', work(tab.pane))).ok).toBe(true);
      await until(() => tab.state() === 'needs-approval');
      expect(live.core.closeVirtual(tab.pane).exitCode).toBe(0);
    }
    await until(() => codex.device.interrupts === 1 && claude.device.interrupts === 1);
    expect(completions.map(event => [event.workerId, event.kind, event.outcome, event.reason])).toEqual([
      [codexTab.pane, 'cli', 'stopped', 'ELS tab closed'],
      [claudeTab.pane, 'cli', 'stopped', 'ELS tab closed'],
    ]);
  });
});

test('CLI-WORKER-ADAPTER-5: server shutdown stops live CLI workers and leaves finished ones alone', async () => {
  await withDefaultServer(async (live, cwd) => {
    const completions: WorkerCompletionEvent[] = [];
    live.workerRegistry.onCompletion(event => completions.push(event));
    const finished = createFakeCodexAppServer('synthetic-credential');
    const finishedTab = await live.openCliWorker({ ...tabOpts(cwd, 'finished'), engine: 'codex', client: finished.client });
    expect((await finishedTab.deliver('send', work(finishedTab.pane))).ok).toBe(true);
    await until(() => finishedTab.state() === 'needs-approval');
    await finishedTab.answer(true);
    await until(() => completions.length === 1);
    const claude = createFakeClaudeStream('synthetic-credential');
    const running = await live.openCliWorker({ ...tabOpts(cwd, 'claude'), engine: 'claude', io: claude });
    expect((await running.deliver('send', work(running.pane))).ok).toBe(true);
    await until(() => running.state() === 'needs-approval');
    await live.close();
    await until(() => claude.device.interrupts === 1);
    expect(completions.map(event => [event.workerId, event.outcome, event.reason])).toEqual([
      [finishedTab.pane, 'done', null],
      [running.pane, 'stopped', 'ELS server shutdown'],
    ]);
    expect(finished.device.interrupts).toBe(0);
    await expect(live.openCliWorker({ ...tabOpts(cwd, 'late'), engine: 'claude', io: createFakeClaudeStream('synthetic-credential') })).rejects.toThrow('ELS server is closing');
  });
});

test('CLI-WORKER-ADAPTER-5: `els new` with cli over the socket opens registry cli rows and virtual tabs, cleaned on tab close and shutdown', async () => {
  const codex = createFakeCodexAppServer('synthetic-credential');
  const claude = createFakeClaudeStream('synthetic-credential');
  const spawned: string[] = [];
  await withDefaultServer(async (live, cwd) => {
    const socket = elsSocketPath(cwd);
    const completions: WorkerCompletionEvent[] = [];
    live.workerRegistry.onCompletion(event => completions.push(event));
    expect(await requestEls(socket, { op: 'new', cli: 'gemini' as never, ws: 'test', cwd, command: [] })).toMatchObject({ exitCode: 2, message: 'els new: cli must be codex or claude' });
    expect(await requestEls(socket, { op: 'new', cli: 'codex', ws: 'test', cwd, command: ['codex'] })).toMatchObject({ exitCode: 2, message: 'els new: a CLI worker takes no command, seat or popup' });
    const open = async (cli: 'codex' | 'claude'): Promise<string> => {
      const made = await requestEls(socket, { op: 'new', cli, ws: 'test', cwd, command: [] });
      expect(made.exitCode).toBe(0);
      expect(JSON.parse(made.message)).toMatchObject({ kind: 'cli', engine: cli });
      return (JSON.parse(made.message) as { pane: string }).pane;
    };
    const codexPane = await open('codex');
    const claudePane = await open('claude');
    expect(spawned).toEqual(['codex', 'claude']);
    expect(live.workerRegistry.list().filter(row => row.kind === 'cli').map(row => row.id).sort()).toEqual([codexPane, claudePane].sort());
    const listed = JSON.parse((await requestEls(socket, { op: 'ls' })).message) as { panes: Array<{ pane: string; kind?: string; workspace?: string }> };
    expect(listed.panes.filter(row => row.pane === codexPane || row.pane === claudePane).map(row => [row.kind, row.workspace])).toEqual([['harness-child', 'test'], ['harness-child', 'test']]);
    expect(live.core.closeVirtual(codexPane).exitCode).toBe(0);
    await until(() => completions.length === 1);
    await live.close();
    await until(() => completions.length === 2);
    expect(completions.map(event => [event.workerId, event.kind, event.outcome, event.reason])).toEqual([
      [codexPane, 'cli', 'stopped', 'ELS tab closed'],
      [claudePane, 'cli', 'stopped', 'ELS server shutdown'],
    ]);
  }, { spawnCliWorker: engine => { spawned.push(engine); return engine === 'codex' ? { engine, client: codex.client } : { engine, io: claude }; } });
});
