// The landed scene already checks web no, waiting, and the changed-copy refusal. Keep those checks on the shipped entry,
// then independently try an installed plugin whose route skips the ask.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { createPresetWorld } from '../ops/app-publish-preview-preset.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as landed } from './our-weaves-ask-before-they-publish.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OUR-WEAVES-NO-AND-INSTALLED-COPY',
  title: 'No and waiting do not publish; an installed copy skipping the ask is refused for the named step',
  async run(ctx) {
    const result = await landed[0]!.run(ctx);
    if (!result || result.ok !== true) return result;

    const ownerId = `installed-member-${ctx.seed}`, appSlug = `installed-ask-${ctx.seed}`;
    const app = await createPresetWorld({ root: join(ctx.universeRoot, 'installed-no-ask'), ownerId, appSlug,
      startMs: Date.parse('2026-12-26T00:00:00Z') + ctx.seed * 1000 });
    const ours = ctx.readProduct('plugins/app-publish-preview/graph/app-publish-preview.yaml');
    const withoutAsk = ours.replace('{ ok: approve, done: approve,', '{ ok: promote, done: promote,');
    if (withoutAsk === ours) return simWorldFailure('installed copy: removing the ask changed nothing');
    writeFileSync(app.installed.previewGraph, withoutAsk);
    const options = { quiet: true, verifiedOwnerId: ownerId,
      input: { appSlug, draft: { title: 'installed' }, context: { memberId: ownerId } },
      deps: { root: join(app.root, 'refused-runs'), capabilityProviders: app.providers } } as unknown as GraphRunOptions;
    let said = '';
    try { await runGraph(app.installed.previewGraph, options); } catch (error) { said = error instanceof Error ? error.message : String(error); }
    const expected = "This step needs a person's approval on every path: preview, require-link, preview-link, promote, notify";
    if (said !== expected) return simWorldFailure(`installed copy: expected ${expected}; got ${said || 'it ran'}`);
    if (app.builds.length || app.host.calls.length || app.notices.length || app.host.deployments.length)
      return simWorldFailure('installed copy called a provider before refusal');
    ctx.recorder.event('installed.no-ask.refused', { step: 'preview-link', asked: false });
    return { ok: true };
  },
}];
