import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import {
  assertAuthStoreTargetIsSafeUnderTest,
  assertCodexHomeSafeForStoreWrite,
  assertMirrorTargetIsSafeUnderTest,
  deleteTokens,
  inspectCodexHomePath,
  isRealProdAuthStorePath,
  isTemporaryCodexHomePath,
  loadTokens,
  replaceClientTokensIfCurrent,
  saveTokens,
} from './store.js';
import { collectUnifiedUsage, formatUnifiedUsage } from '../budget/unified-usage.js';
import type { UsageSnapshot } from '../budget/types.js';
import { registerUsageCommand } from '../cli/usage-cli.js';
import { registerSetupCommand } from '../cli/setup-cli.js';
import type { UserConfig } from '../user-config/types.js';

const CAN_SYMLINK = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'ops-auth-symlink-'));
  try { symlinkSync(probe, join(probe, 'l')); return true; } catch { return false; }
  finally { try { rmSync(probe, { recursive: true, force: true }); } catch { /* best-effort */ } }
})();

const FAKE_REAL_HOME = '/Users/operator-fixture';
const FAKE_PROD_ELANOUS_AUTH = join(FAKE_REAL_HOME, '.elanous', 'auth.json');
const FAKE_PROD_XDG_AUTH = join(FAKE_REAL_HOME, '.config', 'elanous', 'auth.json');

const sampleTokens = (tag: string) => ({
  accessToken: `access-${tag}`,
  refreshToken: `refresh-${tag}`,
  expiresAt: Date.now() + 3_600_000,
});

function sampleCodexSnap(): UsageSnapshot {
  return {
    provider: 'codex',
    windows: [{
      kind: 'weekly',
      windowMinutes: 10_080,
      limit: 100,
      used: 20,
      remainingPercent: 80,
      resetsAt: 1_786_163_948_000,
    }],
    credits: { balance: 15, hasCredits: true, unlimited: false },
    fetchedAt: 1,
    source: 'cli-rpc',
  };
}

let root: string;
let savedStateDir: string | undefined;
let savedXdg: string | undefined;
let savedCodexHome: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ops-auth-isolation-'));
  savedStateDir = process.env.ELANOUS_STATE_DIR;
  savedXdg = process.env.XDG_CONFIG_HOME;
  savedCodexHome = process.env.CODEX_HOME;
});

