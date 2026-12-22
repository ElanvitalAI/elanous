import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor } from '../../../browser-companion/companion-scene-fixture.js';
import { callCompanion, setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { extensionRecipeScenario } from '../supervisors/GOAL-BROWSER-EXT-CHROME-SAME-RECIPE-PROOF.js';
import facts from '../../worlds/browser-extension-recipe-facts.yaml';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-BROWSER-HUMAN-EDGE-EXTENSION-WIN-PROOF';
const policy = parseCompanionPolicy();
const happy = extensionRecipeScenario('Edge', String(policy.edge.minimumMajor));

function edgeScene(suffix: string, connected: boolean, managed: boolean): SimWorldScenario {
  return { id: `${id}-${suffix}`, title: `Edge recipe readiness: ${suffix}`, async run(ctx) {
    const home = ctx.universeRoot;
    const config = join(home, '.elanous');
    const hub = new CompanionHub({ home, port: 0, log: () => {}, policy: {
      ...policy, edge: { ...policy.edge, managedInstallAllowed: managed },
    } });
    const { port, code } = hub.start();
    const tab = { id: 7, url: facts.site, title: 'Recipe', groupId: -1, windowId: 1, active: true };
    const f = fakeChrome([tab]);
    const ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port },
      browserName: 'Edge', browserVersion: String(policy.edge.minimumMajor - 1) });
    // A normal signed recipe fixture; the real CLI still verifies and interprets it.
    const body = { schema: 'recipe@1', kind: 'web', name: 'edge-scene', source: 'person',
      origin: new URL(facts.site).origin, revision: 1, steps: [{ verb: 'click', target: facts.target }] };
    const key = 'synthetic-recipe-storage-key';
    const sig = createHmac('sha256', key).update('web-recipe/v1\0' + JSON.stringify(body)).digest('hex');
    mkdirSync(join(config, 'recipes/web'), { recursive: true });
    writeFileSync(join(config, 'recipes/web/edge-scene.json'), JSON.stringify([{ body, sig }]));
    setCompanionToolDeps({ home: () => home });
    try {
      if (connected) {
        await ext.connect(code);
        await waitFor(() => ext.status().paired);
        assert.deepEqual(await ext.share(tab.id), { ok: true });
      }
      const output: string[] = [], exits: number[] = [];
      const program = new Command();
      registerDesktopVerbs(program.command('browser'), line => output.push(line), code => exits.push(code), {
        demo: { root: config, signingKey: key },
      });
      await program.parseAsync(['node', 'eln', 'browser', 'demo', 'repeat', 'edge-scene', '--companion-tab', String(tab.id)]);
      assert.deepEqual(exits, [1]);
      const row = JSON.parse(output.at(-1)!);
      assert.equal(row.ready, false);
      if (connected) {
        assert.equal(row.code, 'edge-version-too-old');
        assert.equal(row.reason.kind, 'browser-version');
        assert.equal(row.reason.minimumMajor, policy.edge.minimumMajor);
        const direct = await callCompanion('companion_browser_click', { tabId: tab.id, selector: '[data-el="next"]' });
        assert.equal(direct.code, 'refused');
      } else {
        assert.equal(row.code, 'extension-not-connected');
        assert.equal(row.card.kind, 'extension-install');
        assert.equal(row.card.mode, managed ? 'policy-managed' : 'manual');
      }
      assert.deepEqual(f.attachedLog, []);
      assert.deepEqual(f.cdpSent, []);
      ctx.recorder.event('recipe.edge.readiness', { code: row.code, dispatched: false });
      return { ok: true };
    } finally { await ext.stop(); hub.stop(); setCompanionToolDeps(null); }
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...happy, id, title: 'Edge human profile repeats the embedded recipe with the same receipt' },
  edgeScene('missing-extension', false, false),
  edgeScene('managed-install', false, true),
  edgeScene('old-version', true, false),
];
