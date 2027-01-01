import { stageUserNotes } from './desktop-notes-stage.js';
import { preserveBuildNotes, validateUserNotes } from './desktop-user-notes.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { executeDecisionNodeStep } from '../../src/graph-runner/decision-node.js';
import { assertReleaseGraphSourceAllowed, loadReleaseGraphManifest } from '../../src/graph-runner/release-graph-manifest.js';
import { loadGraphPluginFromDir } from '../../src/graph-runner/graph-manifest-loader.js';
import { decideGraphApproval, runGraph } from '../../src/graph-runner/runner.js';
import { executeFeedPublish, gcloudIdentityArgs, gcloudUpload, loadFeedPolicy, planFeedPublish, readLiveNotesIndex, readConfigPath, reportUploadIdentity, resolveUploadIdentity, runDesktopFeedGraphNode, verifyLiveFeed } from './desktop-feed-publish.js';

const policy = loadFeedPolicy();
const roots: string[] = [];
const zip = 'Elanous-1.0.0-dev.4-arm64.zip';
const etag = '"staged-pointer"';

function fixture(options: {
  channel?: 'dev' | 'stable'; signed?: boolean; version?: string; ymlVersion?: string; blockmap?: boolean;
} = {}) {
  const { channel = 'dev', signed = true, version = '1.0.0-dev.4', ymlVersion = version, blockmap = true } = options;
  const root = mkdtempSync(join(tmpdir(), 'desktop-feed-'));
  roots.push(root);
  const folder = `${channel}/mac-arm64/`;
  const ymlPath = folder + (channel === 'dev' ? 'dev-mac.yml' : 'latest-mac.yml');
  const pointer = {
    v: 1 as const, channels: { [channel]: { version } }, published_at: '2026-12-05T10:00:00Z',
    ...(signed ? { kid: 'test-key', signature: 'fixture-signature' } : {}),
  };
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, 'pointer.json'), JSON.stringify(pointer));
  writeFileSync(join(root, ymlPath), `version: ${ymlVersion}\npath: ${zip}\n`);
  writeFileSync(join(root, folder, zip), 'test archive');
  if (blockmap) writeFileSync(join(root, folder, zip + '.blockmap'), 'test blockmap');
  writeFileSync(join(root, folder, 'retained-build.zip'), 'older release');
  return { root, pointer, ymlPath, folder };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('publishes the Windows installer and manifest alongside macOS assets', () => {
  const { root } = fixture({ channel: 'stable', version: '1.0.0' });
  const folder = (policy as typeof policy & { windows_stable_path: string }).windows_stable_path;
  const installer = 'Elanous-1.0.0-windows-x64-setup.exe';
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, 'latest.yml'), `version: 1.0.0\npath: ${installer}\n`);
  writeFileSync(join(root, folder, installer), 'installer');
  writeFileSync(join(root, folder, installer + '.blockmap'), 'blockmap');
  const plan = planFeedPublish(root, policy);
  expect(plan.uploads.map(item => item.object)).toContain(policy.feed_prefix + folder + 'latest.yml');
  expect(plan.uploads.map(item => item.object)).toContain(policy.feed_prefix + folder + installer);
  expect(plan.manifests).toHaveLength(2);
});

test('uploads staged artifacts to both prefixes before metadata and the root pointer', async () => {
  const { root, folder, ymlPath } = fixture();
  writeFileSync(join(root, 'notices.json'), '{}');
  const plan = planFeedPublish(root, policy, undefined, {}, 'elanous', undefined, join(root, 'empty'));
  const written: typeof plan.uploads = [];
  await executeFeedPublish(plan, async object => { written.push(object); });
  expect(written.map(item => item.object)).toEqual([
    policy.releases_prefix + '1.0.0-dev.4/' + zip,
    policy.feed_prefix + folder + zip,
    policy.releases_prefix + '1.0.0-dev.4/' + zip + '.blockmap',
    policy.feed_prefix + folder + zip + '.blockmap',
    policy.feed_prefix + ymlPath,
    policy.feed_prefix + 'notices.json',
    policy.feed_prefix + 'pointer.json',
  ]);
  expect(written.map(item => item.cacheControl)).toEqual([
    ...Array(4).fill(policy.cache_control.artifact), ...Array(3).fill(policy.cache_control.metadata),
  ]);
  expect(policy.cache_control.artifact).toContain('immutable');
  expect(policy.cache_control.metadata).toContain('must-revalidate');
});

