// OPS-CONFIG-OVERWRITE-GUARD — literal expectations, temp dirs only. The ops root is never the real account home:
// unit cases inject the ops path, the test-process case adds a temp «ops-like» root, the restart case runs a non-test
// child whose HOME is a temp dir.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigOverwriteRefusedError, guardConfigWrite, loadConfigGuardPolicy, MissionHostConfigWriteRefusedError, missionProcessSignal, type ConfigGuardPolicy } from './index.js';
import { setOpsRootsForTesting, TestOpsWriteRefusedError } from '../../instance/test-write-guard.js';
import { buildUserConfig, saveUserConfig } from '../../user-config.js';

const CONFIGURED = {
  llm: { provider: 'openrouter', model: 'probe-model', apiKey: 'sk-probe' },
  onboarding: { completed: true, ready: true, version: 1 },
  skills: { dirs: ['/tmp/a', '/tmp/b', '/tmp/c'], activeSet: 'claudecode' },
  obsidian: { vault: '/tmp/vault' },
  telegram: { enabled: false, allowlist: ['one', 'two', 'three'] },
  padding: 'x'.repeat(4096), // 출처: 내부 문서 `MANUAL-isolation-and-config-2026-08-02` — fixture sized like the ~6KB ops config
};
const INCIDENT = { harness: { pod: { grokApiKeyOptIn: false } }, errorReports: { noticeShown: true } };
const POLICY: ConfigGuardPolicy = { protectedKeys: ['llm', 'onboarding'], shrinkBackupRatio: 0.5, keepBackups: 2 }; // 출처: 내부 문서 `MANUAL-isolation-and-config-2026-08-02` — mirrors graphs/policies/config-overwrite-guard.yaml

const dirs: string[] = [];
function fixture(): { dir: string; path: string; text: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-guard-'));
  dirs.push(dir);
  const path = join(dir, 'config.json');
  const text = `${JSON.stringify(CONFIGURED, null, 2)}\n`;
  writeFileSync(path, text);
  return { dir, path, text };
}
const backupsIn = (dir: string): string[] => readdirSync(dir).filter((n) => n.includes('.bak-guard-'));

