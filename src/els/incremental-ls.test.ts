// ELS-SIDEBAR-INCREMENTAL — the unit side of the cell's done-when:
// ① an `ls` answer carries a content rev; a poller that passes the same `sinceRev` gets `{unchanged: true, rev}` with no body
// ② a listing whose content changed answers the full body with the new rev
// ③ the automatic callers' path is the local socket alone — the CLI `--local` flag never touches the federation hosts
// ④ the automatic callers pass `--local` (loop tick · self-timer watch)
import { createConnection } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, test } from 'bun:test';
import { elsSocketPathProblem } from './protocol.js';
import { elsSocketPath, startElsServer, serveConnection } from './server.js';
import { AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import type { ElsPty } from './core.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const state = () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-incr-'));
  if (!elsSocketPathProblem(elsSocketPath(dir))) {
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }
  rmSync(dir, { recursive: true, force: true });
  const shortDir = mkdtempSync('/tmp/els-incr-');
  cleanups.push(() => rmSync(shortDir, { recursive: true, force: true }));
  return shortDir;
};
const noPty = (): ElsPty => ({ id: `pty_${Math.random().toString(16).slice(2)}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} });
const fake = (): ElsPty => ({ id: `pty_${Math.random().toString(16).slice(2)}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} });

const askRaw = (root: string, request: object): Promise<{ exitCode: number; message: string }> => new Promise((resolve, reject) => {
  const socket = createConnection(elsSocketPath(root));
  let data = '';
  socket.on('connect', () => { socket.write(`${JSON.stringify(request)}\n`); });
  socket.on('data', (chunk) => { data += chunk.toString(); });
  socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
  socket.on('error', reject);
});

describe('ELS-SIDEBAR-INCREMENTAL: `ls` answers carry a rev; unchanged pollers skip the body', () => {
  test('same sinceRev answers {unchanged: true, rev} with no body; a changed listing answers the full body with a new rev', async () => {
    const root = state();
    const started = await startElsServer({ stateRoot: root, spawn: fake });
    if ('exitCode' in started) throw new Error(started.message);
    cleanups.push(() => started.close());
    await askRaw(root, { op: 'new', ws: 'Alpha', cwd: '/tmp', command: ['sh'] });
    const first = await askRaw(root, { op: 'ls' });
    expect(first.exitCode).toBe(0);
    const firstBody = JSON.parse(first.message) as { rev?: string; panes?: unknown[] };
    expect(typeof firstBody.rev).toBe('string');
    expect((firstBody.panes ?? []).length).toBeGreaterThan(0);
    // The poller passes the rev it saw: the body is omitted when nothing changed.
    const again = await askRaw(root, { op: 'ls', sinceRev: firstBody.rev });
    expect(again.exitCode).toBe(0);
    const againBody = JSON.parse(again.message) as { unchanged?: boolean; rev?: string; panes?: unknown[] };
    expect(againBody.unchanged).toBe(true);
    expect(againBody.rev).toBe(firstBody.rev);
    expect(againBody.panes).toBeUndefined();
    // A pane appears: the listing changed — the full body comes back with a different rev.
    await askRaw(root, { op: 'new', ws: 'Beta', cwd: '/tmp', command: ['sh'] });
    const changed = await askRaw(root, { op: 'ls', sinceRev: firstBody.rev });
    expect(changed.exitCode).toBe(0);
    const changedBody = JSON.parse(changed.message) as { unchanged?: boolean; rev?: string; panes?: unknown[] };
    expect(changedBody.unchanged).toBeUndefined();
    expect(changedBody.rev).not.toBe(firstBody.rev);
    expect((changedBody.panes ?? []).length).toBeGreaterThan(1);
  });

  test('the automatic callers\' CLI flag: `els ls --json --local` reads the local socket only — the federation module is never imported', async () => {
    // The loop tick and self-timer watch spawn `els ls --json --local`; the flag is the local-socket-only door in the CLI
    // (src/cli/els-cli.ts: requestEls(elsSocketPath(), {op:'ls'}) — no federation().list()). The source contract:
    const cli = readFileSync(join(import.meta.dir, '../../src/cli/els-cli.ts'), 'utf8');
    expect(cli).toContain(".option('--local', 'ELS-SIDEBAR-INCREMENTAL");
    expect(cli).toContain("opts.local\n        ? await requestEls(elsSocketPath(), { op: 'ls' })");
    // The two automatic callers read the local socket only (loop tick directly via requestEls; self-timer watch via --local).
    const tick = readFileSync(join(import.meta.dir, '../loops/trigger-conditions.ts'), 'utf8');
    expect(tick).toContain("const result = await requestEls(socketPath ?? elsSocketPath(), { op: 'ls' }, 15_000);");
    expect(tick).toContain('localElsPanes(deps.elsSocketPath)');
    const watch = readFileSync(join(import.meta.dir, '../msg/self-timer-watch.ts'), 'utf8');
    expect(watch).toContain("spawnJson(['els', 'ls', '--json', '--local'])");
  });
});