afterEach(() => {
  if (savedStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = savedStateDir;
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = savedCodexHome;
  try { rmSync(root, { recursive: true, force: true }); } catch { /* best-effort */ }
});

describe('OPS-AUTH-TEST-ISOLATION — production auth.json test guard', () => {
  test('refuses writing to real ~/.elanous/auth.json and ~/.config/elanous/auth.json under test runner', () => {
    expect(() => assertAuthStoreTargetIsSafeUnderTest(FAKE_PROD_ELANOUS_AUTH, process.env, FAKE_REAL_HOME))
      .toThrow(/실제 운영 auth\.json/);
    expect(() => assertAuthStoreTargetIsSafeUnderTest(FAKE_PROD_XDG_AUTH, process.env, FAKE_REAL_HOME))
      .toThrow(/실제 운영 auth\.json/);
  });

  test('does not block production processes outside test runner', () => {
    expect(() => assertAuthStoreTargetIsSafeUnderTest(FAKE_PROD_ELANOUS_AUTH, {}, FAKE_REAL_HOME)).not.toThrow();
    expect(() => assertAuthStoreTargetIsSafeUnderTest(FAKE_PROD_XDG_AUTH, {}, FAKE_REAL_HOME)).not.toThrow();
  });

  test('allows isolated temp auth.json and temp HOME under test runner', () => {
    expect(() => assertAuthStoreTargetIsSafeUnderTest(join(root, 'auth.json'), process.env, FAKE_REAL_HOME)).not.toThrow();
    const tempHome = join(root, 'temp-home');
    expect(isRealProdAuthStorePath(join(tempHome, '.elanous', 'auth.json'), tempHome)).toBe(false);
    expect(() => assertAuthStoreTargetIsSafeUnderTest(join(tempHome, '.elanous', 'auth.json'), process.env, tempHome)).not.toThrow();
  });

  test.skipIf(!CAN_SYMLINK)('refuses symlink bypass pointing to fake prod ~/.elanous/auth.json without touching real home', () => {
    const link = join(root, 'elanous-link');
    symlinkSync(join(FAKE_REAL_HOME, '.elanous'), link);
    expect(() => assertAuthStoreTargetIsSafeUnderTest(join(link, 'auth.json'), process.env, FAKE_REAL_HOME))
      .toThrow(/실제 운영 auth\.json/);
  });

  test('saveTokens, deleteTokens, and replaceClientTokensIfCurrent all enforce the guard before touching disk', () => {
    expect(() => saveTokens('openai-codex', sampleTokens('incident-1201'), {
      codexHome: join(root, 'codex'),
      mirrorCodex: false,
      guardRealHome: FAKE_REAL_HOME,
    }, FAKE_PROD_ELANOUS_AUTH))
      .toThrow(/실제 운영 auth\.json/);
    expect(() => deleteTokens('openai-codex', FAKE_PROD_ELANOUS_AUTH, FAKE_REAL_HOME))
      .toThrow(/실제 운영 auth\.json/);
    expect(() => replaceClientTokensIfCurrent(
      'anthropic',
      null,
      sampleTokens('client'),
      { clientId: 'cid', authMode: 'oauth' },
      FAKE_PROD_ELANOUS_AUTH,
      undefined,
      FAKE_REAL_HOME,
    )).toThrow(/실제 운영 auth\.json/);
  });

  test('pre-existing /tmp codexHome on one entry does not brick unrelated saves, recovery writes, or deletes', () => {
    const storePath = join(root, 'auth-existing-poison.json');
    writeFileSync(storePath, JSON.stringify({
      version: 1,
      providers: {
        'openai-codex:poisoned': {
          tokens: sampleTokens('old'),
          lastRefresh: new Date().toISOString(),
          codexHome: '/tmp/poisoned-codex-home',
        },
      },
    }), 'utf8');
    // Unrelated provider write succeeds despite poisoned sibling entry.
    expect(() => saveTokens('anthropic', sampleTokens('anth'), { mirrorCodex: false }, storePath)).not.toThrow();
    expect(loadTokens('anthropic', storePath)?.tokens.accessToken).toBe('access-anth');
    // Recovery write with clean persistent codexHome succeeds.
    const cleanHome = join(root, 'clean-home');
    mkdirSync(cleanHome, { recursive: true });
    expect(() => saveTokens('openai-codex:poisoned', sampleTokens('recovered'), {
      codexHome: cleanHome,
      mirrorCodex: false,
    }, storePath)).not.toThrow();
    expect(loadTokens('openai-codex:poisoned', storePath)?.codexHome).toBe(cleanHome);
    // Deleting a poisoned entry succeeds too.
    expect(deleteTokens('openai-codex:poisoned', storePath)).toBe(true);
    const afterDelete = JSON.parse(readFileSync(storePath, 'utf8')) as { providers: Record<string, unknown> };
    expect(afterDelete.providers['openai-codex:poisoned']).toBeUndefined();
  });

  test('blocks named ~/.codex-* mirror paths under test runner too', () => {
    expect(() => assertMirrorTargetIsSafeUnderTest(join(FAKE_REAL_HOME, '.codex-new', 'auth.json'), process.env, FAKE_REAL_HOME))
      .toThrow(/실제 ~\/\.codex\* 계정 미러/);
    expect(() => assertMirrorTargetIsSafeUnderTest(join(root, '.codex-new', 'auth.json'), process.env, FAKE_REAL_HOME))
      .not.toThrow();
  });

  test.skipIf(!CAN_SYMLINK)('blocks ~/.codex-team symlink pointing outside realHomeDir and external symlink pointing into ~/.codex-team', () => {
    const fakeHome = join(root, 'persistent-home');
    const outsidePersistent = join(root, 'outside-persistent-mirror');
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(outsidePersistent, { recursive: true });
    symlinkSync(outsidePersistent, join(fakeHome, '.codex-team'));

    // Raw target sits inside ~/.codex-team even though realpath resolves outside fakeHome.
    expect(() => assertMirrorTargetIsSafeUnderTest(
      join(fakeHome, '.codex-team', 'auth.json'),
      process.env,
      fakeHome,
      { isTempPath: () => false },
    )).toThrow(/실제 ~\/\.codex\* 계정 미러/);

    // External symlink pointing to ~/.codex-team/auth.json resolves inside FAKE_REAL_HOME.
    const externalAlias = join(root, 'mirror-alias');
    symlinkSync(join(FAKE_REAL_HOME, '.codex-team'), externalAlias);
    expect(() => assertMirrorTargetIsSafeUnderTest(join(externalAlias, 'auth.json'), process.env, FAKE_REAL_HOME))
      .toThrow(/실제 ~\/\.codex\* 계정 미러/);
  });

  test('defense-in-depth refuses persisting a /tmp codexHome into real prod auth.json even outside test runner', () => {
    expect(() => assertCodexHomeSafeForStoreWrite(FAKE_PROD_ELANOUS_AUTH, '/tmp/elanous-test-codex-home-123', FAKE_REAL_HOME))
      .toThrow(/임시 경로 codexHome/);
    expect(() => assertCodexHomeSafeForStoreWrite(FAKE_PROD_XDG_AUTH, join(tmpdir(), 'codex-tmp'), FAKE_REAL_HOME))
      .toThrow(/임시 경로 codexHome/);
    // Isolated temp auth.json can legitimately store temp codexHome in tests
    expect(() => assertCodexHomeSafeForStoreWrite(join(root, 'auth.json'), join(root, 'codex'), FAKE_REAL_HOME))
      .not.toThrow();
    // Persistent non-temp codexHome into prod auth.json is allowed
    expect(() => assertCodexHomeSafeForStoreWrite(FAKE_PROD_ELANOUS_AUTH, join(FAKE_REAL_HOME, '.codex-new'), FAKE_REAL_HOME))
      .not.toThrow();
  });
});

describe('OPS-AUTH-TEST-ISOLATION — inspectCodexHomePath classifier', () => {
  test('classifies /tmp, tmpdir, and missing paths as RED and existing persistent path as ok', () => {
    expect(isTemporaryCodexHomePath('/tmp/codex-test')).toBe(true);
    expect(isTemporaryCodexHomePath('/private/tmp/codex-test')).toBe(true);
    expect(isTemporaryCodexHomePath('/var/tmp/codex-test')).toBe(true);
    expect(isTemporaryCodexHomePath(join(tmpdir(), 'codex-test'))).toBe(true);
    expect(isTemporaryCodexHomePath('/Users/operator-fixture/.codex')).toBe(false);

    expect(inspectCodexHomePath('/tmp/codex-test', { exists: () => true })).toMatchObject({
      status: 'red',
      reason: 'temp-path',
      home: '/tmp/codex-test',
    });
    expect(inspectCodexHomePath('/Users/operator-fixture/.codex-gone', { exists: () => false })).toMatchObject({
      status: 'red',
      reason: 'missing-path',
      home: '/Users/operator-fixture/.codex-gone',
    });
    expect(inspectCodexHomePath('/Users/operator-fixture/.codex', { exists: () => true })).toEqual({ status: 'ok' });
    expect(inspectCodexHomePath(undefined, { exists: () => false })).toEqual({ status: 'ok' });
  });
});

describe('OPS-AUTH-TEST-ISOLATION — usage goes RED on /tmp or missing codexHome', () => {
  test('collectUnifiedUsage marks /tmp and missing codexHome rows RED without calling fetchCodex on poisoned homes', async () => {
    const fetchedHomes: string[] = [];
    const existingHomes = new Set(['/Users/operator-fixture/.codex-good']);
    const report = await collectUnifiedUsage({
      listCodexAccounts: () => [
        { name: 'default', storeKey: 'openai-codex' },
        { name: 'missing', storeKey: 'openai-codex:missing' },
        { name: 'good', storeKey: 'openai-codex:good' },
      ],
      loadCodexHome: (key) => key === 'openai-codex'
        ? '/tmp/elanous-test-codex-home-999'
        : key === 'openai-codex:missing'
          ? '/Users/operator-fixture/.codex-deleted'
          : '/Users/operator-fixture/.codex-good',
      codexHomeExists: (p) => existingHomes.has(p),
      validateCodexHome: true,
      fetchCodex: async (opts) => {
        fetchedHomes.push(opts.codexHome ?? '(none)');
        return sampleCodexSnap();
      },
      resolveGrokCredential: () => null,
      openRouterKey: () => undefined,
      resolveClaudeToken: () => null,
      zaiKey: () => undefined,
    });

    expect(fetchedHomes).toEqual(['/Users/operator-fixture/.codex-good']);

    const def = report.rows.find((r) => r.accountName === 'default')!;
    expect(def.credits).toMatchObject({ status: 'error' });
    expect(def.codexHomeHealth).toEqual({ status: 'red', reason: 'temp-path', home: '/tmp/elanous-test-codex-home-999' });
    expect(def.note).toContain('⛔ RED');

    const missing = report.rows.find((r) => r.accountName === 'missing')!;
    expect(missing.credits).toMatchObject({ status: 'error' });
    expect(missing.codexHomeHealth).toEqual({ status: 'red', reason: 'missing-path', home: '/Users/operator-fixture/.codex-deleted' });
    expect(missing.note).toContain('⛔ RED');

    const good = report.rows.find((r) => r.accountName === 'good')!;
    expect(good.credits.status).toBe('ok');
    expect(good.codexHomeHealth).toBeUndefined();

    const formatted = formatUnifiedUsage(report);
    expect(formatted).toContain('⛔ RED codexHome (default): temp-path (/tmp/elanous-test-codex-home-999)');
    expect(formatted).toContain('⛔ RED codexHome (missing): missing-path (/Users/operator-fixture/.codex-deleted)');
  });

  test('usage CLI exits 1 (RED) in both text and --json modes when codexHome is poisoned or missing', async () => {
    for (const args of [['usage'], ['usage', '--json']]) {
      const lines: string[] = [];
      const codes: number[] = [];
      const program = new Command();
      registerUsageCommand(program, {
        collect: () => collectUnifiedUsage({
          listCodexAccounts: () => [{ name: 'default', storeKey: 'openai-codex' }],
          loadCodexHome: () => '/tmp/elanous-test-codex-home-123',
          codexHomeExists: () => true,
          validateCodexHome: true,
          fetchCodex: async () => sampleCodexSnap(),
          resolveGrokCredential: () => null,
          openRouterKey: () => undefined,
          resolveClaudeToken: () => null,
          zaiKey: () => undefined,
        }),
        creditPlan: () => null,
        authoringPay: () => null,
        readRunLogs: () => [],
        out: { log: (s) => lines.push(s) },
        setExitCode: (code) => codes.push(code),
      });
      await program.parseAsync(args, { from: 'user' });
      expect(codes).toEqual([1]);
      const joined = lines.join('\n');
      expect(joined).toContain('temp-path');
    }
  });
});

describe('OPS-AUTH-TEST-ISOLATION — setup goes RED on /tmp or missing codexHome', () => {
  async function runSetupWithAuth(authPayload: object, existingPaths: ReadonlySet<string>) {
    const output: string[] = [];
    const exitCodes: number[] = [];
    const files = new Map<string, string>([
      ['/home/operator/.elanous/auth.json', JSON.stringify(authPayload)],
      ['/home/operator/.codex/auth.json', JSON.stringify({ tokens: { access_token: 'a', refresh_token: 'r' } })],
    ]);
    const program = new Command();
    registerSetupCommand(program, {
      homeDir: () => '/home/operator',
      exists: (p) => files.has(p) || existingPaths.has(p),
      readFile: (p) => {
        const value = files.get(p);
        if (value === undefined) throw new Error(`missing file: ${p}`);
        return value;
      },
      getUserConfig: () => ({ llm: { provider: 'openai-codex' }, chat: { fastPath: true }, skills: { deny: [] } }) as unknown as UserConfig,
      detectSkillCliAuth: () => [],
      runDoctor: () => ({
        ok: true,
        credentials: [],
        externalCommands: [
          { name: 'codex', tier: 'required', status: 'found' },
          { name: 'git', tier: 'capability', status: 'found' },
        ],
      }),
      out: { log: (line) => output.push(line), error: (line) => output.push(line) },
      setExitCode: (code) => exitCodes.push(code),
      firstRunTopics: false,
    });
    await program.parseAsync(['node', 'elanous', 'setup', '--non-interactive']);
    return { text: output.join('\n'), exitCodes };
  }

  test('marks setup RED (missing login + unavailable + exit 1) when openai-codex codexHome is /tmp', async () => {
    const res = await runSetupWithAuth({
      version: 1,
      providers: {
        'openai-codex': {
          tokens: { accessToken: 'tok-a', refreshToken: 'tok-r' },
          codexHome: '/tmp/elanous-test-codex-home-42',
        },
      },
    }, new Set(['/tmp/elanous-test-codex-home-42']));

    expect(res.exitCodes).toEqual([1]);
    expect(res.text).toContain('missing: elanous OpenAI Codex login');
    expect(res.text).toContain('⛔ RED: auth.json invalid codexHome');
    expect(res.text).toContain('temporary directory (/tmp/elanous-test-codex-home-42)');
    expect(res.text.slice(res.text.indexOf('Unavailable until setup is complete:'))).toContain('- OpenAI Codex-backed elanous sessions');
  });

  test('marks setup RED (exit 1) when any Codex account codexHome does not exist on disk', async () => {
    const res = await runSetupWithAuth({
      version: 1,
      providers: {
        'openai-codex': {
          tokens: { accessToken: 'tok-a', refreshToken: 'tok-r' },
        },
        'openai-codex:team': {
          tokens: { accessToken: 'tok-b', refreshToken: 'tok-r2' },
          codexHome: '/home/operator/.codex-deleted',
        },
      },
    }, new Set(['/home/operator/.codex']));

    expect(res.exitCodes).toEqual([1]);
    expect(res.text).toContain('missing: elanous OpenAI Codex login');
    expect(res.text).toContain('openai-codex:team codexHome path does not exist (/home/operator/.codex-deleted)');
  });

  test('stays green (completed + exit 0) when codexHome is a real existing persistent directory', async () => {
    const res = await runSetupWithAuth({
      version: 1,
      providers: {
        'openai-codex': {
          tokens: { accessToken: 'tok-a', refreshToken: 'tok-r' },
          codexHome: '/home/operator/.codex',
        },
      },
    }, new Set(['/home/operator/.codex']));

    expect(res.exitCodes).toEqual([0]);
    expect(res.text).toContain('completed: elanous OpenAI Codex login');
    expect(res.text).not.toContain('⛔ RED');
    expect(res.text.slice(res.text.indexOf('Available now:'), res.text.indexOf('Unavailable until setup is complete:')))
      .toContain('- OpenAI Codex-backed elanous sessions');
  });
});
