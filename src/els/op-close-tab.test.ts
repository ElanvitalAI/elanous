// ELS-OP-CLOSE-TAB (대표 11-24 «보안 기본 완화 · 큰 비가역만 사람에게»): the OP coordinator closes a seat's tab without a
// person; a hand seat still needs one; the OP tab itself is refused without one. Expectations are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ElsPty } from './core.js';
import type { ConfirmChannel } from '../hitl/confirm.js';
import { dispatchElsControl, runElsControl } from './els-control-tool.js';
import { elsControlRuntime } from '../tool-runtime/els-control-runtime.js';
import { authorizeRequest, closeAuditActor, PaneRegistry, resolveTabCloseScope, type ServerRole } from './server-auth.js';
import { elsSocketPath, startElsServer } from './server.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const tempDir = (prefix: string): string => { const dir = mkdtempSync(join(tmpdir(), prefix)); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

const OP_PANE: ServerRole = { kind: 'op', pane: 'p-op' };
const OP_PEER: ServerRole = { kind: 'peer', pid: 7, pane: 'p-op', seat: 'OP', uid: 501 };
const HAND: ServerRole = { kind: 'hand', seat: 'TC', workspaces: ['W'], pane: 'p-tc' };
const JUD_TAB = { tabId: 't-jud', workspace: 'W', ownerSeats: ['JUD-A'], opTab: false, label: 'JUD-A', paneCount: 2 };
const OP_TAB = { tabId: 't-op', workspace: 'W', ownerSeats: ['OP'], opTab: true, label: 'OP', paneCount: 1 };

