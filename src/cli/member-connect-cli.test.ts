import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { simCli } from '../ux-sim/in-process-cli.js';
import { realpathSync, mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerMemberConnectCommands } from './member-connect-cli.js';
import { tuiMemberSessionPath } from '../tui/member-session-contract.js';

test('member connect warns about missing relay key but exits successfully with its verified session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'member-command-degraded-'));
  const file = join(root, 'approved.json'); const output: string[] = []; const exits: number[] = [];
  try {
    writeFileSync(file, JSON.stringify({ code: 'synthetic', state: 'synthetic', codeVerifier: 'synthetic' }), { mode: 0o600 });
    const program = new Command();
    registerMemberConnectCommands(program, { configDir: () => root, output: { log: m => output.push(m), error: m => output.push(m) }, exit: code => exits.push(code),
      fetchImpl: (async (url: RequestInfo | URL) => String(url).endsWith('/exchange')
        ? Response.json({ sessionToken: 'aps_syntheticDegraded', expiresAt: '2099-01-01T00:00:00Z', appSlot: { appSlug: 'demo-app' } })
        : String(url).includes('/v1/members/owner') ? Response.json({ memberId: 'synthetic-owner' })
          : Response.json({ privateError: 'synthetic-do-not-echo' }, { status: 404 })) as typeof fetch });
    await program.parseAsync(['member', 'connect', '--handoff-file', file], { from: 'user' });
    expect(exits).toEqual([0]); expect(existsSync(tuiMemberSessionPath(root))).toBe(true);
    expect(output.join(' ')).toContain('relay 키가 없습니다'); expect(output.join(' ')).toContain('elanous member key issue');
    expect(output.join(' ')).not.toContain('aps_syntheticDegraded'); expect(output.join(' ')).not.toContain('synthetic-do-not-echo');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real member command consumes a private handoff through exchange and owner verification', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'member-command-')));
  const previous = getElanousConfigDirOverride(); const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const file = join(root, 'approved.json');
  const handoff = { code: 'synthetic-code', state: 'synthetic-state', codeVerifier: 'synthetic-verifier' };
  const output: string[] = []; const exits: number[] = []; const calls: string[] = [];
  try {
    writeFileSync(file, JSON.stringify(handoff), { mode: 0o600 });
    const program = new Command();
    registerMemberConnectCommands(program, { configDir: () => root, output: { log: m => output.push(m), error: m => output.push(m) }, exit: c => exits.push(c),
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push(String(url));
        if (String(url).endsWith('/exchange')) {
          expect(JSON.parse(String(init?.body))).toEqual(handoff);
          return Response.json({ sessionToken: 'aps_synthetic_session', expiresAt: new Date(Date.now() + 60_000).toISOString(), appSlot: { appSlug: 'synthetic-app' } });
        }
        if (String(url).endsWith('/v1/relay/host-enroll')) { expect(new Headers(init?.headers).has('authorization')).toBe(false); return new Response('not found', {status:404}); }
        if (String(url).endsWith('/v1/member/keys')) return Response.json({ id: '11111111-1111-4111-8111-111111111111', key: 'emk_syntheticOnly' }, { status: 201 });
        expect(init?.headers).toMatchObject({ authorization: 'Bearer aps_synthetic_session' });
        return Response.json({ memberId: 'synthetic-member' });
      }) as typeof fetch });
    await program.parseAsync(['member', 'connect', '--handoff-file', file], { from: 'user' });
    expect(exits).toEqual([0]); expect(calls).toHaveLength(4);
    expect(JSON.parse(readFileSync(tuiMemberSessionPath(root), 'utf8')).sessionToken).toBe('aps_synthetic_session');
    expect(output.join(' ')).not.toContain('다른 컴퓨터가 이미');
    expect(output.join(' ')).not.toContain('aps_'); expect(output.join(' ')).not.toContain('synthetic-code');
  } finally { if(previous) setElanousConfigDir(previous,source); else resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('public or hard-linked handoff refuses before exchange and leaves no session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'member-command-refuse-'));
  const file = join(root, 'approved.json'); let fetches = 0;
  try {
    writeFileSync(file, JSON.stringify({ code: 'fake', state: 'fake', codeVerifier: 'fake' }), { mode: 0o644 });
    chmodSync(file, 0o644);
    for (const hardlink of [false, true]) {
      if (hardlink) { chmodSync(file, 0o600); linkSync(file, join(root, 'alias')); }
      const program = new Command(); const exits: number[] = [];
      registerMemberConnectCommands(program, { configDir: () => root, output: { log: () => {}, error: () => {} }, exit: c => exits.push(c),
        fetchImpl: (async () => { fetches++; throw new Error(); }) as unknown as typeof fetch });
      await program.parseAsync(['member', 'connect', '--handoff-file', file], { from: 'user' });
      expect(exits).toEqual([1]); expect(existsSync(tuiMemberSessionPath(root))).toBe(false);
    }
    expect(fetches).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Source: #37564 FIFO regression: execution guards only, not a performance SLA.
const fifoSetupGuardMs = 5_000;
const fifoProcessGuardMs = fifoSetupGuardMs * 2;
const fifoTestGuardMs = fifoProcessGuardMs + fifoSetupGuardMs;
test.skipIf(process.platform === 'win32')('actual CLI refuses a FIFO handoff without waiting for a writer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'member-command-fifo-'));
  const fifo = join(root, 'approved.pipe');
  try {
    writeFileSync(join(root, 'config.json'), '{}\n', { mode: 0o600 });
    const made = spawnSync('mkfifo', ['-m', '600', fifo], { encoding: 'utf8', timeout: fifoSetupGuardMs });
    expect(made.error).toBeUndefined(); expect(made.status).toBe(0);
    const result = await simCli(['member', 'connect', '--handoff-file', fifo], {
      mode: 'spawn', allowPaths: [['member', 'connect']], stateRoot: root, configRoot: root,
      env: { NODE_ENV: 'test' }, timeoutMs: fifoProcessGuardMs,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('회원 연결을 완료하지 못했습니다.');
    expect(result.stderr).not.toContain('timed out');
    expect(existsSync(tuiMemberSessionPath(root))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, fifoTestGuardMs);
