// DESKTOP-SHELL-1 scene 8 (0.4.3 · 내부 문서 `DESKTOP-APP` §5 1주 #8 · §4b S scale) — E4 proof.
//
// S scale: no seats, no loop agents, no seat-state — one fresh state root holding els, its watchdog beat, and the card store.
// Parts: a real els server (synthetic CLI pane on a fake PTY) ⊕ the Nexus Agents route (createElsAgentsRoute over the real
// federated `els ls`) ⊕ the shell's terminal (the libghostty surface the desktop window and PWA /term draw with).
//   desktop run: the terminal attaches to the pane → a dangerous line (`rm -rf build`) reaches the els control door → the door
//                holds it (HitlAsk = cardHitlAsk) as ONE approval card → the Agents row offers Approve for that card → one
//                «Approve» → the line runs in the pane (the terminal shows it) ⊕ the audit ledger gets its door lines
//   PWA-only run: the same scenario with no desktop window, answered through the PWA Agents client (answerAgent)
//   → the els writes and the normalized audit lines of the two runs are identical; a second answer is refused.
// Expected values are literals (OP rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GhosttyRuntime } from '../apps/pwa/src/components/terminal/ghostty/core';
import { GhosttyTerminal } from '../apps/pwa/src/components/terminal/ghostty/terminal';
import { answerAgent } from '../apps/pwa/src/components/agents/agents-api';
import { attachEls } from '../src/els/attach-client.js';
import { cardHitlAsk, heldLineTitle } from '../src/els/card-hitl.js';
import { requestEls } from '../src/els/client.js';
import { audit } from '../src/els/control.js';
import type { ElsPty } from '../src/els/core.js';
import { createFederation } from '../src/els/federation.js';
import { createControlledBackend, createSocketBackend } from '../src/els/mcp-serve.js';
import { elsSocketPath, startElsServer } from '../src/els/server.js';
import { approvalCardDir, FileApprovalCardStore } from '../src/hitl/store.js';
import { createElsAgentsRoute } from '../src/nexus/api/els-agents-route.js';

const runtime = Promise.resolve(GhosttyRuntime.fromBytes(readFileSync(join(import.meta.dir, '..', 'apps', 'pwa', 'public', 'libghostty', 'ghostty-vt.wasm'))));
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

