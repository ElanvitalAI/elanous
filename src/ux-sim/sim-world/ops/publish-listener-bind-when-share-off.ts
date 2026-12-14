// Observe approval, URL hosts and actual bind requests. A bad config must refuse
// promotion before any bind. The fake tailnet only replaces the network device.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readShareSwitch } from '../../../cli/share-auto-mount.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';
import { createNexusPresetWorld } from './app-publish-preview-nexus.js';

export async function observePublishBindings(root: string, mode: 'off' | 'on' | 'unreadable' | 'malformed-path') {
  const configRoot = join(root, 'config');
  mkdirSync(configRoot, { recursive: true });
  // The test universe clamps even a copied enabled config to disabled.
  writeFileSync(join(configRoot, 'config.json'), mode === 'unreadable' ? '{' :
    JSON.stringify({ global: { nexus: { pwa: mode === 'malformed-path' ? false : { shareTailnet: 'enabled' } } } }));
  const previousConfig = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  const previousSim = process.env.ELANOUS_SIM_UNIVERSE;
  const serve = Bun.serve;
  const fetch = globalThis.fetch;
  const deviceIp = '100.78.42.9';
  const deviceUrl = new URL('http://' + deviceIp + ':32123/');
  let deviceFetch: ((request: Request) => Response | Promise<Response>) | undefined;
  let probes = 0;
  const binds: string[] = [];
  setElanousConfigDir(configRoot);
  process.env.ELANOUS_SIM_UNIVERSE = '1';
  Bun.serve = ((options: Parameters<typeof serve>[0]) => {
    if (options.hostname) binds.push(options.hostname);
    if (options.hostname !== deviceIp) return serve(options);
    const handle = options.fetch;
    if (!handle) throw new Error('Missing listener handler');
    const server = { url: deviceUrl, stop() {} } as ReturnType<typeof serve>;
    deviceFetch = async request => await handle.call(server, request, server) ?? new Response(null, { status: 404 });
    return server;
  }) as typeof serve;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === deviceUrl.href && deviceFetch) return Promise.resolve(deviceFetch(new Request(input, init)));
    return fetch(input, init);
  }) as typeof fetch;
  try {
    const world = await createNexusPresetWorld({ root, ownerId: 'sim-member', appSlug: 'event-page', startMs: Date.now(),
      listenerOptions: {
        previewShareSwitch: mode === 'on' ? () => readShareSwitch('prod', { strict: true }) : undefined,
        probeTailnet: async () => { probes++; return { installed: true, alive: true, ips: [deviceIp] }; },
      } });
    try {
      const pending = await world.start('publish-bind', { applied: { status: 'applied' }, css: ':root { --accent: #123456; }' });
      const promoted = await world.decide(pending, 'approved');
      const previewUrl = world.answers.find(answer => answer.status === 'simulated')?.previewUrl;
      const publicUrl = world.answers.find(answer => answer.status === 'published')?.publicUrl;
      return { approval: pending.status, result: promoted.status, probes, binds,
        previewHost: typeof previewUrl === 'string' ? new URL(previewUrl).hostname : null,
        publicHost: typeof publicUrl === 'string' ? new URL(publicUrl).hostname : null };
    } finally { world.close(); }
  } finally {
    Bun.serve = serve;
    globalThis.fetch = fetch;
    if (previousSim === undefined) delete process.env.ELANOUS_SIM_UNIVERSE;
    else process.env.ELANOUS_SIM_UNIVERSE = previousSim;
    if (previousConfig) setElanousConfigDir(previousConfig, previousSource);
    else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PUBLISH-LISTENER-BIND-WHEN-SHARE-OFF',
  title: 'Generated app listeners honor the tailnet share switch',
  async run(ctx) {
    for (const [mode, host, result, publicHost, binds, probes] of [
      ['off', '127.0.0.1', 'done', '127.0.0.1', ['127.0.0.1', '127.0.0.1'], 0],
      ['on', '100.78.42.9', 'done', '100.78.42.9', ['100.78.42.9', '100.78.42.9'], 2],
      ['malformed-path', '127.0.0.1', 'failed', null, ['127.0.0.1'], 0],
      ['unreadable', '127.0.0.1', 'failed', null, ['127.0.0.1'], 0],
    ] as const) {
      const actual = await observePublishBindings(join(ctx.universeRoot, mode), mode);
      ctx.recorder.event('publish-listener', { mode, ...actual });
      if (actual.approval !== 'awaiting-approval' || actual.result !== result || actual.previewHost !== host
        || actual.publicHost !== publicHost || actual.probes !== probes || actual.binds.join() !== binds.join()) {
        return { ok: false, diff: mode + ' ' + JSON.stringify(actual) };
      }
    }
    return { ok: true };
  },
}];
