import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { growOnePageApp } from '../../../app-card/grow.js';
import type { AppCard } from '../../../app-card/card.js';
import type { AppCardSources } from '../../../app-card/list.js';
import { instantAppsPolicy, type AbilityDeps } from '../../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { simWorldFailure, type SimWorldDeviceDef, type SimWorldScenario } from '../types.js';
import { createFakeNexusBoardServer, type FakeNexusBoardServer } from '../../fake-nexus-board-server.js';
import { createNexusBoardAdapter } from '../../../tui-client/nexus-board-adapter.js';
import { simWorldScenarios as appBuildScenarios } from './app-folder-is-a-git-folder-with-the-hook-rest-open.js';
import { simWorldScenarios as paletteScenarios } from './palette-reaches-the-board.js';

interface NexusPromptDevice {
  reconnect(): Promise<{ exit: number; output: string }>;
}

// The device runs the real Nexus prompt and history code with a fake brain in its own universe.
function nexusPromptDevice(universeRoot: string): NexusPromptDevice {
  return {
    async reconnect() {
      const proc = Bun.spawn({
        cmd: [process.execPath, 'test', 'src/nexus/api/webchat-reentry-resume.test.ts'],
        cwd: process.cwd(),
        env: { ...process.env, HOME: universeRoot, TMPDIR: universeRoot },
        stdout: 'pipe', stderr: 'pipe',
      });
      const [stdout, stderr, exit] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      ]);
      return { exit, output: stdout + stderr };
    },
  };
}

