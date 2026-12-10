// GRANT-CLASS-LLM-ALL-TOOLS — Claude Code through the relay: settings.json env in, exact bytes back out (COMPUTE-GRANT §9i).
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyClaudeCode, claudeSettingsPath, toolPlan, undoClaudeCode } from './tool-connect.js';

const TOKEN = 'egs_SEATTOKENsim0123456789abcdefghijkl';
const conn = { relay: 'http://relay.test/', token: TOKEN, claudeModel: 'anthropic/claude-haiku-5.5', owner: 'grant_a' };
const home = () => { const h = mkdtempSync(join(tmpdir(), 'tool-connect-')); return { home: h, platform: 'linux' as const, env: {} }; };

describe('Claude Code → class relay (settings.json env)', () => {
  test('no settings yet → env written (base URL · token · class model) owner-only → undo leaves no file', () => {
    const d = home();
    expect(applyClaudeCode(conn, d).ok).toBe(true);
    const p = claudeSettingsPath(d);
    const s = JSON.parse(readFileSync(p, 'utf8'));
    expect(s.env).toEqual({ ANTHROPIC_BASE_URL: 'http://relay.test/llm/anthropic', ANTHROPIC_AUTH_TOKEN: TOKEN, ANTHROPIC_MODEL: conn.claudeModel, ANTHROPIC_DEFAULT_HAIKU_MODEL: conn.claudeModel });
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(undoClaudeCode(d, 'grant_a')).toEqual({ changed: true });
    expect(existsSync(p)).toBe(false);
  });

  test('the person\'s settings are kept · apply twice keeps the first original · untouched since → the exact bytes come back', () => {
    const d = home();
    const p = claudeSettingsPath(d);
    mkdirSync(join(d.home, '.claude'), { recursive: true });
    const mine = '{\n  "theme": "dark",\n  "env": { "ANTHROPIC_BASE_URL": "https://my-own.example", "FOO": "1" }\n}\r\n';
    writeFileSync(p, mine);
    applyClaudeCode(conn, d);
    applyClaudeCode(conn, d);
    const s = JSON.parse(readFileSync(p, 'utf8'));
    expect(s.theme).toBe('dark');
    expect(s.env.FOO).toBe('1');
    expect(s.env.ANTHROPIC_BASE_URL).toBe('http://relay.test/llm/anthropic');
    undoClaudeCode(d);
    expect(readFileSync(p, 'utf8')).toBe(mine);
  });

  test('edited since → only our keys go · the person\'s own earlier value for the same name comes back · their new edit stays', () => {
    const d = home();
    const p = claudeSettingsPath(d);
    mkdirSync(join(d.home, '.claude'), { recursive: true });
    writeFileSync(p, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://my-own.example' } }));
    applyClaudeCode(conn, d);
    const s = JSON.parse(readFileSync(p, 'utf8'));
    s.permissions = { allow: ['Bash(ls)'] };
    writeFileSync(p, JSON.stringify(s));
    undoClaudeCode(d);
    const after = JSON.parse(readFileSync(p, 'utf8'));
    expect(after.env).toEqual({ ANTHROPIC_BASE_URL: 'https://my-own.example' });
    expect(after.permissions).toEqual({ allow: ['Bash(ls)'] });
    expect(readFileSync(p, 'utf8')).not.toContain(TOKEN);
  });

  test('a settings file that is not JSON is left untouched · another code\'s setup is not undone', () => {
    const d = home();
    const p = claudeSettingsPath(d);
    mkdirSync(join(d.home, '.claude'), { recursive: true });
    writeFileSync(p, '{ broken');
    expect(applyClaudeCode(conn, d)).toMatchObject({ ok: false });
    expect(readFileSync(p, 'utf8')).toBe('{ broken');
    const d2 = home();
    applyClaudeCode(conn, d2);
    expect(undoClaudeCode(d2, 'grant_other')).toEqual({ changed: false, notOwner: true });
    expect(readFileSync(claudeSettingsPath(d2), 'utf8')).toContain(TOKEN);
  });

  test('review r1: never set up on this device (no state file) → undo touches nothing — the person\'s own ANTHROPIC_* stay byte for byte', () => {
    const d = home();
    const p = claudeSettingsPath(d);
    mkdirSync(join(d.home, '.claude'), { recursive: true });
    const mine = JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://my-own.example', ANTHROPIC_AUTH_TOKEN: 'my-own-token', ANTHROPIC_MODEL: 'my-model' } });
    writeFileSync(p, mine);
    expect(undoClaudeCode(d, 'grant_a')).toEqual({ changed: false });
    expect(undoClaudeCode(d)).toEqual({ changed: false });
    expect(readFileSync(p, 'utf8')).toBe(mine);
  });

  test('review r1: backup lost → untouched-since file still loses our token (only our keys out, the person\'s other settings stay) · honest «changed»', () => {
    const d = home();
    const p = claudeSettingsPath(d);
    mkdirSync(join(d.home, '.claude'), { recursive: true });
    writeFileSync(p, JSON.stringify({ theme: 'dark', env: { FOO: '1' } }));
    applyClaudeCode(conn, d);
    rmSync(`${p}.eln-class-backup`);
    expect(undoClaudeCode(d, 'grant_a')).toEqual({ changed: true });
    const after = JSON.parse(readFileSync(p, 'utf8'));
    expect(after).toEqual({ theme: 'dark', env: { FOO: '1' } });
    expect(readFileSync(p, 'utf8')).not.toContain(TOKEN);
  });

  test('review r1: backup replaced (hash mismatch) and a key changed by the person since → their value stays, our token goes, the bad backup is not used', () => {
    const d = home();
    const p = claudeSettingsPath(d);
    mkdirSync(join(d.home, '.claude'), { recursive: true });
    writeFileSync(p, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://my-own.example' } }));
    applyClaudeCode(conn, d);
    writeFileSync(`${p}.eln-class-backup`, JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'not-the-original' } }));
    const s = JSON.parse(readFileSync(p, 'utf8'));
    s.env.ANTHROPIC_MODEL = 'model-the-person-chose';
    writeFileSync(p, JSON.stringify(s));
    expect(undoClaudeCode(d)).toEqual({ changed: true });
    const after = JSON.parse(readFileSync(p, 'utf8'));
    expect(after.env).toEqual({ ANTHROPIC_MODEL: 'model-the-person-chose' });
    expect(readFileSync(p, 'utf8')).not.toContain(TOKEN);
  });

  test('review r1: our token still there but the file is no longer JSON → not «changed», an error said, the state kept so undo can run again', () => {
    const d = home();
    const p = claudeSettingsPath(d);
    applyClaudeCode(conn, d);
    const broken = `${readFileSync(p, 'utf8')}\n,,`;
    writeFileSync(p, broken);
    const u = undoClaudeCode(d, 'grant_a');
    expect(u.changed).toBe(false);
    expect(u.error).toContain('not valid JSON');
    expect(u.error).not.toContain(TOKEN);
    writeFileSync(p, broken.slice(0, -3)); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    expect(undoClaudeCode(d, 'grant_a')).toEqual({ changed: true });
    expect(existsSync(p)).toBe(false);
  });

  test('CLAUDE_CONFIG_DIR is followed like Claude Code does', () => {
    const d = home();
    const dir = join(d.home, 'cfg');
    const dd = { ...d, env: { CLAUDE_CONFIG_DIR: dir } };
    applyClaudeCode(conn, dd);
    expect(existsSync(join(dir, 'settings.json'))).toBe(true);
  });

  test('tool plan: Codex written · Claude Code one apply · Claude Desktop gateway values to enter (no token printed) · Antigravity = own personal Google login', () => {
    const rows = toolPlan(conn);
    expect(rows.map((r) => `${r.tool}:${r.how}`)).toEqual(['codex:written', 'claude-code:apply', 'claude-desktop:enter-in-app', 'antigravity:own-login']);
    expect(rows[2]!.values).toMatchObject({ inferenceProvider: 'gateway', inferenceGatewayBaseUrl: 'http://relay.test/llm/anthropic', inferenceGatewayAuthScheme: 'bearer' });
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
  });
});
