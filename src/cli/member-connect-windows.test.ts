// MEMBER-CONNECT-ON-WINDOWS — Windows reports 0o666 for every file and 0o777 for every folder, so `eln member connect` refused every PC before it even
// asked the server. There the person's own profile folder is the guard; on a Mac and on Linux the permission number stays the guard.
import { afterEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { registerMemberConnectCommands } from './member-connect-cli.js';
import { privateFile } from './member-key-token-cli.js';

const roots: string[] = [], before = getElanousConfigDirOverride(), beforeSource = getElanousConfigDirOverrideSource();
afterEach(() => { if (before) setElanousConfigDir(before, beforeSource); else resetElanousConfigDir(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function pc(platform: NodeJS.Platform, where: 'profile' | 'outside' = 'profile') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'member-win-')));
  roots.push(root);
  const profile = join(root, 'Users', '홍길동'), configDir = where === 'profile' ? join(profile, '.elanous') : join(root, 'Shared', '.elanous');
  mkdirSync(profile, { recursive: true }); mkdirSync(configDir, { recursive: true });
  chmodSync(configDir, 0o777); // what Windows reports for every folder
  setElanousConfigDir(configDir); // the relay keeps this computer's own key there
  const asked: string[] = [], said: string[] = [], exits: number[] = [];
  let state = '';
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname; asked.push(path);
    if (path === '/v1/members/connect/start') { state = (JSON.parse(String(init?.body)) as { state: string }).state;
      return Response.json({ id: 'i'.repeat(24), approvalUrl: `https://api.elanous.ai/v1/members/connect/approve?id=${'i'.repeat(24)}`, userCode: 'ABCD-EFGH' }, { status: 201 }); }
    if (path === '/v1/members/connect/poll') return Response.json({ code: 'a'.repeat(43), state });
    if (path === '/v1/members/app-slot/exchange') return Response.json({ sessionToken: 'aps_syntheticWindows', expiresAt: '2099-01-01T00:00:00.000Z', appSlot: { appSlug: 'demo-app' } });
    if (path === '/v1/members/owner') return Response.json({ memberId: 'synthetic-owner' });
    if (path === '/v1/member/keys') chmodSync(configDir, 0o700); // the relay's own files after this follow the rules of the system the test runs on
    if (path === '/v1/member/keys') return Response.json({ id: '11111111-1111-4111-8111-111111111111', key: 'emk_syntheticOnly' }, { status: 201 });
    return new Response('not found', { status: 404 }); // today's relay has no door for a new computer yet
  }) as typeof fetch;
  const run = async (...args: string[]) => {
    const program = new Command();
    registerMemberConnectCommands(program, { configDir: () => configDir, host: { platform, profile }, fetchImpl, sleep: async () => {},
      output: { log: m => said.push(m), error: m => said.push(m) }, exit: code => exits.push(code) });
    await program.parseAsync(['member', 'connect', ...args], { from: 'user' });
  };
  const handoff = (name = 'approved.json', mode = 0o666) => {
    const file = join(configDir, name);
    writeFileSync(file, JSON.stringify({ code: 'synthetic', state: 'synthetic', codeVerifier: 'synthetic' })); chmodSync(file, mode);
    return file;
  };
  return { root, profile, configDir, asked, said, exits, run, handoff, saved: () => existsSync(join(configDir, 'member-session.json')) };
}

test('on Windows the command goes from the approval address to a saved sign-in, and does not say the address answers', async () => {
  const p = pc('win32');
  await p.run();
  expect(p.exits).toEqual([0]);
  expect(p.said.join('\n')).toContain('https://api.elanous.ai/v1/members/connect/approve?id=');
  expect(JSON.parse(readFileSync(join(p.configDir, 'member-session.json'), 'utf8')).appSlug).toBe('demo-app');
  expect(p.asked).toContain('/v1/relay/host-enroll');
  expect(p.said.at(-1)).toContain('주소는 아직 준비되지 않았어요');
  expect(p.said.join('\n')).not.toContain('회원 앱 세션을 연결했습니다.');
  expect(p.said.join('\n')).not.toMatch(/aps_|emk_|a{43}/);
  expect(readdirSync(p.configDir).filter(n => n.includes('handoff'))).toEqual([]);
});