describe('server door: close-tab', () => {
  test('the OP pane, a verified OP peer and the acting OP close a seat tab without a person', () => {
    expect(authorizeRequest(OP_PANE, { op: 'close-tab', tab: 't-jud' }, 'W', undefined, JUD_TAB)).toEqual({ allow: true });
    expect(authorizeRequest(OP_PEER, { op: 'close-tab', tab: 't-jud' }, 'W', undefined, JUD_TAB)).toEqual({ allow: true });
    expect(authorizeRequest(HAND, { op: 'close-tab', tab: 't-jud' }, 'W', undefined, JUD_TAB, true)).toEqual({ allow: true });
  });

  test('a non-OP seat still needs a person', () => {
    expect(authorizeRequest(HAND, { op: 'close-tab', tab: 't-jud' }, 'W', undefined, JUD_TAB)).toEqual(
      { allow: false, reason: 'els: close-tab denied — close needs confirm:true (human confirmation)' });
  });

  test('the OP tab itself is refused without a person — for every caller', () => {
    const refused = { allow: false, reason: "els: close-tab denied — the OP tab itself is closed only with a person's confirmation" };
    for (const role of [OP_PANE, OP_PEER, { kind: 'owner', note: 'x' } as ServerRole, { kind: 'outsider', note: 'x' } as ServerRole]) {
      expect(authorizeRequest(role, { op: 'close-tab', tab: 't-op' }, 'W', undefined, OP_TAB)).toEqual(refused);
    }
    expect(authorizeRequest(OP_PANE, { op: 'close-tab', tab: 't-op', confirmed: true }, 'W', undefined, OP_TAB)).toEqual({ allow: true });
  });

  test('the tab scope marks a tab holding a registered OP pane or a pane seated OP', () => {
    const registry = new PaneRegistry();
    registry.registerSpawn({ ELANOUS_ELS_PANE: 'p-op', ELANOUS_ELS_WS: 'W' }, '/x', { kind: 'op' });
    const listed = { workspaces: [{ id: 'w', name: 'W' }], tabs: [{ id: 't1', workspaceId: 'w', label: 'OP' }, { id: 't2', workspaceId: 'w', label: 'JUD-A' }, { id: 't3', workspaceId: 'w', label: 'seated' }],
      panes: [{ pane: 'p-op', tab: 't1' }, { pane: 'p-j1', tab: 't2', seat: 'JUD-A' }, { pane: 'p-j2', tab: 't2', seat: 'JUD-A' }, { pane: 'p-s', tab: 't3', seat: 'OP' }] };
    expect(resolveTabCloseScope(listed, registry.entries(), 't1')).toMatchObject({ opTab: true, label: 'OP', paneCount: 1 });
    expect(resolveTabCloseScope(listed, registry.entries(), 't2')).toMatchObject({ opTab: false, label: 'JUD-A', paneCount: 2 });
    expect(resolveTabCloseScope(listed, registry.entries(), 't3')).toMatchObject({ opTab: true });
  });

  test('SEAT-TUI-SINGLETON-PASSIVE — a pane seated OP closes a duplicate OP seat tab with --yes (12-06 tfe364aa2)', () => {
    const CLAUDE_OP: ServerRole = { kind: 'hand', seat: 'OP', workspaces: ['OP'], pane: 'p0c1be299' };
    const registry = new PaneRegistry();
    const listed = { workspaces: [{ id: 'w', name: 'OP' }], tabs: [{ id: 'tfe364aa2', workspaceId: 'w', label: 'elanous' }, { id: 't-mixed', workspaceId: 'w', label: 'mixed' }],
      panes: [{ pane: 'p4c374258', tab: 'tfe364aa2', seat: 'OP' }, { pane: 'p-a', tab: 't-mixed', seat: 'OP' }, { pane: 'p-b', tab: 't-mixed', seat: 'TC' }] };
    const dup = resolveTabCloseScope(listed, registry.entries(), 'tfe364aa2')!;
    expect(dup).toMatchObject({ opTab: true, opSeatOnly: true, ownerSeats: [null] });
    expect(authorizeRequest(CLAUDE_OP, { op: 'close-tab', tab: 'tfe364aa2', confirmed: true }, 'OP', undefined, dup)).toEqual({ allow: true });
    // without --yes the OP-tab rule still asks a person
    expect(authorizeRequest(CLAUDE_OP, { op: 'close-tab', tab: 'tfe364aa2' }, 'OP', undefined, dup).allow).toBe(false);
    // a tab that also holds another seat's pane keeps the guard
    const mixed = resolveTabCloseScope(listed, registry.entries(), 't-mixed')!;
    expect(mixed.opSeatOnly).toBe(false);
    expect(authorizeRequest(CLAUDE_OP, { op: 'close-tab', tab: 't-mixed', confirmed: true }, 'OP', undefined, mixed)).toEqual(
      { allow: false, reason: 'els: close-tab denied — tab contains another or unverified seat owner' });
    // a non-OP hand gets nothing new
    const TC_HAND: ServerRole = { kind: 'hand', seat: 'TC', workspaces: ['OP'], pane: 'p-tc' };
    expect(authorizeRequest(TC_HAND, { op: 'close-tab', tab: 'tfe364aa2', confirmed: true }, 'OP', undefined, dup)).toEqual(
      { allow: false, reason: 'els: close-tab denied — tab contains another or unverified seat owner' });
  });

  test('close audit actor uses the verified principal', () => {
    expect(closeAuditActor(OP_PANE)).toEqual({ actor: 'OP', principal: 'els-pane:p-op(OP)' });
    expect(closeAuditActor(OP_PEER)).toEqual({ actor: 'OP', principal: 'local:501(OP)' });
    expect(closeAuditActor(HAND)).toEqual({ actor: 'TC', principal: 'els-pane:p-tc(TC)' });
  });
});

