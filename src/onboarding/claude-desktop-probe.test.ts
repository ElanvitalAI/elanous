import { describe, expect, test } from 'bun:test';
import {
  formatClaudeDesktopDoctorRow,
  probeClaudeDesktop,
  type ClaudeDesktopProbeFs,
} from './claude-desktop-probe.js';

interface MemoryFsFixture {
  files?: Record<string, string>;
  dirs?: string[];
}

function createMemoryFs(fixture: MemoryFsFixture): ClaudeDesktopProbeFs {
  const files = new Map<string, string>(Object.entries(fixture.files ?? {}));
  const dirs = new Set<string>(fixture.dirs ?? []);

  const norm = (p: string) => p.replace(/[\\/]+$/, '');

  return {
    existsSync(path: string): boolean {
      const target = norm(path);
      return files.has(path) || files.has(target) || dirs.has(path) || dirs.has(target);
    },
    readFileSync(path: string): string {
      const val = files.get(path) ?? files.get(norm(path));
      if (val === undefined) throw new Error(`ENOENT: ${path}`);
      return val;
    },
    isDirectory(path: string): boolean {
      const target = norm(path);
      return dirs.has(path) || dirs.has(target);
    },
    readdirSync(path: string): string[] {
      const target = norm(path);
      const prefixFwd = `${target}/`;
      const prefixBack = `${target}\\`;
      const children = new Set<string>();
      for (const entry of [...dirs, ...files.keys()]) {
        if (entry.startsWith(prefixFwd) || entry.startsWith(prefixBack)) {
          const rest = entry.slice(target.length + 1);
          const first = rest.split(/[\\/]/)[0];
          if (first) children.add(first);
        }
      }
      return [...children];
    },
  };
}

const WIN_ENV = {
  USERPROFILE: 'C:\\Users\\student',
  LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local',
  APPDATA: 'C:\\Users\\student\\AppData\\Roaming',
  ProgramFiles: 'C:\\Program Files',
};