test('stops at the first upload failure with no metadata or pointer write', async () => {
  const { root } = fixture();
  const plan = planFeedPublish(root, policy);
  const attempted: string[] = [];
  await expect(executeFeedPublish(plan, async item => {
    attempted.push(item.object);
    if (attempted.length === 2) throw new Error('simulated failed copy');
  })).rejects.toThrow('upload-failed');
  expect(attempted).toEqual(plan.uploads.slice(0, 2).map(item => item.object));
});

test('refuses unsigned HTTPS pointers, stale manifests, missing blockmaps and partial rollout', () => {
  expect(() => planFeedPublish(fixture({ signed: false }).root, policy)).toThrow('unsigned-pointer');
  expect(() => planFeedPublish(fixture({ ymlVersion: '1.0.0-dev.3' }).root, policy)).toThrow('version-mismatch');
  expect(() => planFeedPublish(fixture({ blockmap: false }).root, policy)).toThrow('blockmap-missing');
  expect(() => planFeedPublish(fixture().root, { ...policy, rollout_percent: 99 })).toThrow('unsupported-rollout');
});

test('checks CDN pointer, ETag 304, channel manifest and blockmap in order', async () => {
  const { root, folder, ymlPath } = fixture();
  const plan = planFeedPublish(root, policy);
  const expectedPaths = ['pointer.json', 'pointer.json', ymlPath, folder + zip + '.blockmap'];
  const requests: string[] = [];
  await verifyLiveFeed(policy, plan, async (url, init) => {
    const path = url.href.slice(policy.public_feed_base.length);
    requests.push(path);
    if (requests.length === 2) {
      expect(new Headers(init?.headers).get('if-none-match')).toBe(etag);
      return new Response(null, { status: 304 });
    }
    return new Response(readFileSync(join(root, path)), { headers: { etag } });
  });
  expect(requests).toEqual(expectedPaths);
});

test('labels a missing CDN object and rejects a pointer signature mismatch', async () => {
  const { root, pointer } = fixture();
  const plan = planFeedPublish(root, policy);
  await expect(verifyLiveFeed(policy, plan, async () => new Response(null, { status: 404 }))).rejects.toThrow('feed-missing');
  await expect(verifyLiveFeed(policy, plan, async () =>
    Response.json({ ...pointer, signature: 'different-signature' }))).rejects.toThrow('pointer-mismatch');
});

test('preserves an unchanged stable channel during a dev-only publish', () => {
  const { root, pointer } = fixture();
  const stable = { version: '1.0.0' };
  pointer.channels.stable = stable;
  writeFileSync(join(root, 'pointer.json'), JSON.stringify(pointer));
  const live = { ...pointer, channels: { dev: { version: '1.0.0-dev.3' }, stable } };
  const plan = planFeedPublish(root, policy, { pointer: live, generation: '42' });
  expect(plan.stable).toBe(false);
  expect(plan.uploads.at(-1)?.generation).toBe('42');
  expect(plan.manifests).toHaveLength(1);

  const stableFolder = join(root, 'stable/mac-arm64');
  mkdirSync(stableFolder, { recursive: true });
  writeFileSync(join(stableFolder, 'latest-mac.yml'), `version: 0.9.0\npath: ${zip}\n`);
  expect(() => planFeedPublish(root, policy, { pointer: live })).toThrow('version-mismatch');
});

