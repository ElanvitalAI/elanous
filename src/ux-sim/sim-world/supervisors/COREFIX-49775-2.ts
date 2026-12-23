import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import facts from '../../worlds/browser-extension-recipe-facts.yaml';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { signRecipeBody } from '../../../browser-shared/recipe-signing.js';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { WorldBridge } from '../../../browser-world/bridge.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import type { SimWorldScenario } from '../types.js';

const SIGNING_KEY = 'scene-key-for-functional-recipe-storage';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49775-2',
  title: 'Companion recipe CLI surfaces actionable re-share guidance on unshared, stopped, and mid-step failures',
  async run(ctx) {
    const home = ctx.universeRoot;
    const configDir = join(home, '.elanous');
    const origin = new URL(facts.site).origin;
    const recipesDir = join(configDir, 'recipes', 'web');
    mkdirSync(recipesDir, { recursive: true });
    const body = {
      schema: 'recipe@1' as const,
      kind: 'web' as const,
      name: 'corefix-2',
      source: 'person' as const,
      origin,
      revision: 1,
      steps: [
        { verb: 'click' as const, target: facts.target },
        { verb: 'click' as const, target: 'confirm' },
      ],
    };
    writeFileSync(join(recipesDir, 'corefix-2.json'), JSON.stringify([{ body, sig: signRecipeBody(body, SIGNING_KEY) }]));

    const policy = parseWorldPolicy();
    const unused = async (): Promise<never> => { throw new Error('Unexpected external effect'); };
    const ports = { callTool: unused, listTools: unused, runCli: unused, runLocal: unused };
    const world = new WorldBridge({ home, configDir, policy, ports, surface: 'companion', log: () => {} });
    const hub = new CompanionHub({ home, port: 0, world, log: () => {} });
    const { port, code } = hub.start();
    const tab = { id: 7, url: facts.site, title: 'Recipe', groupId: -1, windowId: 1, active: true };
    const f = fakeChrome([tab]);
    const sendOriginal = f.chrome.debugger.sendCommand;
    let unshareAfterClick = false;
    f.chrome.debugger.sendCommand = async (target, method, params) => {
      const res = await sendOriginal(target, method, params);
      if (unshareAfterClick && method === 'Input.dispatchMouseEvent' && (params as { type?: string } | undefined)?.type === 'mouseReleased') {
        unshareAfterClick = false;
        tab.groupId = -1;
      }
      return res;
    };
    const ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: facts.browser });
    setCompanionToolDeps({ home: () => home });

    const invoke = async (...options: string[]) => {
      const output: string[] = [];
      const exits: number[] = [];
      const program = new Command();
      registerDesktopVerbs(program.command('browser'), line => output.push(line), code => exits.push(code), {
        demo: { root: configDir, signingKey: SIGNING_KEY },
      });
      await program.parseAsync(['node', 'eln', 'browser', 'demo', 'repeat', 'corefix-2', ...options]);
      return { output: output.at(-1) ?? '', exits };
    };

    try {
      // 1. Paired extension, but tab is not shared: must not fall back to generic "Open the recipe site" message.
      await ext.connect(code);
      await waitFor(() => ext.status().paired);
      const unshared = await invoke('--companion-tab', String(tab.id));
      assert.deepEqual(unshared.exits, [1]);
      assert.ok(!unshared.output.startsWith('Open the recipe site in the selected available browser tab.'), unshared.output);
      assert.ok(unshared.output.includes(origin) && unshared.output.includes(String(tab.id)) && /share/i.test(unshared.output), unshared.output);

      // 2. Mid-step unshare: must preserve the hub's specific error AND include reopen + re-share guidance.
      assert.deepEqual(await ext.share(tab.id), { ok: true });
      unshareAfterClick = true;
      const midStep = await invoke('--companion-tab', String(tab.id));
      assert.deepEqual(midStep.exits, [1]);
      assert.ok(midStep.output.includes('tab 7 is not shared with Elanous'), midStep.output);
      assert.ok(midStep.output.includes(origin) && /share/i.test(midStep.output), midStep.output);

      // 3. Stopped extension: must give actionable reopen + share guidance instead of generic message.
      await ext.stop();
      const stopped = await invoke('--companion-tab', String(tab.id));
      assert.deepEqual(stopped.exits, [1]);
      assert.ok(!stopped.output.startsWith('Open the recipe site in the selected available browser tab.'), stopped.output);
      assert.ok(stopped.output.includes(origin) && stopped.output.includes(String(tab.id)) && /share/i.test(stopped.output), stopped.output);

      ctx.recorder.event('corefix.49775.2.guidance', { unshared: true, stopped: true, midStep: true });
      return { ok: true };
    } finally {
      await ext.stop();
      hub.stop();
      setCompanionToolDeps(null);
    }
  },
}];
