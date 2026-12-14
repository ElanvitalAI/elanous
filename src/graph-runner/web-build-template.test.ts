// WEB-BUILD-TEMPLATE — focused proof for the board cell (0.4.13 · P1).
// C1: the template graph runs end to end in the sim world in order search → make site → build → preview person step
//     → app-publish → notify. E1: preview «fix it» reworks to make, max 3, then the graph stops deterministically.
//     U1 (ops-synthetic): the synthetic request produces a published URL in the fake host.
// All expected values are independent literals: the step order, the reference URL, the published URL, the cap.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import {
  createWebBuildTemplateWorld, type WebBuildTemplateWorld,
} from './web-build-template.js';

async function world(): Promise<WebBuildTemplateWorld> {
  return createWebBuildTemplateWorld({ root: mkdtempSync(join(tmpdir(), 'web-build-template-')),
    ownerId: 'member-web-build', appSlug: 'launch-site', request: 'a launch page for the winter event',
    startMs: Date.parse('2026-12-12T00:00:00.000Z'), previewTtlMs: 30 * 60_000 });
}

test('the template graph runs search → make site → build → preview person step → app-publish → notify end to end', async () => {
  const w = await world();
  const stopped = await w.start('happy-1');
  // the person step is where the graph pauses, after the preview link reached the person
  expect(stopped.status).toBe('awaiting-approval');
  expect(stopped.path).toEqual(['search', 'make-site', 'build', 'preview', 'preview-link', 'preview-person']);
  expect(w.notices.some(entry => String(entry.text).includes('preview.sim.invalid/launch-site/'))).toBe(true);
  expect(w.host.previews[0]?.expiresAt).toBe('2026-12-12T00:30:00.000Z');
  const done = await w.decide(stopped, 'approved');
  expect(done.status).toBe('done');
  expect(done.path.slice(0, 8)).toEqual(['search', 'make-site', 'build', 'preview', 'preview-link', 'preview-person', 'app-publish', 'notify']);
  // U1: the synthetic request produced a published URL in the fake host
  expect(w.host.deployments).toHaveLength(1);
  expect(w.host.deployments[0].state).toBe('published');
  expect(w.host.deployments[0].artifactId).toBe('launch-site-v1');
  expect(w.host.live()).toBe('launch-site-v1');
  expect(w.notices.some(entry => String(entry.text).includes('https://launch-site.app.sim.invalid/'))).toBe(true);
  // the site the host serves cites the search reference: search → make site → build → publish data flow
  expect(w.host.deployments[0].draft.sources).toContain('https://example.org/web-build-template/reference');
  expect(w.searches).toHaveLength(1);
  expect(w.sites).toHaveLength(1);
  expect(w.builds).toHaveLength(1);
});

test('preview «fix it» reworks to make and the rebuilt site still publishes (E1)', async () => {
  const w = await world();
  const first = await w.start('rework-1');
  const fixIt = await w.decide(first, 'rejected');
  expect(fixIt.status).toBe('awaiting-approval');
  expect(fixIt.path.filter(id => id === 'make-site')).toHaveLength(2);
  expect(w.sites).toHaveLength(2);
  expect(w.builds).toHaveLength(2);
  const done = await w.decide(fixIt, 'approved');
  expect(done.status).toBe('done');
  expect(w.host.deployments).toHaveLength(1);
  expect(w.host.deployments[0].artifactId).toBe('launch-site-v2');
});

test('preview «fix it» is capped at max 3 reworks of make and the graph stops deterministically (E1)', async () => {
  const w = await world();
  let state = await w.start('cap-1');
  let fixIts = 0;
  while (state.status === 'awaiting-approval' && fixIts < 8) { state = await w.decide(state, 'rejected'); fixIts++; }
  expect(fixIts).toBe(3);
  expect(w.sites).toHaveLength(3);
  expect(state.status).toBe('budget-exceeded');
  expect(w.host.deployments).toHaveLength(0);
  expect(w.host.live()).toBe(null);
});