test('registered graph resolves routes, recipes and edges including rollback and stable approval', async () => {
  const dir = join(import.meta.dir, '../../graphs/release');
  const { template, file } = loadGraphPluginFromDir(dir).graphs['desktop-feed-publish']!;
  const release = loadReleaseGraphManifest(join(dir, 'plugin.json'));
  expect(() => assertReleaseGraphSourceAllowed(release, readFileSync(join(dir, 'release-loop.yaml'), 'utf8'))).not.toThrow();
  expect(() => assertReleaseGraphSourceAllowed(release, readFileSync(file, 'utf8'))).toThrow('not bound');
  const nodes = new Set(template.nodes.map(node => node.nodeId));
  const recipes = parse(readFileSync(join(dir, 'recipes.yaml'), 'utf8'));
  const bindings = JSON.parse(readFileSync(join(dir, 'node-command-bindings.json'), 'utf8'));
  for (const node of template.nodes.filter(node => /^(cmd|approval):/.test(node.recipe))) {
    const binding = bindings[`desktop-feed-publish:${node.nodeId}`];
    expect(binding.recipe).toBe(node.recipe);
    expect(binding.command).toBe(recipes[node.recipe.split(':')[1]!].command);
  }
  for (const edge of template.edges) {
    expect(nodes.has(edge.from)).toBe(true);
    for (const target of Object.values(edge.map ?? {})) expect(nodes.has(target)).toBe(true);
  }
  const route = template.nodes.find(node => node.nodeId === 'route')!;
  const edge = template.edges.find(edge => edge.from === 'route')!;
  const dev = fixture();
  const rollback = planFeedPublish(dev.root, policy, { pointer: {
    ...dev.pointer, channels: { dev: { version: '1.0.0-dev.10' } },
  } });
  expect(rollback.rollback).toBe(true);
  const stable = planFeedPublish(fixture({ channel: 'stable', version: '1.0.0' }).root, policy);
  for (const [plan, destination] of [
    [{ eligible: true, ...rollback }, 'desktop-feed-approval'],
    [{ eligible: true, ...stable }, 'desktop-feed-approval'],
    [{ eligible: true, ...planFeedPublish(dev.root, policy) }, 'upload'],
    [{ eligible: false }, 'autopsy'],
  ] as const) {
    const result = await executeDecisionNodeStep({ spec: route.decision!, graphInput: {}, outputs: { plan }, visits: {} });
    expect(edge.map?.[JSON.parse(result.output).choice]).toBe(destination);
  }
});

