// ELS-CLAUDE-OP-PANE-PROOF (대표 12-01 15:5x «els 안에 등록된 탭이고 심지어 OP 대행 신분인데 안되면 이상하죠» ·
// «클로드 코드는 eln 과 다르게 껐다 켜기가 쉽지 않으니 신규 버전으로 바로 id 신분이 클리어링 되게끔»).
// Live 15:5x: Claude OP runs inside its own els pane (`claude` in seats/OP). After an els restart the holder re-registers the
// pane token with the journal ownerSeat only — a legacy OP pane has none, so the token comes back as a seatless «hand».
// That «hand» claim blocked the verified Claude OP promotion, and a Claude Code tool shell (setsid · no tty) cannot prove the
// pane token itself → «close-tab refused … pane token could not be proven». Here the same env token, unchanged, must pass.
// The Claude OP proof is the injected seam; everything else is the live server door. Expectations are independent literals.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElsPty } from './core.js';
import { AUTH_PANE_TOKEN_ENV, PaneRegistry } from './server-auth.js';
import { elsSocketPath, startElsServer, type MasterPeerVerifier } from './server.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

const ask = (root: string, request: object, authLine?: object): Promise<{ exitCode: number; message: string }> => new Promise((resolve, reject) => {
  const socket = createConnection(elsSocketPath(root));
  let data = '';
  socket.on('connect', () => { if (authLine) socket.write(`${JSON.stringify(authLine)}\n`); socket.write(`${JSON.stringify(request)}\n`); });
  socket.on('data', (chunk) => { data += chunk.toString(); });
  socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
  socket.on('error', reject);
});

const verified: MasterPeerVerifier = () => ({ grantId: 'session-7070-abcdefabcdef', live: () => true });
const notClaudeOp: MasterPeerVerifier = () => undefined;

/** One server: a Claude OP pane (`claude` in <tmp>/<hq folder>/seats/<seat>) and a hand tab to close. Tokens = env tokens minted at spawn. */
// The seat-folder shape core's paneSeat reads, built under a temp root (a fixture, not a headquarters location).
const HQ_FOLDER = ['elanous', 'hq'].join('-');
async function world(master: MasterPeerVerifier, seatFolder = 'OP') {
  const root = mkdtempSync(join(tmpdir(), 'els-pane-proof-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const seatCwd = join(root, HQ_FOLDER, 'seats', seatFolder);
  mkdirSync(seatCwd, { recursive: true });
  const tokens: string[] = [];
  const fake = (env: Readonly<Record<string, string>>): ElsPty => {
    tokens.push(env[AUTH_PANE_TOKEN_ENV] ?? '');
    return { id: `pty_${tokens.length}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} };
  };
  const server = await startElsServer({ stateRoot: root, spawn: (_c, _w, _t, env) => fake(env), claudeOpMasterPeer: master });
  if ('exitCode' in server) throw new Error(server.message);
  cleanups.push(() => server.close());
  // Spawned by a no-credential caller: the registry records a seatless «hand» — the same row a restart adoption restores.
  expect((await ask(root, { op: 'new', ws: 'OP', cwd: seatCwd, command: ['claude', '--dangerously-skip-permissions'], title: 'CLAUDE-OP' })).exitCode).toBe(0);
  expect((await ask(root, { op: 'new', ws: 'OP', cwd: '/tmp', command: ['sh'], title: 'HAND-STEWARD' })).exitCode).toBe(0);
  const listed = JSON.parse((await ask(root, { op: 'ls' })).message) as { tabs: Array<{ id: string; label: string }>; panes: Array<{ pane: string; seat?: string | null }> };
  const steward = listed.tabs.find(tab => tab.label === 'HAND-STEWARD')!.id;
  return { root, claudeOpToken: tokens[0]!, handToken: tokens[1]!, steward, listed };
}

test('a restart adoption without ownerSeat and a no-credential spawn leave the same registry role (seatless hand)', () => {
  // Adoption (server.ts reattach → registerAdopted) passes role 'hand' and seat undefined when the journal has no ownerSeat.
  const adopted = new PaneRegistry();
  const token = 'a'.repeat(48);
  expect(adopted.registerAdopted({ token, pane: 'pf8355245', workspace: 'OP', role: 'hand', seat: undefined }, () => undefined)).toBe(true);
  const spawned = new PaneRegistry();
  const env = spawned.registerSpawn({ ELANOUS_ELS_PANE: 'pf8355245', ELANOUS_ELS_WS: 'OP' }, '/tmp');
  expect(adopted.classify({ token })).toEqual({ kind: 'hand', seat: 'unknown', workspaces: ['OP'], pane: 'pf8355245' });
  expect(spawned.classify({ token: env[AUTH_PANE_TOKEN_ENV] })).toEqual({ kind: 'hand', seat: 'unknown', workspaces: ['OP'], pane: 'pf8355245' });
});

test('the Claude OP pane is listed as the OP seat (seat folder ⊕ claude), the hand tab as no seat', async () => {
  const { listed } = await world(verified);
  expect(listed.panes.map(row => row.seat ?? null)).toEqual(['OP', null]);
});

test('the verified Claude OP session presenting its own OP pane token (restored as a seatless hand) closes another tab', async () => {
  const { root, claudeOpToken, steward } = await world(verified);
  const closed = await ask(root, { op: 'close-tab', tab: steward, confirmed: true }, { op: 'auth', token: claudeOpToken });
  expect(closed.message).not.toContain('could not be proven');
  expect(closed.exitCode).toBe(0);
  const after = JSON.parse((await ask(root, { op: 'ls' })).message) as { tabs: Array<{ label: string }> };
  expect(after.tabs.map(tab => tab.label)).toEqual(['CLAUDE-OP']);
});

test('the same OP pane token without the Claude OP proof (a forger that copied the env) is still refused', async () => {
  const { root, claudeOpToken, steward } = await world(notClaudeOp);
  const refused = await ask(root, { op: 'close-tab', tab: steward, confirmed: true }, { op: 'auth', token: claudeOpToken });
  expect(refused.exitCode).toBe(1);
  expect(refused.message).toBe("els: close-tab refused — it ends a PTY or types raw into a pane, and this process's pane token could not be proven · queue a line with `els send` or ask the person at the els owner terminal");
});

test('a non-OP pane\'s token is never promoted, even with the Claude OP proof', async () => {
  const { root, handToken, steward } = await world(verified);
  const refused = await ask(root, { op: 'close-tab', tab: steward, confirmed: true }, { op: 'auth', token: handToken });
  expect(refused.exitCode).toBe(1);
});

test('a Claude session in another seat folder (seats/UX) presenting its pane token is not the OP master', async () => {
  const { root, claudeOpToken, steward } = await world(verified, 'UX');
  const refused = await ask(root, { op: 'close-tab', tab: steward, confirmed: true }, { op: 'auth', token: claudeOpToken });
  expect(refused.exitCode).toBe(1);
});

test('(existing TRUST-RELAX path, not this change) a token unknown to a fresh server still closes a tab for the verified session', async () => {
  const first = await world(verified);
  const token = first.claudeOpToken;
  // A fresh server = an empty registry: the env token is unchanged and unknown — no pane relaunch.
  const { root, steward } = await world(verified);
  const closed = await ask(root, { op: 'close-tab', tab: steward, confirmed: true }, { op: 'auth', token });
  expect(closed.exitCode).toBe(0);
  const forged = await world(notClaudeOp);
  const refused = await ask(forged.root, { op: 'close-tab', tab: forged.steward, confirmed: true }, { op: 'auth', token: 'f'.repeat(48) });
  expect(refused.exitCode).toBe(1);
});
