// DESIGN-DRAFT-TO-APP-SOURCE-BUILD doneProof — the «한 줄 → 시안 2 → 고르기 → 코드 → 링크» demo builds through the REAL
// design draft → app source converter (src/graph-runner/capability-providers/design-draft-app-source.ts):
//   1. the installed preset's declared provider (plugin.json graphProviders) is that converter — no test adapter;
//   2. the preset's production registry builds the picked draft, the real Nexus handler answers over real HTTP
//      (member session file → loopback port), the preview link opens with the picked CSS · edges refuse at build;
//   3. the design scene (weave → pick → applyToCode → preset over the real handler) is GREEN on 10 seeds.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppPublishTransport } from '../../../graph-runner/capability-providers/app-publish.js';
import { createAppPublishPreviewRegistry, designDraftToAppSource } from '../../../graph-runner/capability-providers/design-draft-app-source.js';
import { toNotifyOutboundMessage } from '../../../graph-runner/capability-providers/notify.js';
import { defaultCapabilityRegistryForGraph } from '../../../graph-runner/plugin-graph-providers.js';
import { decideGraphApproval, runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createGeneratedAppPublisher, createGeneratedAppPublishRoute, listenOnAppHost } from '../../../nexus/apps/generated-app-publish.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { readTuiMemberSession } from '../../../tui/member-session-contract.js';
import { runSimKit } from '../../simkit/run.js';
import { PRESET_PLUGIN_DIR } from '../ops/app-publish-preview-preset.js';

