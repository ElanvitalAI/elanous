import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { createFakeMemberOidcWorld } from '../../fake-member-oidc-world.js';
import { createEnterpriseBucketApi } from '../../../nexus/members/enterprise-bucket.js';
import policy from '../../../../graphs/policies/desktop-browser-policy.js';
import site from '../supervisors/fake-issuance.yaml';
import { simWorldScenarios as replayScenes } from './rtcu-recipe-replay-next.js';
import { createRecipeStore, runWithRecipe } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { renderReactionBench } from '../../../graph-runner/capability-providers/reaction-bench.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-DESKTOP-RECIPE-SHARE-ORG',
  title: 'Share a signed recipe and replay it as another organization member',
  async run(ctx) {
    const dbPath = join(ctx.universeRoot, 'members.sqlite');
    const world = createFakeMemberOidcWorld({ memberDbPath: dbPath });
    const store = world.memberStore;
    const bucket = createEnterpriseBucketApi({ dbPath, memberStore: store });
    try {
      const org = store.createOrg({ slug: 'recipe-team', displayName: 'Recipe team', createdBy: 'sim' });
      const origin = new URL(site.steps[0]!.url).origin;
      const actions: string[] = [];
      const members = ['publisher', 'recipient'].map(name => {
        const member = store.register({ sub: name, email: `${name}@${new URL(origin).hostname}`, emailVerified: true, name },
          { consents: { privacy: 'v1', terms: 'v1' } });
        store.addOrgMember({ orgId: org.id, memberId: member.id });
        const slot = store.ensureNativeAppSlotForMember(member.id)!;
        const session = store.issueMemberConnectSession!(member.id, slot.appId);
        const root = join(ctx.universeRoot, name);
        mkdirSync(root, { mode: 0o700 });
        writeFileSync(join(root, 'member-session.json'), JSON.stringify({ nexusUrl: origin, ...session }), { mode: 0o600 });
        return { id: member.id, root, signingKey: randomUUID() };
      });
      bucket.setOrgQuota(org.id, { maxBytes: policy.credential_recipe.share_max_bytes * members.length,
        maxFiles: members.length, maxFileBytes: policy.credential_recipe.share_max_bytes });
      let actor = members[0]!;
      const call = async (action: string, extra: string[] = []) => {
        const cli = new Command();
        let output = '', status = 0;
        registerBrowserAnnotateCommand(cli, { demo: { root: actor.root, signingKey: actor.signingKey,
          bindings: () => ({ name: 'synthetic-value' }),
          shareFetch: async request => (await world.membersApi.handle(request))! },
          out: { log: line => { output = line; } }, exit: code => { status = code; } });
        await cli.parseAsync(['browser', 'demo', action, 'portal', ...extra], { from: 'user' });
        assert.equal(status, 0, output);
        return JSON.parse(output);
      };
      setDesktopBrowserDeps({ readDir: () => [policy.agent.bridge_file],
        readText: () => JSON.stringify({ port: 1, token: 'synthetic-bridge' }),
        fetchImpl: async (url, init) => {
          const action = new URL(url).pathname.split('/').at(-1);
          const args = JSON.parse(String(init.body));
          if (action === 'type') actions.push(`${actor.id}:type:${args.text}`);
          if (action === 'click') actions.push(`${actor.id}:click:${args.selector}`);
          return Response.json({ ok: true, url: origin, webDemoSupported: true, recording: true,
            ...(action === 'state' ? { handoff: { mode: 'returned' } } : {}),
            observed: [{ verb: 'type', target: 'name' }, { verb: 'click', target: 'preview' }],
            ...(action === 'type' ? { into: args.selector } : {}), ...(action === 'click' ? { clicked: args.selector } : {}) });
        } });
      await call('record');
      const shared = await call('share', ['--org', org.id]);
      const published = readFileSync(join(actor.root, 'recipes/web/portal.json'), 'utf8');
      actor = members[1]!;
      await call('import', ['--org', org.id, '--digest', shared.digest]);
      const received = readFileSync(join(actor.root, 'recipes/web/portal.json'), 'utf8');
      assert.notEqual(JSON.parse(received)[0].sig, JSON.parse(published)[0].sig);
      assert(!received.includes('synthetic-value'));
      assert.equal((await call('repeat')).completed, 2);
      assert.deepEqual(actions, [`${actor.id}:type:synthetic-value`, `${actor.id}:click:[data-el="preview"]`]);
      const transfers = bucket.listMeterEntries(org.id);
      assert(transfers.some(row => row.op === 'put' && row.memberId === members[0]!.id));
      assert(transfers.some(row => row.op === 'get' && row.memberId === members[1]!.id));
      ctx.recorder.event('recipe.organization', { shared: 1, replayedByOtherMember: 1 });
      const edge = await replayScenes[0]!.run(ctx);
      if (edge && !edge.ok) return { ok: false, reason: 'Replay edge failed', diff: JSON.stringify(edge) };
      const reactionStore = createRecipeStore(join(ctx.universeRoot, 'reaction-store'), randomUUID());
      let title = 'Home', plans = 0;
      const driver = { mode: 'dry-run' as const,
        async observe() { return { app: 'Notes', title, elements: [{ layer: 'ax' as const, role: 'button', name: 'Create', box: { x: 10, y: 20, w: 20, h: 20 } }] }; },
        async perform() { title = 'Draft'; } };
      const deps = { store: reactionStore, driver, scenario: 'same-work', now: Date.now,
        planner: async () => { plans++; return { ok: true as const, lines: ['click 20 30'] }; } };
      const first = await runWithRecipe({ goal: 'Create a draft', target_app: 'Notes' }, deps);
      title = 'Home';
      const second = await runWithRecipe({ goal: 'Create a draft', target_app: 'Notes' }, deps);
      assert.equal(first.outcome, 'done');
      assert.equal(first.modelCalls, 1);
      assert.equal(second.outcome, 'done');
      assert.equal(second.path, 'recipe');
      assert.equal(second.modelCalls, 0);
      assert.equal(plans, 1);
      assert.equal(reactionStore.reactions().length, 2);
      assert(renderReactionBench(reactionStore.reactions()).includes('| 2 | recipe | 0 |'));
      ctx.recorder.event('recipe.reaction-table', { rows: reactionStore.reactions().length });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Organization recipe scene failed', diff: String(error) };
    } finally {
      setDesktopBrowserDeps(null);
      bucket.close();
      world.close();
    }
  },
}];