describe('probeClaudeDesktop', () => {
  test('absent on Windows reports not installed with winget/installer guidance', () => {
    const fs = createMemoryFs({});
    const result = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs,
      exec: () => ({ status: 1, stdout: '' }),
    });

    expect(result.installed).toBe(false);
    expect(result.flavor).toBe('none');
    expect(result.installPath).toBeNull();
    expect(result.version).toBeNull();
    expect(result.activeConfigPath).toBeNull();
    expect(result.configPaths).toEqual(['C:\\Users\\student\\AppData\\Roaming\\Claude\\claude_desktop_config.json']);
    expect(result.mcpServers).toEqual([]);
    expect(result.thirdParty).toEqual({ configured: false, provider: null, baseUrlHost: null });
    expect(result.signedInEvidence).toBe('not-signed-in');
    expect(result.human).toContain('winget install Anthropic.Claude');
  });

  test('Windows EXE installed but never launched reports not-signed-in with one-line sign-in step', () => {
    const exePath = 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe';
    const fs = createMemoryFs({
      files: { [exePath]: '' },
    });
    const result = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs,
      exec: () => ({ status: 0, stdout: '0.8.1\r\n' }),
    });

    expect(result.installed).toBe(true);
    expect(result.flavor).toBe('exe');
    expect(result.installPath).toBe(exePath);
    expect(result.version).toBe('0.8.1');
    expect(result.signedInEvidence).toBe('not-signed-in');
    expect(result.configStatus).toBe('missing');
    expect(result.human).toBe('Launch Claude Desktop and sign in to your account');
  });

  test('MSIX package wins over EXE, reports both config paths, MCP names only, and strips 3P secrets', () => {
    const pkgDir = 'C:\\Users\\student\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc';
    const msixUserDir = `${pkgDir}\\LocalCache\\Roaming\\Claude`;
    const msixConfig = `${msixUserDir}\\claude_desktop_config.json`;
    const exeConfig = 'C:\\Users\\student\\AppData\\Roaming\\Claude\\claude_desktop_config.json';
    const exePath = 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe';

    const fs = createMemoryFs({
      dirs: [
        'C:\\Users\\student\\AppData\\Local\\Packages',
        pkgDir,
        msixUserDir,
        'C:\\Users\\student\\AppData\\Roaming\\Claude',
      ],
      files: {
        [exePath]: '',
        [exeConfig]: JSON.stringify({ mcpServers: { legacyOnly: { command: 'node' } } }),
        [msixConfig]: JSON.stringify({
          mcpServers: {
            'instructor-relay': {
              command: 'node',
              args: ['relay.js'],
              env: { INSTRUCTOR_GRANT_TOKEN: 'sk-ant-secret-do-not-leak' },
            },
            filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
          },
          thirdPartyInference: {
            enabled: true,
            provider: 'anthropic-messages',
            baseUrl: 'https://user:pass@gateway.classroom.internal:8443/v1/messages?token=secret',
            apiKey: 'sk-ant-api03-supersecretvalue',
            bearerToken: 'bearer-secret-value',
          },
        }),
      },
    });

    const result = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs,
      exec: () => ({ status: 0, stdout: '0.9.1.0\r\n' }),
    });

    expect(result.installed).toBe(true);
    expect(result.flavor).toBe('msix');
    expect(result.version).toBe('0.9.1.0');
    expect(result.configPaths).toEqual([msixConfig, exeConfig]);
    expect(result.activeConfigPath).toBe(msixConfig);
    expect(result.mcpServers).toEqual(['instructor-relay', 'filesystem']);
    expect(result.thirdParty).toEqual({
      configured: true,
      provider: 'anthropic-messages',
      baseUrlHost: 'gateway.classroom.internal:8443',
    });
    // 3P gateway configuration alone does not prove an authenticated session.
    expect(result.signedInEvidence).toBe('unknown');

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('sk-ant-');
    expect(serialized).not.toContain('bearer-secret-value');
    expect(serialized).not.toContain('user:pass');
    expect(serialized).not.toContain('token=secret');
  });

  test('leftover MSIX Packages directory after Store uninstall falls back to installed EXE config', () => {
    const pkgDir = 'C:\\Users\\student\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc';
    const msixUserDir = `${pkgDir}\\LocalCache\\Roaming\\Claude`;
    const msixConfig = `${msixUserDir}\\claude_desktop_config.json`;
    const exeUserDir = 'C:\\Users\\student\\AppData\\Roaming\\Claude';
    const exeConfig = `${exeUserDir}\\claude_desktop_config.json`;
    const exePath = 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe';

    const fs = createMemoryFs({
      dirs: [
        'C:\\Users\\student\\AppData\\Local\\Packages',
        pkgDir,
        msixUserDir,
        exeUserDir,
      ],
      files: {
        [exePath]: '',
        [msixConfig]: JSON.stringify({ mcpServers: { staleStoreServer: { command: 'node' } } }),
        [exeConfig]: JSON.stringify({ mcpServers: { activeExeServer: { command: 'node' } } }),
        [`${exeUserDir}\\config.json`]: JSON.stringify({ oauthAccount: { accountUuid: 'user-uuid-1' } }),
      },
    });

    const result = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs,
      exec: (_cmd, args) => {
        const script = args.join(' ');
        if (script.includes('Get-AppxPackage')) {
          return { status: 0, stdout: '' };
        }
        return { status: 0, stdout: '0.8.9\r\n' };
      },
    });

    expect(result.installed).toBe(true);
    expect(result.flavor).toBe('exe');
    expect(result.installPath).toBe(exePath);
    expect(result.version).toBe('0.8.9');
    expect(result.configPaths).toEqual([msixConfig, exeConfig]);
    expect(result.activeConfigPath).toBe(exeConfig);
    expect(result.mcpServers).toEqual(['activeExeServer']);
    expect(result.signedInEvidence).toBe('signed-in');
  });

  test('leftover MSIX Packages directory with no Store package and no EXE reports not installed', () => {
    const pkgDir = 'C:\\Users\\student\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc';
    const fs = createMemoryFs({
      dirs: ['C:\\Users\\student\\AppData\\Local\\Packages', pkgDir],
    });

    const result = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs,
      exec: () => ({ status: 0, stdout: '' }),
    });

    expect(result.installed).toBe(false);
    expect(result.flavor).toBe('none');
    expect(result.activeConfigPath).toBeNull();
  });

  test('macOS install with only Local Storage and Cookies returns unknown sign-in evidence', () => {
    const appDir = '/Applications/Claude.app';
    const userDir = '/Users/student/Library/Application Support/Claude';
    const macConfig = `${userDir}/claude_desktop_config.json`;

    const fs = createMemoryFs({
      dirs: [appDir, `${appDir}/Contents`, userDir, `${userDir}/Local Storage`, `${userDir}/Network`],
      files: {
        [`${appDir}/Contents/Info.plist`]:
          '<plist><dict><key>CFBundleShortVersionString</key><string>0.9.3</string></dict></plist>',
        [`${userDir}/Cookies`]: 'opaque-chromium-cookies',
        [`${userDir}/Network/Cookies`]: 'opaque-chromium-cookies',
        [macConfig]: JSON.stringify({
          mcpServers: { docs: { command: 'npx', args: ['docs-mcp'] } },
        }),
      },
    });

    const result = probeClaudeDesktop({
      platform: 'darwin',
      home: '/Users/student',
      env: { HOME: '/Users/student' },
      fs,
      exec: () => ({ status: 1, stdout: '' }),
    });

    expect(result.installed).toBe(true);
    expect(result.flavor).toBe('mac');
    expect(result.installPath).toBe(appDir);
    expect(result.version).toBe('0.9.3');
    expect(result.configPaths).toEqual([macConfig]);
    expect(result.activeConfigPath).toBe(macConfig);
    expect(result.mcpServers).toEqual(['docs']);
    expect(result.signedInEvidence).toBe('unknown');
  });

  test('reliable account metadata reports signed-in and explicit loggedIn=false reports not-signed-in', () => {
    const appDir = '/Applications/Claude.app';
    const userDir = '/Users/student/Library/Application Support/Claude';

    const signedInFs = createMemoryFs({
      dirs: [appDir, `${appDir}/Contents`, userDir],
      files: {
        [`${appDir}/Contents/Info.plist`]:
          '<plist><dict><key>CFBundleShortVersionString</key><string>0.9.5</string></dict></plist>',
        [`${userDir}/config.json`]: JSON.stringify({
          oauthAccount: { accountUuid: 'acct-99', token: 'secret-token-never-emit' },
        }),
      },
    });
    const signedIn = probeClaudeDesktop({
      platform: 'darwin',
      home: '/Users/student',
      env: { HOME: '/Users/student' },
      fs: signedInFs,
      exec: () => ({ status: 1, stdout: '' }),
    });
    expect(signedIn.signedInEvidence).toBe('signed-in');
    expect(JSON.stringify(signedIn)).not.toContain('secret-token-never-emit');
    expect(formatClaudeDesktopDoctorRow(signedIn).status).toBe('ok');

    const signedOutFs = createMemoryFs({
      dirs: [appDir, `${appDir}/Contents`, userDir],
      files: {
        [`${userDir}/config.json`]: JSON.stringify({ loggedIn: false }),
      },
    });
    const signedOut = probeClaudeDesktop({
      platform: 'darwin',
      home: '/Users/student',
      env: { HOME: '/Users/student' },
      fs: signedOutFs,
      exec: () => ({ status: 1, stdout: '' }),
    });
    expect(signedOut.signedInEvidence).toBe('not-signed-in');
    expect(formatClaudeDesktopDoctorRow(signedOut).status).toBe('manual');
  });

  test('unparsable config reports fixable with backup without exposing raw content or secrets', () => {
    const exePath = 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe';
    const exeUserDir = 'C:\\Users\\student\\AppData\\Roaming\\Claude';
    const exeConfig = `${exeUserDir}\\claude_desktop_config.json`;

    const fs = createMemoryFs({
      dirs: [exeUserDir],
      files: {
        [exePath]: '',
        [exeConfig]: '{ "apiKey": "sk-ant-broken-secret", invalid json ',
      },
    });

    const result = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs,
      exec: () => ({ status: 0, stdout: '0.8.5' }),
    });

    expect(result.installed).toBe(true);
    expect(result.configStatus).toBe('unparsable');
    expect(result.fixable).toBe(true);
    expect(result.mcpServers).toEqual([]);
    expect(result.human).toContain('back up');
    expect(result.human).toContain(exeConfig);
    expect(JSON.stringify(result)).not.toContain('sk-ant-broken-secret');
  });

  test('detects plaintext keys on disk as fixable without leaking values, while allowing env-var references', () => {
    const exePath = 'C:\\Users\\student\\AppData\\Local\\AnthropicClaude\\claude.exe';
    const exeUserDir = 'C:\\Users\\student\\AppData\\Roaming\\Claude';
    const exeConfig = `${exeUserDir}\\claude_desktop_config.json`;

    const cleanFs = createMemoryFs({
      dirs: [exeUserDir],
      files: {
        [exePath]: '',
        [`${exeUserDir}\\account.json`]: JSON.stringify({ signedIn: true }),
        [exeConfig]: JSON.stringify({
          mcpServers: {
            'instructor-relay': {
              command: 'node',
              args: ['relay.js'],
              env: { INSTRUCTOR_GRANT_TOKEN: '%INSTRUCTOR_GRANT_TOKEN%' },
            },
          },
          thirdPartyInference: {
            enabled: true,
            provider: 'anthropic-messages',
            baseUrl: 'https://gateway.classroom.internal:8443/v1/messages',
            apiKey: '${ANTHROPIC_API_KEY}',
          },
        }),
      },
    });

    const cleanProbe = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs: cleanFs,
      exec: () => ({ status: 0, stdout: '0.9.4' }),
    });
    expect(cleanProbe.plaintextKeyOnDisk).toBe(false);
    expect(cleanProbe.plaintextKeySources).toEqual([]);
    const cleanRow = formatClaudeDesktopDoctorRow(cleanProbe);
    expect(cleanRow.status).toBe('ok');
    expect(cleanRow.evidence).toContain(exePath);

    const leakyFs = createMemoryFs({
      dirs: [exeUserDir],
      files: {
        [exePath]: '',
        [`${exeUserDir}\\account.json`]: JSON.stringify({ signedIn: true }),
        [exeConfig]: JSON.stringify({
          mcpServers: {
            'instructor-relay': {
              command: 'node',
              args: ['relay.js'],
              env: { INSTRUCTOR_GRANT_TOKEN: 'sk-ant-grant-secret-plaintext' },
            },
          },
          thirdPartyInference: {
            enabled: true,
            provider: 'anthropic-messages',
            baseUrl: 'https://user:pass@gateway.classroom.internal:8443/v1/messages?token=query-secret',
            apiKey: 'sk-ant-api03-gateway-secret',
          },
        }),
      },
    });

    const leakyProbe = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs: leakyFs,
      exec: () => ({ status: 0, stdout: '0.9.4' }),
    });
    expect(leakyProbe.plaintextKeyOnDisk).toBe(true);
    expect(leakyProbe.fixable).toBe(true);
    expect(leakyProbe.plaintextKeySources).toContain('mcpServers.instructor-relay.env.INSTRUCTOR_GRANT_TOKEN');
    expect(leakyProbe.plaintextKeySources).toContain('thirdPartyInference.apiKey');
    expect(leakyProbe.plaintextKeySources).toContain('thirdPartyInference.baseUrl(userinfo)');
    expect(leakyProbe.plaintextKeySources).toContain('thirdPartyInference.baseUrl?token');
    const leakyRow = formatClaudeDesktopDoctorRow(leakyProbe);
    expect(leakyRow.status).toBe('fixable');
    expect(leakyRow.evidence).toContain('plaintext key on disk');
    const serialized = JSON.stringify({ leakyProbe, leakyRow });
    expect(serialized).not.toContain('sk-ant-grant-secret-plaintext');
    expect(serialized).not.toContain('sk-ant-api03-gateway-secret');
    expect(serialized).not.toContain('user:pass');
    expect(serialized).not.toContain('query-secret');
  });

  test('MSIX data dir with PowerShell failure or timeout preserves unmeasured state instead of reporting not installed', () => {
    const pkgDir = 'C:\\Users\\student\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc';
    const fs = createMemoryFs({
      dirs: ['C:\\Users\\student\\AppData\\Local\\Packages', pkgDir],
    });

    for (const execResult of [
      { status: 1, stdout: '', error: undefined },
      { status: null, stdout: '', error: new Error('ETIMEDOUT') },
    ]) {
      const probe = probeClaudeDesktop({
        platform: 'win32',
        home: 'C:\\Users\\student',
        env: WIN_ENV,
        fs,
        exec: () => execResult,
      });

      expect(probe.installed).toBe(false);
      expect(probe.flavor).toBe('none');
      expect(probe.unmeasured).toBe(true);
      expect(probe.signedInEvidence).toBe('unknown');
      expect(probe.human).toBeUndefined();

      const row = formatClaudeDesktopDoctorRow(probe);
      expect(row).toEqual({
        id: 'claude-desktop',
        status: 'unknown',
        evidence: 'msix lookup unmeasured',
      });
    }

    // Contrast with normal empty PowerShell query (status 0, empty stdout) -> genuinely not installed.
    const emptyProbe = probeClaudeDesktop({
      platform: 'win32',
      home: 'C:\\Users\\student',
      env: WIN_ENV,
      fs,
      exec: () => ({ status: 0, stdout: '' }),
    });
    expect(emptyProbe.installed).toBe(false);
    expect(emptyProbe.unmeasured).toBeUndefined();
    expect(emptyProbe.signedInEvidence).toBe('not-signed-in');
    expect(emptyProbe.human).toContain('winget install Anthropic.Claude');

    const emptyRow = formatClaudeDesktopDoctorRow(emptyProbe);
    expect(emptyRow.status).toBe('manual');
    expect(emptyRow.tier).toBe('optional');
    expect(emptyRow.guide).toBe('https://claude.ai/download');
    expect(emptyRow.evidence).toBe('not installed');
    expect(emptyRow.remedy).toContain('winget install Anthropic.Claude');
  });

  test('formatClaudeDesktopDoctorRow marks absent darwin and linux rows as optional tier with install guide, and keeps unparsable config fixable', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const absentProbe = probeClaudeDesktop({
        platform,
        home: '/Users/student',
        env: { HOME: '/Users/student' },
        fs: createMemoryFs({}),
        exec: () => ({ status: 1, stdout: '' }),
      });
      const absentRow = formatClaudeDesktopDoctorRow(absentProbe);
      expect(absentRow.status).toBe('manual');
      expect(absentRow.tier).toBe('optional');
      expect(absentRow.guide).toBe('https://claude.ai/download');
      expect(absentRow.evidence).toBe('not installed');
    }

    const appDir = '/Applications/Claude.app';
    const userDir = '/Users/student/Library/Application Support/Claude';
    const cfgPath = `${userDir}/claude_desktop_config.json`;
    const brokenProbe = probeClaudeDesktop({
      platform: 'darwin',
      home: '/Users/student',
      env: { HOME: '/Users/student' },
      fs: createMemoryFs({
        dirs: [appDir, `${appDir}/Contents`, userDir],
        files: {
          [`${appDir}/Contents/Info.plist`]: '<plist><dict><key>CFBundleShortVersionString</key><string>0.9.5</string></dict></plist>',
          [cfgPath]: '{ broken json',
        },
      }),
      exec: () => ({ status: 1, stdout: '' }),
    });
    const brokenRow = formatClaudeDesktopDoctorRow(brokenProbe);
    expect(brokenRow.status).toBe('fixable');
    expect(brokenRow.tier).toBe('optional');
    expect(brokenRow.evidence).toContain('config unparsable');
  });
});
