// TEST-ISOLATION-HOLES (12-03) — the bun test process must never reach the operator's own stores.
// 12-03: a seat shell exported ELANOUS_STATE_DIR=<its operating home>; the suite honoured it and overwrote the production
// auth.json and budget/codex-quota-signal-*.json. Real ~/.grok/auth.json made grok «signed in» inside tests.
// Each case spawns a real `bun test` under a throwaway HOME whose `.elanous` / `.codex` / `.grok` play the operator's.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

setDefaultTimeout(60_000); // real bun subprocess (spawn plus headroom under load)

const REPO_ROOT = join(import.meta.dir, '..');

function runUnderHome(home: string, env: Record<string, string>, body: string): { stdout: string; stderr: string; status: number | null } {
  const fixtureDir = mkdtempSync(join(tmpdir(), 'elanous-holes-fixture-'));
  const fixturePath = join(fixtureDir, 'fixture.test.ts');
  writeFileSync(fixturePath, body);
  try {
    const result = spawnSync('bun', ['test', fixturePath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: tmpdir(), ...env },
    });
    return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', status: result.status };
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}

function fakeOperatorHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'elanous-holes-home-'));
  mkdirSync(join(home, '.elanous'), { recursive: true });
  mkdirSync(join(home, '.codex'), { recursive: true });
  mkdirSync(join(home, '.grok'), { recursive: true });
  writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({
    'https://auth.x.ai::fixture': { key: 'fixture-grok-key', expires_at: '2099-01-01T00:00:00Z', refresh_token: 'fixture-refresh' },
  }));
  return home;
}

describe('TEST-ISOLATION-HOLES — preload replaces inherited operating roots', () => {
  test('inherited ELANOUS_STATE_DIR = <HOME>/.elanous and CODEX_HOME = <HOME>/.codex are replaced; the grok login under HOME is not seen', () => {
    const home = fakeOperatorHome();
    try {
      const fixture = `
import { test } from 'bun:test';
import { userHomeDir } from '${join(REPO_ROOT, 'src/instance/resolve.ts')}';
import { peekGrokCredential } from '${join(REPO_ROOT, 'src/grok/credential.ts')}';
import { writeQuotaSignal } from '${join(REPO_ROOT, 'src/budget/codex-reset-credit-state.ts')}';
test('report', () => {
  writeQuotaSignal(true, 100, '/tmp/holes-fixture-codex-home');
  const grok = peekGrokCredential();
  console.log('HOLES=' + JSON.stringify({
    stateDir: process.env.ELANOUS_STATE_DIR,
    codexHome: process.env.CODEX_HOME,
    userHome: userHomeDir(),
    grokKind: grok ? grok.kind : null,
  }));
});
`;
      const result = runUnderHome(home, {
        ELANOUS_STATE_DIR: join(home, '.elanous'),
        CODEX_HOME: join(home, '.codex'),
      }, fixture);
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      const match = `${result.stdout}\n${result.stderr}`.match(/HOLES=(\{.*\})/);
      expect(match).not.toBeNull();
      const seen = JSON.parse(match![1]!) as { stateDir: string; codexHome: string; userHome: string; grokKind: string | null };
      expect(seen.stateDir).not.toBe(join(home, '.elanous'));
      expect(seen.stateDir.startsWith(tmpdir())).toBe(true);
      expect(seen.codexHome).not.toBe(join(home, '.codex'));
      expect(seen.userHome).not.toBe(home);
      expect(seen.grokKind).toBeNull();
      // nothing was written into the «operator» stores
      expect(readdirSync(join(home, '.elanous'))).toEqual([]);
      expect(readdirSync(join(home, '.codex'))).toEqual([]);
      expect(existsSync(join(home, '.elanous', 'budget'))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('an inherited test-universe ELANOUS_STATE_DIR (not the operating root) is still honoured', () => {
    const home = fakeOperatorHome();
    const universe = mkdtempSync(join(tmpdir(), 'elanous-holes-universe-'));
    try {
      const fixture = `
import { test } from 'bun:test';
test('report', () => { console.log('HOLES=' + JSON.stringify({ stateDir: process.env.ELANOUS_STATE_DIR })); });
`;
      const result = runUnderHome(home, { ELANOUS_STATE_DIR: universe }, fixture);
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      const match = `${result.stdout}\n${result.stderr}`.match(/HOLES=(\{.*\})/);
      expect(JSON.parse(match![1]!)).toEqual({ stateDir: universe });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(universe, { recursive: true, force: true });
    }
  });
});