setDefaultTimeout(300_000);
const dirs: string[] = [];
const originalState = process.env.ELANOUS_STATE_DIR;
afterEach(() => {
  if (originalState === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = originalState;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (prefix: string) => { const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir; };
const PICKED = { css: ':root { --accent: #2a7f62; --radius: 9px; }\n.event-title { font-size: 33px; }\n', label: 'B',
  applied: { status: 'applied', id: 'apply-1', changedLines: [1, 2] } };

test('converter: picked draft → app source · empty / no stylesheet / not applied / unsafe CSS / unsafe slug refuse', () => {
  const ok = designDraftToAppSource({ appSlug: 'event-page', draft: PICKED, memberId: 'member-1' });
  expect(ok.ok).toBe(true);
  if (!ok.ok) return;
  expect(ok.appId).toBe('event-page');
  expect(ok.suggestion).toEqual({ owner: 'member-1', appId: 'event-page' });
  expect(ok.draft.html).toContain('--accent: #2a7f62');
  expect(ok.draft.html).toContain('data-draft="B"');
  expect(ok.draft.manifestYaml).toContain('slug: event-page');
  const refused = (appSlug: unknown, draft: unknown) => designDraftToAppSource({ appSlug, draft, memberId: 'member-1' });
  expect(refused('event-page', {})).toEqual({ ok: false, error: 'design draft: empty draft' });
  expect(refused('event-page', null)).toEqual({ ok: false, error: 'design draft: empty draft' });
  expect(refused('event-page', { label: 'A' })).toEqual({ ok: false, error: 'design draft: stylesheet missing' });
  expect(refused('event-page', { ...PICKED, applied: { status: 'unmatched' } })).toEqual({ ok: false, error: 'design draft: the picked draft was not applied to code' });
  expect(refused('event-page', { css: PICKED.css })).toEqual({ ok: false, error: 'design draft: the picked draft was not applied to code' });
  expect(refused('event-page', { css: 'a{}</style><script>x()</script>' })).toEqual({ ok: false, error: 'design draft: unsafe stylesheet' });
  expect(refused('event-page', { css: '@import "x.css";' }).ok).toBe(false);
  expect(refused('event-page', { ...PICKED, title: '<b>x</b>' }).ok).toBe(true); // a title is text, escaped
  expect((refused('event-page', { ...PICKED, title: '<b>x</b>' }) as { draft: { html: string } }).draft.html).not.toContain('<b>');
  for (const slug of ['../event', 'Event Page', 'event--page', 'event-', '', 'a'.repeat(64), 42])
    expect(refused(slug, PICKED)).toEqual({ ok: false, error: 'design draft: unsafe app slug' });
  expect(designDraftToAppSource({ appSlug: 'event-page', draft: PICKED, memberId: '' }).ok).toBe(false);
});

test('wiring: the installed preset declares the converter as its build provider (plugin.json graphProviders)', async () => {
  const root = temp('preset-wiring-');
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  const plugin = await installPlugin(PRESET_PLUGIN_DIR, { root: join(root, 'state'), yes: true });
  for (const graph of ['app-publish-preview.yaml', 'app-publish-rollback.yaml']) {
    const registry = await defaultCapabilityRegistryForGraph(join(plugin.path, 'graph', graph), join(root, 'graph-root'));
    const build = registry.providers.filter(p => p.provides.includes('app-publish.source@1')).map(p => p.id);
    expect(build).toEqual(['design-draft-app-source']);
    expect(registry.providers.some(p => p.provides.includes('app-publish.action@1'))).toBe(true);
    expect(registry.providers.some(p => p.provides.includes('notify.channel@1'))).toBe(true);
  }
});

test('real HTTP: picked draft → build (converter + writer) → Nexus simulate over a loopback port → link opens with the picked CSS → promote', async () => {
  const root = temp('preset-http-');
  const nexus = join(root, 'nexus');
  const appsRoot = join(nexus, 'apps');
  mkdirSync(appsRoot, { recursive: true });
  const { appHost } = loadNexusAppHost(appsRoot, undefined, { key: randomBytes(32).toString('hex'), dir: join(nexus, 'auth'), databaseDirectory: join(nexus, 'db') });
  const publisher = createGeneratedAppPublisher({ artifactRoot: nexus, appsRoot, appHost, databaseDirectory: join(nexus, 'db'),
    sessionDirectory: join(nexus, 'auth'), listen: async (host, slug, previous) => listenOnAppHost(host, slug, '127.0.0.1', true, previous) });
  const token = `aps_${randomBytes(12).toString('hex')}`;
  const owner = 'member-http';
  const route = createGeneratedAppPublishRoute(publisher, async request => request.headers.get('authorization') === `Bearer ${token}` ? owner : null);
  let nexusCalls = 0;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
    nexusCalls += 1;
    return await route(request) ?? new Response(null, { status: 404 });
  } });
  try {
    const sessionFile = join(root, 'member-session.json');
    writeFileSync(sessionFile, JSON.stringify({ nexusUrl: `http://127.0.0.1:${server.port}`, sessionToken: token,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString() }), { mode: 0o600 });
    const notices: string[] = [];
    const providers = createAppPublishPreviewRegistry({ artifactRoot: nexus,
      transport: createAppPublishTransport(() => readTuiMemberSession(sessionFile)),
      send: message => { const out = toNotifyOutboundMessage(message); if (out) notices.push(out.text); return !!out; } });
    const plugin = await installPlugin(PRESET_PLUGIN_DIR, { root: join(root, 'state'), yes: true });
    const graph = join(plugin.path, 'graph', 'app-publish-preview.yaml');
    const runRoot = join(root, 'runs');
    const options = (extra: Record<string, unknown>) => ({ quiet: true, verifiedOwnerId: owner,
      deps: { root: runRoot, capabilityProviders: providers }, ...extra }) as unknown as GraphRunOptions;
    const input = (draft: unknown, appSlug = 'event-page') => ({ appSlug, draft, context: { memberId: owner } });
    let run = await runGraph(graph, options({ runId: 'http-1', input: input(PICKED) }));
    expect(run.status).toBe('awaiting-approval');
    expect(run.path).toEqual(['build', 'preview', 'require-link', 'preview-link', 'approve']);
    const link = /미리보기 링크: (\S+)/.exec(notices[0] ?? '')?.[1] ?? '';
    const preview = await fetch(link);
    expect(preview.status).toBe(200);
    expect(await preview.text()).toContain('--accent: #2a7f62');
    decideGraphApproval(run.graphId, run.runId, 'approved', owner, runRoot);
    run = await runGraph(graph, options({ resumeRunId: run.runId }));
    expect(run.status).toBe('done');
    const published = /공개 링크로 배포했습니다: (\S+)/.exec(notices.at(-1) ?? '')?.[1] ?? '';
    expect((await fetch(published)).status).toBe(200);
    // edges over the same real path: refused at build, nothing reaches Nexus, nobody is asked
    const before = notices.length;
    const callsBefore = nexusCalls;
    for (const [id, draft, slug] of [['http-empty', {}, 'event-page'], ['http-unsafe', PICKED, '../event-page'],
      ['http-no-receipt', { css: PICKED.css, label: 'B' }, 'event-page']] as const) {
      const failed = await runGraph(graph, options({ runId: id, input: input(draft, slug) }));
      expect(failed.status).toBe('failed');
      expect(failed.path).toEqual(['build', 'failed']);
    }
    expect(notices.length).toBe(before);
    expect(nexusCalls).toBe(callsBefore); // refused at build: the Nexus route is never called
  } finally { server.stop(true); publisher.close(); appHost.close(); }
});

test('SimKit design/DESIGN-ONE-LINE-TO-LINK-SCENE through the real converter (10 seeds)', async () => {
  const parent = temp('sim-one-line-to-link-');
  const result = await runSimKit({
    ref: 'design/DESIGN-ONE-LINE-TO-LINK-SCENE', seeds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], engine: 'legacy', isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals).toMatchObject({ runs: 10, pass: 10, failures: 0 });
});
