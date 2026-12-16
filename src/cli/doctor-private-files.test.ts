import { describe, expect, test, spyOn } from 'bun:test';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import type { UserConfig } from '../user-config/types.js';
import { runDoctor } from './doctor-cli.js';
import { applyDoctorFixes, planDoctorFixes } from './doctor-fix.js';
import { fixPrivateFiles, scanPrivateFiles } from './doctor-private-files.js';

const mode = (path: string) => lstatSync(path).mode & 0o7777;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'doctor-private-'));
  const configDir = join(root, '.elanous');
  mkdirSync(configDir);
  chmodSync(configDir, 0o755); // mkdir applies the runner's umask.
  for (const [name, bits] of [['config.json', 0o600], ['config.json.bak-x', 0o644], ['llm-fallback.json', 0o444], ['notes.txt', 0o644]] as const) {
    const path = join(configDir, name);
    writeFileSync(path, 'PRIVATE-CONTENT');
    chmodSync(path, bits);
  }
  return { root, configDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe('doctor private files', () => {
  // POSIX 모드 시험 — Windows 는 ACL 미검증 warn 경로(아래 win32 시험)
  test.skipIf(process.platform === 'win32')('honors ELANOUS_STATE_DIR and repairs the owned target of a state directory link', () => {
    const f = fixture();
    const stateLink = join(f.root, 'custom-state');
    try {
      symlinkSync(f.configDir, stateLink);
      const deps = { home: f.root, env: { ELANOUS_STATE_DIR: stateLink }, cacheDir: join(f.root, 'missing-cache') };
      expect(planDoctorFixes(deps).items).toContainEqual(expect.objectContaining({
        id: 'private-files', path: stateLink, status: 'fixable',
      }));
      const result = applyDoctorFixes(deps, true, new Set(['private-files']));
      expect(result.exitCode).toBe(0);
      expect(mode(f.configDir)).toBe(0o700);
      expect(lstatSync(stateLink).isSymbolicLink()).toBe(true);
    } finally { f.cleanup(); }
  });

  test('reports a state link to a file as a manual item and still plans PATH setup', () => {
    const f = fixture();
    const stateLink = join(f.root, 'file-link');
    try {
      symlinkSync(join(f.configDir, 'config.json'), stateLink);
      const plan = planDoctorFixes({
        home: f.root, configDir: stateLink, env: { SHELL: '/bin/bash' },
        readiness: { platform: 'linux', installPrefix: join(f.root, 'install'), pathEntries: [] },
      });
      expect(plan.manual).toContainEqual(expect.objectContaining({
        id: 'private-files', status: 'manual', remedy: 'The state directory link must point to a directory.',
      }));
      expect(plan.items).toContainEqual(expect.objectContaining({ id: 'install-path', status: 'fixable' }));
    } finally { f.cleanup(); }
  });

  test('records a failed private files probe and continues planning', () => {
    const f = fixture();
    try {
      const plan = planDoctorFixes({
        home: f.root, configDir: f.configDir, env: { SHELL: '/bin/bash' },
        readiness: { platform: 'linux', installPrefix: join(f.root, 'install'), pathEntries: [] },
        readdir: () => { throw new Error('Unable to read state'); },
      });
      expect(plan.items).toContainEqual(expect.objectContaining({
        id: 'private-files', status: 'failed', reason: 'Unable to read state',
      }));
      expect(plan.items).toContainEqual(expect.objectContaining({ id: 'install-path', status: 'fixable' }));
    } finally { f.cleanup(); }
  });

  test.skipIf(process.platform === 'win32')('scan uses only names and lstat; fix retains owner bits and never touches unrelated entries', () => {
    const f = fixture();
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      mkdirSync(join(f.configDir, 'nested'));
      writeFileSync(join(f.configDir, 'nested', 'auth.json'), 'NESTED');
      chmodSync(join(f.configDir, 'nested', 'auth.json'), 0o644);
      writeFileSync(join(f.root, 'outside'), 'OUTSIDE');
      chmodSync(join(f.root, 'outside'), 0o644);
      symlinkSync(join(f.root, 'outside'), join(f.configDir, 'auth.json'));
      const scan = scanPrivateFiles(f.configDir);
      expect(scan.dirMode).toBe(0o755);
      expect(scan.loose).toEqual([
        { path: join(f.configDir, 'config.json.bak-x'), mode: 0o644 },
        { path: join(f.configDir, 'llm-fallback.json'), mode: 0o444 },
      ]);
      const fixed = fixPrivateFiles(scan);
      expect(fixed).toEqual({ dir: { path: f.configDir, before: 0o755, after: 0o700 }, files: [
        { path: join(f.configDir, 'config.json.bak-x'), before: 0o644, after: 0o600 },
        { path: join(f.configDir, 'llm-fallback.json'), before: 0o444, after: 0o400 },
      ] });
      expect(log).toHaveBeenCalledWith('doctor.private-files', 'fixed', fixed);
      expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE-CONTENT');
      expect(mode(f.configDir)).toBe(0o700);
      expect(mode(join(f.configDir, 'notes.txt'))).toBe(0o644);
      expect(mode(join(f.configDir, 'config.json'))).toBe(0o600);
      expect(mode(join(f.configDir, 'nested', 'auth.json'))).toBe(0o644);
      expect(mode(join(f.root, 'outside'))).toBe(0o644);
      expect(scanPrivateFiles(f.configDir).loose).toEqual([]);
    } finally { log.mockRestore(); f.cleanup(); }
  });

  test.skipIf(process.platform === 'win32')('doctor plans counts only; no confirmation changes nothing, confirmation fixes and next plan is empty', () => {
    const f = fixture();
    try {
      const deps = { configDir: f.configDir, cacheDir: join(f.root, 'missing-cache'), keyNames: ['key'] };
      const item = planDoctorFixes(deps).items.find((entry) => entry.id === 'private-files');
      expect(item).toMatchObject({ path: f.configDir, status: 'fixable', reason: 'directory 755 · files 2' });
      expect(JSON.stringify(item)).not.toContain('config.json.bak-x');
      expect(JSON.stringify(item)).not.toContain('PRIVATE-CONTENT');
      expect(applyDoctorFixes(deps, false).items.find((entry) => entry.id === 'private-files')?.result).toBe('skipped');
      expect(mode(f.configDir)).toBe(0o755);
      expect(mode(join(f.configDir, 'llm-fallback.json'))).toBe(0o444);
      expect(applyDoctorFixes(deps, true).items.find((entry) => entry.id === 'private-files')?.result).toBe('fixed');
      expect(mode(join(f.configDir, 'llm-fallback.json'))).toBe(0o400);
      expect(planDoctorFixes(deps).items.find((entry) => entry.id === 'private-files')).toBeUndefined();
    } finally { f.cleanup(); }
  });

  test.skipIf(process.platform === 'win32')('directory-only exposure is fixable without changing private file owner bits', () => {
    const f = fixture();
    try {
      chmodSync(join(f.configDir, 'config.json.bak-x'), 0o600);
      chmodSync(join(f.configDir, 'llm-fallback.json'), 0o400);
      const scan = scanPrivateFiles(f.configDir);
      expect(scan).toMatchObject({ dirMode: 0o755, loose: [] });
      const deps = { configDir: f.configDir, cacheDir: join(f.root, 'missing-cache'), keyNames: ['key'] };
      expect(planDoctorFixes(deps).items.find((item) => item.id === 'private-files')).toMatchObject({ status: 'fixable', reason: 'directory 755 · files 0' });
      fixPrivateFiles(scan);
      expect(mode(f.configDir)).toBe(0o700);
      expect(mode(join(f.configDir, 'llm-fallback.json'))).toBe(0o400);
      expect(planDoctorFixes(deps).items.find((item) => item.id === 'private-files')).toBeUndefined();
    } finally { f.cleanup(); }
  });

  test.skipIf(process.platform === 'win32')('stale scan does not restore old owner bits or follow replaced files', () => {
    const f = fixture();
    try {
      const scan = scanPrivateFiles(f.configDir);
      chmodSync(join(f.configDir, 'llm-fallback.json'), 0o254);
      rmSync(join(f.configDir, 'config.json.bak-x'));
      writeFileSync(join(f.root, 'outside'), 'OUTSIDE');
      chmodSync(join(f.root, 'outside'), 0o644);
      symlinkSync(join(f.root, 'outside'), join(f.configDir, 'config.json.bak-x'));
      fixPrivateFiles(scan);
      expect(mode(join(f.configDir, 'llm-fallback.json'))).toBe(0o200);
      expect(mode(join(f.root, 'outside'))).toBe(0o644);
      expect(scanPrivateFiles(f.configDir).loose).toEqual([]);
    } finally { f.cleanup(); }
  });
});

