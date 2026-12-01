// TRUST-RELAX (대표 11-23 «기본 허용 · 파괴 명령만 확인» ⊕ 대표 12-01 11:0x «불필요한 신원 확인으로 OP 도 Claude OP 도 힘들다»).
// Live 12-01: Claude OP (a Claude Code process inside an els pane whose tool shells run detached from the pane shell) got
// «auth: outsider» for `els baton status`, `els baton take` and `els loop open` — it holds the pane token in its env but
// cannot prove descent. A same-uid caller is now the local operator: non-destructive requests pass, destructive ones are
// refused with one recovery line. Expectations are independent literals.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestEls } from './client.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import { elsSocketPath, startElsServer, type ElsRequest } from './server.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });
// The auth token env this file deletes is restored after every test (TEST-INTERFERENCE env-without-restore).
const savedAuthEnv = { pane: process.env[AUTH_PANE_TOKEN_ENV], owner: process.env[AUTH_OWNER_TOKEN_ENV] };
afterEach(() => {
  if (savedAuthEnv.pane === undefined) delete process.env[AUTH_PANE_TOKEN_ENV]; else process.env[AUTH_PANE_TOKEN_ENV] = savedAuthEnv.pane;
  if (savedAuthEnv.owner === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV]; else process.env[AUTH_OWNER_TOKEN_ENV] = savedAuthEnv.owner;
});

test.skipIf(process.platform !== 'darwin')('same-uid caller with an unprovable pane token: baton status/take, new (loop open) and read pass; close and raw typing are refused with a recovery line', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-trust-relax-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const tokens: string[] = [];
  const killed: string[] = [];
  const started = await startElsServer({ stateRoot: root, seatLookup: async () => undefined,
    spawn: (_c, _d, _t, env) => {
      tokens.push(env[AUTH_PANE_TOKEN_ENV]!);
      const id = `pty_${tokens.length}`;
      return { id, isAlive: () => true, write: () => {}, renderScreen: async () => 'screen-text', onExit: () => {}, kill: () => { killed.push(id); } };
    } });
  if ('exitCode' in started) throw new Error(started.message);
  cleanups.push(() => started.close());
  delete process.env[AUTH_PANE_TOKEN_ENV];
  delete process.env[AUTH_OWNER_TOKEN_ENV];
  const socket = elsSocketPath(root);
  const made = started.core.newPane({ ws: 'OP', cwd: root, command: ['sh'], ownerSeat: 'OP', parent: { kind: 'op' } });
  expect(made.exitCode).toBe(0);
  const pane = (JSON.parse(made.message) as { pane: string }).pane;
  const token = tokens[0]!;
  expect(typeof token).toBe('string');
  const ask = (request: ElsRequest, credential?: string) => requestEls(socket, request, 10_000, credential);

  // ① baton status with the pane token this process cannot prove — answered (was «auth: outsider»).
  const status = await ask({ op: 'baton', action: 'status' }, token);
  expect(status.exitCode, status.message).toBe(0);
  expect(status.message).toBe('null');
  // ② the strict local operator (no token) hands OP → TC; the unprovable-token caller takes it back.
  const handed = await ask({ op: 'baton', action: 'hand', owner: 'OP', acting: 'TC', reason: 'restart', ttlMs: 60_000 });
  expect(handed.exitCode, handed.message).toBe(0);
  const taken = await ask({ op: 'baton', action: 'take', owner: 'OP', handoff: 'OP back' }, token);
  expect(taken.exitCode, taken.message).toBe(0);
  expect(taken.message).toBe('null');
  // ③ `els loop open` = a `new` pane request — passes.
  const opened = await ask({ op: 'new', ws: 'OP', cwd: root, command: ['sh'] } as ElsRequest, token);
  expect(opened.exitCode, opened.message).toBe(0);
  // ④ read passes.
  const read = await ask({ op: 'read', pane } as ElsRequest, token);
  expect(read.exitCode, read.message).toBe(0);
  // ④' `els seat set OP` from the same caller registers the OP seat (live 11:07: els-pane seat-set denied ×3).
  const seated = await ask({ op: 'seat-set', seat: 'OP' } as ElsRequest, token);
  expect(seated.exitCode, seated.message).toBe(0);
  expect(seated.message).toBe('els seat: OP registered');
  const otherSeat = await ask({ op: 'seat-set', seat: 'TC' } as ElsRequest, token);
  expect(otherSeat.exitCode).toBe(1);
  // ⑤ destructive: closing the pane (PTY kill) and raw typing are refused, each with one recovery line.
  const closed = await ask({ op: 'close', pane, confirmed: true } as ElsRequest, token);
  expect(closed.exitCode).toBe(1);
  expect(closed.message).toBe("els: close refused — it ends a PTY or types raw into a pane, and this process's pane token could not be proven · queue a line with `els send` or ask the person at the els owner terminal");
  const typed = await ask({ op: 'input-line', pane, text: 'rm -rf x', from: 'test' } as ElsRequest, token);
  expect(typed.exitCode).toBe(1);
  expect(typed.message).toContain('els: input-line refused');
  expect(killed).toEqual([]);
  // The fallback is audited in the local-operator ledger; the token text never is.
  const auditFile = join(root, 'els', 'local-operator-audit.jsonl');
  expect(existsSync(auditFile)).toBe(true);
  const audit = readFileSync(auditFile, 'utf8');
  expect(audit).toContain('auth-fallback:unprovable-pane-credential');
  expect(audit).not.toContain(token);
}, 30_000);
