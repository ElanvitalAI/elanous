// ELS-CLAUDE-OP-PANE-PROOF (0.4.3 P0 · TC):
// Verifies Claude OP (outside any els pane, e.g. herdr/Claude Code) can perform OP-equal destructive & mutating
// els controls (close-tab, rename, input-line) without hitting "pane token could not be proven" when proven via:
//   (1) proxy grant / recognised Claude OP session (`claudeOpMasterPeer`), even when externalLookup already knows seat=OP/CLAUDE-OP
//   (2) explicit `principal: "CLAUDE-OP"` rule in `control-allow.json` (while wildcard `*` or explicit `deny` never grants bypass)
//   (3) hand pane credentials or unverified callers still fail closed.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ElsPty } from './core.js';
import { AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import { elsSocketPath, startElsServer, type MasterPeerVerifier } from './server.js';
import { claudeOpControlAllowProof, claudeOpMasterSeat } from './claude-op-master.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const mkState = () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-claude-op-proof-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const askRaw = (root: string, request: object, authLine?: object): Promise<{ exitCode: number; message: string }> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(elsSocketPath(root));
    let data = '';
    socket.on('connect', () => {
      if (authLine) socket.write(`${JSON.stringify(authLine)}\n`);
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on('data', (chunk) => { data += chunk.toString(); });
    socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
    socket.on('error', reject);
  });

async function bootWorld(opts: {
  master?: MasterPeerVerifier;
  controlAllow?: unknown;
  seatLookup?: () => { seat: string; pane: string } | undefined;
} = {}) {
  const root = mkState();
  const elsDir = dirname(elsSocketPath(root));
  mkdirSync(elsDir, { recursive: true });
  if (opts.controlAllow !== undefined) {
    writeFileSync(join(elsDir, 'control-allow.json'), JSON.stringify(opts.controlAllow));
  }
  const tokens: string[] = [];
  const fake = (env: Readonly<Record<string, string>>): ElsPty => {
    tokens.push(env[AUTH_PANE_TOKEN_ENV] ?? '');
    return { id: `pty_${tokens.length}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} };
  };
  const server = await startElsServer({
    stateRoot: root,
    spawn: (_c, _w, _t, env) => fake(env),
    ...(opts.master ? { claudeOpMasterPeer: opts.master } : {}),
    ...(opts.seatLookup ? { seatLookup: opts.seatLookup } : {}),
  });
  if ('exitCode' in server) throw new Error(server.message);
  cleanups.push(() => server.close());
  expect((await askRaw(root, { op: 'new', ws: 'HQ', cwd: '/tmp', command: ['sh'], title: 'TargetTab' })).exitCode).toBe(0);
  const listed = JSON.parse((await askRaw(root, { op: 'ls' })).message) as {
    tabs: Array<{ id: string; label: string }>;
    panes: Array<{ pane: string; tab: string }>;
  };
  return { root, tokens, tabId: listed.tabs[0]!.id, paneId: listed.panes[0]!.pane };
}

const verifiedMaster: MasterPeerVerifier = () => ({ grantId: 'grant-claude-op-001', live: () => true });

describe('ELS-CLAUDE-OP-PANE-PROOF', () => {
  test('pure: claudeOpControlAllowProof requires explicit CLAUDE-OP principal with control actions and respects deny', () => {
    expect(claudeOpControlAllowProof([{ principal: '*', workspace: '*', pane: '*', actions: ['close', 'input'] }])).toBeUndefined();
    expect(claudeOpControlAllowProof([{ principal: 'CLAUDE-OP', workspace: '*', pane: '*', actions: ['read'] }])).toBeUndefined();
    expect(claudeOpControlAllowProof([{ principal: 'CLAUDE-OP', workspace: '*', pane: '*', actions: ['close', 'input'] }])?.grantId).toBe('control-allow-claude-op');
    expect(claudeOpControlAllowProof([
      { principal: 'CLAUDE-OP', workspace: '*', pane: '*', actions: ['close', 'input'] },
      { principal: 'CLAUDE-OP', workspace: '*', pane: '*', actions: ['close'], effect: 'deny' },
    ])).toBeUndefined();

    // claudeOpMasterSeat allows no-pane, OP pane, and CLAUDE-OP pane; rejects HAND pane
    const proof = { grantId: 'g1', live: () => true };
    expect(claudeOpMasterSeat({ verified: proof, underPane: false })?.seat).toBe('OP');
    expect(claudeOpMasterSeat({ verified: proof, underPane: true, ancestorPaneSeat: 'OP' })?.seat).toBe('OP');
    expect(claudeOpMasterSeat({ verified: proof, underPane: true, ancestorPaneSeat: 'CLAUDE-OP' })?.seat).toBe('OP');
    expect(claudeOpMasterSeat({ verified: proof, underPane: true, ancestorPaneSeat: 'HAND-AGY-1' })).toBeUndefined();
  });

  test('proxy-verified Claude OP closes tab, renames tab, and sends input-line with stale token (0 pane-token refusals)', async () => {
    const { root, tabId, paneId } = await bootWorld({
      master: verifiedMaster,
      seatLookup: () => ({ seat: 'OP', pane: 'pn-stale' }),
    });
    const staleAuth = { op: 'auth', token: 'e'.repeat(48) };

    const renamed = await askRaw(root, { op: 'rename', kind: 'tab', id: tabId, name: 'RenamedByClaudeOp' }, staleAuth);
    expect(renamed.exitCode).toBe(0);

    const typed = await askRaw(root, { op: 'input-line', pane: paneId, text: 'echo ok', from: 'CLAUDE-OP' }, staleAuth);
    expect(typed.exitCode).toBe(0);
    expect(typed.message).not.toContain('could not be proven');

    const closed = await askRaw(root, { op: 'close-tab', tab: tabId }, staleAuth);
    expect(closed.exitCode).toBe(0);
    expect(closed.message).not.toContain('could not be proven');
  });

  test('explicit control-allow CLAUDE-OP principal proves Claude OP for close-tab, rename, and input-line', async () => {
    const { root, tabId, paneId } = await bootWorld({
      master: () => undefined,
      controlAllow: {
        rules: [{ principal: 'CLAUDE-OP', workspace: '*', pane: '*', actions: ['close', 'input', 'rename', 'do'] }],
      },
    });
    const staleAuth = { op: 'auth', token: 'd'.repeat(48) };

    const renamed = await askRaw(root, { op: 'rename', kind: 'tab', id: tabId, name: 'AllowedRename' }, staleAuth);
    expect(renamed.exitCode).toBe(0);

    const typed = await askRaw(root, { op: 'input-line', pane: paneId, text: 'pwd', from: 'CLAUDE-OP' }, staleAuth);
    expect(typed.exitCode).toBe(0);

    const closed = await askRaw(root, { op: 'close-tab', tab: tabId }, staleAuth);
    expect(closed.exitCode).toBe(0);
    expect(closed.message).not.toContain('could not be proven');
  });

  test('wildcard control-allow or unverified caller with stale token keeps close-tab pane-token refusal', async () => {
    const { root, tabId } = await bootWorld({
      master: () => undefined,
      controlAllow: {
        rules: [{ principal: '*', workspace: '*', pane: '*', actions: ['close', 'input'] }],
      },
    });
    const staleAuth = { op: 'auth', token: 'c'.repeat(48) };
    const refused = await askRaw(root, { op: 'close-tab', tab: tabId }, staleAuth);
    expect(refused.exitCode).toBe(1);
    expect(refused.message).toContain('could not be proven');
  });
});