test('win32 ACL: config directory and private files are never scheduled for chmod', () => {
  const f = fixture();
  try {
    const writes: string[] = [];
    const deps = {
      home: f.root, configDir: f.configDir, env: { ELANOUS_LANG: 'en' },
      readiness: { platform: 'win32' as const },
      chmod: (path: string) => { writes.push(path); },
    };
    const result = applyDoctorFixes(deps, true, new Set(['private-files']));
    expect(result.items.find(item => item.id === 'private-files')).toMatchObject({
      status: 'warn', result: 'skipped', reason: 'Not verified on Windows — owner-only ACL check not implemented yet · in folder Properties › Security, only your account and SYSTEM (and Administrators) should be listed',
    });
    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([]);
    expect(scanPrivateFiles(join(f.configDir, 'config.json'), { platform: 'win32' }).manualReason).toBeDefined();
  } finally { f.cleanup(); }
});

test('win32 ACL: direct scan and repair ignore POSIX bits even with a stale scan', () => {
  const f = fixture();
  try {
    const writes: string[] = [];
    const deps = { platform: 'win32' as const, chmod: (path: string) => { writes.push(path); } };
    const stale = scanPrivateFiles(f.configDir, { platform: 'linux' });
    fixPrivateFiles(stale, deps);
    expect(writes).toEqual([]);
    expect(scanPrivateFiles(f.configDir, deps)).toMatchObject({ dirMode: null, loose: [], aclInherited: true });
  } finally { f.cleanup(); }
});