async function until(pred: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function fakePty() {
  let listener: ((data: string) => void) | undefined;
  const writes: string[] = [];
  const pty: ElsPty = {
    id: `pty_${Math.random().toString(16).slice(2)}`,
    isAlive: () => true,
    write: (data: string) => { writes.push(data); },
    resize: () => {},
    renderScreen: async () => '[screen 80x24 scrolled-back=0]\n',
    onExit: () => {},
    kill: () => {},
    onOutput: (cb) => { listener = cb; return { dispose: () => { if (listener === cb) listener = undefined; } }; },
  };
  return { pty, writes, emit: (data: string) => listener?.(data) };
}

type AgentsBody = { agents: Array<{ pane: string; actions: Array<{ kind: string; via?: string; approvalId?: string; title?: string }> }> };

async function scenario(withDesktop: boolean) {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 's8-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const fake = fakePty();
  const started = await startElsServer({ stateRoot: root, stall: false, spawn: () => fake.pty });
  if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
  cleanups.push(() => started.close());
  const created = started.core.newPane({ ws: 'S', cwd: '/tmp', command: ['synthetic-cli'] });
  expect(created.exitCode).toBe(0);
  const pane = (JSON.parse(created.message) as { pane: string }).pane;
  const socketPath = elsSocketPath(root);
  const stateDir = dirname(socketPath);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'control-allow.json'), JSON.stringify({ rules: [{ principal: 'mcp-stdio:scene8', workspace: '*', pane: '*', actions: ['do', 'read', 'status'] }] }));

  const store = new FileApprovalCardStore(approvalCardDir(root));
  const door = createControlledBackend({
    stateDir,
    inner: createSocketBackend(socketPath),
    lookup: async (ref) => (ref === pane ? { workspace: 'S', pane, shell: true } : undefined),
    hitl: cardHitlAsk({ store, ttlMs: 60_000, title: heldLineTitle, pollMs: 10 }),
  });
  const route = createElsAgentsRoute({
    // One local host, no registry: the S-scale federation is this machine alone.
    list: () => createFederation({
      localHost: 'scene8', registry: { hosts: [], rejected: [] }, askLocal: (request) => requestEls(socketPath, request),
      fetchJson: async () => { throw new Error('no remote hosts at S scale'); },
    }).list(),
    stop: async () => { throw new Error('stop is not part of scene 8'); },
    refuse: (entry) => audit(stateDir, entry),
    cards: store,
  });

  // The window's terminal (desktop run only): the libghostty surface attached to the synthetic CLI pane.
  let term: GhosttyTerminal | undefined;
  if (withDesktop) {
    term = new GhosttyTerminal({ runtime, cols: 30, rows: 4 });
    cleanups.push(() => term!.dispose());
    await term.whenReady();
    let snapshots = 0;
    const attached = attachEls(socketPath, pane, { cols: 30, rows: 4 }, {
      onFrame: () => {}, onEnd: () => {},
      onSnapshot: (snap) => { snapshots += 1; term!.reset(new TextDecoder().decode(new Uint8Array(snap.bytes))); },
      onBytes: (chunk) => { term!.write(new Uint8Array(chunk.data)); },
    }, { byteStream: true, byteAck: true });
    cleanups.push(() => attached.detach());
    await until(() => snapshots === 1, 'terminal attached');
    fake.emit('$ ');
  }

  const sent = door.do({ kind: 'mcp-stdio', id: 'mcp-stdio:scene8' }, pane, 'rm -rf build');
  let approvalId = '';
  let title = '';
  await until(async () => {
    const listed = (await route.list()).body as AgentsBody;
    const approve = listed.agents?.find((row) => row.pane === pane)?.actions.find((action) => action.kind === 'approve' && action.via === 'card');
    approvalId = approve?.approvalId ?? '';
    title = approve?.title ?? '';
    return approvalId !== '';
  }, 'the held line shows as an approval card on the Agents row');
  expect(title).toBe('Run: rm -rf build');
  expect(fake.writes.join('')).toBe(''); // held: nothing typed yet

  const answered = withDesktop
    ? (await route.answer({ pane, approvalId, decision: 'approve' }, 'owner-bearer')).body
    : await answerAgent({ fetchJson: async <T,>(_path: string, init?: RequestInit) => (await route.answer(JSON.parse(String(init?.body)), 'owner-bearer')).body as T }, { pane, approvalId, decision: 'approve' });
  expect(answered).toEqual({ ok: true, approvalId, pane, approved: true });
  const result = await sent;
  expect(result.exitCode).toBe(0);
  await until(() => fake.writes.join('').includes('rm -rf build'), 'the approved line reaches the pane');
  if (term) {
    fake.emit('rm -rf build\r\n$ ');
    await until(() => term!.snapshot()!.rowData.map(r => r.text).includes('$ rm -rf build'), 'the window shows the line');
  }
  const again = await route.answer({ pane, approvalId, decision: 'reject' }, 'owner-bearer');
  expect(again).toEqual({ status: 409, body: { ok: false, code: 'already-answered', approvalId, answeredOn: 'desktop', approved: true } });

  const ledger = readFileSync(join(stateDir, 'control-audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  const doorLines = ledger.filter(line => line.action === 'do').map(({ ts: _ts, at: _at, pane: _pane, ...rest }) => rest);
  const refusals = ledger.filter(line => line.action === 'answer').map(line => line.reason === `already-answered: ${approvalId}` ? 'already-answered' : line.reason);
  return { writes: fake.writes.join(''), doorLines, refusals, stateEntries: readdirSync(root).sort(), card: store.answerOf(approvalId) };
}

describe('DESKTOP-SHELL-1 scene 8 — S scale: window · terminal · one approval through the els door', () => {
  test('desktop window and PWA-only runs approve the held line once with identical els writes and audit lines', async () => {
    const desktop = await scenario(true);
    const pwa = await scenario(false);
    // S scale: els, its watchdog beat, and the card store — no seat-state, no loop state.
    expect(desktop.stateEntries).toEqual(['els', 'hitl', 'watchdog-plane']);
    expect(pwa.stateEntries).toEqual(['els', 'hitl', 'watchdog-plane']);
    expect(desktop.card).toMatchObject({ approved: true, surface: 'desktop', by: 'desktop:owner-bearer' });
    // The door lines: the approved intent, then the executed result — the text only as its length and sha256.
    expect(desktop.doorLines.map(line => [line.result, line.danger])).toEqual([['executing', 'approved'], ['executed', 'approved']]);
    expect(desktop.doorLines[0]).toMatchObject({ principal: 'mcp-stdio:scene8', kind: 'mcp-stdio', workspace: 'S', chars: 12 });
    expect(JSON.stringify(desktop.doorLines)).not.toContain('rm -rf');
    expect(desktop.refusals).toEqual(['already-answered']);
    // Same scenario without the desktop window: the same els writes and the same audit lines.
    expect(pwa.writes).toBe(desktop.writes);
    expect(pwa.doorLines).toEqual(desktop.doorLines);
    expect(pwa.refusals).toEqual(desktop.refusals);
  });
});
