// CLASS CODE on Windows (COMPUTE-GRANT §9c · 대표 12-08 23:5x «윈도우즈 데스크탑에 크레덴셜 처리 내용이 잘 들어가게») — the student's PC
// side of a redeem as Windows sees it: the key file is made owner-only before the key is in it (icacls argv = path ⊕ SID, never
// the key) · Notepad's BOM and CRLF survive · undo gives the original bytes back (absent → absent) · $CODEX_HOME is honoured the
// way Codex looks it up. No shadow mode: these scenes, then the live check on the Windows test host.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyClassLlm, codexClassStatePath, codexConfigPath, codexEnvPath, codexHomeDir, parseWhoamiSid, undoClassLlm, windowsOwnerOnlyArgs, type ClassLlmSetup, type CodexSetupDeps } from './codex-setup.js';

const KEY = 'sk-or-v1-WINSIMKEY0123456789abcdef0123456789';
const setup: ClassLlmSetup = { provider: 'openrouter', apiBase: 'https://openrouter.test/api/v1', providerId: 'elanous-openrouter', profile: 'elanous-class', envKey: 'OPENROUTER_API_KEY', model: 'openai/gpt-5-mini', wireApi: 'responses', key: KEY };
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';

/** A Windows device: protect = what icacls would be asked (recorded), and what the file held at that moment. */
function windowsPc(extra: Partial<CodexSetupDeps> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'class-win-'));
  const calls: Array<{ args: string[]; bytesAtProtect: number }> = [];
  const deps: CodexSetupDeps = { home, platform: 'win32', env: {}, protect: (p) => { calls.push({ args: windowsOwnerOnlyArgs(p, SID), bytesAtProtect: statSync(p).size }); }, ...extra };
  const codex = join(home, '.codex');
  return { home, deps, calls, codex, cfg: () => codexConfigPath(home, deps.env), env: () => codexEnvPath(home, deps.env) };
}