test('on Windows a saved approval file is read, but not a link, a second name for it, or an oversized one', async () => {
  const p = pc('win32');
  await p.run('--handoff-file', p.handoff());
  expect(p.exits).toEqual([0]); expect(p.saved()).toBe(true);
  for (const spoil of [
    (q: ReturnType<typeof pc>) => { const f = join(q.configDir, 'link.json'); symlinkSync(q.handoff(), f); return f; },
    (q: ReturnType<typeof pc>) => { const f = q.handoff(); linkSync(f, join(q.configDir, 'twin.json')); return f; },
    (q: ReturnType<typeof pc>) => { const f = q.handoff(); writeFileSync(f, ' '.repeat(5000)); return f; },
    (q: ReturnType<typeof pc>) => { const f = join(q.root, 'elsewhere.json'); writeFileSync(f, readFileSync(q.handoff())); return f; },
  ]) {
    const q = pc('win32');
    await q.run('--handoff-file', spoil(q));
    expect({ exits: q.exits, asked: q.asked, saved: q.saved() }).toEqual({ exits: [1], asked: [], saved: false });
  }
});

test('on Windows a folder outside the person\'s profile is refused before the server is asked, also through a link inside it', async () => {
  const p = pc('win32', 'outside');
  await p.run();
  expect({ exits: p.exits, asked: p.asked, saved: p.saved() }).toEqual({ exits: [1], asked: [], saved: false });
  await p.run('--handoff-file', p.handoff());
  expect({ exits: p.exits, asked: p.asked, saved: p.saved() }).toEqual({ exits: [1, 1], asked: [], saved: false });
  // the parent folder is the link: the real place counts
  const q = pc('win32'), real = join(q.root, 'Shared'); mkdirSync(join(real, 'inner'), { recursive: true }); symlinkSync(real, join(q.profile, 'link'));
  const key = join(q.profile, 'link', 'member.key'); writeFileSync(key, 'emk_syntheticOnly\n');
  expect(() => privateFile(key, { platform: 'win32', profile: q.profile })).toThrow('regular 0600');
});

test('on Linux and on a Mac the permission number still decides', async () => {
  for (const platform of ['linux', 'darwin'] as const) {
    const p = pc(platform); // the folder is 0o777
    await p.run();
    expect({ exits: p.exits, asked: p.asked }).toEqual({ exits: [1], asked: [] });
    chmodSync(p.configDir, 0o700);
    for (const mode of [0o644, 0o640, 0o604, 0o666]) await p.run('--handoff-file', p.handoff(`h${mode}.json`, mode));
    expect({ exits: p.exits, asked: p.asked, saved: p.saved() }).toEqual({ exits: [1, 1, 1, 1, 1], asked: [], saved: false });
    await p.run('--handoff-file', p.handoff('own.json', 0o600));
    expect(p.exits.at(-1)).toBe(0); expect(p.saved()).toBe(true);
  }
});

test('the member key file follows the same rule', () => {
  const p = pc('win32'), key = join(p.configDir, 'member.key');
  writeFileSync(key, 'emk_syntheticOnly\n'); chmodSync(key, 0o666);
  expect(privateFile(key, { platform: 'win32', profile: p.profile })).toBe('emk_syntheticOnly');
  expect(() => privateFile(key, { platform: 'win32', profile: join(p.root, 'Users', 'other') })).toThrow('regular 0600');
  expect(() => privateFile(key, { platform: 'linux' })).toThrow('regular 0600');
  chmodSync(key, 0o600);
  expect(privateFile(key, { platform: 'linux' })).toBe('emk_syntheticOnly');
});
