import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopDownloadDevices, runMemberDownload, simWorldScenarios, type DesktopDownloadDevices } from './desktop-download-member.js';

const missing = 'Member home exposes no Windows or macOS installer download link';
async function run(device?: DesktopDownloadDevices) {
  const root = mkdtempSync(join(tmpdir(), 'member-download-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never;
    const result = device ? await runMemberDownload(ctx, device) : await simWorldScenarios[0]!.run(ctx);
    return { result, events, root };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function fixture(failure?: 'download' | 'network' | 'windows' | 'macos') {
  const requests: Array<{url: string; cookie: string | null}> = [];
  const commands: Array<{command: string; args: string[]}> = [];
  const network = (async (request: Request) => {
    requests.push({ url: request.url, cookie: request.headers.get('cookie') });
    if (failure === 'network' && request.url.endsWith('macos.pkg')) throw new Error('network failed');
    if (failure === 'download' && request.url.endsWith('macos.pkg')) return new Response('', { status: 404 });
    return new Response('installer bytes');
  }) as typeof fetch;
  const execute = (platform: 'windows' | 'macos') => async (command: string, args: string[]) => {
    commands.push({ command: `${platform}:${command}`, args });
    if (failure === platform) throw new Error('installer failed');
  };
  const device = createDesktopDownloadDevices(network, { windows: { run: execute('windows') }, macos: { run: execute('macos'), targetVolume: '/Volumes/SimTarget', isValidVolume: async volume => volume === '/Volumes/SimTarget' } });
  device.memberApi = handle => async request => {
    const response = await handle(request);
    if (new URL(request.url).pathname === '/v1/members/home' && response?.status === 200) {
      return new Response(`${await response.text()}<a href="https://cdn.example.org/windows.exe">Windows</a><a href="https://releases.example.org/macos.pkg">Mac</a>`);
    }
    return response;
  };
  return { device, requests, commands };
}

test('real member home currently lacks both installer links', async () => {
  const { result, events } = await run();
  expect(result).toEqual({ ok: false, diff: missing, reason: missing });
  expect(events).toEqual([
    { platform: 'windows', login: true, installerLink: false, download: false, installations: 0 },
    { platform: 'macos', login: true, installerLink: false, download: false, installations: 0 },
  ]);
});

test('external links reach the network and execute the platform installers exactly once', async () => {
  const { device, requests, commands } = fixture();
  const { result, events, root } = await run(device);
  expect(result).toEqual({ ok: true });
  expect(requests).toEqual([
    { url: 'https://cdn.example.org/windows.exe', cookie: null },
    { url: 'https://releases.example.org/macos.pkg', cookie: null },
  ]);
  expect(commands).toEqual([
    { command: `windows:${join(root, 'windows', 'installer.exe')}`, args: ['/S', `/D=${join(root, 'windows')}`] },
    { command: 'macos:/usr/sbin/installer', args: ['-pkg', join(root, 'macos', 'installer.pkg'), '-target', '/Volumes/SimTarget'] },
  ]);
  expect(events).toEqual([
    { platform: 'windows', login: true, installerLink: true, download: true, installations: 1 },
    { platform: 'macos', login: true, installerLink: true, download: true, installations: 1 },
  ]);
});

test.each(['download', 'network'] as const)('external %s failure prevents installation', async failure => {
  const { device, commands } = fixture(failure);
  const { result, events } = await run(device);
  expect(result.ok).toBe(false);
  expect(commands).toHaveLength(1);
  expect(commands[0]!.command.endsWith('installer.exe')).toBe(true);
  expect(events[1]).toEqual({ platform: 'macos', login: true, installerLink: true, download: false, installations: 0 });
});

test.each(['windows', 'macos'] as const)('%s process failure is propagated', async failure => {
  const { device, commands } = fixture(failure);
  const { result, events } = await run(device);
  expect(result.ok).toBe(false);
  expect(commands).toHaveLength(2);
  expect(events[failure === 'windows' ? 0 : 1]).toEqual({ platform: failure, login: true, installerLink: true, download: true, installations: 0 });
});

test('macOS disk image runs the install script once and propagates process failure', async () => {
  const commands: Array<{ command: string; args: string[] }> = [];
  let fail = false;
  const device = createDesktopDownloadDevices(fetch, { macos: { targetVolume: '/Volumes/SimTarget', isValidVolume: async volume => volume === '/Volumes/SimTarget', run: async (command, args) => {
    commands.push({ command, args });
    if (fail) throw new Error('disk image installation failed');
  } } });
  expect(await device.install('macos', '/sandbox/installer.dmg', '/sandbox/mac')).toBe(true);
  expect(commands).toEqual([{
    command: '/bin/sh',
    args: ['-c', `set -eu; mount="$2/mount"; mkdir -p "$mount" "$3/Applications"; hdiutil attach -nobrowse -mountpoint "$mount" "$1" >/dev/null; trap 'hdiutil detach "$mount" >/dev/null' EXIT; app=$(find "$mount" -maxdepth 1 -name "*.app" -type d -print -quit); [ -n "$app" ]; ditto "$app" "$3/Applications/$(basename "$app")"`, 'install-dmg', '/sandbox/installer.dmg', '/sandbox/mac', '/Volumes/SimTarget'],
  }]);
  fail = true;
  expect(await device.install('macos', '/sandbox/installer.dmg', '/sandbox/mac')).toBe(false);
  expect(commands).toHaveLength(2);
});


test.each([undefined, '/not-a-volume'])("macOS refuses missing or invalid target %s", async targetVolume => {
  const commands: string[] = [];
  const device = createDesktopDownloadDevices(fetch, { macos: { targetVolume, isValidVolume: async volume => volume === '/Volumes/SimTarget', run: async command => { commands.push(command); } } });
  expect(await device.install('macos', '/sandbox/installer.pkg', '/sandbox/work')).toBe(false);
  expect(commands).toEqual([]);
});

test('missing platform environment never executes on the other OS', async () => {
  const commands: string[] = [];
  const device = createDesktopDownloadDevices(fetch, { windows: { run: async command => { commands.push(command); } } });
  expect(await device.install('macos', '/sandbox/installer.pkg', '/sandbox/work')).toBe(false);
  expect(commands).toEqual([]);
});
