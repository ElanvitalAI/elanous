// CAPSULE-VISIBLE-IN-ELS-TAB: headless capsules (zero PTY) appear in the left sidebar (indented under parent,
// state, tier/체급, elapsed/경과), open an on-demand read-only spectator tab (eln agent --json, tool calls, stage,
// worktree diff, logs), survive tab close alive, reflect `steer`, promote to a hand PTY tab, and retain the result
// envelope + receipt summary on completion with zero debris.

import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createAttachApp } from './attach-app.js';
import type { AttachHandlers, Attached } from './attach-client.js';
import { parsePaneRows } from './attach-view.js';
import { createCapsuleSpectatorManager, formatElapsedLabel } from './capsule-spectator.js';
import { createElsCore, type ElsPty } from './core.js';
import { requestEls } from './client.js';
import { elsSocketPath, startElsServer } from './server.js';
import { emptyJournal } from './space.js';
import { buildTabRow, layoutSpaceList, withCommands } from './space-tabs-view.js';

const stripAnsi = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

function makeCoreRig(nowRef: { ms: number }) {
  let stored = emptyJournal();
  let count = 0;
  const killed: string[] = [];
  const core = createElsCore({
    load: () => stored,
    save: (next) => { stored = next; },
    now: () => nowRef.ms,
    spawn: (_command, _cwd, title) => {
      const id = `pty-${++count}`;
      return {
        id,
        isAlive: () => true,
        write: () => {},
        renderScreen: async () => `hand-pty:${title}`,
        onExit: () => {},
        kill: () => { killed.push(id); },
        lastOutputAt: () => nowRef.ms,
      } as ElsPty;
    },
    mailBadges: () => new Map(),
  });
  core.start();
  return { core, killed, stored: () => stored };
}

