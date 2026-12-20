import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitAt } from '../src/git-fs/smart-run.js';
import { spawnWindowsPowerShell, windowsPowerShellEnv } from '../src/platform/win-powershell-child.cjs';
import { pwshRuntimeExe, pwshRuntimeLock } from '../src/platform/win-pwsh-runtime.js';
import { buildOnboardingReport } from '../src/cli/doctor-onboarding.js';

test('doctor isolates the legacy Appx probe from a pwsh parent', () => {
  const env = { PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\other' };
  const children: unknown[] = [];
  buildOnboardingReport({ platform: 'win32', home: 'C:\\fixture', env, exists: () => false,
    run(cmd, args, override) {
      if (!args.at(-1)?.includes('Get-AppxPackage')) return null;
      children.push([cmd, (override ?? env).PSModulePath]);
      return { code: 0, stdout: '1.2.3.4' };
    },
  });
  expect(children).toEqual([[String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`, undefined]]);
});

const direct = /\b(?:spawn(?:Sync|Impl)?|exec(?:File)?(?:Sync)?|run|command|call|execute)\)?\s*\(\s*(?:\{\s*cmd\s*:\s*)?(?:\[\s*)?['"`](?:[^'"`\n]*[\\/])?powershell(?:\.exe)?(?=['"`\s])/gi;

// Only these Linux shell fragments cross WSL interop. Native calls in either file still go through the lint.
const wslInterop = new Map([
  ['src/fleet/host-doctor.ts', 'unset PSModulePath; powershell.exe -NoProfile -NonInteractive -EncodedCommand'],
  ['src/onboarding/subscription-sign-in.ts', String.raw`unset PSModulePath\nexec powershell.exe -NoProfile -NonInteractive -Command`],
]);

function violations(source: string, file = ''): number[] {
  if (!/powershell/i.test(source)) return [];
  const offsets = Array.from(source.matchAll(direct), hit => hit.index);
  const allowed = wslInterop.get(file.replaceAll('\\', '/'));
  const shell = allowed ? source.replace(allowed, ' '.repeat(allowed.length)) : source;
  for (const hit of shell.matchAll(/(?:;\s*|exec\s+)powershell\.exe\s+-NoProfile\b/gi)) offsets.push(hit.index);
  // Also follow a local literal (including a system path built with win32.join).
  const assigned = /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:[^;\n?]+\?[^;\n]*:\s*)?(?:[\w.]*join\([^;\n]*,\s*)?['"`](?:[^'"`\n]*[\\/])?powershell(?:\.exe)?['"`]/gi;
  for (const match of source.matchAll(assigned)) {
    const viaName = new RegExp(String.raw`\b(?:spawn(?:Sync)?|exec(?:File)?(?:Sync)?|run|command)\)?\s*\(\s*\[?\s*${match[1]}\s*[,)]`, 'g');
    for (const call of source.matchAll(viaName)) offsets.push(call.index);
  }
  return offsets;
}

test('PowerShell launch lint detects direct, array, path and string forms', () => {
  for (const code of ["run('powershell', args)", "Bun.spawn(['powershell.exe'])", 'execSync("powershell -NoProfile")', "execFile('C:\\Windows\\PowerShell.EXE', [])"])
    expect(violations(code)).toHaveLength(1);
  expect(violations("const exe = win32.join(root, 'powershell.exe'); execFile(exe, [])")).toHaveLength(1);
  expect(violations("Bun.spawn({ cmd: ['powershell', '-NoProfile'] })")).toHaveLength(1);
});

test('environment cleanup alone cannot qualify a conditional bare PowerShell executable', () => {
  expect(violations(`const file = systemRoot ? win32.join(systemRoot, 'powershell.exe') : 'powershell.exe';
    const options = { env: windowsPowerShellEnv(file) };
    execFileSync(file, args, options);`)).toHaveLength(1);
});

test('WSL exceptions allow only the two cleaned shell fragments', () => {
  for (const [file, fragment] of wslInterop) {
    expect(violations(fragment, file)).toEqual([]);
    expect(violations(fragment)).toHaveLength(1);
    expect(violations(fragment + "; spawn('powershell.exe', [])", file)).toHaveLength(1);
  }
});

test('WSL exceptions recognize Windows repository paths', () => {
  const fragment = 'unset PSModulePath; powershell.exe -NoProfile -NonInteractive -EncodedCommand';
  expect(violations(fragment, String.raw`src\fleet\host-doctor.ts`)).toEqual([]);
  expect(violations(fragment, String.raw`src\other\host-doctor.ts`)).toHaveLength(1);
});

const SOURCE_EXT = /\.(?:ts|cts|cjs|mjs|js|tsx|jsx|mts)$/;
const LINT_ROOTS = ['src', 'apps', 'scripts', 'bin'];

// A source tarball (Windows real-machine runner, release archives) has no .git. Walk the same roots instead so
// every runner reaches the same verdict. Skips node_modules, dist and dot directories · bounded by a deadline.
type ReadDir = (path: string) => { name: string; isDirectory(): boolean; isFile(): boolean }[];
const readDir: ReadDir = path => readdirSync(path, { withFileTypes: true });

function walkSources(root: string, deadlineMs = 20_000, read: ReadDir = readDir): string[] {
  const stop = Date.now() + deadlineMs;
  const out: string[] = [];
  const visit = (rel: string) => {
    if (Date.now() > stop) throw new Error(`source walk exceeded ${deadlineMs}ms at ${rel}`);
    let entries;
    // Fail closed: an unreadable directory would hide its violations. Only a missing top-level root is skipped.
    try { entries = read(join(root, rel)); } catch (error) {
      if (!rel.includes('/') && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error(`source walk cannot read ${rel}: ${(error as Error).message}`);
    }
    for (const entry of entries) {
      const child = rel + '/' + entry.name;
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
        visit(child);
      } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) out.push(child);
    }
  };
  for (const top of LINT_ROOTS) visit(top);
  return out;
}

function lintSources(root: string, git = gitAt): { files: string[]; via: 'git' | 'walk' } {
  if (!statSync(join(root, '.git'), { throwIfNoEntry: false })) return { files: walkSources(root), via: 'walk' };
  // Git emits repository-relative POSIX paths even on Windows. Keep the existing JSX and MTS coverage.
  const listing = git(root)(['ls-files', '-z', '--', '*.ts', '*.cts', '*.cjs', '*.mjs', '*.js', '*.tsx', '*.jsx', '*.mts'], {
    timeoutMs: 10_000,
    env: { GIT_CEILING_DIRECTORIES: dirname(root) },
  });
  expect(listing.status, listing.stderr).toBe(0);
  return { files: listing.stdout.split('\0').filter(Boolean), via: 'git' };
}

const linted = (file: string) => (/^(?:src|apps)\//.test(file) || /^(?:scripts|bin)\/[^/]+\.cjs$/.test(file))
  && file !== 'src/platform/win-powershell-child.cjs' && !/\.test\.[^.]+$/.test(file) && !/\/(?:node_modules|dist)\//.test(file);

// 정적 소스 lint · POSIX pregate 가 판정 · Windows 파일 걷기 느림 → 0.4.18 칸 WIN-TEST-POSIX-ONLY-SKIP 후속
test.skipIf(process.platform === 'win32')('only the child adapter launches Windows PowerShell', () => {
  const root = join(import.meta.dir, '..');
  const { files } = lintSources(root);
  expect(files).toContain('src/platform/win-powershell-child.cjs');
  const hits: string[] = [];
  for (const file of files) {
    if (!linted(file)) continue;
    const source = readFileSync(join(root, file), 'utf8');
    for (const offset of violations(source, file)) hits.push(file + ':' + source.slice(0, offset).split('\n').length);
  }
  expect(hits.sort()).toEqual([]);
}, 30000);

test('an archive lists sources in under one second without calling Git', () => {
  const root = mkdtempSync(join(tmpdir(), 'ps-child-archive-'));
  try {
    mkdirSync(join(root, 'src'));
    for (const file of ['a.ts', 'b.ts']) writeFileSync(join(root, 'src', file), '');
    const start = performance.now();
    const result = lintSources(root, () => { throw new Error('unexpected Git call in archive'); });
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(result.via).toBe('walk');
    expect(result.files.sort()).toEqual(['src/a.ts', 'src/b.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the no-git source walk covers every tracked linted file', () => {
  const root = join(import.meta.dir, '..');
  const walked = new Set(walkSources(root).filter(linted));
  expect(walked.has('src/platform/win-powershell-child.cjs')).toBe(false);
  const { files, via } = lintSources(root);
  if (via === 'walk') { expect(walked.size).toBeGreaterThan(0); return; }
  expect(files.filter(linted).filter(file => !walked.has(file))).toEqual([]);
}, 30000);

test('legacy path aliases are removed without mutating pwsh or unrelated variables', () => {
  const parent = { NODE_ENV: 'test' as const, PSModulePath: 'pwsh', psmodulepath: 'other', Path: 'keep' };
  const record = (file: string, args: string[], env: NodeJS.ProcessEnv) => ({ file, args, env });
  expect(spawnWindowsPowerShell(record, 'Get-FileHash', parent, 'C:\\Windows\\PowerShell.EXE')).toEqual({
    file: 'C:\\Windows\\PowerShell.EXE', args: ['-NoProfile', '-Command', 'Get-FileHash'], env: { NODE_ENV: 'test', Path: 'keep' },
  });
  expect(spawnWindowsPowerShell(record, ['-NoLogo', '-noprofile'], parent).args).toEqual(['-NoLogo', '-noprofile']);
  expect(windowsPowerShellEnv('"C:\\Program Files\\powershell.exe" -NoProfile', parent)).toEqual({ NODE_ENV: 'test', Path: 'keep' });
  expect(windowsPowerShellEnv('pwsh -NoProfile', parent)).toBe(parent);
  expect(windowsPowerShellEnv('C:\\Tools\\pwsh.exe', parent)).toBe(parent);
  expect(parent).toEqual({ NODE_ENV: 'test', PSModulePath: 'pwsh', psmodulepath: 'other', Path: 'keep' });
});

test('child prefers the verified private runtime, then verified system 7, then isolated 5.1', () => {
  const parent = { LOCALAPPDATA: 'E:\\Local', ProgramFiles: 'D:\\Program Files', SystemRoot: 'D:\\Win', PSModulePath: 'parent' };
  const system = 'D:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const lock = pwshRuntimeLock();
  const runtime = pwshRuntimeExe(parent, lock)!;
  const seen: string[] = [];
  const launch = (path: string, valid: string) => spawnWindowsPowerShell(
    (file, _, env) => [file, env.PSModulePath], 'Get-Date', parent, undefined, {
      fs: {
        readFileSync: () => JSON.stringify({ schema: 1, version: lock.version, arch: 'x64', zipSha256: valid === runtime ? lock.arch.x64.sha256 : undefined }),
        existsSync: file => file === path,
      },
      probe(file, args) {
        seen.push(file);
        expect(args).toEqual(['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);
        return { status: 0, stdout: file === valid ? '7.5.3\r\n' : '6.2.0' };
      },
    });
  expect(launch(runtime, runtime)).toEqual([runtime, 'parent']);
  expect(seen).toEqual([]);
  expect(launch('', system)).toEqual([system, 'parent']);
  expect(launch(runtime, system)).toEqual([system, 'parent']);
  expect(launch('', '')).toEqual(['D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', undefined]);
});

test('the no-git source walk fails closed on an unreadable directory', () => {
  const read: ReadDir = path => {
    if (path.endsWith('src')) return [{ name: 'locked', isDirectory: () => true, isFile: () => false }];
    if (path.endsWith('locked')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
  };
  expect(() => walkSources('/fixture', 20_000, read)).toThrow('source walk cannot read src/locked');
});
