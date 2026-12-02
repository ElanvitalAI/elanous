import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttachHandlers, Attached } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import type { ElsPty, ElsResult } from './core.js';
import { createNewTabPrompt } from './new-tab-prompt.js';
import { loadElsReopenFailClosedPolicy, verifyWorkspaceListingForRetry } from './reopen-fail-closed-policy.js';
import { elsSocketPath, startElsServer, type ElsRequest } from './server.js';
import { requestEls } from './client.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

const paneRow = (ws: string, pane: string, title: string, state = 'idle') => ({
  address: `${ws}/t1/${pane}`,
  workspace: `name-${ws}`,
  wsId: ws,
  pane,
  title,
  state,
});

function createHarness(initialList: string) {
  let listing = initialList;
  let lsOverride: (() => Promise<ElsResult>) | undefined;
  let newOverride: ((req: ElsRequest) => Promise<ElsResult>) | undefined;
  const requests: ElsRequest[] = [];
  const writes: string[] = [];
  const app = createAttachApp({
    request: async (req) => {
      requests.push(req);
      if (req.op === 'ls') {
        if (lsOverride) return lsOverride();
        return { exitCode: 0, message: listing };
      }
      if (req.op === 'new' && newOverride) return newOverride(req);
      return { exitCode: 0, message: JSON.stringify({ pane: 'p-new' }) };
    },
    attach: (_pane: string, _size: { cols: number; rows: number }, _handlers: AttachHandlers): Attached => ({
      input: () => {},
      resize: () => {},
      scroll: () => {},
      detach: () => {},
    }),
    write: (chunk) => { writes.push(chunk); },
    size: () => ({ cols: 120, rows: 24 }),
    cwd: '/tmp/work',
    env: {},
    setInterval: () => 1,
    clearInterval: () => {},
    pollMs: 60_000,
    chatCommand: ['eln'],
    memory: { load: () => ({ sidebar: true }), save: () => {} },
  });
  return {
    app,
    requests,
    writes,
    setListing: (next: string) => { listing = next; },
    setLsOverride: (fn: (() => Promise<ElsResult>) | undefined) => { lsOverride = fn; },
    setNewOverride: (fn: ((req: ElsRequest) => Promise<ElsResult>) | undefined) => { newOverride = fn; },
  };
}