test('win32 ACL: a directory-only exposure stays in warnings and out of ok even after confirmation', () => {
  const f = fixture();
  try {
    chmodSync(join(f.configDir, 'config.json.bak-x'), 0o600);
    chmodSync(join(f.configDir, 'llm-fallback.json'), 0o400);
    const writes: string[] = [];
    const deps = {
      home: f.root, cacheDir: join(f.root, 'missing-cache'),
      env: { ELANOUS_STATE_DIR: f.configDir, ELANOUS_LANG: 'en' },
      readiness: { platform: 'win32' as const },
      chmod: (path: string) => { writes.push(path); },
    };
    const report = runDoctor({
      ...deps, platform: 'win32', repositoryRoot: f.root,
      readFile: path => path === join(f.root, '.env.example') ? 'ONE_KEY=' : '',
      userConfig: { registry: { discovery: { firecrawl: { apiKey: '' } } } } as UserConfig,
    });
    expect(report.warnings).toContainEqual(expect.objectContaining({
      id: 'private-files', status: 'warn', path: f.configDir,
      reason: expect.stringContaining('Not verified on Windows'),
    }));
    expect(report.readiness).toBeDefined();
    const ok = report.readiness!.items.filter(item => item.status === 'ok');
    expect(ok.map(item => item.id)).not.toContain('private-files');
    for (const yes of [false, true]) {
      const result = applyDoctorFixes({ ...deps, env: { ...deps.env, ELANOUS_LANG: 'ko' } }, yes, new Set(['private-files']));
      expect(result.items).toContainEqual(expect.objectContaining({
        id: 'private-files', status: 'warn', result: 'skipped',
        reason: expect.stringContaining('폴더 속성 › 보안 탭에 본인 계정과 SYSTEM(그리고 Administrators)만 있는지 직접 확인하세요'),
      }));
    }
    expect(writes).toEqual([]);
  } finally { f.cleanup(); }
});