describe('class code — Windows credential handling', () => {
  test('the key file is made owner-only while still empty · icacls argv carries the path and SID, never the key', async () => {
    const pc = windowsPc();
    const r = await applyClassLlm(setup, pc.deps);
    expect(r.ok).toBe(true);
    // 출처: 내부 문서 `COMPUTE-GRANT` §9c — at least the .env temp file is made owner-only
    expect(pc.calls.length).toBeGreaterThanOrEqual(1);
    for (const c of pc.calls) {
      expect(c.bytesAtProtect).toBe(0);
      expect(c.args).toEqual([c.args[0]!, '/inheritance:r', '/grant:r', `*${SID}:F`]);
      expect(c.args.join(' ')).not.toContain(KEY);
    }
    expect(pc.calls[0]!.args[0]!.startsWith(join(pc.codex, '.env'))).toBe(true);
    expect(readFileSync(pc.env(), 'utf8')).toContain(`OPENROUTER_API_KEY=${KEY}`);
    expect(readFileSync(pc.cfg(), 'utf8')).not.toContain(KEY);
    expect(readFileSync(codexClassStatePath(pc.home), 'utf8')).not.toContain(KEY);
    // no temp file left behind
    expect(readdirSync(pc.codex).filter((f) => f.includes('eln-tmp'))).toEqual([]);
  });

  test('owner-only fails → nothing written, the error names no key', async () => {
    const pc = windowsPc({ protect: () => { throw new Error(`icacls failed for ${KEY}`); } });
    const r = await applyClassLlm(setup, pc.deps);
    expect(r.ok).toBe(false);
    expect(r.detail).not.toContain(KEY);
    expect(existsSync(pc.env())).toBe(false);
    expect(existsSync(pc.cfg())).toBe(false);
    expect(readdirSync(pc.codex).filter((f) => f.includes('eln-tmp'))).toEqual([]);
  });

  test('Notepad file (BOM ⊕ CRLF ⊕ no final newline): BOM stays first · undo = the original bytes', async () => {
    const pc = windowsPc();
    mkdirSync(pc.codex, { recursive: true });
    const original = '\uFEFFmodel = "gpt-5"\r\nprofile = "work"\r\n\r\n[profiles.work]\r\nmodel = "o3"';
    const envOriginal = 'OTHER=1\r\nMORE=2';
    writeFileSync(pc.cfg(), original);
    writeFileSync(pc.env(), envOriginal);
    expect((await applyClassLlm(setup, pc.deps)).ok).toBe(true);
    const cfg = readFileSync(pc.cfg(), 'utf8');
    expect(cfg.startsWith('\uFEFFmodel_provider = "elanous-openrouter"')).toBe(true);
    expect(cfg).not.toMatch(/^\uFEFF?profile\s*=/m);
    expect(cfg).toContain('# eln-class-prev # profile = "work"\r');
    expect(readFileSync(pc.env(), 'utf8').startsWith(envOriginal)).toBe(true);
    // a second redeem on the same PC (fresh key) keeps the first original
    expect((await applyClassLlm({ ...setup, key: `${KEY}2` }, pc.deps)).ok).toBe(true);
    expect(readFileSync(pc.env(), 'utf8').match(/OPENROUTER_API_KEY=/g)).toHaveLength(1);
    const u = await undoClassLlm(setup.envKey, pc.deps);
    expect(u).toEqual({ configChanged: true, envCleared: true });
    expect(readFileSync(pc.cfg(), 'utf8')).toBe(original);
    expect(readFileSync(pc.env(), 'utf8')).toBe(envOriginal);
    expect(existsSync(`${pc.cfg()}.eln-class-backup`)).toBe(false); // the folder is as it was
    expect(existsSync(codexClassStatePath(pc.home))).toBe(false);
  });

  test('a fresh PC (no ~/.codex files): undo leaves no config.toml and no .env behind', async () => {
    const pc = windowsPc();
    expect((await applyClassLlm(setup, pc.deps)).ok).toBe(true);
    await undoClassLlm(setup.envKey, pc.deps);
    expect(existsSync(pc.cfg())).toBe(false);
    expect(existsSync(pc.env())).toBe(false);
    expect(existsSync(`${pc.cfg()}.eln-class-backup`)).toBe(false);
  });

  test('edited after the setup (the person added an MCP server): undo takes only ours out, the edit stays', async () => {
    const pc = windowsPc();
    mkdirSync(pc.codex, { recursive: true });
    writeFileSync(pc.cfg(), 'model = "gpt-5"\r\n');
    await applyClassLlm(setup, pc.deps);
    writeFileSync(pc.cfg(), `${readFileSync(pc.cfg(), 'utf8')}\n[mcp_servers.x]\ncommand = "x"\n`);
    await undoClassLlm(setup.envKey, pc.deps);
    const after = readFileSync(pc.cfg(), 'utf8');
    expect(after).toContain('model = "gpt-5"');
    expect(after).toContain('[mcp_servers.x]');
    expect(after).not.toContain('elanous');
    expect(existsSync(pc.env())).toBe(false);
  });

  test('$CODEX_HOME moves the files exactly as Codex looks them up · a missing one stops the setup (Codex would not start either)', async () => {
    const pc = windowsPc();
    const moved = join(pc.home, 'CodexHome');
    mkdirSync(moved);
    expect(codexHomeDir(pc.home, { CODEX_HOME: moved })).toBe(moved);
    expect(codexHomeDir(pc.home, { CODEX_HOME: '' })).toBe(join(pc.home, '.codex'));
    const r = await applyClassLlm(setup, { ...pc.deps, env: { CODEX_HOME: moved } });
    expect(r.envPath).toBe(join(moved, '.env'));
    expect(existsSync(join(moved, 'config.toml'))).toBe(true);
    expect(existsSync(join(pc.home, '.codex', '.env'))).toBe(false);
    const missing = await applyClassLlm(setup, { ...pc.deps, env: { CODEX_HOME: join(pc.home, 'nope') } });
    expect(missing.ok).toBe(false);
    expect(missing.detail).toContain('does not exist');
    expect(existsSync(join(pc.home, 'nope'))).toBe(false);
    expect(existsSync(join(pc.home, '.codex'))).toBe(false); // never a quiet fallback
  });

  test('a line of the person\'s own with the same name in .env: stopped with the reason (Codex would take whichever line is last)', async () => {
    const pc = windowsPc();
    mkdirSync(pc.codex, { recursive: true });
    writeFileSync(pc.env(), 'OPENROUTER_API_KEY=sk-or-v1-their-own\n');
    const r = await applyClassLlm(setup, pc.deps);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('already set');
    expect(readFileSync(pc.env(), 'utf8')).toBe('OPENROUTER_API_KEY=sk-or-v1-their-own\n');
    expect(existsSync(pc.cfg())).toBe(false);
  });

  test('two codes on one PC: B replaces A in Codex · removing A leaves B · removing B gives the original back', async () => {
    const pc = windowsPc();
    mkdirSync(pc.codex, { recursive: true });
    const original = 'model = "gpt-5"\r\n';
    writeFileSync(pc.cfg(), original);
    expect((await applyClassLlm(setup, pc.deps, 'grant-A')).ok).toBe(true);
    expect((await applyClassLlm({ ...setup, key: `${KEY}B` }, pc.deps, 'grant-B')).ok).toBe(true);
    const a = await undoClassLlm(setup.envKey, pc.deps, 'grant-A');
    expect(a.notOwner).toBe(true);
    expect(readFileSync(pc.env(), 'utf8')).toContain(`${KEY}B`);
    await undoClassLlm(setup.envKey, pc.deps, 'grant-B');
    expect(readFileSync(pc.cfg(), 'utf8')).toBe(original);
    expect(existsSync(pc.env())).toBe(false);
  });

  test('Terra #44400 r2: code B fails half-way over code A — A\'s settings, key and state come back exactly (then A undoes to the original)', async () => {
    const pc = windowsPc();
    mkdirSync(pc.codex, { recursive: true });
    const original = 'model = "gpt-5"\r\n';
    writeFileSync(pc.cfg(), original);
    expect((await applyClassLlm(setup, pc.deps, 'grant-A')).ok).toBe(true);
    const aCfg = readFileSync(pc.cfg(), 'utf8'); const aEnv = readFileSync(pc.env(), 'utf8'); const aState = readFileSync(codexClassStatePath(pc.home), 'utf8');
    mkdirSync(`${pc.cfg()}.${process.pid}.eln-tmp`); // the config write of B fails after its .env write
    const b = await applyClassLlm({ ...setup, key: `${KEY}B` }, pc.deps, 'grant-B');
    expect(b.ok).toBe(false);
    expect(b.detail).not.toContain(KEY);
    expect(readFileSync(pc.cfg(), 'utf8')).toBe(aCfg);
    expect(readFileSync(pc.env(), 'utf8')).toBe(aEnv);
    expect(readFileSync(codexClassStatePath(pc.home), 'utf8')).toBe(aState);
    const { rmSync } = await import('node:fs');
    rmSync(`${pc.cfg()}.${process.pid}.eln-tmp`, { recursive: true });
    await undoClassLlm(setup.envKey, pc.deps, 'grant-A');
    expect(readFileSync(pc.cfg(), 'utf8')).toBe(original);
  });

  test('train review ①: our section is there but the state file is gone — a new setup never records «absent», undo never deletes the person\'s config', async () => {
    const pc = windowsPc();
    mkdirSync(pc.codex, { recursive: true });
    writeFileSync(pc.cfg(), 'model = "gpt-5"\n[mcp_servers.x]\ncommand = "x"\n');
    writeFileSync(pc.env(), 'OTHER=1\n');
    expect((await applyClassLlm(setup, pc.deps, 'grant-A')).ok).toBe(true);
    const { rmSync } = await import('node:fs');
    rmSync(codexClassStatePath(pc.home)); // lost (a cleaner, a copy to a new PC …)
    // With no record the key line may have been edited; require manual cleanup instead of guessing.
    expect((await applyClassLlm({ ...setup, key: `${KEY}2` }, pc.deps, 'grant-A')).ok).toBe(false);
    writeFileSync(pc.env(), 'OTHER=1\n');
    expect((await applyClassLlm({ ...setup, key: `${KEY}2` }, pc.deps, 'grant-A')).ok).toBe(true);
    await undoClassLlm(setup.envKey, pc.deps, 'grant-A');
    expect(existsSync(pc.cfg())).toBe(true);
    const cfg = readFileSync(pc.cfg(), 'utf8');
    expect(cfg).toContain('model = "gpt-5"');
    expect(cfg).toContain('[mcp_servers.x]');
    expect(cfg).not.toContain('elanous');
    expect(readFileSync(pc.env(), 'utf8')).toBe('OTHER=1\n');
  });

  test('whoami /user /fo csv /nh → the SID (Korean Windows prints the name in its own code page — only the SID is read)', () => {
    expect(parseWhoamiSid(`"elangram\\joosu","${SID}"\r\n`)).toBe(SID);
    expect(parseWhoamiSid('"\xb5\xa5\\x","S-1-12-1-2-3-4"')).toBe('S-1-12-1-2-3-4');
    expect(parseWhoamiSid('error')).toBeNull();
  });
});