describe('FU-39389-REOPEN-FAIL-CLOSED — fail-closed r -> Enter retry verification', () => {
  test('declarative policy loads all fail-closed flags and verifyWorkspaceListingForRetry evaluates every branch', () => {
    const policy = loadElsReopenFailClosedPolicy();
    expect(policy.policyId).toBe('els-reopen-fail-closed');
    expect(policy.requireListingBeforeRetry).toBe(true);
    expect(policy.rejectConcurrentWorkspaceContention).toBe(true);
    expect(policy.preserveUnknownOnFailedList).toBe(true);

    // Failed or malformed ls -> list-unavailable.
    expect(verifyWorkspaceListingForRetry({ lsResult: null, targetWorkspace: 'name-w1', policy })).toBe('list-unavailable');
    expect(verifyWorkspaceListingForRetry({ lsResult: { exitCode: 1, message: 'err' }, targetWorkspace: 'name-w1', policy })).toBe('list-unavailable');
    expect(verifyWorkspaceListingForRetry({ lsResult: { exitCode: 0, message: 'not-json' }, targetWorkspace: 'name-w1', policy })).toBe('list-unavailable');

    // Concurrent contention on same workspace -> workspace-conflict.
    expect(verifyWorkspaceListingForRetry({
      lsResult: { exitCode: 0, message: JSON.stringify({ panes: [paneRow('w1', 'p1', 'one')] }) },
      targetWorkspace: 'name-w1',
      inFlightWorkspaces: new Set(['name-w1']),
      policy,
    })).toBe('workspace-conflict');

    // Vanished target workspace -> workspace-conflict.
    expect(verifyWorkspaceListingForRetry({
      lsResult: { exitCode: 0, message: JSON.stringify({ panes: [paneRow('w2', 'p2', 'other')] }) },
      targetWorkspace: 'name-w1',
      policy,
    })).toBe('workspace-conflict');

    // Pane with requested title already landed during unknown timeout -> already-exists.
    expect(verifyWorkspaceListingForRetry({
      lsResult: { exitCode: 0, message: JSON.stringify({ panes: [paneRow('w1', 'p1', 'one'), paneRow('w1', 'p2', 'work')] }) },
      targetWorkspace: 'name-w1',
      priorPaneIds: new Set(['p1']),
      expectedTitle: 'work',
      policy,
    })).toBe('already-exists');

    // Healthy ls, workspace intact, no duplicate pane -> allow.
    expect(verifyWorkspaceListingForRetry({
      lsResult: { exitCode: 0, message: JSON.stringify({ panes: [paneRow('w1', 'p1', 'one')] }) },
      targetWorkspace: 'name-w1',
      priorPaneIds: new Set(['p1']),
      expectedTitle: 'work',
      policy,
    })).toBe('allow');
  });

  test('createNewTabPrompt refuses r -> Enter when verifyBeforeRetry fails and preserves unknown guard until allowed', async () => {
    let verdict: 'list-unavailable' | 'workspace-conflict' | 'already-exists' | 'allow' = 'list-unavailable';
    let saveCalls = 0;
    const prompt = createNewTabPrompt({
      save: async () => {
        saveCalls += 1;
        return saveCalls === 1 ? 'unknown' : true;
      },
      verifyBeforeRetry: async () => verdict,
      changed: () => {},
    });
    prompt.openPrompt();
    prompt.feed('beta\r');
    await Bun.sleep(10);
    expect(saveCalls).toBe(1);

    // Retry while list is unavailable -> refused, zero second save.
    prompt.feed('r');
    prompt.feed('\r');
    await Bun.sleep(10);
    expect(saveCalls).toBe(1);
    expect(prompt.isOpen()).toBe(true);
    expect(prompt.retryBlockedReason()).toContain('List check failed');

    // Reopen after cancel still remembers unknown state; workspace conflict also refuses retry.
    prompt.feed('\u001b');
    prompt.openPrompt();
    verdict = 'workspace-conflict';
    prompt.feed('r');
    prompt.feed('\r');
    await Bun.sleep(10);
    expect(saveCalls).toBe(1);
    expect(prompt.retryBlockedReason()).toContain('Workspace changed');

    // Once ls confirms already-exists, prompt closes cleanly without issuing a second save.
    verdict = 'already-exists';
    prompt.feed('r');
    prompt.feed('\r');
    await Bun.sleep(10);
    expect(saveCalls).toBe(1);
    expect(prompt.isOpen()).toBe(false);
  });

  test('attach-app refuses r -> Enter on list failure or vanished workspace and succeeds once listing recovers', async () => {
    const initial = JSON.stringify({ workspaces: [{ id: 'w1', name: 'name-w1' }], tabs: [], panes: [paneRow('w1', 'p1', 'one')] });
    const h = createHarness(initial);
    let newAttempt = 0;
    h.setNewOverride(async () => {
      newAttempt += 1;
      if (newAttempt === 1) {
        return { exitCode: 1, message: 'timed out', transport: { outcome: 'unknown', reason: 'timeout' } };
      }
      return { exitCode: 0, message: JSON.stringify({ pane: 'p2' }) };
    });

    await h.app.start();
    h.app.key('\u0002cwork\r');
    await Bun.sleep(20);
    expect(h.requests.filter((r) => r.op === 'new')).toHaveLength(1);

    // Inject ls failure -> r -> Enter must NOT submit a second `new`.
    h.setLsOverride(async () => ({ exitCode: 1, message: 'server unreachable' }));
    h.app.key('r');
    h.app.key('\r');
    await Bun.sleep(20);
    expect(h.requests.filter((r) => r.op === 'new')).toHaveLength(1);
    expect(h.writes.join('')).toContain('List check failed; retry refused');

    // Inject workspace removal -> r -> Enter must still refuse.
    h.setLsOverride(async () => ({
      exitCode: 0,
      message: JSON.stringify({ workspaces: [{ id: 'w2', name: 'name-w2' }], tabs: [], panes: [paneRow('w2', 'p9', 'other')] }),
    }));
    h.app.key('r');
    h.app.key('\r');
    await Bun.sleep(20);
    expect(h.requests.filter((r) => r.op === 'new')).toHaveLength(1);
    expect(h.writes.join('')).toContain('Workspace changed; retry refused');

    // Restore healthy listing -> r -> Enter now succeeds cleanly with a single retry.
    h.setLsOverride(undefined);
    h.app.key('r');
    h.app.key('\r');
    await Bun.sleep(20);
    expect(h.requests.filter((r) => r.op === 'new')).toHaveLength(2);
  });

  test('live startElsServer integration: injected ls failure blocks retry against real server and recovery creates tab', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'els-reopen-live-'));
    cleanups.push(() => rmSync(stateRoot, { recursive: true, force: true }));
    const started = await startElsServer({
      stateRoot,
      seatLookup: async () => undefined,
      stall: false,
      mailWake: false,
      spawn: (): ElsPty => ({
        id: `pty-${Math.random().toString(36).slice(2, 8)}`,
        isAlive: () => true,
        write: () => {},
        renderScreen: async () => 'shell\n',
        onExit: () => {},
        kill: () => {},
      }),
    });
    expect('server' in started).toBe(true);
    if (!('server' in started)) return;
    cleanups.push(() => started.close());

    const seed = started.core.newPane({ ws: 'LIVE-WS', cwd: stateRoot, command: ['sh'], title: 'first' });
    expect(seed.exitCode).toBe(0);
    const sockPath = elsSocketPath(stateRoot);

    let failLs = false;
    let firstNewTimedOut = false;
    const seenNew: ElsRequest[] = [];
    const app = createAttachApp({
      request: async (req) => {
        if (req.op === 'ls' && failLs) return { exitCode: 1, message: 'ls down' };
        if (req.op === 'new') {
          seenNew.push(req);
          if (!firstNewTimedOut) {
            firstNewTimedOut = true;
            return { exitCode: 1, message: 'timeout', transport: { outcome: 'unknown', reason: 'timeout' } };
          }
        }
        return requestEls(sockPath, req);
      },
      attach: (): Attached => ({ input: () => {}, resize: () => {}, scroll: () => {}, detach: () => {} }),
      write: () => {},
      size: () => ({ cols: 120, rows: 24 }),
      cwd: stateRoot,
      env: {},
      setInterval: () => 1,
      clearInterval: () => {},
      pollMs: 60_000,
      chatCommand: ['eln'],
      memory: { load: () => ({ sidebar: true }), save: () => {} },
    });

    await app.start();
    app.key('\u0002cretry-tab\r');
    await Bun.sleep(30);
    expect(seenNew).toHaveLength(1);

    // While live ls fails, r -> Enter is refused fail-closed.
    failLs = true;
    app.key('r');
    app.key('\r');
    await Bun.sleep(30);
    expect(seenNew).toHaveLength(1);

    // When live ls succeeds against real els server, r -> Enter creates the tab cleanly.
    failLs = false;
    app.key('r');
    app.key('\r');
    await Bun.sleep(40);
    expect(seenNew).toHaveLength(2);
    const listed = JSON.parse(started.core.list().message) as { panes: Array<{ title: string }> };
    expect(listed.panes.some((p) => p.title === 'retry-tab')).toBe(true);
  });
});