describe('server socket: OP closes a seat tab, logged', () => {
  const askRaw = (root: string, request: object, authLine?: object): Promise<{ exitCode: number; message: string }> => new Promise((resolve, reject) => {
    const socket = createConnection(elsSocketPath(root));
    let data = '';
    socket.on('connect', () => { if (authLine) socket.write(`${JSON.stringify(authLine)}\n`); socket.write(`${JSON.stringify(request)}\n`); });
    socket.on('data', (chunk) => { data += chunk.toString(); });
    socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
    socket.on('error', reject);
  });

  test('close outcomes record verified OP, refusal, and unknown socket actor once each', async () => {
    const root = tempDir('els-close-audit-');
    let killed = 0;
    const server = await startElsServer({ stateRoot: root, stall: false, mailWake: false, seatLookup: () => undefined,
      spawn: () => ({ id: 'fake-pty', isAlive: () => true, write: () => {}, renderScreen: async () => '',
        onExit: () => {}, kill: () => { killed++; } }),
    });
    if ('exitCode' in server) throw new Error(server.message);
    cleanups.push(() => server.close());
    const auth = { op: 'auth', token: readFileSync(join(root, 'els', 'owner-token'), 'utf8').trim() };
    expect((await askRaw(root, { op: 'seat-set', seat: 'OP' }, auth)).exitCode).toBe(0);
    const opened = await askRaw(root, { op: 'new', ws: 'W', cwd: root, command: ['sh'], title: 'Loop fixture' });
    expect(opened.exitCode).toBe(0);
    const { pane } = JSON.parse(opened.message) as { pane: string };
    expect((await askRaw(root, { op: 'close', pane, origin: 'desktop', actor: 'OP' },
      { op: 'auth', token: 'invalid-pane-token' })).exitCode).toBe(1);
    expect(killed).toBe(0);
    expect((await askRaw(root, { op: 'close', pane, confirmed: true, origin: 'cli', reason: 'Loop stopped' }, auth)).exitCode).toBe(0);
    expect((await askRaw(root, { op: 'close', pane })).exitCode).toBe(1);
    expect(killed).toBe(1);
    const rows = readFileSync(join(root, 'els', 'control-audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(({ op, actor, pane, result, origin, label }) => ({ op, actor, pane, result, origin, label }))).toEqual([
      { op: 'close', actor: 'unknown', pane, result: 'refused', origin: 'desktop', label: 'Loop fixture' },
      { op: 'close', actor: 'OP', pane, result: 'ok', origin: 'cli', label: 'Loop fixture' },
      { op: 'close', actor: 'unknown', pane, result: 'refused', origin: 'socket', label: '' },
    ]);
    expect(rows[1].reason).toBe('Loop stopped');
  });

  test('OP (registered owner) refuses unconfirmed scratch tab, closes it with confirmed:true + els.close line; its own tab is refused unconfirmed', async () => {
    const root = tempDir('els-op-close-');
    const killed: string[] = [];
    let n = 0;
    const started = await startElsServer({ stateRoot: root, spawn: (_command, _cwd, title): ElsPty => {
      const id = `pty_${n++}`;
      return { id, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => { killed.push(String(title)); } };
    } });
    if ('exitCode' in started) throw new Error(started.message);
    cleanups.push(() => started.close());
    const ownerAuth = { op: 'auth', token: readFileSync(join(root, 'els', 'owner-token'), 'utf8').trim() };
    // A seat-less tab made by a no-credential caller and the OP's own tab made by the OP.
    const seatTab = JSON.parse((await askRaw(root, { op: 'new', ws: 'W', cwd: '/w', command: ['sh'], title: 'JUD-A' })).message) as { pane: string };
    expect((await askRaw(root, { op: 'seat-set', seat: 'OP' }, ownerAuth)).exitCode).toBe(0);
    const opTab = JSON.parse((await askRaw(root, { op: 'new', ws: 'W', cwd: '/w', command: ['sh'], title: 'OP' }, ownerAuth)).message) as { pane: string };
    const listed = JSON.parse((await askRaw(root, { op: 'ls' })).message) as { panes: Array<{ pane: string; tab: string }> };
    const tabOf = (pane: string): string => listed.panes.find((row) => row.pane === pane)!.tab;

    // ELS-HERDR-CLI-PARITY ② (#39999): a seat-less tab is refused unconfirmed even by the OP owner.
    const unconfirmed = await askRaw(root, { op: 'close-tab', tab: tabOf(seatTab.pane) }, ownerAuth);
    expect(unconfirmed.exitCode).toBe(1);
    expect(unconfirmed.message).toBe("els: close-tab denied — a tab no seat owns closes only with confirm:true (a person's confirmation)");
    expect(killed).toEqual([]);

    const closed = await askRaw(root, { op: 'close-tab', tab: tabOf(seatTab.pane), confirmed: true }, ownerAuth);
    expect(closed.exitCode, closed.message).toBe(0);
    expect(killed).toEqual(['JUD-A']);
    const audit = readFileSync(join(root, 'els', 'control-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((row) => JSON.parse(row) as Record<string, unknown>);
    const closeLine = audit.find((row) => row.event === 'els.close' && row.result === 'ok')!;
    expect({ principal: closeLine.principal, tab: closeLine.tab, label: closeLine.label, panes: closeLine.panes, confirmed: closeLine.confirmed })
      .toEqual({ principal: 'els-pane:server-owner(OP)', tab: tabOf(seatTab.pane), label: 'JUD-A', panes: 1, confirmed: true });

    const refused = await askRaw(root, { op: 'close-tab', tab: tabOf(opTab.pane) }, ownerAuth);
    expect(refused.exitCode).toBe(1);
    expect(refused.message).toBe("els: close-tab denied — the OP tab itself is closed only with a person's confirmation");
    expect(killed).toEqual(['JUD-A']);
  });
});

describe('ElsControl tool: close', () => {
  const LISTING = {
    workspaces: [{ id: 'w1', name: 'one' }],
    tabs: [{ id: 't-jud', workspaceId: 'w1' }, { id: 't-op', workspaceId: 'w1' }],
    panes: [{ pane: 'p-jud', tab: 't-jud', kind: 'agent', seat: 'JUD-A' }, { pane: 'p-op', tab: 't-op', kind: 'agent', seat: 'OP' }],
  };
  async function fakeEls(dir: string): Promise<{ received: Record<string, unknown>[] }> {
    const received: Record<string, unknown>[] = [];
    const server: Server = createServer((socket: Socket) => {
      let buffer = '';
      let timer: ReturnType<typeof setTimeout> | undefined;
      const handle = (line: string): void => {
        const request = JSON.parse(line) as Record<string, unknown>;
        if (request.op !== 'auth' && request.op !== 'ls') received.push(request);
        const message = request.op === 'ls' ? JSON.stringify(LISTING) : request.op === 'auth' ? 'auth: fixture' : 'els close: tab t-jud (1 panes)';
        socket.write(`${JSON.stringify({ exitCode: 0, message })}\n`);
      };
      socket.on('data', (chunk) => {
        buffer += String(chunk);
        let index = buffer.indexOf('\n');
        while (index >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line) handle(line);
          index = buffer.indexOf('\n');
        }
        // The client may send its last line without a newline (same fixture rule as els-control-tool.test.ts).
        if (timer) clearTimeout(timer);
        if (buffer.trim()) timer = setTimeout(() => { const line = buffer.trim(); buffer = ''; handle(line); }, 150);
      });
    });
    await new Promise<void>((resolve) => server.listen(join(dirname(join(dir, 's.sock')), 'ctl.sock'), () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return { received };
  }

  test('OP caller closes a non-OP tab without asking → close-tab sent and audited', async () => {
    const dir = tempDir('elsctl-op-close-');
    const fake = await fakeEls(dir);
    let asked = 0;
    const outcome = await runElsControl({ action: 'close', pane: 'p-jud' },
      { socketPath: join(dir, 's.sock'), stateDir: dir, seat: { name: 'OP' }, ask: async () => { asked += 1; return false; } });
    expect(outcome.ok).toBe(true);
    expect(asked).toBe(0);
    expect(fake.received).toEqual([{ op: 'close-tab', tab: 't-jud' }]);
    const audit = readFileSync(join(dir, 'control-audit.jsonl'), 'utf8');
    expect(audit).toContain('"action":"close"');
  });

  test('a non-OP seat caller still needs the person: no confirm → denied, nothing sent', async () => {
    const dir = tempDir('elsctl-mk-close-');
    const fake = await fakeEls(dir);
    writeFileSync(join(dir, 'control-allow.json'), JSON.stringify({ rules: [{ principal: '*', workspace: 'w1', pane: '*', actions: ['close'] }] }));
    const outcome = await runElsControl({ action: 'close', pane: 'p-jud' }, { socketPath: join(dir, 's.sock'), stateDir: dir, seat: { name: 'MK' } });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('close needs confirm:true (human confirmation)');
    expect(fake.received).toEqual([]);
  });

  test('OP caller closing the OP tab itself is refused, nothing sent', async () => {
    const dir = tempDir('elsctl-op-self-');
    const fake = await fakeEls(dir);
    const outcome = await runElsControl({ action: 'close', pane: 'p-op' }, { socketPath: join(dir, 's.sock'), stateDir: dir, seat: { name: 'OP' } });
    expect(outcome.ok).toBe(false);
    expect(outcome.code).toBe('op-tab');
    expect(fake.received).toEqual([]);
  });

  test('OP caller closing the OP tab itself succeeds only with explicit human confirmation', async () => {
    const dir = tempDir('elsctl-op-self-confirm-');
    const fake = await fakeEls(dir);
    const denied = await runElsControl(
      { action: 'close', pane: 'p-op', confirm: true },
      { socketPath: join(dir, 's.sock'), stateDir: dir, seat: { name: 'OP' }, ask: async () => false },
    );
    expect(denied.ok).toBe(false);
    expect(denied.code).toBe('op-tab');
    expect(fake.received).toEqual([]);

    const approved = await runElsControl(
      { action: 'close', pane: 'p-op', confirm: true },
      { socketPath: join(dir, 's.sock'), stateDir: dir, seat: { name: 'OP' }, ask: async () => true },
    );
    expect(approved.ok).toBe(true);
    expect(fake.received).toEqual([{ op: 'close-tab', tab: 't-op', confirmed: true }]);
  });
});

describe('ELS-CLOSE-CONFIRM-TOOL: isolated server simulation (unconfirmed deny · human-confirmed exact tab close · sibling preserved · audit)', () => {
  const askRaw = (root: string, request: object, authLine?: object): Promise<{ exitCode: number; message: string }> => new Promise((resolve, reject) => {
    const socket = createConnection(elsSocketPath(root));
    let data = '';
    socket.on('connect', () => { if (authLine) socket.write(`${JSON.stringify(authLine)}\n`); socket.write(`${JSON.stringify(request)}\n`); });
    socket.on('data', (chunk) => { data += chunk.toString(); });
    socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
    socket.on('error', reject);
  });

  test('unconfirmed close denied · human-confirmed close kills only exact target tab · preserves sibling tab · audits both door and server', async () => {
    const root = tempDir('els-close-confirm-sim-');
    const killed: string[] = [];
    let n = 0;
    let callerPane = 'p-caller';
    const started = await startElsServer({
      stateRoot: root,
      seatLookup: async () => ({ seat: 'HAND-22', pane: callerPane, workspace: 'W' }),
      spawn: (_command, _cwd, title): ElsPty => {
        const id = `pty_${n++}`;
        return { id, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => { killed.push(String(title)); } };
      },
    });
    if ('exitCode' in started) throw new Error(started.message);
    cleanups.push(() => started.close());

    const target = JSON.parse((await askRaw(root, { op: 'new', ws: 'W', cwd: '/w', command: ['sh'], title: 'TARGET-TAB' })).message) as { pane: string };
    const keep = JSON.parse((await askRaw(root, { op: 'new', ws: 'W', cwd: '/w', command: ['sh'], title: 'KEEP-TAB' })).message) as { pane: string };
    callerPane = keep.pane;
    const listedBefore = JSON.parse((await askRaw(root, { op: 'ls' })).message) as { workspaces: Array<{ id: string }>; panes: Array<{ pane: string; tab: string }> };
    const targetTab = listedBefore.panes.find((row) => row.pane === target.pane)!.tab;
    const keepTab = listedBefore.panes.find((row) => row.pane === keep.pane)!.tab;
    const workspaceId = listedBefore.workspaces[0]!.id;
    writeFileSync(join(root, 'els', 'control-allow.json'), JSON.stringify({
      version: 1,
      rules: [{ principal: 'eln:tool', seat: 'HAND-22', workspace: workspaceId, pane: '*', actions: ['close'] }],
    }));

    const prevSocket = process.env.ELANOUS_ELS_SOCKET;
    const prevTrack = process.env.ELANOUS_TRACK;
    const prevSeat = process.env.ELANOUS_SEAT;
    const prevPaneToken = process.env.ELANOUS_ELS_PANE_TOKEN;
    const prevOwnerToken = process.env.ELANOUS_ELS_OWNER_TOKEN;
    const prevPane = process.env.ELANOUS_ELS_PANE;
    try {
      process.env.ELANOUS_ELS_SOCKET = elsSocketPath(root);
      process.env.ELANOUS_SEAT = 'HAND-22';
      delete process.env.ELANOUS_TRACK;
      delete process.env.ELANOUS_ELS_PANE_TOKEN;
      delete process.env.ELANOUS_ELS_OWNER_TOKEN;
      delete process.env.ELANOUS_ELS_PANE;

      const prompts: string[] = [];
      const channel = (answer: boolean): ConfirmChannel => ({
        name: 'terminal',
        request: async (req) => { prompts.push(req.prompt); return answer; },
        cancel: () => {},
      });

      // 1. Unconfirmed close is denied without prompting and kills nothing.
      const deniedUnconfirmed = JSON.parse(await dispatchElsControl({ action: 'close', pane: target.pane, kind: 'tab' }, { confirmChannels: [channel(true)] })) as { allowed: boolean; ok: boolean; reason?: string };
      expect(deniedUnconfirmed).toMatchObject({ allowed: false, ok: false, reason: 'close needs confirm:true (human confirmation)' });
      expect(prompts).toEqual([]);
      expect(killed).toEqual([]);

      // 2. Human decline refuses close and kills nothing.
      const declined = JSON.parse((await elsControlRuntime.run({ action: 'close', pane: target.pane, kind: 'tab', confirm: true }, { surface: 'dashboard', confirmChannels: [channel(false)] })).output) as { allowed: boolean; ok: boolean; reason?: string };
      expect(declined).toMatchObject({ allowed: false, ok: false, reason: 'close needs confirm:true (human confirmation)' });
      expect(prompts).toHaveLength(1);
      expect(killed).toEqual([]);

      // 3. Explicit human approval closes only TARGET-TAB and preserves KEEP-TAB.
      const approved = JSON.parse((await elsControlRuntime.run({ action: 'close', pane: target.pane, kind: 'tab', confirm: true }, { surface: 'dashboard', confirmChannels: [channel(true)] })).output) as { allowed: boolean; ok: boolean; exitCode: number };
      expect(approved).toMatchObject({ allowed: true, ok: true, exitCode: 0 });
      expect(prompts).toHaveLength(2);
      expect(killed).toEqual(['TARGET-TAB']);

      const listedAfter = JSON.parse((await askRaw(root, { op: 'ls' })).message) as { tabs: Array<{ id: string }>; panes: Array<{ pane: string; tab: string }> };
      expect(listedAfter.tabs.some((t) => t.id === targetTab)).toBe(false);
      expect(listedAfter.tabs.some((t) => t.id === keepTab)).toBe(true);
      expect(listedAfter.panes.some((p) => p.pane === keep.pane)).toBe(true);

      const audit = readFileSync(join(root, 'els', 'control-audit.jsonl'), 'utf8').trim().split('\n').map((row) => JSON.parse(row) as Record<string, unknown>);
      expect(audit.some((row) => row.action === 'close' && row.tab === targetTab && row.confirmed === false && row.result === 'denied')).toBe(true);
      expect(audit.some((row) => row.action === 'close' && row.tab === targetTab && row.confirmed === true && row.result === 'executed')).toBe(true);
      expect(audit.some((row) => row.event === 'els.close' && row.tab === targetTab && row.confirmed === true && row.result === 'ok')).toBe(true);
    } finally {
      if (prevSocket === undefined) delete process.env.ELANOUS_ELS_SOCKET; else process.env.ELANOUS_ELS_SOCKET = prevSocket;
      if (prevTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = prevTrack;
      if (prevSeat === undefined) delete process.env.ELANOUS_SEAT; else process.env.ELANOUS_SEAT = prevSeat;
      if (prevPaneToken === undefined) delete process.env.ELANOUS_ELS_PANE_TOKEN; else process.env.ELANOUS_ELS_PANE_TOKEN = prevPaneToken;
      if (prevOwnerToken === undefined) delete process.env.ELANOUS_ELS_OWNER_TOKEN; else process.env.ELANOUS_ELS_OWNER_TOKEN = prevOwnerToken;
      if (prevPane === undefined) delete process.env.ELANOUS_ELS_PANE; else process.env.ELANOUS_ELS_PANE = prevPane;
    }
  });
});