test('bound graph commands require approval, then upload and verify using fake ports', async () => {
  const { root, folder } = fixture({ channel: 'stable', version: '1.0.0' });
  const objects = new Map<string, Buffer>();
  const commands: string[][] = [];
  const contextPath = join(root, 'graph-context.json');
  const outputs: Record<string, Record<string, unknown>> = {};
  const step = (env: NodeJS.ProcessEnv, finish: NonNullable<Parameters<typeof runDesktopFeedGraphNode>[0]>['finish']) =>
    runDesktopFeedGraphNode({
      env, finish,
      run: (command, args) => {
        expect(command).toBe('gcloud');
        expect(args.slice(0, 2)).toEqual(['storage', 'cp']);
        commands.push(args);
        const destination = args.at(-1)!.slice(policy.bucket.length + 1);
        objects.set(destination, readFileSync(args.at(-2)!));
        return { status: 0, stdout: '', stderr: '' };
      },
      fetchFeed: async (url, init) => {
        const object = policy.feed_prefix + url.href.slice(policy.public_feed_base.length);
        const content = objects.get(object);
        if (!content) return new Response(null, { status: 404 });
        if (new Headers(init?.headers).get('if-none-match') === etag) return new Response(null, { status: 304 });
        return new Response(new Uint8Array(content), { headers: { etag, 'x-goog-generation': '1' } });
      },
    });
  const simulate = async (nodeId: string) => {
    writeFileSync(contextPath, JSON.stringify({ graphId: 'desktop-feed-publish', nodeId, input: { stagedDir: root }, outputs }));
    return step({ NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath }, (_node, _version, result) => {
      outputs[nodeId] = result;
      return result.outcome === 'ok' ? 0 : 1;
    });
  };
  expect(await simulate('plan')).toBe(0);
  outputs.route = { choice: 'rollback-approval' };
  expect(await simulate('upload')).toBe(1);
  expect(await simulate('autopsy')).toBe(0);
  expect(outputs.autopsy?.failureClass).toBe('approval-required');
  expect(commands).toHaveLength(0);

  const graphPath = join(import.meta.dir, '../../graphs/release/desktop-feed-publish.yaml');
  const options: Parameters<typeof runGraph>[1] = {
    input: { stagedDir: root }, quiet: true, routeGraphEvents: false,
    deps: { root, runBash: async (body, opts) => {
      expect(body).toContain('desktop-feed-publish.ts');
      let stdout = '';
      const exitCode = await step(opts.env ?? { NODE_ENV: 'test' }, (_node, _version, result) => {
        stdout = JSON.stringify(result);
        return result.outcome === 'ok' ? 0 : 1;
      });
      return { exitCode, stdout, stderr: '' };
    } },
  };
  const waiting = await runGraph(graphPath, options);
  expect(waiting.status).toBe('awaiting-approval');
  expect(waiting.pending?.nodeId).toBe('desktop-feed-approval');
  expect(commands).toHaveLength(0);
  decideGraphApproval(waiting.graphId, waiting.runId, 'approved', 'test-operator', root);
  const done = await runGraph(graphPath, { ...options, resumeRunId: waiting.runId });
  expect(done.status).toBe('done');
  expect([...objects.keys()].at(-1)).toBe(policy.feed_prefix + 'pointer.json');
  expect(commands.at(-1)).toContain('--if-generation-match=0');
  expect(objects.has(policy.feed_prefix + folder + zip + '.blockmap')).toBe(true);
});

test('rejects a manifest whose sha512 does not match the staged artifact', () => {
  const { root, ymlPath } = fixture();
  writeFileSync(join(root, ymlPath), `version: 1.0.0-dev.4\npath: ${zip}\nsha512: ${Buffer.alloc(64).toString('base64')}\n`);
  expect(() => planFeedPublish(root, policy)).toThrow('artifact-digest-mismatch');
});

// DESKTOP-FEED-UPLOAD-SA — every gcloud call names its caller account and the feed service account.
const SA = 'feed-publisher@example-proj.iam.gserviceaccount.com';
const CALLER = 'operator@example.com';
const names = policy.upload_identity!;

test('upload identity reads ledger config, lets env override, and builds the gcloud principal flags', () => {
  const config: Record<string, string> = { [names.service_account_config]: SA, [names.account_config]: CALLER };
  const fromConfig = resolveUploadIdentity(policy, {}, path => config[path]);
  expect(fromConfig.source).toEqual({ account: 'config', serviceAccount: 'config' });
  expect(fromConfig.warnings).toEqual([]);
  expect(gcloudIdentityArgs(fromConfig)).toEqual([`--account=${CALLER}`, `--impersonate-service-account=${SA}`]);
  const other = 'other-publisher@example-proj.iam.gserviceaccount.com';
  const fromEnv = resolveUploadIdentity(policy, { [names.service_account_env]: other }, path => config[path]);
  expect(fromEnv.serviceAccount).toBe(other);
  expect(fromEnv.source).toEqual({ account: 'config', serviceAccount: 'env' });
  expect(() => resolveUploadIdentity(policy, {}, () => 'not-an-email')).toThrow('invalid-upload-identity');
});

