import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import policy from '../../../../graphs/policies/desktop-browser-policy.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

const cases = ['roundtrip', 'empty-input', 'existing-recipe'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(kind => ({
  id: kind === 'roundtrip' ? 'GOAL-BROWSER-RECIPE-MARKET-PUBLISH-PROOF' : `BROWSER-RECIPE-MARKET-${kind.toUpperCase()}`,
  title: `Internal browser recipe market: ${kind}`,
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'recipe-market-'));
    const publisher = join(root, 'publisher'), consumer = join(root, 'consumer'), market = join(root, 'market');
    const publisherKey = randomUUID(), consumerKey = randomUUID();
    const origin = new URL(`https://${ctx.world}.invalid`).origin;
    const source = join(publisher, 'recipes', 'web', 'portal.json');
    const installed = join(consumer, 'recipes', 'web', 'portal.json');
    const steps = [{ verb: 'click', target: 'preview' }];
    const save = (empty = false) => {
      const body = { schema: 'recipe@1', kind: 'web', name: 'portal', source: 'person', origin, revision: 1, steps: empty ? [] : steps };
      writeFileSync(source, JSON.stringify([{ body, sig: createHmac('sha256', publisherKey)
        .update('web-recipe/v1\0' + JSON.stringify(body)).digest('hex') }]));
    };
    const cli = async (args: string[], target: string, key: string, success = true) => {
      const command = new Command();
      let output = '', status = 0;
      registerDesktopVerbs(command, line => { output = line; }, code => { status = code; }, { demo: { root: target, signingKey: key } });
      await command.parseAsync(args, { from: 'user' });
      assert.equal(status, success ? 0 : 1, output);
      return success ? JSON.parse(output) : null;
    };
    const args = (action: string, trust?: string) => ['recipe-market', action, 'portal', '--market-dir', market, '--revision', '1', ...(trust ? ['--trust', trust] : [])];
    try {
      mkdirSync(join(publisher, 'recipes', 'web'), { recursive: true });
      save(kind === 'empty-input');
      if (kind === 'empty-input') {
        ctx.recorder.event('recipe.market.input', { steps: 0 });
        await cli(args('publish'), publisher, publisherKey, false);
        assert.equal(existsSync(join(market, 'portal-r1.json')), false);
        // Recovery uses the same publication entry point after a complete demonstration arrives.
        save();
      }
      const published = await cli(args('publish'), publisher, publisherKey);
      assert.equal(published.event, 'published');
      assert.equal(published.visibility, 'internal');
      const release = readFileSync(join(market, 'portal-r1.json'), 'utf8');
      assert.doesNotMatch(release, new RegExp(publisherKey));
      assert.deepEqual(JSON.parse(JSON.parse(release).index).recipe.steps, steps);
      // Missing explicit trust must leave the consumer unchanged.
      await cli(args('install'), consumer, consumerKey, false);
      assert.equal(existsSync(installed), false);
      const receipt = await cli(args('install', published.trust), consumer, consumerKey);
      assert.deepEqual(receipt, { event: 'installed', name: 'portal', sourceRevision: 1, revision: 1, visibility: 'internal' });
      const before = readFileSync(installed, 'utf8');
      if (kind === 'existing-recipe') {
        ctx.recorder.event('recipe.market.existing', { name: 'portal' });
        await cli(args('install', published.trust), consumer, consumerKey, false);
        assert.equal(readFileSync(installed, 'utf8'), before);
        await cli(args('publish'), publisher, publisherKey, false);
        assert.equal(readFileSync(join(market, 'portal-r1.json'), 'utf8'), release);
      }
      const clicks: string[] = [];
      setDesktopBrowserDeps({ home: () => consumer,
        readDir: () => [(policy as { agent: { bridge_file: string } }).agent.bridge_file],
        readText: () => JSON.stringify({ port: 1, token: randomUUID() }),
        fetchImpl: async (url, init) => {
          const action = String(url).split('/').at(-1);
          if (action === 'state') return Response.json({ ok: true, url: origin, webDemoSupported: true });
          assert.equal(action, 'click');
          const request = JSON.parse(String(init.body));
          assert.equal(request.recipeOrigin, origin);
          clicks.push(request.selector);
          return Response.json({ ok: true, url: origin, clicked: request.selector });
        },
      });
      assert.deepEqual(await cli(['demo', 'repeat', 'portal'], consumer, consumerKey), { revision: 1, completed: 1 });
      assert.deepEqual(clicks, ['[data-el="preview"]']);
      ctx.recorder.event('recipe.market.proved', { kind, published: 1, installed: 1, replayed: 1 });
      return { ok: true };
    } finally { setDesktopBrowserDeps(null); rmSync(root, { recursive: true, force: true }); }
  },
}));
