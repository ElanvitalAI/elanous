import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  claudeDesktopConfigPath,
  claudeDesktopPolicy,
  claudeRefusalMessage,
  resolveClaudeDesktop,
  type ClaudeDesktopDeps,
} from '../../../kit/studio-mcp/claude-desktop.js';
import { createEngineSettings } from '../../../../apps/desktop/src/atelier-app/settings-window.js';
import { memoryKeyStore } from '../../../kit/provider-pick/key-store.js';
import { studioServerKey, studioServerSpec } from '../../../kit/studio-mcp/connect.js';
import { createClaudeStudioMcpPort } from '../../../kit/studio-mcp/desktop-port.js';
import { resolveStudioMcpServer } from '../../../kit/studio-mcp/locate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-MCP-CLAUDE-DESKTOP',
  title: 'Connect, preserve bytes, handle Windows Store MSIX, fail/retry and restore Claude Desktop MCP config',
  async run(ctx) {
    const failures: string[] = [];
    function check(name: string, actual: unknown, expected: unknown) {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
    }

    const located = resolveStudioMcpServer({
      execPath: process.execPath,
      repoRoot: resolve(import.meta.dir, '../../../..'),
      bunPath: process.execPath,
    });
    if ('missing' in located) return { ok: false, diff: 'Development server missing' };

    const seatsPath = join(ctx.universeRoot, 'userData', 'seats.json');
    const expectedSpec = studioServerSpec(located.command, located.entry, { seatsPath });

    // 1. State ①: Claude Desktop not installed
    const absentHome = join(ctx.universeRoot, 'absent');
    mkdirSync(absentHome, { recursive: true });
    const absentDeps: ClaudeDesktopDeps = {
      home: absentHome,
      systemRoot: absentHome,
      platform: process.platform,
      env: {
        HOME: absentHome,
        USERPROFILE: absentHome,
        APPDATA: join(absentHome, 'AppData', 'Roaming'),
        LOCALAPPDATA: join(absentHome, 'AppData', 'Local'),
        ProgramFiles: join(absentHome, 'Program Files'),
      },
    };
    const absentPort = createClaudeStudioMcpPort('atelier', { located, claude: absentDeps, seatsPath, locale: 'ko' });
    check('not-installed status', await absentPort.status(), { state: 'not-installed' });
    check('download url policy', absentPort.downloadUrl, claudeDesktopPolicy.download_url);
    check('not-installed connect refused', (await absentPort.connect()).ok, false);
    check('not-installed stays not-installed', await absentPort.status(), { state: 'not-installed' });

    // 2. Host platform (macOS/Windows) with existing claude_desktop_config.json holding another server + CRLF
    const hostHome = join(ctx.universeRoot, 'host');
    const hostDeps: ClaudeDesktopDeps = {
      home: hostHome,
      systemRoot: hostHome,
      platform: process.platform === 'win32' ? 'win32' : 'darwin',
      env: {
        HOME: hostHome,
        USERPROFILE: hostHome,
        APPDATA: join(hostHome, 'AppData', 'Roaming'),
        LOCALAPPDATA: join(hostHome, 'AppData', 'Local'),
        ProgramFiles: join(hostHome, 'Program Files'),
      },
    };
    const hostCfgPath = claudeDesktopConfigPath(hostDeps);
    if (!hostCfgPath) return { ok: false, diff: 'Could not resolve host Claude config path' };
    mkdirSync(join(hostCfgPath, '..'), { recursive: true });
    const otherServerLine = `    "other-server": { "command": "npx", "args": ["-y", "nurion-tool-${ctx.seed}"] }`;
    const prefsLine = '  "preferences": { "theme": "dark" },';
    const hostOriginal = Buffer.from([
      '{',
      prefsLine,
      '  "mcpServers": {',
      otherServerLine,
      '  }',
      '}',
      '',
    ].join('\r\n'), 'utf8');
    writeFileSync(hostCfgPath, hostOriginal);

    const port = createClaudeStudioMcpPort('atelier', { located, claude: hostDeps, seatsPath, locale: 'ko' });
    const settings = createEngineSettings({
      userData: join(ctx.universeRoot, 'userData'), keys: memoryKeyStore(), locale: 'ko', claude: port,
    });
    const send = (action: string) => settings.claudeCommand(action, null);
    check('initial disconnected', (await send('claudeStatus')).state, 'disconnected');
    check('connected status', (await send('claudeConnect')).state, 'connected');
    check('registered true', await port.registered(), true);

    const written = readFileSync(hostCfgPath, 'utf8');
    check('crlf preserved', written.includes('\r\n') && !written.replaceAll('\r\n', '').includes('\n'), true);
    check('other key bytes preserved', written.includes(prefsLine), true);
    check('other server bytes preserved', written.includes(otherServerLine), true);
    const parsed = JSON.parse(written) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
    };
    check('both servers visible', Object.keys(parsed.mcpServers), ['other-server', studioServerKey]);
    check('spec matches studioServerSpec', parsed.mcpServers[studioServerKey], {
      command: expectedSpec.command,
      args: expectedSpec.args,
      env: expectedSpec.env,
    });
    const lower = written.toLowerCase();
    check('zero secrets in config', ['apikey', 'token', 'bearer', 'sk-', 'msy_', 'egs_', 'credit'].some((w) => lower.includes(w)), false);

    // Disconnect restores exact original bytes
    check('disconnected status', (await send('claudeDisconnect')).state, 'disconnected');
    check('registered false', await port.registered(), false);
    check('exact byte restoration', readFileSync(hostCfgPath).equals(hostOriginal), true);

    // 3. State ④: Write failure -> failed remembered -> retry succeeds -> exact restore
    const blocker = `${hostCfgPath}.${process.pid}.eln-tmp`;
    mkdirSync(blocker);
    try {
      const failRes = await send('claudeConnect');
      check('write failed', failRes.state, 'failed');
      check('write failed localized', failRes.message, claudeRefusalMessage('config-error', 'ko'));
      check('failed status while blocked', await port.status(), { state: 'failed', reason: 'config-error' });
      check('original untouched on fail', readFileSync(hostCfgPath).equals(hostOriginal), true);
    } finally {
      rmdirSync(blocker);
    }
    check('failed status remembered before retry', await port.status(), { state: 'failed', reason: 'config-error' });
    check('retry connect ok', (await send('claudeRetry')).state, 'connected');
    check('retry connected', await port.status(), { state: 'connected' });
    await send('claudeDisconnect');
    check('retry exact restore', readFileSync(hostCfgPath).equals(hostOriginal), true);

    // 4. Someone else's entry under the same key -> refused with conflict copy (zero key leak) without touching bytes
    const manual = Buffer.from(`{\r\n  "mcpServers": {\r\n    "${studioServerKey}": { "command": "custom-cli" }\r\n  }\r\n}\r\n`);
    writeFileSync(hostCfgPath, manual);
    check('manual-config detected', await port.status(), { state: 'failed', reason: 'manual-config' });
    const conflictView = await send('claudeStatus');
    check('conflict message localized', conflictView.message, claudeRefusalMessage('server-key-taken', 'ko'));
    check('conflict message hides internal key', conflictView.message.includes(studioServerKey), false);
    check('server-key-taken refused', (await port.connect()).ok, false);
    check('server-key-taken status', await port.status(), { state: 'failed', reason: 'server-key-taken' });
    check('manual bytes preserved', readFileSync(hostCfgPath).equals(manual), true);

    // 5. Windows Store (MSIX) path wins over standard %APPDATA%\Claude
    const winHome = join(ctx.universeRoot, 'win-msix');
    const winAppData = join(winHome, 'AppData', 'Roaming');
    const winLocalAppData = join(winHome, 'AppData', 'Local');
    const stdDir = join(winAppData, 'Claude');
    const msixDir = join(winLocalAppData, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
    mkdirSync(stdDir, { recursive: true });
    mkdirSync(msixDir, { recursive: true });
    const stdCfg = join(stdDir, claudeDesktopPolicy.config_filename);
    const msixCfg = join(msixDir, claudeDesktopPolicy.config_filename);
    const stdOriginal = Buffer.from('{\r\n  "mcpServers": { "std": { "command": "node" } }\r\n}\r\n');
    const msixOriginal = Buffer.from(`{\r\n  "mcpServers": {\r\n    "msix-other": { "command": "npx", "args": ["seed-${ctx.seed}"] }\r\n  }\r\n}\r\n`);
    writeFileSync(stdCfg, stdOriginal);
    writeFileSync(msixCfg, msixOriginal);
    const msixDeps: ClaudeDesktopDeps = {
      home: winHome,
      systemRoot: winHome,
      platform: 'win32',
      env: {
        USERPROFILE: winHome,
        APPDATA: winAppData,
        LOCALAPPDATA: winLocalAppData,
        ProgramFiles: join(winHome, 'Program Files'),
      },
    };
    check('msix path chosen', claudeDesktopConfigPath(msixDeps), msixCfg);
    const msixPort = createClaudeStudioMcpPort('atelier', { located, claude: msixDeps, seatsPath, locale: 'ko' });
    check('msix connect ok', await msixPort.connect(), { ok: true });
    check('msix standard untouched', readFileSync(stdCfg).equals(stdOriginal), true);
    const msixParsed = JSON.parse(readFileSync(msixCfg, 'utf8')) as { mcpServers: Record<string, unknown> };
    check('msix both servers', Object.keys(msixParsed.mcpServers), ['msix-other', studioServerKey]);
    await msixPort.disconnect();
    check('msix exact restore', readFileSync(msixCfg).equals(msixOriginal), true);

    // 6. Edge ③: Windows with no config file anywhere + leftover MSIX LocalCache dir + installed standard Claude -> writes to standard
    const remHome = join(ctx.universeRoot, 'win-remnant');
    const remAppData = join(remHome, 'AppData', 'Roaming');
    const remLocalAppData = join(remHome, 'AppData', 'Local');
    const remStdDir = join(remAppData, 'Claude');
    const remMsixDir = join(remLocalAppData, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
    const remStdExeDir = join(remLocalAppData, 'AnthropicClaude');
    mkdirSync(remStdDir, { recursive: true });
    mkdirSync(remMsixDir, { recursive: true });
    mkdirSync(remStdExeDir, { recursive: true });
    writeFileSync(join(remStdExeDir, 'claude.exe'), '');
    const remStdCfg = join(remStdDir, claudeDesktopPolicy.config_filename);
    const remMsixCfg = join(remMsixDir, claudeDesktopPolicy.config_filename);
    const remDeps: ClaudeDesktopDeps = {
      home: remHome,
      systemRoot: remHome,
      platform: 'win32',
      env: {
        USERPROFILE: remHome,
        APPDATA: remAppData,
        LOCALAPPDATA: remLocalAppData,
        ProgramFiles: join(remHome, 'Program Files'),
      },
    };
    const remResolved = resolveClaudeDesktop(remDeps);
    check('remnant chooses standard flavor', remResolved.flavor, 'win32');
    check('remnant chooses standard step', remResolved.step, 'standard-config-dir');
    check('remnant chooses standard path', remResolved.configPath, remStdCfg);
    const remPort = createClaudeStudioMcpPort('atelier', { located, claude: remDeps, seatsPath, locale: 'ko' });
    check('remnant connect ok', await remPort.connect(), { ok: true });
    check('remnant wrote standard config', existsSync(remStdCfg), true);
    check('remnant left msix dir empty', existsSync(remMsixCfg), false);
    await remPort.disconnect();
    check('remnant disconnect cleans created config', existsSync(remStdCfg), false);

    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