test('the operating account goes before the config account, an env override before both', () => {
  const home = mkdtempSync(join(tmpdir(), 'desktop-feed-home-')), own = names.automation!, robot = 'sim-operations@example-proj.iam.gserviceaccount.com';
  roots.push(home);
  const file = join(home, 'seats', own.file), folder = join(home, '.config/sim-ops');
  const env = { HOME: home, ELANOUS_SEAT_STATE: join(home, 'seats') };
  const who = (over = {}) => resolveUploadIdentity(policy, { ...env, ...over }, path => path === names.account_config ? CALLER : SA);
  expect(who()).toMatchObject({ account: CALLER, source: { account: 'config' }, warnings: [expect.stringContaining('cannot be read')] });
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${own.account_key}=${robot}\n${own.folder_key}=.config/sim-ops  # under HOME\n`);
  expect(who().warnings).toEqual([expect.stringContaining('is not here')]);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'credentials.db'), '');
  const own1 = who();
  expect(gcloudIdentityArgs(own1)).toEqual([`--account=${robot}`, `--impersonate-service-account=${SA}`]);
  expect([own1.source.account, own1.env?.CLOUDSDK_CONFIG, own1.warnings.length]).toEqual(['automation', folder, 0]);
  expect(who({ [names.account_env]: 'other@example.com' })).toMatchObject({ account: 'other@example.com', source: { account: 'env' }, warnings: [] });
  writeFileSync(file, `${own.account_key}=not-an-account\n`);
  expect(who().warnings).toEqual([expect.stringContaining('names no operating account')]);
});

test('upload identity reads a dotted config path from the config file', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-feed-config-'));
  roots.push(root);
  const file = join(root, 'config.json');
  writeFileSync(file, JSON.stringify({ release: { desktopFeed: { uploadServiceAccount: SA } } }));
  expect(readConfigPath('release.desktopFeed.uploadServiceAccount', file)).toBe(SA);
  expect(readConfigPath('release.desktopFeed.uploadAccount', file)).toBeUndefined();
  expect(readConfigPath('release.desktopFeed', join(root, 'missing.json'))).toBeUndefined();
});

test('without identity values gcloud keeps the active account and the fallback is reported, not silent', async () => {
  const identity = resolveUploadIdentity(policy, {}, () => undefined);
  expect(gcloudIdentityArgs(identity)).toEqual([]);
  expect(identity.warnings).toHaveLength(2);
  const lines: string[] = [];
  reportUploadIdentity(identity, line => lines.push(line));
  expect(lines.join('')).toContain(names.service_account_config);
  const { root } = fixture();
  const plan = planFeedPublish(root, policy);
  const calls: string[][] = [];
  await gcloudUpload(policy, plan.uploads[0]!, (_cmd, args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; }, identity);
  expect(calls[0]!.some(arg => arg.startsWith('--account') || arg.startsWith('--impersonate'))).toBe(false);
  const missing = resolveUploadIdentity({ ...policy, upload_identity: undefined }, {}, () => SA);
  expect(missing.warnings[0]).toContain('upload_identity is missing');
});

test('immutable retry check uses the same principal as the upload', async () => {
  const { root } = fixture();
  const plan = planFeedPublish(root, policy);
  const identity = resolveUploadIdentity(policy, { [names.service_account_env]: SA, [names.account_env]: CALLER }, () => undefined);
  const calls: string[][] = [];
  await expect(gcloudUpload(policy, plan.uploads[0]!, (_cmd, args) => {
    calls.push(args);
    return args[1] === 'cp' ? { status: 1, stdout: '', stderr: 'precondition' }
      : { status: 0, stdout: JSON.stringify({ md5_hash: 'other', cache_control: plan.uploads[0]!.cacheControl }), stderr: '' };
  }, identity)).rejects.toThrow('immutable-object-conflict');
  expect(calls.map(args => args.slice(0, 2).join(' '))).toEqual(['storage cp', 'storage objects']);
  for (const args of calls) {
    expect(args).toContain(`--account=${CALLER}`);
    expect(args).toContain(`--impersonate-service-account=${SA}`);
  }
});

