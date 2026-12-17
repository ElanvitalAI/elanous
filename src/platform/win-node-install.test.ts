import { applyCodexMcpServer } from '../kit/compute-grant/codex-mcp-setup.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import * as node from './win-node-install.js';

const policy = node.loadWinNativeNodePolicy();
const env = { LOCALAPPDATA: 'D:\\Local', PATH: 'C:\\Windows' };
const dir = win32.join(env.LOCALAPPDATA, policy.installRelDir);
const original = '%USERPROFILE%\\bin;C:\\Tools;C:\\Tools';

function managed(): node.WinNodeInstallDeps {
  return {
    platform: 'win32', env, arch: 'x64',
    exists: p => p.startsWith(dir),
    getUserPath: () => original,
    setUserPath: () => true,
    broadcastEnvChange: () => true,
    run: cmd => cmd === 'where' ? null : { code: 0, stdout: policy.version },
  };
}

for (const failure of ['null', 'throw']) {
  test(`PATH read ${failure} preserves original and fails closed`, () => {
    const writes: string[] = [];
    let path = original;
    const result = node.installWinNativeNode({
      ...managed(),
      getUserPath: () => {
        if (failure === 'throw') throw new Error('access denied');
        return null;
      },
      setUserPath: value => { writes.push(value); path = value; return true; },
    }, policy);
    expect(writes).toHaveLength(0);
    expect(path).toBe(original);
    expect(result.reason).toBe('path-failed');
    expect(result.detail).toMatch(/read/i);
  });
}

test('raw HKCU Path round-trips as ExpandString without changing existing entries', () => {
  const commands: string[] = [];
  const written: string[] = [];
  node.ensureWinUserPathDir(dir, {
    run: (_, args, vars) => {
      commands.push(args.join(' '));
      if (vars?.ELANOUS_WIN_NODE_USER_PATH) written.push(vars.ELANOUS_WIN_NODE_USER_PATH);
      return { code: 0, stdout: original };
    },
    broadcastEnvChange: () => true,
  }, policy);
  expect(commands[0]).toContain("GetValue('Path', $null, 'DoNotExpandEnvironmentNames')");
  expect(commands[1]).toContain("CreateSubKey('Environment')");
  expect(commands[1]).toContain("SetValue('Path', $env:ELANOUS_WIN_NODE_USER_PATH, $kind)");
  expect(written).toEqual([dir + ';' + original]);
});

test('HKCU Path value kind is kept: REG_SZ stays REG_SZ and its %VAR% text never counts as the directory', () => {
  for (const [kind, raw, expected] of [
    ['String', '%USERPROFILE%\\x', ['String', dir + ';%USERPROFILE%\\x']],
    ['ExpandString', '%USERPROFILE%\\x', ['ExpandString', dir + ';%USERPROFILE%\\x']],
  ] as const) {
    const writes: string[][] = [];
    const result = node.ensureWinUserPathDir(dir, {
      env: { USERPROFILE: 'C:\\Users\\u' },
      run: (_, args, vars) => {
        const script = args.join(' ');
        if (script.includes('GetValue(')) return { code: 0, stdout: kind + '\n' + raw };
        if (script.includes("SetValue('Path'")) writes.push([vars?.ELANOUS_WIN_NODE_USER_PATH_KIND ?? '', vars?.ELANOUS_WIN_NODE_USER_PATH ?? '']);
        return { code: 0, stdout: '' };
      },
      broadcastEnvChange: () => true,
    }, policy);
    expect(result.ok).toBe(true);
    expect(writes).toEqual([[...expected]]);
  }
  // REG_EXPAND_SZ %USERPROFILE% entry that resolves to the directory → present, no write.
  const userDir = 'C:\\Users\\u\\bin';
  let wrote = 0;
  const present = node.ensureWinUserPathDir(userDir, {
    env: { USERPROFILE: 'C:\\Users\\u' },
    run: (_, args) => args.join(' ').includes('GetValue(') ? { code: 0, stdout: 'ExpandString\n%USERPROFILE%\\bin' } : (wrote++, { code: 0, stdout: '' }),
    broadcastEnvChange: () => true,
  }, policy);
  expect(present).toMatchObject({ ok: true, alreadyPresent: true });
  expect(wrote).toBe(0);
  // Same text as REG_SZ is literal → written once, kind kept.
  const sz = node.ensureWinUserPathDir(userDir, {
    env: { USERPROFILE: 'C:\\Users\\u' },
    run: (_, args) => args.join(' ').includes('GetValue(') ? { code: 0, stdout: 'String\n%USERPROFILE%\\bin' } : { code: 0, stdout: '' },
    broadcastEnvChange: () => true,
  }, policy);
  expect(sz).toMatchObject({ ok: true, updated: true, userPath: userDir + ';%USERPROFILE%\\bin' });
});

