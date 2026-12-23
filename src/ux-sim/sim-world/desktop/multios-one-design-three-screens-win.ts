import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { join } from 'node:path';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MULTIOS-ONE-DESIGN-THREE-SCREENS-WIN',
  title: 'Windows screen answers or explains why it cannot be measured',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'state');
    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(state, { recursive: true }); mkdirSync(bin, { recursive: true });
    const fake = join(bin, 'ssh');
    writeFileSync(fake, `#!/bin/sh\ncase "$*" in\n  *Win32_ComputerSystem*) echo signed-in ;;\n  *PrimaryScreen*) echo '{"width":1366,"height":768}' ;;\n  *"list' '-i"*) echo '[{"OS":"Windows 11","Hardware":{"memory":{"size":"4096 MB"}}}]' ;;\n  *"list' '-a"*) echo '[{"uuid":"guest-id","name":"Guest","status":"running"}]' ;;\n  *) exit 1 ;;\nesac\n`);
    chmodSync(fake, 0o700);
    const savedPath = process.env.PATH, savedState = process.env.ELANOUS_STATE_DIR;
    process.env.PATH = `${bin}:${savedPath ?? ''}`;
    process.env.ELANOUS_STATE_DIR = state;
    const store = createDesignStore({ projectRoot: ctx.universeRoot });
    store.saveBoard(createDesignBoard({ id: 'board', projectId: 'demo', title: 'Demo', frames: [{
      id: 'summary', title: 'Summary', device: 'web', stepId: null, width: 800, height: 600,
      layers: [{ id: 'heading', dataEl: 'app.title', name: 'Title', kind: 'text', tokenRefs: {} }],
    }] }));
    const page = { URL: 'https://preview.invalid/', defaultView: { devicePixelRatio: 1 },
      querySelectorAll: () => [{ getAttribute: () => 'app.title', getBoundingClientRect: () => ({ width: 200, height: 24 }), checkVisibility: () => true }] };
    const screen = async (tool: string, args: Record<string, unknown>) => tool === 'desktop_browser_evaluate'
      ? { ok: true, value: JSON.stringify(new Function('document', `return ${String(args.expression)}`)(page)), truncated: false }
      : tool === 'desktop_browser_screenshot' ? { ok: true, mediaType: 'image/png', dataB64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=' } : { ok: true };
    const opts = { metaApi: { bearerToken: 'sim-token', noAuth: false }, designBoards: {
      resolveRepository: () => ({ repoRoot: ctx.universeRoot, repoSource: 'project' }), isDirectory: () => true,
      store: () => store, screen, instanceRoot: () => state,
    } } as unknown as NexusHttpServerOpts;
    const call = async () => {
      const req = new Request('http://nexus.sim/v1/design/boards/board', { method: 'POST',
        headers: { authorization: 'Bearer sim-token', 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'measure-windows-screen' }) });
      const response = await routeRequest(req, opts, {} as never, null, createDevProxyRuntimeRef());
      assert.equal(response?.status, 200);
      return await response!.json() as { windowsScreen: unknown };
    };
    try {
      const empty = await call();
      assert.deepEqual(empty.windowsScreen, { measured: false, reason: 'No Windows virtual PC is available to measure.' });
      const registered = writeHost({ op: 'add', host: `sim-${ctx.seed}`, health: 'ready', by: 'GUARDIAN', reason: 'simulation', kind: 'host',
        addTags: ['os:macos', 'prl-vm:guest-id'] }, { ledgerPath: resourceLedgerPath(state) });
      assert.equal(registered.result, 'applied');
      const measured = await call();
      assert.deepEqual(measured.windowsScreen, { measured: true, width: 1366, height: 768 });
      // The fake transport never answers until the scene explicitly releases it for cleanup.
      const entered = join(ctx.universeRoot, 'entered');
      const release = join(ctx.universeRoot, 'release');
      writeFileSync(fake, `#!/bin/sh\ntouch '${entered}'\nwhile [ ! -f '${release}' ]; do sleep 0.05; done\nexit 1\n`);
      let finished = false;
      const stalled = call().then(result => { finished = true; return result; });
      try {
        const deadline = Date.now() + 5000;
        while (!existsSync(entered) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        assert.ok(existsSync(entered), 'the fake Windows host was not reached');
        const verify = new Request('http://nexus.sim/v1/design/boards/board', { method: 'POST',
          headers: { authorization: 'Bearer sim-token', 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'verify-screen', runId: 'run-check', recipe: {
            id: 'review', frameId: 'summary', url: page.URL, steps: [{ kind: 'open', url: page.URL }],
            contract: { kind: 'layout-contract@1', visible: ['heading'], hidden: [], minWidth: {} },
          } }) });
        const prompt = <T>(promise: Promise<T>) => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(Error('daemon did not answer promptly')), 2000))]);
        const response = await prompt(routeRequest(verify, opts, {} as never, null, createDevProxyRuntimeRef()));
        assert.equal(response?.status, 200);
        assert.equal((await response!.json() as { ok: boolean }).ok, true);
        const other = await prompt(routeRequest(new Request('http://nexus.sim/v1/design/boards/board', {
          headers: { authorization: 'Bearer sim-token' },
        }), opts, {} as never, null, createDevProxyRuntimeRef()));
        assert.equal(other?.status, 200);
        assert.equal(finished, false, 'the Windows look must still be waiting');
      } finally { writeFileSync(release, 'release'); }
      assert.equal((await stalled).windowsScreen && finished, true);
      ctx.recorder.event('windows-screen', { empty: empty.windowsScreen, measured: measured.windowsScreen, concurrent: true });
      return { ok: true };
    } finally {
      if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
      if (savedState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedState;
    }
  },
}];
