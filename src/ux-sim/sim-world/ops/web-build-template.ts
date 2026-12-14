// WEB-BUILD-TEMPLATE — ops scene (board cell WEB-BUILD-TEMPLATE · 0.4.13 · P1).
// run(ctx) drives the REAL code path — runGraph on the canon template YAML
// (plugins/web-build-template/graph/web-build-template.yaml) with the real app-publish and notify providers — against
// fake devices (synthetic web search, site maker, builder and deployment host) rooted under ctx.universeRoot, and
// checks each done-when line against independent literals: the step order, the preview link, the published URL, the
// «fix it» rework cap.
import { join } from 'node:path';
import {
  createWebBuildTemplateWorld,
} from '../../../graph-runner/web-build-template.js';
import type { SimWorldScenario } from '../types.js';
import { PREVIEW_TTL_MS } from './app-publish-preview-preset.js';

const ORDER = ['search', 'make-site', 'build', 'preview', 'preview-link', 'preview-person'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEB-BUILD-TEMPLATE',
  title: 'ops · web build template: search → make site → build → preview person step → app-publish → notify',
  async run(ctx) {
    const appSlug = `launch-site-${ctx.seed}`;
    const startMs = Date.parse('2026-12-12T00:00:00.000Z') + ctx.seed * 1000;
    const world = await createWebBuildTemplateWorld({ root: join(ctx.universeRoot, 'web-build-template'),
      ownerId: `member-${ctx.seed}`, appSlug, request: 'a launch page for the winter event', startMs, previewTtlMs: PREVIEW_TTL_MS });
    ctx.recorder.event('web-build-template.started', { appSlug });

    // done-when: the graph runs end to end in this order — search, make site, build, preview person step, app-publish,
    // notify — pausing exactly at the preview person step with the preview link already delivered.
    const stopped = await world.start(`s${ctx.seed}-happy`);
    if (stopped.status !== 'awaiting-approval' || stopped.path.at(-1) !== 'preview-person'
      || stopped.path.join('>') !== ORDER.join('>'))
      return { ok: false, diff: `step order broke: ${stopped.status} ${stopped.path.join('>')}`, reason: 'order' };
    if (!world.notices.some(entry => String(entry.text).includes(`preview.sim.invalid/${appSlug}/`)))
      return { ok: false, diff: 'the preview link never reached the person', reason: 'preview-link' };
    const done = await world.decide(stopped, 'approved');
    if (done.status !== 'done' || done.path.slice(0, 8).join('>') !== [...ORDER, 'app-publish', 'notify'].join('>'))
      return { ok: false, diff: `publish did not finish in order: ${done.status} ${done.path.join('>')}`, reason: 'publish' };

    // U1 (ops-synthetic): the synthetic request produced a published URL in the fake host, and the served site cites
    // the search reference.
    const published = world.host.deployments.at(-1);
    if (!published || published.state !== 'published' || world.host.live() !== published.artifactId
      || !world.notices.some(entry => String(entry.text).includes(`https://${appSlug}.app.sim.invalid/`))
      || !((published.draft.sources as string[]).includes('https://example.org/web-build-template/reference')))
      return { ok: false, diff: `no published URL in the fake host for ${appSlug}`, reason: 'u1' };

    // E1: preview «fix it» reworks to make, max 3 — then the graph stops deterministically without publishing.
    const rework = await createWebBuildTemplateWorld({ root: join(ctx.universeRoot, 'web-build-template-rework'),
      ownerId: `member-${ctx.seed}`, appSlug, request: 'a launch page for the winter event', startMs, previewTtlMs: PREVIEW_TTL_MS });
    let state = await rework.start(`s${ctx.seed}-fixit`);
    let fixIts = 0;
    while (state.status === 'awaiting-approval' && fixIts < 8) { state = await rework.decide(state, 'rejected'); fixIts++; }
    if (rework.sites.length !== 3)
      return { ok: false, diff: `«fix it» reworked make ${rework.sites.length} times, expected the cap ${3} (${fixIts} answers)`, reason: 'e1-cap' };
    if (state.status === 'awaiting-approval' || state.status === 'done' || rework.host.deployments.length !== 0)
      return { ok: false, diff: `the capped run did not stop deterministically: ${state.status}`, reason: 'e1-stop' };
    ctx.recorder.event('web-build-template.done', { deployments: world.host.deployments.length, fixIts });
    return { ok: true };
  },
}];