afterEach(() => {
  setOpsRootsForTesting(null);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('policy', () => {
  test('the repo YAML protects llm and onboarding', () => {
    expect(loadConfigGuardPolicy().protectedKeys as unknown).toEqual(['llm', 'onboarding']);
  });
  test('an unreadable YAML falls back to protecting llm + onboarding', () => {
    expect(loadConfigGuardPolicy('/nonexistent/config-overwrite-guard.yaml') as unknown).toEqual({ protectedKeys: ['llm', 'onboarding'] });
  });
});

describe('guardConfigWrite on the ops config', () => {
  test('an overwrite that drops llm and onboarding is refused, the file is unchanged, the actor is logged', () => {
    const { dir, path, text } = fixture();
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    let error: unknown;
    try {
      guardConfigWrite(path, JSON.stringify(INCIDENT), {}, { opsConfigPaths: [path], testSignal: () => null, missionSignal: () => null, policy: POLICY, log: (event, data) => events.push({ event, data }) });
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(ConfigOverwriteRefusedError);
    expect((error as ConfigOverwriteRefusedError).dropped as unknown).toEqual(['llm', 'onboarding']);
    expect(readFileSync(path, 'utf8')).toBe(text);
    expect(backupsIn(dir) as unknown).toEqual([]);
    expect(events.map((e) => e.event) as unknown).toEqual(['overwrite-refused']);
    expect(events[0]!.data.pid).toBe(process.pid);
    expect(events[0]!.data.dropped as unknown).toEqual(['llm', 'onboarding']);
  });

  test('the same write with an explicit reset intent is allowed and keeps a backup + one event', () => {
    const { dir, path, text } = fixture();
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const verdict = guardConfigWrite(path, JSON.stringify(INCIDENT), { intent: 'reset' },
      { opsConfigPaths: [path], testSignal: () => null, missionSignal: () => null, policy: POLICY, now: () => 42, log: (event, data) => events.push({ event, data }) });
    const backup = `${path}.bak-guard-42-${process.pid}`;
    expect(verdict as unknown).toEqual({ kind: 'allowed', backup, dropped: ['llm', 'onboarding'], oldBytes: Buffer.byteLength(text), newBytes: Buffer.byteLength(JSON.stringify(INCIDENT)) });
    expect(readFileSync(backup, 'utf8')).toBe(text);
    expect(backupsIn(dir).length).toBe(1);
    expect(events.map((e) => e.event) as unknown).toEqual(['shrink-backup']);
    expect(events[0]!.data.intent).toBe('reset');
    expect(events[0]!.data.backup).toBe(backup);
  });

  test('a big shrink that keeps llm/onboarding is allowed with a backup; a small edit leaves no backup', () => {
    const { dir, path } = fixture();
    const deps = { opsConfigPaths: [path], testSignal: () => null, missionSignal: () => null, policy: POLICY, log: () => {} };
    const small = { ...CONFIGURED, obsidian: { vault: '/tmp/other' } };
    expect(guardConfigWrite(path, JSON.stringify(small, null, 2), {}, deps).kind).toBe('allowed');
    expect(backupsIn(dir) as unknown).toEqual([]);
    const shrunk = { llm: CONFIGURED.llm, onboarding: CONFIGURED.onboarding };
    const verdict = guardConfigWrite(path, JSON.stringify(shrunk), {}, deps);
    expect(verdict.kind === 'allowed' && typeof verdict.backup === 'string').toBe(true);
    expect(backupsIn(dir).length).toBe(1);
  });

  test('backups beyond keep_backups are pruned', () => {
    const { dir, path } = fixture();
    let t = 0;
    const deps = { opsConfigPaths: [path], testSignal: () => null, missionSignal: () => null, policy: POLICY, log: () => {}, now: () => ++t };
    for (let i = 0; i < 3; i++) guardConfigWrite(path, JSON.stringify(INCIDENT), { intent: 'reset' }, deps); // 출처: 내부 문서 `MANUAL-isolation-and-config-2026-08-02` — one more than POLICY.keepBackups
    expect(backupsIn(dir).length).toBe(2);
  });

  test('a path that is not the ops config is not guarded', () => {
    const { dir, path } = fixture();
    expect(guardConfigWrite(path, JSON.stringify(INCIDENT), {}, { opsConfigPaths: [join(dir, 'other', 'config.json')], testSignal: () => null, policy: POLICY }) as unknown).toEqual({ kind: 'not-ops' });
  });
});

describe('saveUserConfig through the guard', () => {
  test('a test process writing inside the ops root is refused outright — even with an intent — and the file is unchanged', () => {
    const { dir, path, text } = fixture();
    setOpsRootsForTesting([dir]);
    const cfg = buildUserConfig(join(dir, 'absent.json'));
    expect(() => saveUserConfig(cfg, path)).toThrow(TestOpsWriteRefusedError);
    expect(() => saveUserConfig(cfg, path, { intent: 'reset' })).toThrow(TestOpsWriteRefusedError);
    expect(readFileSync(path, 'utf8')).toBe(text);
  });

  test('an isolated config dir is unaffected: a defaults save over a configured file goes through, no backup', () => {
    const { dir, path, text } = fixture();
    saveUserConfig(buildUserConfig(join(dir, 'absent.json')), path);
    const written = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(readFileSync(path, 'utf8')).not.toBe(text);
    expect('onboarding' in written).toBe(false);
    expect(backupsIn(dir) as unknown).toEqual([]);
  });
});

describe('hand restart (non-test child, temp HOME)', () => {
  test('the incident write is refused and a restarted hand sees no first-run menu; a reset intent goes through with a backup', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cfg-guard-home-'));
    dirs.push(home);
    mkdirSync(join(home, '.elanous'), { recursive: true });
    const text = `${JSON.stringify(CONFIGURED, null, 2)}\n`;
    writeFileSync(join(home, '.elanous', 'config.json'), text);
    const env = { ...process.env, HOME: home, PROBE_HOME: home, NODE_ENV: 'production' } as Record<string, string | undefined>;
    for (const k of ['ELANOUS_STATE_DIR', 'ELANOUS_TEST_HOME', 'ELANOUS_SIM_UNIVERSE', 'ELANOUS_UX_SIM_RUN_ID', 'XDG_CONFIG_HOME', 'ELANOUS_NEXUS_DIR', 'ELANOUS_CONFIG_DIR', 'ELANOUS_MISSION_CONTEXT', 'ELANOUS_TRACK']) delete env[k];
    const repoRoot = import.meta.dir.slice(0, import.meta.dir.lastIndexOf('/src') + 1);
    const proc = Bun.spawn(['bun', join(import.meta.dir, 'hand-restart.driver.ts')], { cwd: repoRoot, env, stdout: 'pipe', stderr: 'pipe' });
    const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    if (code !== 0) throw new Error(`driver exit ${code}: ${out}\n${err}`);
    const line = JSON.parse(out.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(line as unknown).toEqual({
      path: join(home, '.elanous', 'config.json'),
      afterRefusal: { refused: 'ConfigOverwriteRefusedError', unchanged: true, needsFirstRun: false, provider: 'openrouter', backups: 0 },
      afterReset: { backups: 1, backupBytesMatch: true, exists: true },
    });
    expect(existsSync(join(home, '.elanous', 'config.json'))).toBe(true);
  }, 30_000); // 출처: #39541 — child bun spawn e2e budget
});

describe('mission host config guard (MISSION-NEVER-WRITES-HOST-CONFIG)', () => {
  test('missionProcessSignal detects ELANOUS_MISSION_CONTEXT and ELANOUS_TRACK=MISSION-*', () => {
    expect(missionProcessSignal({})).toBeNull();
    expect(missionProcessSignal({ ELANOUS_MISSION_CONTEXT: JSON.stringify({ missionId: 'm1', storeRoot: '/tmp/s' }) })).toBe('ELANOUS_MISSION_CONTEXT');
    expect(missionProcessSignal({ ELANOUS_TRACK: 'MISSION-m1' })).toBe('ELANOUS_TRACK');
    expect(missionProcessSignal({ ELANOUS_TRACK: 'OTHER' })).toBeNull();
  });

  test('a mission writing the host ops config is refused even when keeping protected keys or passing reset intent', () => {
    const { dir, path, text } = fixture();
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const deps = {
      opsConfigPaths: [path],
      testSignal: () => null,
      missionSignal: () => 'ELANOUS_MISSION_CONTEXT',
      policy: POLICY,
      log: (event: string, data: Record<string, unknown>) => events.push({ event, data }),
    };
    const keepAll = JSON.stringify({ ...CONFIGURED, obsidian: { vault: '/tmp/changed' } }, null, 2);
    expect(() => guardConfigWrite(path, keepAll, {}, deps)).toThrow(MissionHostConfigWriteRefusedError);
    expect(() => guardConfigWrite(path, JSON.stringify(INCIDENT), { intent: 'reset' }, deps)).toThrow(MissionHostConfigWriteRefusedError);
    expect(readFileSync(path, 'utf8')).toBe(text);
    expect(backupsIn(dir) as unknown).toEqual([]);
    expect(events.map((e) => e.event) as unknown).toEqual(['mission-overwrite-refused', 'mission-overwrite-refused']);
  });

  test('a mission writing an isolated config path is unaffected', () => {
    const { dir, path } = fixture();
    const verdict = guardConfigWrite(path, JSON.stringify(INCIDENT), {}, {
      opsConfigPaths: [join(dir, 'host', 'config.json')],
      testSignal: () => null,
      missionSignal: () => 'ELANOUS_MISSION_CONTEXT',
      policy: POLICY,
    });
    expect(verdict as unknown).toEqual({ kind: 'not-ops' });
  });
});
