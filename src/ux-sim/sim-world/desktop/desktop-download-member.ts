import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMembersApi } from '../../../nexus/members/members-api.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const missingDownloads = 'Member home exposes no Windows or macOS installer download link';
type Platform = 'windows' | 'macos';
type Handler = (request: Request) => Promise<Response | undefined>;
export interface DesktopDownloadDevices {
  memberApi?: (handle: Handler) => Handler;
  download: (url: URL, request: Request, handle: Handler) => Promise<Response | undefined>;
  install: (platform: Platform, path: string, root: string) => Promise<boolean>;
}

type Execute = (command: string, args: string[]) => Promise<unknown>;
type InstallEnvironments = {
  windows?: { run: Execute };
  macos?: { run: Execute; targetVolume?: string; isValidVolume: (volume: string) => Promise<boolean> };
};
// Network and platform-specific execution environments are device boundaries.
export function createDesktopDownloadDevices(network: typeof fetch = fetch, environments: InstallEnvironments = {}): DesktopDownloadDevices {
  return {
    download: (url, request, handle) => url.origin === 'https://api.example.test' ? handle(request) : network(request),
    install: async (platform, path, root) => {
      try {
        if (platform === 'windows') {
          if (!environments.windows) return false;
          await environments.windows.run(path, ['/S', `/D=${root}`]);
        } else {
          const env = environments.macos;
          if (!env?.targetVolume || !await env.isValidVolume(env.targetVolume)) return false;
          if (extname(path).toLowerCase() === '.pkg') {
            await env.run('/usr/sbin/installer', ['-pkg', path, '-target', env.targetVolume]);
          } else {
            await env.run('/bin/sh', ['-c', `set -eu; mount="$2/mount"; mkdir -p "$mount" "$3/Applications"; hdiutil attach -nobrowse -mountpoint "$mount" "$1" >/dev/null; trap 'hdiutil detach "$mount" >/dev/null' EXIT; app=$(find "$mount" -maxdepth 1 -name "*.app" -type d -print -quit); [ -n "$app" ]; ditto "$app" "$3/Applications/$(basename "$app")"`, 'install-dmg', path, root, env.targetVolume]);
          }
        }
        return true;
      } catch {
        return false;
      }
    },
  };
}
export async function runMemberDownload(ctx: SimWorldScenarioContext, device: DesktopDownloadDevices = createDesktopDownloadDevices(fetch, {
  windows: { run: async (command, args) => { ctx.recorder.event('desktop.os-execution', { platform: 'windows', command, args }); } },
  macos: { targetVolume: '/Volumes/SimTarget', isValidVolume: async volume => volume === '/Volumes/SimTarget', run: async (command, args) => { ctx.recorder.event('desktop.os-execution', { platform: 'macos', command, args }); } },
})): Promise<SimWorldScenarioOutcome> {
  const observations: Array<{ platform: Platform; login: boolean; installerLink: boolean; download: boolean; installations: number }> = [];
  for (const platform of ['windows', 'macos'] as const) {
    const root = join(ctx.universeRoot, platform);
    mkdirSync(root, { recursive: true });
    const store = createMemberStore({ path: join(root, 'members.sqlite') });
    try {
      const api = createMembersApi({
        store,
        google: {
          redirectUri: 'https://api.example.test/v1/members/oauth/google/callback',
          complete: async () => ({
            identity: { sub: platform, email: `${platform}@example.test`, emailVerified: true, name: 'Member' },
            intent: { consents: { privacy: 'v1', terms: 'v1' } },
          }),
        } as never,
        successRedirectUri: 'https://elanous.app/members/',
        webOrigin: 'https://elanous.app',
      });
      const handle: Handler = device.memberApi?.(request => api.handle(request)) ?? (request => api.handle(request));
      const callback = await handle(new Request('https://api.example.test/v1/members/oauth/google/callback?code=fake&state=valid-state', {
        headers: { cookie: '__Host-elanous_member_oauth_state=fake-state' },
      }));
      const token = /__Host-elanous_member_session=([^;]+)/.exec(callback?.headers.get('set-cookie') ?? '')?.[1];
      const cookie = `__Host-elanous_member_session=${token}`;
      const home = token ? await handle(new Request('https://api.example.test/v1/members/home', { headers: { cookie } })) : undefined;
      const html = await home?.text() ?? '';
      const pattern = platform === 'windows' ? /href=["']([^"']+\.exe(?:[?#][^"']*)?)["']/i : /href=["']([^"']+\.(?:dmg|pkg)(?:[?#][^"']*)?)["']/i;
      const link = pattern.exec(html)?.[1];
      let download = false;
      let installations = 0;
      if (link && token && home?.status === 200) {
        const url = new URL(link, 'https://api.example.test/v1/members/home');
        const response = await device.download(url, new Request(url, { headers: url.origin === 'https://api.example.test' ? { cookie } : {} }), handle).catch(() => undefined);
        if (response?.ok) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length > 0) {
            const file = join(root, `installer${extname(url.pathname).toLowerCase()}`);
            writeFileSync(file, bytes);
            download = readFileSync(file).length === bytes.length;
            if (download && await device.install(platform, file, root)) installations++;
          }
        }
      }
      const observation = { platform, login: callback?.status === 303 && home?.status === 200, installerLink: !!link, download, installations };
      observations.push(observation);
      ctx.recorder.event('desktop.member-download', observation);
    } finally {
      store.close();
    }
  }
  if (observations.some(item => !item.login)) return { ok: false, diff: 'Expected successful member login on Windows and macOS', reason: 'Member login failed' };
  if (observations.every(item => !item.installerLink)) return { ok: false, diff: missingDownloads, reason: missingDownloads };
  if (observations.some(item => !item.installerLink || !item.download || item.installations !== 1)) {
    return { ok: false, diff: 'Expected a successful installer download and one installation per platform', reason: 'Installer download or installation failed' };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-DOWNLOAD-MEMBER',
  title: 'Members can log in, download installers, and install on Windows and macOS',
  run: runMemberDownload,
}];