test('scene: graph plan receipt carries the principal and the upload runs as the feed service account', async () => {
  const { root } = fixture();
  const objects = new Map<string, Buffer>();
  const commands: string[][] = [];
  const contextPath = join(root, 'graph-context.json');
  const outputs: Record<string, Record<string, unknown>> = {};
  const env = { NODE_ENV: 'test' as const, [names.service_account_env]: SA, [names.account_env]: CALLER };
  const simulate = async (nodeId: string) => {
    writeFileSync(contextPath, JSON.stringify({ graphId: 'desktop-feed-publish', nodeId, input: { stagedDir: root }, outputs }));
    return runDesktopFeedGraphNode({
      env: { ...env, NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath },
      finish: (_node, _version, result) => { outputs[nodeId] = result; return result.outcome === 'ok' ? 0 : 1; },
      run: (command, args) => {
        expect(command).toBe('gcloud');
        commands.push(args);
        objects.set(args.at(-1)!.slice(policy.bucket.length + 1), readFileSync(args.at(-2)!));
        return { status: 0, stdout: '', stderr: '' };
      },
      fetchFeed: async () => new Response(null, { status: 404 }),
    });
  };
  expect(await simulate('plan')).toBe(0);
  expect(outputs.plan?.uploadArgs).toEqual([`--account=${CALLER}`, `--impersonate-service-account=${SA}`]);
  expect(outputs.plan?.identityWarnings).toEqual([]);
  outputs.route = { choice: 'publish' };
  expect(await simulate('upload')).toBe(0);
  expect(commands.length).toBeGreaterThan(0);
  for (const args of commands) expect(args.slice(2, 4)).toEqual([`--account=${CALLER}`, `--impersonate-service-account=${SA}`]);
  expect([...objects.keys()].at(-1)).toBe(policy.feed_prefix + 'pointer.json');

  // A principal change between plan and upload is a different plan.
  commands.length = 0;
  env[names.service_account_env] = 'other-publisher@example-proj.iam.gserviceaccount.com';
  expect(await simulate('upload')).toBe(1);
  expect(outputs.upload?.failureClass).toBe('plan-changed');
  expect(commands).toHaveLength(0);
});

// desktop/GOAL-DESKTOP-UPDATE-PUSH-HINT-C-PROOF
const version = '0.4.21';
const source = join(import.meta.dir, '../../docs/desktop-notes/0.4.21.json');
const notes = JSON.parse(readFileSync(source, 'utf8'));

test('no notes preserves the complete feed plan and makes no index request', async () => {
  const { root, pointer, folder, ymlPath } = fixture({ version });
  const repo = join(root, 'empty');
  let requests = 0;
  const live = await readLiveNotesIndex(root, policy, async () => { requests++; return new Response(); }, repo);
  const plan = planFeedPublish(root, policy, undefined, {}, 'elanous', live, repo);
  expect(requests).toBe(0);
  const cacheControl = policy.cache_control.metadata;
  expect(plan).toEqual({
    pointer, stable: false, rollback: false, manifests: [{ version, path: ymlPath, zip }],
    notesErrors: [expect.stringContaining(`${version} has no update text`)],
    uploads: [
      ...[zip, zip + '.blockmap'].flatMap(name =>
        [policy.releases_prefix + version + '/', policy.feed_prefix + folder].map(prefix => ({
          file: join(root, folder, name), object: prefix + name, cacheControl: policy.cache_control.artifact, immutable: true,
        }))),
      { file: join(root, ymlPath), object: policy.feed_prefix + ymlPath, cacheControl },
      { file: join(root, 'pointer.json'), object: policy.feed_prefix + 'pointer.json', cacheControl, generation: '0' },
    ],
  });
});