export const simWorldDevices: readonly SimWorldDeviceDef[] = [{
  id: 'nexus-board',
  title: 'Isolated Nexus board service',
  create: () => createFakeNexusBoardServer(),
}, {
  id: 'nexus-prompt',
  title: 'Isolated Nexus prompt and reconnect',
  create: ({ universeRoot }) => nexusPromptDevice(universeRoot),
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEXUS-BOARD-BUILD-SIM-DEVICE',
  title: 'The Nexus board device serves the real board adapter',
  devices: ['nexus-board'],
  async run(ctx) {
    const server = ctx.device<FakeNexusBoardServer>('nexus-board');
    const adapter = createNexusBoardAdapter({ baseUrl: 'https://nexus.example.test', accessToken: () => 'fake-member-token', fetchImpl: server.fetch });
    const cards = await adapter.read('member-a');
    if (cards.length !== 1 || cards[0]?.taskId !== 'card-a' || cards[0]?.data.status !== 'done')
      return simWorldFailure(JSON.stringify(cards), 'Expected only the owned, deployed board card');
    const denied = await server.fetch('https://nexus.example.test/v1/board', { method: 'GET' });
    if (denied.status !== 401) return simWorldFailure(String(denied.status), 'Unauthenticated requests must be refused');
    ctx.recorder.event('nexus-board', { ownedCards: cards.length, denied: denied.status });
    return { ok: true };
  },
}, {
  id: 'GOAL-STOP-ENDS-THE-ANSWER-AT-THE-SERVICE-PROOF',
  title: 'Nexus prompt stream reconnect device',
  devices: ['nexus-prompt'],
  async run(ctx) {
    const { exit, output } = await nexusPromptDevice(ctx.universeRoot).reconnect();
    if (exit !== 0 || !output.includes('3 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `Nexus reconnect tests: expected exit 0, 3 pass and 0 fail; observed exit ${exit}: ${output}` };
    }
    ctx.recorder.event('nexus.reconnect.tests', { passed: 3, failed: 0 });
    return { ok: true };
  },
}, {
  id: 'NEXUS-APP-BUILD-SIM-DEVICE',
  title: 'Nexus build device verifies and materializes an app',
  async run(ctx) {
    const scene = appBuildScenarios.find(row => row.id === 'APP-FOLDER-IS-A-GIT-FOLDER-WITH-THE-HOOK-REST-OPEN');
    if (!scene) return simWorldFailure('Nexus build device scene is missing.');
    return scene.run(ctx);
  },
}, {
  id: 'NEXUS-PALETTE-BOARD-DEVICE',
  title: 'Build an isolated Nexus board and apply a palette',
  async run(ctx) {
    const scene = paletteScenarios.find(row => row.id === 'PALETTE-REACHES-THE-BOARD');
    if (!scene) return simWorldFailure('Palette board device scene is missing.');
    return scene.run(ctx);
  },
}, {
  id: 'NEXUS-GROW-PRESERVES-EXISTING-FOLDERS',
  title: 'Growing an app leaves existing folders alone',
  async run(ctx) {
    const sources: AppCardSources = {
      root: ctx.universeRoot,
      host: { slugs: [], getManifest: () => undefined },
      lifecycles: () => [],
      versions: () => { throw new Error('unexpected versions access'); },
    };
    const instant = createInstantAppStore(join(ctx.universeRoot, 'instant-apps'), instantAppsPolicy());
    for (const slug of ['existing-folder', 'existing-repo']) {
      const saved = instant.save(slug, 'Booking', '<html>Original</html>');
      if (!saved.ok) return { ok: false, diff: 'instant app setup failed' };
      const dir = join(ctx.universeRoot, 'apps', slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'personal.txt'), 'personal work');
      if (slug === 'existing-repo') {
        const init = spawnSync('git', ['init', '-q', dir]);
        if (init.status !== 0) return { ok: false, diff: 'git init failed in fixture' };
      }
      let refused = false;
      try {
        await growOnePageApp({ app: { id: `page:${slug}` } as AppCard, sentence: 'Store bookings', confirmGrow: true }, sources);
      } catch (error) {
        refused = error instanceof Error && error.message === 'A hosted app already uses this address; the one-page app was not grown';
      }
      if (!refused || readFileSync(join(dir, 'personal.txt'), 'utf8') !== 'personal work' ||
          existsSync(join(dir, 'app.yaml')) || existsSync(join(dir, '.git', 'hooks', 'post-commit')) ||
          existsSync(join(dir, '.git', 'elanous-commit-key'))) {
        return { ok: false, diff: `${slug}: existing folder was not left alone` };
      }
      if (slug === 'existing-repo' && spawnSync('git', ['-C', dir, 'rev-parse', '--verify', 'HEAD']).status === 0) {
        return { ok: false, diff: 'existing repository was committed' };
      }
    }
    return { ok: true };
  },
}, {
  id: 'GOAL-APP-PAGE-GOES-BACK-AND-SAYS-WHAT-RUNS-PROOF', title: 'One-page rollback uses the owner action',
  async run(ctx) {
    // source: src/ux-sim/sim-world/nexus/apps-rollback-any-version.ts
    const store = createInstantAppStore(join(ctx.universeRoot, 'apps'), { pageBytes: 4096, versions: 10 });
    const deps: AbilityDeps = { policy: instantAppsPolicy(), answer: async () => '', speak: async () => null };
    const call = (method: string, path: string, body?: unknown) => handleInstantApps(new Request(`http://local/v1/instant-apps${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), store, deps);
    for (const html of ['<html>first</html>', '<html>second</html>']) {
      const saved = await call('POST', '', { slug: 'shop', title: 'Shop', html });
      if (saved.status !== 200) return simWorldFailure(`expected save 200, observed ${saved.status}`);
    }
    const invalid = await call('POST', '/shop/use', { version: true });
    const before = await (await call('GET', '/shop')).json() as { app: { current: number }; page: string };
    if (invalid.status !== 404 || before.app.current !== 2 || before.page !== '<html>second</html>')
      return simWorldFailure(`expected boolean version refused with version 2 live; observed ${invalid.status} ${JSON.stringify(before)}`);
    const moved = await call('POST', '/shop/use', { version: 1 });
    const repeat = await call('POST', '/shop/use', { version: 1 });
    const live = await (await call('GET', '/shop')).json() as { app: { current: number; previous?: number }; page: string };
    if (moved.status !== 200 || repeat.status !== 200 || live.app.current !== 1 || live.app.previous !== 2 || live.page !== '<html>first</html>')
      return simWorldFailure(`expected version 1 live, previous 2 after repeat; observed ${JSON.stringify(live)}`);
    unlinkSync(join(store.root, 'shop', 'v2.html'));
    const missing = await call('POST', '/shop/use', { version: 2 });
    const afterMissing = await (await call('GET', '/shop')).json() as { app: { current: number }; page: string };
    if (missing.status !== 502 || afterMissing.app.current !== 1 || afterMissing.page !== '<html>first</html>')
      return simWorldFailure(`expected missing version refused and version 1 still live; observed ${missing.status} ${JSON.stringify(afterMissing)}`);
    ctx.recorder.event('one-page-rollback', { current: live.app.current });
    return { ok: true };
  },
}];