test('staging shares install parent and is cleaned after failure', () => {
  let prefix = '';
  let removed = '';
  node.installWinNativeNode({
    ...managed(), exists: () => false,
    mkdtemp: (value: string) => { prefix = value; return value + 'abc'; },
    fetchText: () => ({ ok: false, error: 'offline' }),
    removeTree: p => { removed = p; },
  }, policy);
  expect(prefix).toBe(win32.join(win32.dirname(dir), '.node-staging-'));
  expect(removed).toBe(prefix + 'abc');
});

for (const code of ['EBUSY', 'EPERM', 'success']) {
  test(`managed directory swap: ${code}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'win-node-'));
    try {
      const src = join(root, 'stage');
      const dest = join(root, 'node');
      for (const folder of [src, dest]) {
        mkdirSync(folder);
        writeFileSync(join(folder, 'node.exe'), folder);
      }
      const result = node.defaultInstallExtractedDir(src, dest, (from: string, to: string) => {
        if (from === src && code !== 'success') throw Object.assign(new Error(code), { code });
        renameSync(from, to);
      });
      expect(result.ok).toBe(code === 'success');
      expect(readFileSync(join(dest, 'node.exe'), 'utf8')).toBe(result.ok ? src : dest);
      expect(readdirSync(root).some(name => name.includes('.old-'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const path of [original, dir]) {
  test(`managed re-run with broken npx falls through to re-download (user PATH ${path})`, () => {
    const checks: string[] = [];
    const renames: string[] = [];
    const result = node.installWinNativeNode({
      ...managed(), getUserPath: () => path,
      mkdtemp: (prefix: string) => prefix + 'abc',
      removeTree: () => {},
      renameDir: (from: string) => { renames.push(from); },
      fetchText: () => ({ ok: false, error: 'offline' }),
      run: (cmd, args, vars) => {
        if (cmd === 'where') return null;
        // Managed files run by absolute path (never a bare name cmd.exe would resolve from the current directory first).
        const target = cmd === 'cmd' ? args[2]! : cmd;
        if (target.startsWith(`${dir}\\`)) {
          // npx.cmd finds node through PATH: the managed dir comes first.
          if (cmd === 'cmd') expect(vars?.PATH?.split(';')[0]).toBe(dir);
          checks.push(target);
          if (target.endsWith('npx.cmd')) return { code: 1, stdout: '' };
        }
        return { code: 0, stdout: policy.version };
      },
    }, policy);
    // Not a dead end: the broken copy triggers a fresh download; offline → nothing is moved aside.
    expect(result.reason).toBe('shasums-failed');
    // The health check ends with the managed node.exe then npx.cmd, both by absolute path (detection may probe node.exe before).
    expect(checks.slice(-2)).toEqual([`${dir}\\node.exe`, `${dir}\\npx.cmd`]);
    expect(checks.filter(c => c.endsWith('npx.cmd'))).toHaveLength(1);
    expect(renames).toEqual([]);
  });
}

test('absent HKCU Path is created as ExpandString', () => {
  const writes: string[] = [];
  const result = node.ensureWinUserPathDir(dir, {
    run: (_, args, vars) => {
      const script = args.join(' ');
      if (script.includes('GetValue(')) return { code: script.includes('$null -eq $value') ? 0 : 1, stdout: '' };
      if (script.includes("'ExpandString'")) writes.push(vars?.ELANOUS_WIN_NODE_USER_PATH ?? '');
      return { code: 0, stdout: '' };
    },
    broadcastEnvChange: () => true,
  }, policy);
  expect(result.ok).toBe(true);
  expect(writes).toEqual([dir]);
});

const machine = 'C:\\Program Files\\nodejs';
const systemExe = win32.join(machine, 'node.exe');
function alongside(system: string, installed: string): node.WinNodeInstallDeps {
  return {
    ...managed(), env: { ...env, PATH: machine }, getUserPath: () => dir,
    run: (cmd, args, vars) => {
      const first = vars?.PATH?.split(';')[0];
      if (cmd === 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe') return { code: 0, stdout: machine + ';' + dir };
      if (cmd === 'where') return { code: 0, stdout: win32.join(first ?? machine, 'node.exe') };
      return { code: 0, stdout: cmd === systemExe || (cmd === 'cmd' && first === machine) ? system : installed };
    },
  };
}

for (const [system, installed] of [[policy.version, policy.version], ['v20.0.0', 'broken']] as const) {
  test(`child PATH stays unchanged for system ${system} and managed ${installed}`, () => {
    const deps = alongside(system, installed);
    expect(node.winNodeChildPath(deps.env!, machine, deps.exists, policy, deps.run)).toBe(machine);
  });
}

test('low Machine Node with no local MCP servers only requires the practice child', () => {
  const profile = mkdtempSync(join(tmpdir(), 'empty-mcp-'));
  try {
    const deps = alongside('v20.0.0', policy.version);
    deps.env = { ...deps.env, CODEX_HOME: profile };
    const paths = node.verifyWinNodePaths(node.detectWinNativeNode(deps, policy), deps, policy, true);
    expect(paths).toMatchObject({ fresh: false, elanous: true, codex: true, ok: true });
    expect(readdirSync(profile)).toEqual([]);
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

test('managed MCP without PATH inherits the child environment before and after repair', () => {
  const profile = mkdtempSync(join(tmpdir(), 'inherit-mcp-'));
  try {
    const deps = alongside('v20.0.0', policy.version);
    const setup = { home: profile, env: { CODEX_HOME: profile }, platform: 'win32' as const };
    deps.env = { ...deps.env, ...setup.env };
    expect(applyCodexMcpServer('exercise', { command: 'npx', args: [] }, setup, 'desktop').ok).toBe(true);
    const file = join(profile, 'config.toml');
    const original = readFileSync(file, 'utf8');
    const probe = node.detectWinNativeNode(deps, policy);
    const check = node.verifyWinNodePaths(probe, deps, policy);
    const repair = node.verifyWinNodePaths(probe, deps, policy, true);
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(check).toMatchObject({ codex: true, ok: true });
    expect(repair).toMatchObject({ codex: true, ok: true });
    expect(repair.configUpdated).toBeUndefined();
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

test('managed MCP env subtable fails verification with a manual PATH hint', () => {
  const profile = mkdtempSync(join(tmpdir(), 'subtable-mcp-'));
  try {
    const deps = alongside('v20.0.0', policy.version);
    const setup = { home: profile, env: { CODEX_HOME: profile }, platform: 'win32' as const };
    deps.env = { ...deps.env, ...setup.env };
    const spec = { command: 'npx', args: [], env: { PATH: machine } };
    expect(applyCodexMcpServer('exercise', spec, setup, 'desktop').ok).toBe(true);
    const file = join(profile, 'config.toml');
    const edited = readFileSync(file, 'utf8').replace(/^env = .*$/m, `[mcp_servers.exercise.env]\nPATH = '${machine}'`);
    writeFileSync(file, edited);
    expect(node.verifyWinNodePaths(node.detectWinNativeNode(deps, policy), deps, policy, true).codex).toBe(false);
    for (const locale of ['en', 'ko'] as const) {
      const result = node.installWinNativeNode({ ...deps, locale }, policy);
      expect(result.reason).toBe('verify-failed');
      expect(result.detail).toContain('exercise');
      expect(result.detail).toContain('config.toml');
      expect(result.detail).toContain(dir);
      expect(result.detail).toContain(locale === 'ko' ? '직접' : 'manually');
    }
    expect(readFileSync(file, 'utf8')).toBe(edited);
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

test('managed MCP prepends Node and still resolves git from the server PATH', () => {
  const profile = mkdtempSync(join(tmpdir(), 'git-mcp-'));
  try {
    const deps = alongside('v20.0.0', policy.version);
    const setup = { home: profile, env: { CODEX_HOME: profile }, platform: 'win32' as const };
    deps.env = { ...deps.env, ...setup.env };
    const git = 'C:\\FakeGit';
    const files = new Set([win32.join(git, 'git.exe')]);
    const spec = { command: 'npx', args: [], env: { PATH: [git, dir.toUpperCase(), 'C:\\Tools'].join(';') } };
    expect(applyCodexMcpServer('exercise', spec, setup, 'desktop').ok).toBe(true);
    expect(node.verifyWinNodePaths(node.detectWinNativeNode(deps, policy), deps, policy, true).ok).toBe(true);
    const config = Bun.TOML.parse(readFileSync(join(profile, 'config.toml'), 'utf8')) as {
      mcp_servers: { exercise: { env: { PATH: string } } };
    };
    const entries = config.mcp_servers.exercise.env.PATH.split(';');
    expect(entries.find(entry => files.has(win32.join(entry, 'git.exe')))).toBe(git);
    expect(entries).toEqual([dir, git, 'C:\\Tools']);
  } finally { rmSync(profile, { recursive: true, force: true }); }
});

test('managed MCP accepts a user extension after Node without repairing again', () => {
  const profile = mkdtempSync(join(tmpdir(), 'extended-mcp-'));
  try {
    const deps = alongside('v20.0.0', policy.version);
    const setup = { home: profile, env: { CODEX_HOME: profile }, platform: 'win32' as const };
    deps.env = { ...deps.env, ...setup.env };
    const spec = { command: 'npx', args: [], env: { PATH: dir } };
    expect(applyCodexMcpServer('exercise', spec, setup, 'desktop').ok).toBe(true);
    const file = join(profile, 'config.toml');
    const edited = readFileSync(file, 'utf8').replace(JSON.stringify(dir), JSON.stringify(dir + ';C:\\Extra'));
    expect(edited).toContain('Extra');
    writeFileSync(file, edited);
    const probe = node.detectWinNativeNode(deps, policy);
    expect(node.verifyWinNodePaths(probe, deps, policy).codex).toBe(true);
    expect(node.verifyWinNodePaths(probe, deps, policy, true).configUpdated).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe(edited);
  } finally { rmSync(profile, { recursive: true, force: true }); }
});