test.each([null, '42x'])('notes index with generation %p skips notes and preserves pointer delivery', async generation => {
  const { root } = fixture({ version });
  stageUserNotes(source, root);
  const headers = new Headers();
  if (generation !== null) headers.set('x-goog-generation', generation);
  const live = await readLiveNotesIndex(root, policy, async () => Response.json({ v: 1, versions: [] }, { headers }));
  const plan = planFeedPublish(root, policy, undefined, {}, 'elanous', live);
  expect(plan.notesErrors).toEqual(['The CDN notes index has no GCS generation']);
  const written: string[] = [];
  await executeFeedPublish(plan, async item => { written.push(item.object); });
  expect(written.some(path => path.includes('/notes/'))).toBe(false);
  expect(written.at(-1)).toBe(policy.feed_prefix + 'pointer.json');
});

test('staged notes merge live history, dedupe, cap and upload before pointer', async () => {
  const { root } = fixture({ version });
  const file = stageUserNotes(source, root);
  const older = { version: '0.4.20', date: notes.date };
  const live = await readLiveNotesIndex(root, policy, async url => {
    expect(url.href).toBe(policy.public_feed_base + 'notes/index.json');
    return Response.json({ v: 1, versions: [
      older, { version, date: '2026-01-01' }, older,
      ...Array.from({ length: 51 }, (_, i) => ({ version: '0.3.' + i, date: '2026-01-01' })),
    ] }, { headers: { 'x-goog-generation': '42' } });
  });
  const plan = planFeedPublish(root, policy, undefined, {}, 'elanous', live);
  const cacheControl = policy.cache_control.metadata;
  expect(plan.uploads.slice(-3, -1)).toEqual([
    { file, object: policy.feed_prefix + 'notes/0.4.21.json', cacheControl, notes: true },
    { file: join(root, 'notes/index.json'), object: policy.feed_prefix + 'notes/index.json',
      cacheControl, notes: true, generation: '42' },
  ]);
  const index = JSON.parse(readFileSync(plan.uploads.at(-2)!.file, 'utf8'));
  expect(index.v).toBe(1);
  expect(index.versions).toHaveLength(50);
  expect(index.versions.slice(0, 3)).toEqual([{ version, date: notes.date }, older, { version: '0.3.50', date: '2026-01-01' }]);
  const written: string[] = [];
  await executeFeedPublish(plan, async item => {
    if (item.file === file) throw new Error('copy failed');
    written.push(item.object);
  });
  expect(written).not.toContain(policy.feed_prefix + 'notes/index.json');
  expect(written.at(-1)).toBe(policy.feed_prefix + 'pointer.json');
  expect(plan.notesErrors?.[0]).toContain('upload failed');
});

test('invalid staged PR reference skips both uploads with a receipt and identical release plan', () => {
  const { root } = fixture({ version });
  const repo = join(root, 'empty');
  const { notesErrors: none, ...before } = planFeedPublish(root, policy, undefined, {}, 'elanous', undefined, repo);
  expect(none).toEqual(['0.4.21 has no update text (docs/desktop-notes/0.4.21.json): the update dialog of earlier releases stays without it']);
  const file = stageUserNotes(source, root);
  writeFileSync(file, JSON.stringify({ ...notes, items: [{ en: 'Fixed #48123', ko: '수정' }] }));
  const { notesErrors, ...after } = planFeedPublish(root, policy, undefined, {}, 'elanous', undefined, repo);
  expect(notesErrors).toEqual(['0.4.21 skipped: items[0].en contains an internal reference']);
  expect(after).toEqual(before);
  expect(() => stageUserNotes(file, root)).toThrow('internal reference');
});

test('user notes reject private identifiers, bad dates, extra fields and malformed translations', () => {
  for (const en of ['ABC-DEF', 'deadbee', 'a.internal', 'tailnet', 'a.ts.net', ' ', 'a'.repeat(201)])
    expect(validateUserNotes({ ...notes, summary: { en, ko: '내용' } }).ok).toBe(false);
  for (const change of [{ date: '2026-02-30' }, { critical: 1 }, { extra: '#123' }, { highlights: [] },
    { highlights: Array(6).fill(notes.summary) }, { items: Array(31).fill(notes.summary) }, { items: [{ en: 'Hi' }] },
    { items: [{ en: 'a'.repeat(161), ko: '내용' }] }])
    expect(validateUserNotes({ ...notes, ...change }).ok).toBe(false);
});

