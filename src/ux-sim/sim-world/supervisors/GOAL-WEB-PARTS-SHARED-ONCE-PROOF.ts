// WEB-PARTS-SHARED-ONCE · synthetic repository only: the real dependency linking, on the shape the web app has had since 12-13.
// S: 12-23 every fleet body on the Mac servers ran its own `bun install` for the web app, 6 min 36 s on one of them, while the shared copy
//    of the same parts stayed empty. Installs and their clean-up were most of the disk work there.
// C: two links to the web app's own plugin packages point outside the parts folder, so the whole folder was refused as unshareable.
// Q: is one copy shared now, without ever handing one checkout's source to another?
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { linkWorktreeDependencies, removeWorktreeDependencyScratch } from '../../../git-fs/worktree.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WEB = 'apps/pwa', PARTS = `${WEB}/node_modules`, PLUGINS = ['@sim/callout', '@sim/wiki-link'] as const;
const put = (at: string, text: string) => { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WEB-PARTS-SHARED-ONCE-PROOF', title: 'Every work folder shares one copy of the web app parts, though the web app has workspace packages of its own',
  async run(ctx) {
    try {
      type Shape = { declared?: string; outside?: boolean; deep?: boolean; otherName?: boolean; absolute?: boolean; nested?: boolean; tree?: string };
      const world = (name: string, shape: Shape = {}) => {
        const at = (...parts: string[]) => join(ctx.universeRoot, name, ...parts), app = shape.tree ?? WEB, parts = join(app, 'node_modules');
        for (const tree of ['repo', 'one', 'two']) {
          put(at(tree, 'bun.lock'), 'lock\n'); put(at(tree, app, 'bun.lock'), 'lock\n');
          put(at(tree, app, 'package.json'), JSON.stringify({ name: 'app', dependencies: { next: '1', ...(shape.declared === tree ? { [PLUGINS[1]]: '*' } : {}) } }));
          for (const plugin of PLUGINS) put(at(tree, app, 'src', plugin, 'package.json'), JSON.stringify({ name: shape.otherName ? 'other' : plugin }));
          if (shape.nested) put(at(tree, app, 'src/package.json'), '{"name":"between"}');
        }
        put(at('repo', parts, 'next/package.json'), '{"name":"next"}');
        for (const plugin of PLUGINS) {
          put(at('outside', plugin, 'package.json'), JSON.stringify({ name: plugin }));
          const path = at('repo', parts, shape.deep ? 'next' : '', plugin), from = shape.outside ? at('outside', plugin) : at('repo', app, 'src', plugin);
          mkdirSync(dirname(path), { recursive: true });
          symlinkSync(shape.absolute ? from : relative(dirname(path), from), path, 'dir');
          assert.ok(existsSync(join(path, 'package.json')), `the link itself works in the source checkout: ${name}`);
        }
        const attach = (tree: string) => linkWorktreeDependencies(at('repo'), at(tree), [parts], { sharedStoreRoot: at('store') });
        return { at, one: attach('one'), two: attach('two') };
      };

      // C1 the web app of today, with its two packages: both work folders get the parts, and it is the same copy
      const today = world('today');
      assert.ok([today.one, today.two].every(r => r.linked.includes(PARTS)), JSON.stringify(today.one));
      const shared = realpathSync(today.at('one', PARTS));
      assert.equal(shared, realpathSync(today.at('two', PARTS)));
      assert.ok(existsSync(join(shared, 'next/package.json')) && !shared.startsWith(realpathSync(today.at('repo'))));
      // E1 the shared copy never reaches a checkout's own source: both links are there and point at nothing
      for (const plugin of PLUGINS) assert.ok(lstatSync(join(shared, plugin)).isSymbolicLink() && !existsSync(join(shared, plugin)), plugin);
      ctx.recorder.event('parts.shared', { linked: today.one.linked });

      // E2 a work folder whose own web app depends on one of them does not get the copy without it; its neighbour still does
      const one = world('needs-it', { declared: 'one' });
      assert.deepEqual([one.one.skippedUnshareableSource, existsSync(one.at('one', PARTS)), one.two.linked.includes(PARTS)], [[PARTS], false, true]);

      // E3 every other link out of the parts stays refused, and so does this same shape in any app but the web app
      const refused: readonly (readonly [string, Shape])[] = [['source-needs-it', { declared: 'repo' }], ['outside', { outside: true }], ['deep', { deep: true }],
        ['named', { otherName: true }], ['absolute', { absolute: true }], ['nested', { nested: true }], ['other-app', { tree: 'apps/other' }]];
      for (const [name, shape] of refused) {
        const made = world(name, shape), parts = join(shape.tree ?? WEB, 'node_modules');
        assert.deepEqual([made.one.skippedUnshareableSource, existsSync(made.at('one', parts))], [[parts], false], name);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'src/git-fs/worktree.ts'); }
    finally { for (const made of ['today', 'needs-it']) removeWorktreeDependencyScratch(join(realpathSync(ctx.universeRoot), made, 'store'), realpathSync(ctx.universeRoot)); } // the shared copy is read-only
  },
}];
