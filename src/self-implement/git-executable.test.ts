import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveGitExecutable } from './git-executable.js';

function virtualFs(files: readonly string[], extraExists: readonly string[] = []) {
  const execSet = new Set(files);
  const existsSet = new Set([...files, ...extraExists]);
  return {
    isExecutable: (p: string) => execSet.has(p),
    pathExists: (p: string) => existsSet.has(p),
  };
}

describe('DESKTOP-BUNDLED-GIT-1: resolveGitExecutable runtime contract', () => {
  test('fixture matrix covers Windows, macOS, and Linux precedence without installation or PATH mutation', () => {
    type Case = {
      name: string;
      platform: NodeJS.Platform;
      pathEnv: string;
      execs: string[];
      extraExists?: string[];
      appRoot: string;
      expected: { available: boolean; source: 'system' | 'bundled' | 'unavailable'; executable: string | null; skippedShim?: boolean };
    };

    const cases: Case[] = [
      {
        name: 'win32 prefers system git.exe over bundled MinGit',
        platform: 'win32',
        pathEnv: 'C:\\Program Files\\Git\\cmd;C:\\Windows\\System32',
        execs: ['C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\App\\Elanous\\resources\\mingit\\cmd\\git.exe'],
        appRoot: 'C:\\App\\Elanous',
        expected: { available: true, source: 'system', executable: 'C:\\Program Files\\Git\\cmd\\git.exe' },
      },
      {
        name: 'win32 falls back to bundled MinGit when system Git is absent',
        platform: 'win32',
        pathEnv: 'C:\\Windows\\System32',
        execs: ['C:\\App\\Elanous\\resources\\mingit\\cmd\\git.exe'],
        appRoot: 'C:\\App\\Elanous',
        expected: { available: true, source: 'bundled', executable: 'C:\\App\\Elanous\\resources\\mingit\\cmd\\git.exe' },
      },
      {
        name: 'win32 reports unavailable when neither system nor MinGit exists',
        platform: 'win32',
        pathEnv: 'C:\\Windows\\System32',
        execs: [],
        appRoot: 'C:\\App\\Elanous',
        expected: { available: false, source: 'unavailable', executable: null },
      },
      {
        name: 'darwin skips unbacked /usr/bin/git Apple CLT shim and falls back to bundled Git',
        platform: 'darwin',
        pathEnv: '/usr/bin:/bin',
        execs: ['/usr/bin/git', '/Applications/Elanous.app/Contents/Resources/git/bin/git'],
        appRoot: '/Applications/Elanous.app/Contents',
        expected: { available: true, source: 'bundled', executable: '/Applications/Elanous.app/Contents/Resources/git/bin/git', skippedShim: true },
      },
      {
        name: 'darwin accepts /usr/bin/git as system Git when Apple CLT backing binary exists',
        platform: 'darwin',
        pathEnv: '/usr/bin:/bin',
        execs: ['/usr/bin/git', '/Applications/Elanous.app/Contents/Resources/git/bin/git'],
        extraExists: ['/Library/Developer/CommandLineTools/usr/bin/git'],
        appRoot: '/Applications/Elanous.app/Contents',
        expected: { available: true, source: 'system', executable: '/usr/bin/git' },
      },
      {
        name: 'darwin continues past Apple CLT shim to Homebrew system Git on PATH',
        platform: 'darwin',
        pathEnv: '/usr/bin:/opt/homebrew/bin',
        execs: ['/usr/bin/git', '/opt/homebrew/bin/git', '/Applications/Elanous.app/Contents/Resources/git/bin/git'],
        appRoot: '/Applications/Elanous.app/Contents',
        expected: { available: true, source: 'system', executable: '/opt/homebrew/bin/git', skippedShim: true },
      },
      {
        name: 'darwin reports unavailable when CLT shim is skipped and no bundled Git exists',
        platform: 'darwin',
        pathEnv: '/usr/bin:/bin',
        execs: ['/usr/bin/git'],
        appRoot: '/Applications/Elanous.app/Contents',
        expected: { available: false, source: 'unavailable', executable: null, skippedShim: true },
      },
      {
        name: 'linux prefers system /usr/bin/git over bundled Git',
        platform: 'linux',
        pathEnv: '/usr/local/bin:/usr/bin',
        execs: ['/usr/bin/git', '/opt/elanous/resources/git/bin/git'],
        appRoot: '/opt/elanous',
        expected: { available: true, source: 'system', executable: '/usr/bin/git' },
      },
      {
        name: 'linux falls back to bundled Git when system Git is absent',
        platform: 'linux',
        pathEnv: '/usr/local/bin:/usr/bin',
        execs: ['/opt/elanous/resources/git/bin/git'],
        appRoot: '/opt/elanous',
        expected: { available: true, source: 'bundled', executable: '/opt/elanous/resources/git/bin/git' },
      },
      {
        name: 'linux reports unavailable when neither system nor bundled Git exists',
        platform: 'linux',
        pathEnv: '/usr/local/bin:/usr/bin',
        execs: [],
        appRoot: '/opt/elanous',
        expected: { available: false, source: 'unavailable', executable: null },
      },
    ];

    const originalProcessPath = process.env.PATH;
    for (const c of cases) {
      const env = Object.freeze({ PATH: c.pathEnv });
      const probe = virtualFs(c.execs, c.extraExists);
      const res = resolveGitExecutable({
        platform: c.platform,
        env,
        resourcesPath: c.platform === 'darwin' ? `${c.appRoot}/Resources` : undefined,
        appRoot: c.appRoot,
        isExecutable: probe.isExecutable,
        pathExists: probe.pathExists,
      });

      expect({
        name: c.name,
        available: res.available,
        source: res.source,
        executable: res.executable,
        skippedShim: res.skipped.some((s) => s.reason === 'apple-clt-shim'),
      }).toEqual({
        name: c.name,
        available: c.expected.available,
        source: c.expected.source,
        executable: c.expected.executable,
        skippedShim: Boolean(c.expected.skippedShim),
      });
      expect(env.PATH).toBe(c.pathEnv);
    }
    expect(process.env.PATH).toBe(originalProcessPath);
  });

  test('respects DEVELOPER_DIR backing on macOS and refuses directory or non-executable candidates on real fs', () => {
    const devProbe = virtualFs(['/usr/bin/git'], ['/Custom/Xcode/Developer/usr/bin/git']);
    const backed = resolveGitExecutable({
      platform: 'darwin',
      env: { PATH: '/usr/bin', DEVELOPER_DIR: '/Custom/Xcode/Developer' },
      isExecutable: devProbe.isExecutable,
      pathExists: devProbe.pathExists,
    });
    expect(backed.source).toBe('system');
    expect(backed.executable).toBe('/usr/bin/git');

    const root = mkdtempSync(join(tmpdir(), 'git-exe-real-'));
    try {
      const pathDir = join(root, 'sys');
      const dirNamedGit = join(pathDir, 'git');
      mkdirSync(dirNamedGit, { recursive: true });

      const appRoot = join(root, 'app');
      const nonExecBundled = join(appRoot, 'resources', 'git', 'bin', 'git');
      mkdirSync(join(appRoot, 'resources', 'git', 'bin'), { recursive: true });
      writeFileSync(nonExecBundled, '#!/bin/sh\necho nope\n');
      chmodSync(nonExecBundled, 0o644);

      const missingExec = resolveGitExecutable({
        platform: 'linux',
        env: { PATH: pathDir },
        appRoot,
      });
      expect(missingExec.available).toBe(false);
      expect(missingExec.source).toBe('unavailable');

      chmodSync(nonExecBundled, 0o755);
      const pickedBundled = resolveGitExecutable({
        platform: 'linux',
        env: { PATH: pathDir },
        appRoot,
      });
      expect(pickedBundled.available).toBe(true);
      expect(pickedBundled.source).toBe('bundled');
      expect(pickedBundled.executable).toBe(nonExecBundled);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('module performs zero child process spawning or eager Git execution', () => {
    const src = readFileSync(join(import.meta.dir, 'git-executable.ts'), 'utf8');
    expect(src).not.toMatch(/child_process|Bun\.spawn|xcode-select|winget|sudo/);
  });
});
