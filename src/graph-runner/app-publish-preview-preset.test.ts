// APP-PUBLISH-PREVIEW-PRESET doneProof (ops-synthetic): the preset plugin installs as one unit and its graphs run
// through runGraph with the real app-publish provider over a synthetic Nexus transport.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PREVIEW_EXPIRED_ERROR, PREVIEW_MISSING_ERROR } from './capability-providers/app-publish.js';
import {
  createPresetWorld, nodeOutput, PREVIEW_TTL_MS, PRESET_PLUGIN_DIR, runPresetJourney,
} from '../ux-sim/sim-world/ops/app-publish-preview-preset.js';

setDefaultTimeout(60_000);
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const world = async (extra: { buildFails?: boolean; linkless?: boolean } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'app-publish-preset-'));
  dirs.push(root);
  return createPresetWorld({ root, ownerId: 'member-a', appSlug: 'event-page', startMs: Date.parse('2026-12-12T00:00:00.000Z'), ...extra });
};

test('C1 install: the preset installs as one plugin with both graphs and no secret values in its YAML', async () => {
  const w = await world();
  expect(w.installed.version).toBe('1.0.0');
  expect(existsSync(w.installed.previewGraph)).toBe(true);
  expect(existsSync(w.installed.rollbackGraph)).toBe(true);
  for (const file of ['app-publish-preview.yaml', 'app-publish-rollback.yaml']) {
    const source = readFileSync(join(PRESET_PLUGIN_DIR, 'graph', file), 'utf8');
    expect(source).not.toMatch(/sessionToken|Bearer|api[_-]?key|password|https?:\/\//i);
  }
});

test('C1 order: build → preview → link to the owner → approve → promote → notify; the person has the link before the ask', async () => {
  const w = await world();
  const pending = await w.start('order-v1', { title: 'v1' });
  expect(pending.status).toBe('awaiting-approval');
  expect(pending.pending?.nodeId).toBe('approve');
  expect(pending.path).toEqual(['build', 'preview', 'require-link', 'preview-link', 'approve']);
  expect(w.notices).toHaveLength(1);
  // what the person reads on the notify channel before the ask: the link and its expiry
  expect(w.notices[0]?.text).toBe('미리보기 링크: https://preview.sim.invalid/event-page/seal-1 · 2026-12-12T00:30:00.000Z 까지 — 확인 뒤 승인해 주세요');
  expect(w.host.deployments).toHaveLength(0);
  const done = await w.decide(pending, 'approved');
  expect(done.status).toBe('done');
  expect(done.path).toEqual(['build', 'preview', 'require-link', 'preview-link', 'approve', 'promote', 'notify', 'done']);
  expect(w.host.calls).toEqual(['simulate:event-page', 'publish:event-page']);
  expect(w.notices).toHaveLength(2);
  expect(w.notices[1]?.text).toBe('공개 링크로 배포했습니다: https://event-page.app.sim.invalid/');
});

test('a preview with no link (today\'s Nexus isolated check) stops before the ask: no approval card, no promote, nothing live', async () => {
  const w = await world({ linkless: true });
  const run = await w.start('linkless-v1', { title: 'v1' });
  expect(run.status).toBe('failed');
  expect(run.path).toEqual(['build', 'preview', 'require-link', 'failed']);
  expect(run.pending).toBeUndefined();
  expect(nodeOutput(run, 'require-link').result).toEqual({ status: 'refused', refusal: PREVIEW_MISSING_ERROR });
  expect(w.host.calls).toEqual(['simulate:event-page']);
  expect(w.host.live()).toBeNull();
});

test('defense in depth: a promote that carries a linkless preview receipt is refused at the provider too', async () => {
  const { result, calls } = await promoteWith({ preview: { receipt: 'seal-1' } });
  expect(result).toMatchObject({ ok: true, outcome: 'no-preview', result: { refusal: PREVIEW_MISSING_ERROR } });
  expect(calls).toEqual([]);
});

test('C1 reject: a rejected preview sends rework to build, nothing is published, and the new build is previewed again', async () => {
  const w = await world();
  const pending = await w.start('reject-v1', { title: 'v1' });
  const reworked = await w.decide(pending, 'rejected');
  expect(reworked.status).toBe('awaiting-approval');
  expect(reworked.path).toEqual(['build', 'preview', 'require-link', 'preview-link', 'approve', 'build', 'preview', 'require-link', 'preview-link', 'approve']);
  expect(w.builds).toHaveLength(2);
  expect(w.host.previews).toHaveLength(2);
  expect(w.host.deployments).toHaveLength(0);
  const done = await w.decide(reworked, 'approved');
  expect(done.status).toBe('done');
  expect(w.host.live()).toBe('event-page-v2');
});

test('U1 rollback: synthetic app → preview → approve → version 2 published → rollback → version 1 serves again', async () => {
  const w = await world();
  expect(await runPresetJourney(w, 'u1')).toBeNull();
  expect(w.host.deployments.map(entry => entry.state)).toEqual(['published', 'undone']);
  expect(w.host.live()).toBe('event-page-v1');
  expect(w.notices.map(entry => String(entry.text)).filter(text => !text.startsWith('미리보기'))).toEqual(['공개 링크로 배포했습니다: https://event-page.app.sim.invalid/', '공개 링크로 배포했습니다: https://event-page.app.sim.invalid/', '앱을 이전 버전으로 되돌렸습니다']);
});

test('E1 expired link: approve after the preview expired → promote refused with «rebuild preview», no publish, back to build', async () => {
  const w = await world();
  const pending = await w.start('expired-v1', { title: 'v1' });
  w.clock.now += PREVIEW_TTL_MS + 1;
  const after = await w.decide(pending, 'approved');
  expect(nodeOutput(after, 'promote').result).toEqual({ status: 'refused', refusal: PREVIEW_EXPIRED_ERROR });
  expect(PREVIEW_EXPIRED_ERROR).toContain('rebuild preview');
  expect(w.host.deployments).toHaveLength(0);
  expect(w.host.calls).toEqual(['simulate:event-page', 'simulate:event-page']);
  expect(after.status).toBe('awaiting-approval');
  expect(after.path).toEqual(['build', 'preview', 'require-link', 'preview-link', 'approve', 'promote', 'build', 'preview', 'require-link', 'preview-link', 'approve']);
  const done = await w.decide(after, 'approved');
  expect(done.status).toBe('done');
  expect(w.host.deployments).toHaveLength(1);
});

test('E1 boundary: a preview that is still open at approval time publishes', async () => {
  const w = await world();
  const pending = await w.start('fresh-v1', { title: 'v1' });
  w.clock.now += PREVIEW_TTL_MS - 1;
  expect((await w.decide(pending, 'approved')).status).toBe('done');
});

test('a failed build ends the run as failed before any preview or publish', async () => {
  const w = await world({ buildFails: true });
  const run = await w.start('build-fails', { title: 'v1' });
  expect(run.status).toBe('failed');
  expect(w.host.calls).toEqual([]);
});

const promoteWith = async (extra: Record<string, unknown>) => {
  const w = await world();
  const invoke = w.providers.providers.find(provider => provider.provides.includes('app-publish.action@1'))!.invoke;
  w.clock.now += 1;
  const result = await invoke({ graphId: 'g', runId: 'r', nodeId: 'promote', verifiedOwnerId: 'member-a', input: {}, outputs: {},
    graphInput: { context: { memberId: 'member-a' } },
    nodeInput: { action: 'publish', appSlug: 'event-page', requireOwner: 'member-a', requirePassingReceipt: true, receipt: 'seal-1',
      artifact: { ownerId: 'member-a', runId: 'r', manifest: { slug: 'event-page' } }, ...extra } } as never);
  return { result, calls: w.host.calls };
};

test('E1 either hand-over: a plain previewExpiresAt field past its time is refused the same way (provider level)', async () => {
  const { result, calls } = await promoteWith({ previewExpiresAt: '2026-12-12T00:00:00.000Z' });
  expect(result).toMatchObject({ ok: true, outcome: 'expired', result: { refusal: PREVIEW_EXPIRED_ERROR } });
  expect(calls).toEqual([]);
});

test('E1 fail closed: an explicit null or unparsable expiry is refused, never read as «no expiry»', async () => {
  for (const extra of [{ preview: { previewUrl: 'https://preview.sim.invalid/x', expiresAt: null } }, { preview: { previewUrl: 'https://preview.sim.invalid/x', expiresAt: 'soon' } }, { previewExpiresAt: null }]) {
    const { result, calls } = await promoteWith(extra);
    expect(result).toMatchObject({ ok: true, outcome: 'expired', result: { refusal: PREVIEW_EXPIRED_ERROR } });
    expect(calls).toEqual([]);
  }
});