test('graph backfills both checkout notes on an empty index and survives an index outage', async () => {
  const { root } = fixture({ version });
  const contextPath = join(root, 'context.json');
  const outputs: Record<string, Record<string, unknown>> = { route: { choice: 'publish' } };
  const objects: string[] = [];
  let status = 404;
  async function visit(nodeId: string) {
    writeFileSync(contextPath, JSON.stringify({ graphId: 'desktop-feed-publish', nodeId, input: { stagedDir: root }, outputs }));
    return runDesktopFeedGraphNode({
      env: { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath, [names.service_account_env]: SA },
      fetchFeed: async url => new Response(null, { status: url.pathname.endsWith('index.json') ? status : 404 }),
      finish: (_, __, result) => { outputs[nodeId] = result; return result.outcome === 'ok' ? 0 : 1; },
      run: (_, args) => { objects.push(args.at(-1)!); return { status: 0, stdout: '', stderr: '' }; },
    });
  }
  expect(await visit('plan')).toBe(0);
  expect(await visit('upload')).toBe(0);
  const prefix = policy.bucket + '/' + policy.feed_prefix;
  expect(objects.filter(path => path.includes('/notes/'))).toEqual([
    prefix + 'notes/0.4.21.json', prefix + 'notes/0.4.20.json', prefix + 'notes/index.json',
  ]);
  expect(JSON.parse(readFileSync(join(root, 'notes/index.json'), 'utf8'))).toEqual({
    v: 1, versions: [{ version, date: '2026-12-20' }, { version: '0.4.20', date: '2026-12-20' }],
  });
  for (const v of ['0.4.20', version]) {
    const staged = JSON.parse(readFileSync(join(root, 'notes', v + '.json'), 'utf8'));
    expect(validateUserNotes(staged).ok).toBe(true);
    expect(staged).toEqual(JSON.parse(readFileSync(join(import.meta.dir, '../../docs/desktop-notes', v + '.json'), 'utf8')));
  }
  objects.length = 0;
  status = 503;
  expect(await visit('upload')).toBe(0);
  expect(outputs.upload?.notesErrors).toEqual(['Cannot read live notes index']);
  expect(objects.some(path => path.includes('/notes/'))).toBe(false);
  expect(objects.at(-1)).toEndWith('/pointer.json');
});

test('detached checkout survives cleanup, skips invalid, indexed and future notes, and caps backfill', () => {
  const { root } = fixture({ version });
  const tree = join(root, 'checkout');
  const dir = join(tree, 'docs/desktop-notes');
  mkdirSync(dir, { recursive: true });
  for (const v of ['0.4.9', '0.4.10', '0.4.19', '0.4.20', version, '0.4.22']) {
    const summary = v === '0.4.20' ? { en: 'Fixed #123', ko: '수정' } : notes.summary;
    writeFileSync(join(dir, v + '.json'), JSON.stringify({ ...notes, version: v, summary }));
  }
  expect(preserveBuildNotes(tree, root)).toEqual([]);
  rmSync(tree, { recursive: true });
  const limited = { ...policy, notes: { ...policy.notes, publish_index_limit: 2 } };
  const live = { versions: [{ version: '0.4.19', date: notes.date }], generation: '12' };
  const plan = planFeedPublish(root, limited, undefined, {}, 'elanous', live, join(root, 'desktop-notes'));
  expect(plan.notesErrors).toEqual(['0.4.20 skipped: summary.en contains an internal reference']);
  expect(plan.uploads.filter(u => u.notes).map(u => u.object)).toEqual([
    policy.feed_prefix + 'notes/0.4.21.json', policy.feed_prefix + 'notes/0.4.10.json', policy.feed_prefix + 'notes/index.json',
  ]);
  expect(plan.uploads.at(-1)?.object).toBe(policy.feed_prefix + 'pointer.json');
});
