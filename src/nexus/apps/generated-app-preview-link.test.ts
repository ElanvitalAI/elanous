// APP-PUBLISH-PREVIEW-LINK-NEXUS — the real Nexus generated-deployment handler answers `simulate` with a preview link
// (url/previewUrl) and its expiry; the link opens over real HTTP and refuses after expiry; the installed
// app-publish-preview preset reaches approval and promotes on that real answer (no synthetic transport).
import { afterEach, expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { loadNexusAppHost } from './app-host.js';
import { join } from 'node:path';
import { createGeneratedAppPublisher, listenOnAppHost, loadPreviewLinkPolicy, type GeneratedPublisherOptions } from './generated-app-publish.js';
import { createNexusPresetWorld, getLink, type NexusPresetWorld } from '../../ux-sim/sim-world/ops/app-publish-preview-nexus.js';
import { nodeOutput } from '../../ux-sim/sim-world/ops/app-publish-preview-preset.js';

/** The applyToCode receipt every picked design draft carries (DESIGN-DRAFT-TO-APP-SOURCE-BUILD). */
const APPLIED = { status: 'applied' };
const T0 = Date.parse('2026-12-12T00:00:00.000Z');
const policy = loadPreviewLinkPolicy();
const open: Array<{ world: NexusPresetWorld; dir: string }> = [];
afterEach(() => { for (const { world, dir } of open.splice(0)) { world.close(); rmSync(dir, { recursive: true, force: true }); } });
async function world(previewListen?: GeneratedPublisherOptions['previewListen'], listenerOptions?: Parameters<typeof createNexusPresetWorld>[0]['listenerOptions']) {
  const dir = mkdtempSync(join(tmpdir(), 'preview-link-'));
  const w = await createNexusPresetWorld({ root: dir, ownerId: 'member-preview', appSlug: 'event-page', startMs: T0, previewListen, listenerOptions });
  open.push({ world: w, dir });
  return w;
}

test('policy: link lifetime comes from graphs/policies/app-publish-preview.yaml · malformed fails closed', () => {
  // the link outlives its «expired» notice window (both read from the policy file)
  expect(policy.linkTtlMs).toBeGreaterThan(policy.expiredNoticeMs);
  const dir = mkdtempSync(join(tmpdir(), 'preview-policy-'));
  try {
    writeFileSync(join(dir, 'bad.yaml'), 'version: 1\npreview: { link_ttl_minutes: 0, expired_notice_minutes: 1, max_open: 1 }\n');
    expect(() => loadPreviewLinkPolicy(join(dir, 'bad.yaml'))).toThrow('link_ttl_minutes');
    writeFileSync(join(dir, 'v2.yaml'), 'version: 2\npreview: { link_ttl_minutes: 30, expired_notice_minutes: 10, max_open: 8 }\n');
    expect(() => loadPreviewLinkPolicy(join(dir, 'v2.yaml'))).toThrow('unsupported version');
    writeFileSync(join(dir, 'none.yaml'), 'preview: { link_ttl_minutes: 30, expired_notice_minutes: 10, max_open: 8 }\n');
    expect(() => loadPreviewLinkPolicy(join(dir, 'none.yaml'))).toThrow('unsupported version');
    // the real constructor path refuses to start on a bad policy (no publisher, no preview served)
    const appsRoot = join(dir, 'apps'); mkdirSync(appsRoot);
    const { appHost } = loadNexusAppHost(appsRoot, undefined, { key: randomBytes(32).toString('hex'), dir: join(dir, 'auth'), databaseDirectory: join(dir, 'db') });
    try {
      for (const bad of ['bad.yaml', 'v2.yaml', 'none.yaml'])
        expect(() => createGeneratedAppPublisher({ artifactRoot: join(dir, 'root-' + bad), appsRoot, appHost,
          databaseDirectory: join(dir, 'db'), sessionDirectory: join(dir, 'auth'), previewPolicyPath: join(dir, bad) })).toThrow('app-publish-preview policy');
    } finally { appHost.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('real handler: simulate answers url + expiresAt · the link opens (200) · after expiry it refuses (410) · preset promotes', async () => {
  const w = await world();
  let run = await w.start('preview-run-1', { applied: APPLIED, css: ':root { --accent: #123456; }' });
  expect(run.status).toBe('awaiting-approval');
  expect(run.path).toEqual(['build', 'preview', 'require-link', 'preview-link', 'approve']);
  const answer = w.answers.find(a => a.status === 'simulated')!;
  expect(typeof answer.url).toBe('string');
  expect(answer.previewUrl).toBe(answer.url);
  expect(answer.expiresAt).toBe(new Date(T0 + policy.linkTtlMs).toISOString());
  // the person reads the real link and its expiry before the ask
  expect(w.notices).toEqual([`미리보기 링크: ${answer.url} · ${answer.expiresAt} 까지 — 확인 뒤 승인해 주세요`]);
  const opened = await getLink(String(answer.url));
  expect(opened.status).toBe(200);
  expect(opened.body).toContain('--accent: #123456');
  run = await w.decide(run, 'approved');
  expect(run.status).toBe('done');
  const published = String(nodeOutput(run, 'promote').result && (nodeOutput(run, 'promote').result as Record<string, unknown>).resultUrl);
  expect((await getLink(published)).status).toBe(200);
  // the preview link itself refuses once its expiry passed
  w.clock.now = Date.parse(String(answer.expiresAt));
  const expired = await getLink(String(answer.url));
  expect(expired.status).toBe(410);
  expect(expired.body).toContain('preview-link-expired');
});

test('edge: approving after the link expired refuses promote and rebuilds a fresh preview link', async () => {
  const w = await world();
  let run = await w.start('preview-run-2', { applied: APPLIED, css: ':root { --accent: #654321; }' });
  const first = w.answers.find(a => a.status === 'simulated')!;
  w.clock.now = Date.parse(String(first.expiresAt)) + 1;
  expect((await getLink(String(first.url))).status).toBe(410);
  run = await w.decide(run, 'approved');
  expect(run.status).toBe('awaiting-approval');
  expect(run.path.slice(-6)).toEqual(['promote', 'build', 'preview', 'require-link', 'preview-link', 'approve']);
  const second = w.answers.filter(a => a.status === 'simulated').at(-1)!;
  expect(second.url).not.toBe(first.url);
  expect((await getLink(String(second.url))).status).toBe(200);
  expect(w.answers.some(a => a.status === 'published')).toBe(false);
});

// DESIGN-DRAFT-TO-APP-SOURCE-BUILD: the build is the real design draft → app source converter; a draft it refuses
// never reaches the Nexus handler.
for (const [name, draft, slug] of [
  ['empty draft', {}, undefined],
  ['draft without a stylesheet', { label: 'A' }, undefined],
  ['draft without an applyToCode receipt', { css: ':root { --accent: #000000; }' }, undefined],
  ['draft whose applyToCode receipt did not apply', { css: ':root { --accent: #000000; }', applied: { status: 'unmatched' } }, undefined],
  ['stylesheet that closes the style tag', { applied: APPLIED, css: ':root { --accent: #000000; }</style><script>x()</script>' }, undefined],
  ['unsafe app slug', { applied: APPLIED, css: ':root { --accent: #000000; }' }, '../event-page'],
  ['reserved app slug', { applied: APPLIED, css: ':root { --accent: #000000; }' }, 'admin'],
] as const) {
  test(`edge: ${name} → build fails · no link, approval never asked, nothing promoted`, async () => {
    const w = await world();
    const run = await w.start('preview-run-3', draft as Record<string, unknown>, slug);
    expect(run.status).toBe('failed');
    expect(run.path).toEqual(['build', 'failed']);
    expect(w.notices).toEqual([]);
    expect(w.answers).toEqual([]);
  });
}

test('share off: with the tailnet share switched off (#45459 · always in a test universe) the preview link is loopback', async () => {
  let asked = 0;
  const w = await world(undefined, { previewShareSwitch: () => { asked += 1; return 'disabled'; } });
  const run = await w.start('preview-share-off', { applied: APPLIED, css: ':root { --accent: #0a0b0c; }' });
  expect(run.status).toBe('awaiting-approval');
  const answer = w.answers.find(a => a.status === 'simulated')!;
  expect(asked).toBe(1);
  expect(new URL(String(answer.url)).hostname).toBe('127.0.0.1');
  expect((await getLink(String(answer.url))).body).toContain('#0a0b0c');
  expect((await w.decide(run, 'approved')).status).toBe('done');
  expect(asked).toBe(2);
  // an unreadable switch still allows local preview
  const w2 = await world(undefined, { previewShareSwitch: () => { throw new Error('config unreadable'); } });
  await w2.start('preview-share-unreadable', { applied: APPLIED, css: ':root { --accent: #0c0b0a; }' });
  expect(new URL(String(w2.answers.find(a => a.status === 'simulated')!.url)).hostname).toBe('127.0.0.1');
});

const previewCopies = (w: NexusPresetWorld) =>
  readdirSync(join(w.nexusRoot, 'generated-app-deployments')).filter(name => name.startsWith('.preview-'));

for (const [name, listen] of [
  ['listener fails', async () => { throw new Error('no transport'); }],
  ['listener answers a bad URL', async (host: Parameters<typeof listenOnAppHost>[0], slug: string) => {
    const real = listenOnAppHost(host, slug, '127.0.0.1', true);
    return { url: real.url + 'elsewhere?x=1', stop: real.stop };
  }],
] as const) {
  test(`edge: ${name} → receipt only · preset stops before approval · preview copy cleaned`, async () => {
    const w = await world(listen as GeneratedPublisherOptions['previewListen']);
    const run = await w.start('preview-run-4', { applied: APPLIED, css: ':root { --accent: #111111; }' });
    const answer = w.answers.find(a => a.status === 'simulated')!;
    expect(typeof answer.receipt).toBe('string');
    expect(answer.url).toBeUndefined();
    expect(answer.expiresAt).toBeUndefined();
    expect(run.status).toBe('failed');
    expect(run.path).toEqual(['build', 'preview', 'require-link', 'failed']);
    expect(previewCopies(w)).toEqual([]);
  });
}

test('edge: two simulates of the same app race · the newer preview owns the link · the older listener does not leak', async () => {
  const started: Array<{ url: string; stopped: boolean }> = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const w = await world(async (host, slug) => {
    const first = ++calls === 1;
    if (first) await gate; // the first preview's listener is still starting when the second simulate arrives
    const real = listenOnAppHost(host, slug, '127.0.0.1', true);
    const record = { url: real.url, stopped: false };
    started.push(record);
    return { url: real.url, stop: () => { record.stopped = true; real.stop(); } };
  });
  const a = w.start('preview-race-a', { applied: APPLIED, css: ':root { --accent: #aaaaaa; }' });
  await Bun.sleep(50);
  const b = await w.start('preview-race-b', { applied: APPLIED, css: ':root { --accent: #bbbbbb; }' });
  release();
  const first = await a;
  expect(b.status).toBe('awaiting-approval');
  expect(first.status).toBe('failed'); // superseded: no link → stops before approval
  const answers = w.answers.filter(x => x.status === 'simulated');
  const linked = answers.filter(x => typeof x.url === 'string');
  expect(linked.length).toBe(1);
  const open = started.filter(x => !x.stopped);
  expect(open.map(x => x.url)).toEqual([String(linked[0]!.url)]);
  expect((await getLink(String(linked[0]!.url))).body).toContain('#bbbbbb');
  expect(previewCopies(w).length).toBe(1);
});
