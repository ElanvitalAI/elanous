// OUR-WEAVES-ASK-BEFORE-THEY-PUBLISH — a run is refused at launch when an outside step has no person before it. The weaves we ship send a preview
// link before they ask, so that check stopped «one line to a web app» and «preview, then publish» before their first step. They start again and ask
// before they publish; the same text with one letter changed is a member's own and is still refused, with the name of the step.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { createWebBuildTemplateWorld, WEB_BUILD_TEMPLATE_GRAPH } from '../../../graph-runner/web-build-template.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { createPresetWorld, PREVIEW_TTL_MS } from '../ops/app-publish-preview-preset.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REFUSED = "This step needs a person's approval on every path: ";
/** Read each time: the runs change it. */
const published = (world: { host: { deployments: readonly unknown[] } }): number => world.host.deployments.length;
const refusal = async (work: () => Promise<unknown>): Promise<string> => { try { await work(); return ''; } catch (error) { return error instanceof Error ? error.message : String(error); } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OUR-WEAVES-ASK-BEFORE-THEY-PUBLISH',
  title: 'Our weaves start, ask, and publish only after the answer; a changed copy is refused with the name of the step',
  async run(ctx) {
    const ownerId = `member-${ctx.seed}`, appSlug = `our-weave-${ctx.seed}`, startMs = Date.parse('2026-12-26T00:00:00.000Z') + ctx.seed * 1000;

    // 1. One line to a web app: from the text in the package, and from the copy that the plugin installer puts into the person's folder.
    const state = join(ctx.universeRoot, 'installed'); mkdirSync(state, { recursive: true });
    const plugin = await installPlugin(resolve(WEB_BUILD_TEMPLATE_GRAPH, '../..'), { root: state, yes: true });
    for (const [name, graph] of [['package', undefined], ['installed copy', join(plugin.path, 'graph', 'web-build-template.yaml')]] as const) {
      const web = await createWebBuildTemplateWorld({ root: join(ctx.universeRoot, 'web', name), ownerId, appSlug, request: 'a page for a winter event', startMs, previewTtlMs: PREVIEW_TTL_MS, ...(graph ? { graph } : {}) });
      const first = await web.start('web');
      if (first.status !== 'awaiting-approval' || published(web) !== 0) return simWorldFailure(`web build (${name}): ${first.status}, published before the answer: ${published(web)}`);
      const again = await web.decide(first, 'rejected');
      if (again.status !== 'awaiting-approval' || published(web) !== 0) return simWorldFailure(`web build (${name}): a no published ${published(web)} times (${again.status})`);
      if ((await web.decide(again, 'approved')).status !== 'done' || published(web) !== 1) return simWorldFailure(`web build (${name}) published ${published(web)} times after the answer`);
    }

    // 2. Preview, then publish: from the copy that the plugin installer puts into the person's folder.
    const app = await createPresetWorld({ root: join(ctx.universeRoot, 'app'), ownerId, appSlug, startMs });
    const no = await app.decide(await app.start('app-no', { title: 'no' }), 'rejected');
    if (no.status !== 'awaiting-approval' || published(app) !== 0) return simWorldFailure(`a no published ${published(app)} times (${no.status})`);
    const ask = await app.start('app-yes', { title: 'yes' });
    if (ask.status !== 'awaiting-approval' || published(app) !== 0) return simWorldFailure(`app publish: ${ask.status}, published before the answer: ${published(app)}`);
    if ((await app.decide(ask, 'approved')).status !== 'done' || published(app) !== 1) return simWorldFailure(`app published ${published(app)} times after the answer`);

    // 3. One letter changed: a member's weave. Refused with the name of the step, and no provider is called.
    const member = join(ctx.universeRoot, 'member'); mkdirSync(member, { recursive: true });
    const before = { previews: app.host.previews.length, notices: app.notices.length, builds: app.builds.length };
    const options = { quiet: true, verifiedOwnerId: ownerId, input: { appSlug, draft: { title: 'copy' }, context: { memberId: ownerId } },
      deps: { root: join(member, 'runs'), capabilityProviders: app.providers } } as unknown as GraphRunOptions;
    const ours = ctx.readProduct('plugins/app-publish-preview/graph/app-publish-preview.yaml');
    const copies: readonly (readonly [string, string])[] = [
      ['one letter', ours.replace('purpose: "', 'purpose: "x')],
      ['the ask taken out', ours.replace('{ ok: approve, done: approve,', '{ ok: promote, done: promote,')],
    ];
    for (const [name, text] of copies) {
      if (text === ours) return simWorldFailure(`the case «${name}» changed nothing`);
      for (const file of [join(member, 'copy.yaml'), app.installed.previewGraph]) {   // also written over the installed file
        writeFileSync(file, text);
        const said = await refusal(() => runGraph(file, options));
        if (!said.startsWith(REFUSED) || !said.includes('preview-link')) return simWorldFailure(`«${name}» at ${file === app.installed.previewGraph ? 'the installed file' : 'the member folder'}: ${said || 'it ran'}`);
      }
    }
    if (app.host.previews.length !== before.previews || app.notices.length !== before.notices || app.builds.length !== before.builds || published(app) !== 1)
      return simWorldFailure('a refused copy called a provider');
    ctx.recorder.event('our.weaves', { web: 2, app: published(app), refused: copies.length * 2, ran: existsSync(join(member, 'runs')) });
    return { ok: true };
  },
}];
