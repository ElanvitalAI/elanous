// ACP-PARITY-DOCTOR (내부 문서 `ACP-PARITY` row 45) — doctor shows subscription-brain readiness from the
// vendor CLIs' own status (no model call): installed · signed in · plan vs API key · window left · exact next step.
// Expectations are literals; the CLI answers are shapes captured 12-03.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatSubscriptionBrains, probeSubscriptionBrains } from '../src/cli/doctor-subscription-brains';

const NOW = new Date('2026-12-03T04:00:00Z');
const AGY_USAGE = 'Gemini Models\tFive Hour Limit Remaining\t100%\t2026-12-03T08:02:10Z\nGemini Models\tWeekly Limit Remaining\t30%\t2026-12-04T23:22:10Z\n';
const CLAUDE_USAGE = 'Current week (all models): 46% used · resets Dec 9 at 11am (Asia/Seoul)\n';

function fakeRun(answers: Record<string, string | Error>) {
  const asked: string[] = [];
  return {
    asked,
    run: async (command: string, args: readonly string[]) => {
      const key = `${command} ${args.join(' ')}`;
      asked.push(key);
      const a = answers[key];
      if (a instanceof Error) throw a;
      return a ?? '';
    },
  };
}

describe('subscription brains in doctor', () => {
  test('both ready: plan sign-in, windows left, the model ref to use', async () => {
    const f = fakeRun({
      'claude auth status --json': JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }),
      'claude -p /usage': CLAUDE_USAGE,
      'agy -p /usage': AGY_USAGE,
    });
    const brains = await probeSubscriptionBrains({ installed: () => true, run: f.run, now: () => NOW, codexSignedIn: () => true,
      grokSignedIn: () => true, keyPresent: (v) => v === 'glm' });
    expect(formatSubscriptionBrains(brains)).toEqual([
      'Subscription brains (no API key):',
      '  codex · ready (subscription) · use: elanous --provider openai-codex',
      '  claude · ready (subscription) · all models week 54% left · use: elanous --model claude:sonnet',
      '  agy · ready (subscription) · Gemini Models 5h 100% left · Gemini Models week 30% left · use: elanous --model agy:gemini-4-hydrogen-high',
      '  grok · ready (subscription) · use: elanous --provider grok',
      '  glm · ready (GLM Coding Plan key) · use: elanous --provider glm',
      '  openrouter · no key — optional: run `elanous login openrouter` (pay-as-you-go key, then pick a model)',
    ]);
    expect(f.asked.sort()).toEqual(['agy --version', 'agy -p /usage', 'claude -p /usage', 'claude auth status --json']);
  });

  test('not installed · signed out · API-key login each name the exact next step', async () => {
    const f = fakeRun({ 'claude auth status --json': JSON.stringify({ loggedIn: true, authMethod: 'api_key' }) });
    const brains = await probeSubscriptionBrains({ installed: (cli) => cli === 'claude', run: f.run, now: () => NOW, codexSignedIn: () => false,
      grokSignedIn: () => false, keyPresent: (v) => v === 'openrouter' });
    expect(formatSubscriptionBrains(brains)).toEqual([
      'Subscription brains (no API key):',
      '  codex · not signed in — optional: run `elanous login chatgpt`',
      '  claude · signed in with an API key, not a Claude subscription — run `elanous login claude` and sign in with your Claude account to use your plan',
      '  agy · not installed — optional: run `elanous login google` and sign in with Google (installs it)',
      '  grok · not signed in — optional: run `elanous login grok` and sign in with your X account (SuperGrok / X Premium+)',
      '  glm · no key — optional: run `elanous login glm` and paste your GLM Coding Plan key',
      '  openrouter · key found (pay-as-you-go, billed per use) · to use it: `elanous login openrouter` and pick a model',
    ]);
    // An API-key login is not a subscription: its usage is not read.
    expect(f.asked).toEqual(['claude auth status --json']);
    const out = await probeSubscriptionBrains({ installed: () => true, now: () => NOW, codexSignedIn: () => true,
      grokSignedIn: () => false, keyPresent: () => false,
      run: fakeRun({ 'claude auth status --json': JSON.stringify({ loggedIn: false }), 'agy -p /usage': new Error('not signed in') }).run });
    expect(formatSubscriptionBrains(out).slice(2, 4)).toEqual([
      '  claude · not signed in — run `elanous login claude` and sign in with your Claude account',
      '  agy · installed · sign-in not confirmed — if a turn fails, run `elanous login google` and sign in with Google',
    ]);
  });

  test('agy on PATH, off PATH (~/.local/bin), and absent states', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-doctor-path-'));
    try {
      const home = join(dir, 'home');
      const localBin = join(home, '.local', 'bin');
      const pathDir = join(dir, 'path-bin');
      mkdirSync(localBin, { recursive: true });
      mkdirSync(pathDir, { recursive: true });
      const writeAgy = (target: string) => writeFileSync(target, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.5.27"; exit 0; fi
if [ "$1" = "-p" ] && [ "$2" = "/usage" ]; then
  printf 'Gemini Models\\tFive Hour Limit Remaining\\t100%%\\t2026-12-03T08:02:10Z\\n'
  exit 0
fi
exit 1
`, { mode: 0o755 });

      // Absent
      const absent = await probeSubscriptionBrains({
        env: { HOME: home, PATH: pathDir },
        platform: 'linux',
        codexSignedIn: () => false,
        grokSignedIn: () => false,
        keyPresent: () => false,
      });
      const absentAgy = absent.find((b) => b.cli === 'agy')!;
      expect(absentAgy.installed).toBe(false);
      expect(formatSubscriptionBrains(absent)).toContain('  agy · not installed — optional: run `elanous login google` and sign in with Google (installs it)');

      // Off PATH (~/.local/bin/agy)
      writeAgy(join(localBin, 'agy'));
      const offPath = await probeSubscriptionBrains({
        env: { HOME: home, PATH: pathDir },
        platform: 'linux',
        codexSignedIn: () => false,
        grokSignedIn: () => false,
        keyPresent: () => false,
      });
      const offPathAgy = offPath.find((b) => b.cli === 'agy')!;
      expect(offPathAgy.installed).toBe(true);
      expect(offPathAgy.onPath).toBe(false);
      expect(offPathAgy.version).toBe('1.5.27');
      const offPathLines = formatSubscriptionBrains(offPath);
      expect(offPathLines.some((l) => l.includes('agy (v1.5.27) · ready (subscription) · off PATH'))).toBe(true);

      // On PATH
      writeAgy(join(pathDir, 'agy'));
      const onPath = await probeSubscriptionBrains({
        env: { HOME: home, PATH: pathDir },
        platform: 'linux',
        codexSignedIn: () => false,
        grokSignedIn: () => false,
        keyPresent: () => false,
      });
      const onPathAgy = onPath.find((b) => b.cli === 'agy')!;
      expect(onPathAgy.installed).toBe(true);
      expect(onPathAgy.onPath).toBe(true);
      expect(formatSubscriptionBrains(onPath).some((l) => l.includes('off PATH'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Windows native app installed without CLI reports CLI not installed and native app installed separately', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-doctor-win-app-'));
    try {
      const home = join(dir, 'home');
      const localAppData = join(dir, 'LocalAppData');
      mkdirSync(home, { recursive: true });
      mkdirSync(join(localAppData, 'Programs', 'Antigravity'), { recursive: true });
      const brains = await probeSubscriptionBrains({
        env: { HOME: home, PATH: dir, LOCALAPPDATA: localAppData },
        platform: 'win32',
        codexSignedIn: () => false,
        grokSignedIn: () => false,
        keyPresent: () => false,
      });
      const agy = brains.find((b) => b.cli === 'agy')!;
      expect(agy.installed).toBe(false);
      expect(agy.nativeAppInstalled).toBe(true);
      expect(agy.signedIn).toBeNull();
      const lines = formatSubscriptionBrains(brains);
      expect(lines).toContain('  agy · not installed — optional: run `elanous login google` and sign in with Google (installs it)');
      expect(lines).toContain('  agy (native app) · installed (%LOCALAPPDATA%\\Programs\\Antigravity)');
      expect(lines.some((l) => l.includes('agy · installed'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('instructor grant is wired into probe and formatted without leaking secrets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-doctor-grant-'));
    try {
      const home = join(dir, 'home');
      mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
      writeFileSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
      const secretGemini = 'SYNTHETIC-GEMINI-SECRET-DO-NOT-PRINT';
      const secretGoogle = 'SYNTHETIC-GOOGLE-SECRET-DO-NOT-PRINT';
      const brains = await probeSubscriptionBrains({
        env: { HOME: home, PATH: dir, GEMINI_API_KEY: secretGemini, GOOGLE_API_KEY: secretGoogle },
        platform: 'linux',
        installed: () => false,
        codexSignedIn: () => false,
        grokSignedIn: () => false,
        keyPresent: () => false,
      });
      const agy = brains.find((b) => b.cli === 'agy')!;
      expect(agy.instructorGrant).toEqual({
        configured: true,
        keyPresent: true,
        source: 'env:GEMINI_API_KEY',
        ignoredSources: ['env:GOOGLE_API_KEY'],
      });
      const lines = formatSubscriptionBrains(brains);
      expect(lines).toContain('  agy (instructor grant) · settings.json modelProvider=gemini · key present (env:GEMINI_API_KEY) · ignored: env:GOOGLE_API_KEY');
      const joined = lines.join('\n');
      expect(joined).not.toContain(secretGemini);
      expect(joined).not.toContain(secretGoogle);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('agy -p /usage preserves OAuth URL on stderr after stdout banner and prints account/WSL guidance', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-doctor-oauth-split-'));
    try {
      const home = join(dir, 'home');
      const localBin = join(home, '.local', 'bin');
      mkdirSync(localBin, { recursive: true });
      writeFileSync(join(localBin, 'agy'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.5.27"; exit 0; fi
if [ "$1" = "-p" ] && [ "$2" = "/usage" ]; then
  echo "Antigravity CLI v1.5.27"
  echo "Open https://accounts.google.com/o/oauth2/v2/auth?state=synthetic and paste code" >&2
  exit 0
fi
exit 1
`, { mode: 0o755 });
      const brains = await probeSubscriptionBrains({
        env: { HOME: home, PATH: dir },
        platform: 'linux',
        codexSignedIn: () => false,
        grokSignedIn: () => false,
        keyPresent: () => false,
      });
      const agy = brains.find((b) => b.cli === 'agy')!;
      expect(agy.installed).toBe(true);
      expect(agy.onPath).toBe(false);
      expect(agy.signedIn).toBe(false);
      const lines = formatSubscriptionBrains(brains);
      const row = lines.find((l) => l.startsWith('  agy (v1.5.27) · not signed in'))!;
      expect(row).toBeDefined();
      expect(row).toContain('personal Google account');
      expect(row).toContain('Workspace (school/company domain) accounts are not eligible');
      expect(row).toContain('in WSL paste the code from the URL');
      expect(row).toContain('off PATH');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('WSL without LOCALAPPDATA reports native app as not confirmed instead of not installed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-doctor-wsl-no-env-'));
    try {
      const home = join(dir, 'home');
      mkdirSync(home, { recursive: true });
      const brains = await probeSubscriptionBrains({
        env: { HOME: home, PATH: dir, WSL_DISTRO_NAME: 'Ubuntu' },
        platform: 'linux',
        codexSignedIn: () => false,
        grokSignedIn: () => false,
        keyPresent: () => false,
      });
      const agy = brains.find((b) => b.cli === 'agy')!;
      expect(agy.nativeAppInstalled).toBeNull();
      const lines = formatSubscriptionBrains(brains);
      expect(lines).toContain('  agy (native app) · not confirmed (LOCALAPPDATA not set)');
      expect(lines.some((l) => l.includes('agy (native app) · not installed'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