import { redeemCode } from './client.js';
import { configureMeshySeat } from './codex-setup.js';
import { newSeatToken, newShareCode, parseGrantPolicy } from './policy.js';
import grantPolicy from '../../../graphs/policies/compute-grant.yaml';

test('Meshy redeem writes only the URL and bearer variable, protects the token and restores both files', async () => {
  const pc = windowsPc();
  mkdirSync(pc.codex);
  const config = '\uFEFF# personal\r\n[projects]\r\n# keep';
  const env = 'USER_VAR=kept\r\n\r\n';
  writeFileSync(pc.cfg(), config);
  writeFileSync(pc.env(), env);
  const relay = 'https://' + parseGrantPolicy(grantPolicy).relay.bind;
  const token = newSeatToken(), code = newShareCode();
  const secret = 'synthetic-provider-secret';
  const redeem = (job: string) => redeemCode(code, { install: 'sim-device', name: 'sim', relay, meshyCodex: pc.deps,
    seatsPath: join(pc.home, 'seats.json'), fetch: async () => Response.json({ token, seat: 'seat', grant: 'grant',
      key: secret, badge: { from: 'Simulation', until: '2027-01-02', jobs: [job] } }) });
  expect((await redeem('image-to-3d')).ok).toBe(true);
  expect(readFileSync(pc.cfg(), 'utf8')).toBe(config);
  for (const job of ['text-to-3d', 'image-to-3d-meshy']) expect((await redeem(job)).ok).toBe(true);
  const text = readFileSync(pc.cfg(), 'utf8');
  expect(text).not.toContain(token);
  expect(text).not.toContain(secret);
  expect((Bun.TOML.parse(text.slice(1)) as { mcp_servers: unknown }).mcp_servers).toEqual({
    'elanous-meshy': { url: relay + '/mcp', bearer_token_env_var: 'ELANOUS_MESHY_SEAT' },
  });
  expect(readFileSync(pc.env(), 'utf8')).toContain('ELANOUS_MESHY_SEAT=' + token);
  expect(pc.calls[0]?.bytesAtProtect).toBe(0);
  expect(() => configureMeshySeat(pc.deps, { relay: relay + '/other', token: newSeatToken() })).toThrow('changing relays');
  expect(readFileSync(pc.cfg(), 'utf8')).toBe(text);
  expect(configureMeshySeat(pc.deps)).toBe(true);
  expect(readFileSync(pc.cfg())).toEqual(Buffer.from(config));
  expect(readFileSync(pc.env())).toEqual(Buffer.from(env));
});

test('Meshy ACL failure rolls back config and leaves no token', () => {
  const pc = windowsPc({ protect: () => { throw new Error('ACL failed'); } });
  const relay = 'https://' + parseGrantPolicy(grantPolicy).relay.bind;
  expect(() => configureMeshySeat(pc.deps, { relay, token: newSeatToken() })).toThrow('ACL failed');
  expect(existsSync(pc.cfg())).toBe(false);
  expect(existsSync(pc.env())).toBe(false);
});