describe('CAPSULE-VISIBLE-IN-ELS-TAB', () => {
  test('① headless capsule shows in left sidebar under parent (state · tier · elapsed) with zero tabs in tab bar', () => {
    const nowRef = { ms: Date.parse('2026-12-02T12:00:00.000Z') };
    const rig = makeCoreRig(nowRef);
    const store = new WorkerRegistryStore(':memory:', () => new Date(nowRef.ms));
    const mgr = createCapsuleSpectatorManager({ core: rig.core, store, now: () => nowRef.ms });
    try {
      const parentRes = rig.core.newPane({ ws: 'OP', cwd: '/tmp', command: ['sh'], title: 'OP', ownerSeat: 'OP', seatIdentity: 'OP' });
      const parentPane = (JSON.parse(parentRes.message) as { pane: string }).pane;

      mgr.register({
        workerId: 'cap-harness-1',
        kind: 'pane-agent',
        label: 'auth-audit',
        owner: 'OP',
        parentPane,
        ws: 'OP',
        cwd: '/tmp/wt-1',
        tier: 'tank',
        stage: 'scan',
      });
      nowRef.ms += 45_000;

      const capRows = mgr.sidebarRows();
      expect(capRows).toHaveLength(1);
      expect(capRows[0]!.headless).toBe(true);
      expect(capRows[0]!.parentPane).toBe(parentPane);
      expect(capRows[0]!.tier).toBe('tank');
      expect(capRows[0]!.elapsedLabel).toBe('45s');

      // Project into parsePaneRows + layoutSpaceList + buildTabRow:
      const listed = JSON.parse(rig.core.list().message) as Record<string, unknown>;
      const listJson = JSON.stringify({ ...listed, capsules: capRows });
      const rows = withCommands(parsePaneRows(listJson), listJson);

      const layout = layoutSpaceList(rows, parentPane, 48, 30);
      const sidebarPlain = layout.lines.map(stripAnsi).join('\n');
      expect(sidebarPlain).toContain('↳ 🟢 auth-audit');
      expect(sidebarPlain).toContain('[tank] 45s');

      // Headless capsule has ZERO tab in the tab bar until opened:
      const tabLine = stripAnsi(buildTabRow(rows, parentPane, 100).line ?? '');
      expect(tabLine).not.toContain('AUTH-AUDIT');
      expect(rig.stored().panes.filter((p) => p.kind === 'harness-child')).toHaveLength(0);
    } finally {
      mgr.dispose();
      store.close();
    }
  });

  test('②③④ open spectator tab streams agent --json/tool/diff/logs, survives close, applies steer, promotes to hand PTY, leaves envelope & receipt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capsule-els-'));
    const wtDir = join(dir, 'wt');
    const nowRef = { ms: Date.parse('2026-12-02T12:00:00.000Z') };
    const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), () => new Date(nowRef.ms));
    const steeredInputs: Array<{ input: string; from: string }> = [];
    const promotedCalls: Array<{ workerId: string; paneId: string; cwd: string }> = [];
    let stopCalled = 0;

    // Create a real minimal git worktree diff so worktree diff rendering is exercised against real git.
    execFileSync('git', ['init', wtDir], { stdio: 'ignore' });
    execFileSync('git', ['-C', wtDir, 'config', 'user.email', 't@t.local'], { stdio: 'ignore' });
    execFileSync('git', ['-C', wtDir, 'config', 'user.name', 'Tester'], { stdio: 'ignore' });
    writeFileSync(join(wtDir, 'app.ts'), 'export const v = 1;\n');
    execFileSync('git', ['-C', wtDir, 'add', 'app.ts'], { stdio: 'ignore' });
    execFileSync('git', ['-C', wtDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
    writeFileSync(join(wtDir, 'app.ts'), 'export const v = 2;\n');

    const rig = makeCoreRig(nowRef);
    const mgr = createCapsuleSpectatorManager({ core: rig.core, store, now: () => nowRef.ms });
    try {
      const parentRes = rig.core.newPane({ ws: 'OP', cwd: dir, command: ['sh'], title: 'OP', ownerSeat: 'OP', seatIdentity: 'OP' });
      const parentPane = (JSON.parse(parentRes.message) as { pane: string }).pane;

      mgr.register({
        workerId: 'cap-child-1',
        kind: 'pane-agent',
        label: 'child-harness',
        owner: 'OP',
        parentPane,
        ws: 'OP',
        cwd: wtDir,
        worktreePath: wtDir,
        tier: 'rifle',
        stage: 'verify-repair',
        steerHandler: (input, from) => { steeredInputs.push({ input, from }); },
        onPromote: (ctx) => { promotedCalls.push(ctx); },
      });

      // Open spectator tab -> virtual harness-child pane (0 PTYs added)
      const ptyCountBefore = rig.stored().panes.filter((p) => p.kind === 'pty').length;
      const openRes = mgr.openTab('cap-child-1');
      expect(openRes.exitCode).toBe(0);
      const spectatorPane = (JSON.parse(openRes.message) as { pane: string }).pane;
      expect(rig.stored().panes.filter((p) => p.kind === 'pty').length).toBe(ptyCountBefore);

      // Push live output subscription & verify updates stream immediately:
      const pushed: string[] = [];
      const sub = rig.core.onOutput(spectatorPane, (text) => pushed.push(text));
      expect(sub).toBeDefined();

      mgr.setStage('cap-child-1', 'running-tests', 'round 2');
      mgr.recordAgentJson('cap-child-1', JSON.stringify({
        sessionId: 'sid-1',
        provider: 'anthropic',
        model: 'sonnet',
        reply: 'inspecting failing assertion',
      }));
      mgr.recordToolCall('cap-child-1', { name: 'Bash', phase: 'end', ok: true, summary: 'bun test -> pass' });
      mgr.appendLog('cap-child-1', 'stdout: 4 pass, 0 fail');

      expect(pushed.length).toBeGreaterThanOrEqual(4);
      const readRes = await rig.core.read(spectatorPane);
      expect(readRes.message).toContain('[SPECTATOR · 읽기 전용 · 프로세스 유지]');
      expect(readRes.message).toContain('stage: running-tests');
      expect(readRes.message).toContain('inspecting failing assertion');
      expect(readRes.message).toContain('tool ✓ Bash — bun test -> pass');
      expect(readRes.message).toContain('app.ts');
      expect(readRes.message).toContain('stdout: 4 pass, 0 fail');

      // ③ Steer via worker contract -> reflected in stream + watch ledger
      const steerRes = await mgr.steer(spectatorPane, 'focus on edge case E2', 'OP');
      expect(steerRes.exitCode).toBe(0);
      expect(steeredInputs).toEqual([{ input: 'focus on edge case E2', from: 'OP' }]);
      expect(store.eventsSince(0).some((ev) => ev.workerId === 'cap-child-1' && ev.type === 'steer')).toBe(true);
      expect((await rig.core.read(spectatorPane)).message).toContain('steer[OP] ⇢ focus on edge case E2');

      // Closing spectator tab via core.close MUST NOT stop/fail the capsule worker!
      expect(rig.core.close(spectatorPane).exitCode).toBe(0);
      expect(stopCalled).toBe(0);
      expect(store.getWorker('cap-child-1')?.actualState).toBe('working');
      expect(mgr.sidebarRows()[0]!.headless).toBe(true);

      // Re-open spectator tab -> history & live events are still intact!
      const reopenRes = mgr.openTab('cap-child-1');
      const reopenedPane = (JSON.parse(reopenRes.message) as { pane: string }).pane;
      expect((await rig.core.read(reopenedPane)).message).toContain('steer[OP] ⇢ focus on edge case E2');

      // ③ Promote to a real hand PTY tab -> opens real PTY pane & closes spectator tab
      const promoteRes = mgr.promote(reopenedPane);
      expect(promoteRes.exitCode).toBe(0);
      const promotedPane = (JSON.parse(promoteRes.message) as { pane: string }).pane;
      expect(promotedCalls).toEqual([{ workerId: 'cap-child-1', paneId: promotedPane, cwd: wtDir }]);
      expect(rig.stored().panes.some((p) => p.id === reopenedPane)).toBe(false);
      expect(rig.stored().panes.find((p) => p.id === promotedPane)?.kind).toBe('pty');

      // ④ Complete capsule -> envelope + receipt summary rendered, steer refused fail-closed
      nowRef.ms += 20_000;
      mgr.complete('cap-child-1', {
        status: 'ok',
        summary: 'patched edge case E2',
        startedAt: nowRef.ms - 20_000,
        endedAt: nowRef.ms,
        envelope: {
          id: 'env-cap-1',
          from: 'cap-child-1',
          to: 'OP',
          kind: 'reply',
          correlationId: 'corr-1',
          body: 'all assertions green',
        },
        receipt: {
          ok: true,
          exitCode: 0,
          digest: 'sha256:abc123',
          changedFiles: ['app.ts'],
        },
      });
      const afterCompleteOpen = JSON.parse(mgr.openTab('cap-child-1').message) as { pane: string };
      const finalText = (await rig.core.read(afterCompleteOpen.pane)).message;
      expect(finalText).toContain('=== 결과 봉투 (Result Envelope) ===');
      expect(finalText).toContain('env-cap-1 (reply) · cap-child-1 → OP · corr=corr-1');
      expect(finalText).toContain('=== 영수 요약 (Receipt Summary) ===');
      expect(finalText).toContain('receipt: ok=true · exit=0 · duration=20s · sha=sha256:abc123 · files=app.ts');
      expect(finalText).toContain('[ENDED · 잔해 0');

      const postSteer = await mgr.steer('cap-child-1', 'late steer', 'OP');
      expect(postSteer.exitCode).toBe(1);
    } finally {
      mgr.dispose();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('server socket protocol exposes `capsule` ops and `ls.capsules` end-to-end', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capsule-srv-'));
    const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'));
    const srv = await startElsServer({
      stateRoot: dir,
      workerLedger: store,
      spawn: () => ({
        id: 'fake-pty',
        isAlive: () => true,
        write: () => {},
        renderScreen: async () => 'shell',
        onExit: () => {},
        kill: () => {},
      } as ElsPty),
    });
    if ('exitCode' in srv) throw new Error(srv.message);
    try {
      const sock = elsSocketPath(dir);
      await requestEls(sock, { op: 'new', ws: 'OP', cwd: dir, command: ['sh'], title: 'OP' });
      srv.capsules.register({
        workerId: 'srv-cap-1',
        kind: 'inline-agent',
        label: 'srv-subagent',
        owner: 'OP',
        ws: 'OP',
        cwd: dir,
        tier: 'haiku',
        stage: 'gather',
      });
      const lsRes = await requestEls(sock, { op: 'ls' });
      expect(lsRes.exitCode).toBe(0);
      const parsed = JSON.parse(lsRes.message) as { capsules?: Array<{ workerId: string; tier?: string; headless: boolean }> };
      expect(parsed.capsules?.some((c) => c.workerId === 'srv-cap-1' && c.tier === 'haiku' && c.headless)).toBe(true);

      const opened = await requestEls(sock, { op: 'capsule', action: 'open', workerId: 'srv-cap-1' });
      expect(opened.exitCode).toBe(0);
      const paneId = (JSON.parse(opened.message) as { pane: string }).pane;

      const steered = await requestEls(sock, { op: 'capsule', action: 'steer', pane: paneId, input: 'check src/els', from: 'OP' });
      expect(steered.exitCode).toBe(0);

      const view = await requestEls(sock, { op: 'capsule', action: 'read', pane: paneId });
      expect(view.exitCode).toBe(0);
      expect(view.message).toContain('steer[OP] ⇢ check src/els');

      const closed = await requestEls(sock, { op: 'capsule', action: 'close', pane: paneId });
      expect(closed.exitCode).toBe(0);
      expect(store.getWorker('srv-cap-1')?.actualState).toBe('working');
    } finally {
      await srv.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('attach-app: clicking headless capsule opens spectator tab; Enter opens steer prompt; ctrl+b P promotes', async () => {
    const sent: unknown[] = [];
    let handlersRef: AttachHandlers | undefined;
    let listing = JSON.stringify({
      workspaces: [{ id: 'w1', name: 'OP', rootCwd: '/tmp', purpose: '', host: 'local' }],
      tabs: [{ id: 't1', workspaceId: 'w1', label: 'OP', focusPaneId: 'p1' }],
      panes: [{ address: 'w1/t1/p1', workspace: 'OP', tab: 't1', pane: 'p1', title: 'OP', state: 'working', seat: 'OP', cwd: '/tmp' }],
      capsules: [{ workerId: 'ui-cap-1', kind: 'pane-agent', title: 'ui-harness', state: 'working', tier: 'tank', elapsedLabel: '12s', parentPane: 'p1', wsId: 'w1', workspace: 'OP', headless: true, hasResult: false }],
    });
    const writes: string[] = [];
    const app = createAttachApp({
      request: async (req) => {
        sent.push(req);
        if (req.op === 'ls') return { exitCode: 0, message: listing };
        if (req.op === 'capsule' && req.action === 'open') {
          listing = JSON.stringify({
            workspaces: [{ id: 'w1', name: 'OP', rootCwd: '/tmp', purpose: '', host: 'local' }],
            tabs: [{ id: 't1', workspaceId: 'w1', label: 'OP', focusPaneId: 'p1' }, { id: 't2', workspaceId: 'w1', label: 'ui-harness', focusPaneId: 'p2' }],
            panes: [
              { address: 'w1/t1/p1', workspace: 'OP', tab: 't1', pane: 'p1', title: 'OP', state: 'working', seat: 'OP', cwd: '/tmp' },
              { address: 'w1/t2/p2', workspace: 'OP', tab: 't2', pane: 'p2', title: 'ui-harness', state: 'working', kind: 'harness-child', parentPane: 'p1', capsuleWorkerId: 'ui-cap-1', cwd: '/tmp' },
            ],
            capsules: [{ workerId: 'ui-cap-1', kind: 'pane-agent', title: 'ui-harness', state: 'working', tier: 'tank', elapsedLabel: '12s', parentPane: 'p1', wsId: 'w1', workspace: 'OP', spectatorPane: 'p2', headless: false, hasResult: false }],
          });
          return { exitCode: 0, message: JSON.stringify({ pane: 'p2', workerId: 'ui-cap-1' }) };
        }
        if (req.op === 'capsule' && req.action === 'steer') return { exitCode: 0, message: JSON.stringify({ ok: true }) };
        if (req.op === 'capsule' && req.action === 'promote') {
          listing = JSON.stringify({
            workspaces: [{ id: 'w1', name: 'OP', rootCwd: '/tmp', purpose: '', host: 'local' }],
            tabs: [{ id: 't1', workspaceId: 'w1', label: 'OP', focusPaneId: 'p1' }, { id: 't3', workspaceId: 'w1', label: 'hand', focusPaneId: 'p3' }],
            panes: [
              { address: 'w1/t1/p1', workspace: 'OP', tab: 't1', pane: 'p1', title: 'OP', state: 'working', seat: 'OP', cwd: '/tmp' },
              { address: 'w1/t3/p3', workspace: 'OP', tab: 't3', pane: 'p3', title: 'hand', state: 'working', parentPane: 'p1', cwd: '/tmp' },
            ],
          });
          return { exitCode: 0, message: JSON.stringify({ pane: 'p3', workerId: 'ui-cap-1', promoted: true }) };
        }
        return { exitCode: 0, message: '' };
      },
      attach: (_pane, _size, handlers): Attached => {
        handlersRef = handlers;
        handlers.onFrame({ pane: _pane, seq: 1, cols: 80, rows: 22, back: 0, screen: '[SPECTATOR · 읽기 전용]' });
        return { input: () => {}, resize: () => {}, scroll: () => {}, detach: () => {} };
      },
      write: (text) => { writes.push(text); },
      size: () => ({ cols: 100, rows: 24 }),
      cwd: '/tmp',
      env: { SHELL: '/bin/sh' },
      setInterval: () => 0,
      clearInterval: () => {},
      pollMs: 1000,
      chatCommand: ['/bin/sh'],
      memory: { load: () => ({}), save: () => {} },
    });
    await app.start('p1');
    expect(handlersRef).toBeDefined();
    const lines = stripAnsi(writes[0] ?? '').split('\r\n');
    const capsuleRowY = lines.findIndex((line) => line.includes('[tank] 12s')) + 1;
    expect(capsuleRowY).toBeGreaterThan(0);
    app.key(`\u001b[<0;5;${capsuleRowY}M`);
    app.key(`\u001b[<0;5;${capsuleRowY}m`);
    await Bun.sleep(20);
    expect(sent.some((r: any) => r.op === 'capsule' && r.action === 'open' && r.workerId === 'ui-cap-1')).toBe(true);

    // Enter on spectator tab opens steer prompt -> submit steer text
    app.key('\r');
    app.key('use strict mode\r');
    await Bun.sleep(20);
    expect(sent.some((r: any) => r.op === 'capsule' && r.action === 'steer' && r.input === 'use strict mode')).toBe(true);

    // ctrl+b P promotes capsule to hand tab
    app.key('\u0002P');
    await Bun.sleep(20);
    expect(sent.some((r: any) => r.op === 'capsule' && r.action === 'promote' && r.workerId === 'ui-cap-1')).toBe(true);
    app.key('\u0002q');
  });

  test('formatElapsedLabel formats seconds/minutes/hours deterministically', () => {
    expect(formatElapsedLabel(0)).toBe('now');
    expect(formatElapsedLabel(9_000)).toBe('9s');
    expect(formatElapsedLabel(65_000)).toBe('1m');
    expect(formatElapsedLabel(7_200_000)).toBe('2h');
  });
});
