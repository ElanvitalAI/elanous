import { createHash, Hash } from 'node:crypto';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { defaultCapabilityRegistryForGraph } from './plugin-graph-providers.js';
import { emptyGraphCapabilityRegistry } from './capabilities.js';
import { createDashboardGraphRouteDispatcher, dispatchVerifiedDashboardGraph } from '../dashboard/plugin-route-adapter.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { handleDecisions } from '../nexus/api/decisions-route.js';

const dirs: string[] = [];
const originalState = process.env.ELANOUS_STATE_DIR;
afterEach(() => {
  if (originalState === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = originalState;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const owner = { surface: 'tui' as const, verifiedOwner: { id: 'member-registry-fixture' } };
const modulePath = 'src/graph-runner/capability-providers/absorb-member-registry.ts';

function fixture(approval = false) {
  const root = mkdtempSync(join(tmpdir(), 'tui-declared-registry-'));
  dirs.push(root);
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  const plugin = join(root, 'state', 'plugins', 'local', 'fixture-provider', '1.0.0');
  mkdirSync(join(root, 'state', 'plugins'), { recursive: true });
  writeFileSync(join(root, 'state', 'plugins', 'installed.json'), JSON.stringify([{ name: 'fixture-provider', version: '1.0.0', market: 'local' }]));
  mkdirSync(join(plugin, 'graph'), { recursive: true });
  const graph = join(plugin, 'graph', 'read.yaml');
  let source = readFileSync(resolve(import.meta.dir, '../../plugins/absorb/graph/absorb-suggest-list.yaml'), 'utf8');
  if (approval) source = source.replace('entry: list', 'entry: approval')
    .replace('nodes:\n', 'nodes:\n  - id: approval\n    type: hitl\n    hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] }\n')
    .replace('edges:\n', 'edges:\n  - { from: approval, on: outcome, map: { approved: list, rejected: failed } }\n');
  writeFileSync(graph, source);
  writeFileSync(join(plugin, 'plugin.ts'), 'export default {}');
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({
    id: 'fixture-provider', name: 'fixture-provider', version: '1.0.0', main: './plugin.ts',
    extensions: { 'ai.elanous': { graphs: ['graph/read.yaml'], capabilities: ['store'],
      graphManifests: { 'absorb-suggest-list': { purpose: 'Read member suggestions', allow: { recipes: [] }, hitl: approval ? ['approval'] : [] } },
      graphProviders: {
      'graph/read.yaml': { module: modulePath, factory: 'createAbsorbReadMemberRegistry' },
    } } },
  }));
  return { root, plugin, graph };
}

test('TUI verified dispatch loads the manifest production store provider instead of unprovided', async () => {
  const box = fixture();
  const result = await dispatchVerifiedDashboardGraph(box.graph, {}, owner, { deps: { root: join(box.root, 'runs') } });
  expect(result.status).toBe('done');
  expect(result.path).toEqual(['list', 'done']);
  const explicit = await dispatchVerifiedDashboardGraph(box.graph, {}, owner, {
    deps: { root: join(box.root, 'explicit-runs'), capabilityProviders: emptyGraphCapabilityRegistry() },
  });
  expect(explicit.status).toBe('failed');
  expect(explicit.nodes.some(node => node.error === 'unprovided')).toBe(true);
});

test('a verified TUI approval resume retains the declared production registry', async () => {
  const box = fixture(true);
  let approvals = 0;
  const dispatch = createDashboardGraphRouteDispatcher({ deps: { root: join(box.root, 'runs') } }, async () => {
    approvals += 1;
    return true;
  });
  const result = await dispatch('fixture', 'absorb-suggest-list', box.graph, {}, owner);
  expect(result.status).toBe('done');
  expect(result.path).toEqual(['approval', 'list', 'done']);
  expect(approvals).toBe(1);
  const root = join(box.root, 'runs');
  const response = await handleDecisions(new Request('http://local/v1/decisions?status=decided'), {
    ledger: new DecisionLedger({ stateDir: join(root, 'decisions') }), historyRoot: root,
    authorize: () => true, ownerProof: () => true, federation: true,
  });
  expect(response.status).toBe(200);
  const body = await response.json() as { answers: Array<{ kind: string; outcome: string; via?: string; device: string | null; at: string }> };
  expect(body.answers.map(row => [row.kind, row.outcome, row.via, row.device])).toEqual([['approval', 'approved', 'tui', null]]);
  expect(Number.isFinite(Date.parse(body.answers[0]!.at))).toBe(true);
});

test('missing owner is rejected before touching a missing graph or loading a provider', async () => {
  const box = fixture();
  await expect(dispatchVerifiedDashboardGraph(join(box.root, 'missing.yaml'), {}, undefined,
    { deps: { root: join(box.root, 'runs') } })).rejects.toMatchObject({ code: 'VERIFIED_OWNER_REQUIRED' });
  expect(existsSync(join(box.root, 'runs'))).toBe(false);
});

test('declared build factory receives the graph root and module confinement remains enforced', async () => {
  const box = fixture();
  const graphRoot = join(box.root, 'graph-root');
  writeFileSync(join(box.plugin, 'plugin.json'), JSON.stringify({
    id: 'fixture-provider', name: 'fixture-provider', version: '1.0.0', main: './plugin.ts',
    extensions: { 'ai.elanous': { graphs: ['graph/read.yaml'], graphProviders: {
      'graph/read.yaml': { module: modulePath, factory: 'createAbsorbBuildGraphRootRegistry', withGraphRoot: true },
    } } },
  }));
  const registry = await defaultCapabilityRegistryForGraph(box.graph, graphRoot);
  expect(registry.contracts['app.publish@1']).toBeDefined();
  expect(registry.contracts['app-publish.source@1']).toBeDefined();
  expect(existsSync(join(graphRoot, 'nexus', 'member-events'))).toBe(true);
  writeFileSync(join(box.plugin, 'plugin.json'), JSON.stringify({
    id: 'fixture-provider', name: 'fixture-provider', version: '1.0.0', main: './plugin.ts',
    extensions: { 'ai.elanous': { graphs: ['graph/read.yaml'], graphProviders: {
      'graph/read.yaml': { module: 'src/nexus/paths.ts', factory: 'nexusRootDir' },
    } } },
  }));
  await expect(defaultCapabilityRegistryForGraph(box.graph, graphRoot)).rejects.toThrow('shared graph runner');
});

test('a declared provider digest is checked before evaluating its module', async () => {
  const box = fixture();
  const manifestPath = join(box.plugin, 'plugin.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.extensions['ai.elanous'].graphProviders['graph/read.yaml'].sha256 = '0'.repeat(64);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await expect(defaultCapabilityRegistryForGraph(box.graph)).rejects.toThrow('provider digest mismatch');
});

test('a matching provider digest preserves both member store providers', async () => {
  const box = fixture();
  const manifestPath = join(box.plugin, 'plugin.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.extensions['ai.elanous'].graphProviders['graph/read.yaml'].sha256 =
    createHash('sha256').update(readFileSync(resolve(import.meta.dir, '../..', modulePath))).digest('hex');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const registry = await defaultCapabilityRegistryForGraph(box.graph);
  expect(registry.providers.map(provider => provider.id).sort()).toEqual([
    'nexus-member-graph-store-read',
    'nexus-member-graph-store-write',
  ]);
});

test('reloading a provider after updating its file and manifest digest executes the new module', async () => {
  const box = fixture();
  const providerDir = mkdtempSync(join(import.meta.dir, '.tmp-provider-'));
  dirs.push(providerDir);
  const providerFile = join(providerDir, 'provider.ts');
  const relativeModule = relative(resolve(import.meta.dir, '../..'), providerFile).split(sep).join('/');
  const manifestPath = join(box.plugin, 'plugin.json');
  const marker = join(box.plugin, 'evaluated');
  const writeProvider = (providerId: string) => {
    const source = `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(providerId)});
export function createTestRegistry() {
  return { contracts: {}, providers: [{ id: ${JSON.stringify(providerId)}, provides: [], register() {} }] };
}\n`;
    writeFileSync(providerFile, source);
    const sha256 = createHash('sha256').update(readFileSync(providerFile)).digest('hex');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.extensions['ai.elanous'].graphProviders['graph/read.yaml'] = {
      module: relativeModule,
      factory: 'createTestRegistry',
      sha256,
    };
    writeFileSync(manifestPath, JSON.stringify(manifest));
  };

  writeProvider('rejected');
  for (const sha256 of ['invalid', '0'.repeat(64)]) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.extensions['ai.elanous'].graphProviders['graph/read.yaml'].sha256 = sha256;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await expect(defaultCapabilityRegistryForGraph(box.graph)).rejects.toThrow('provider digest mismatch');
    expect(existsSync(marker)).toBe(false);
  }

  writeProvider('provider-v1');
  const first = await defaultCapabilityRegistryForGraph(box.graph);
  expect(first.providers.map(provider => provider.id)).toEqual(['provider-v1']);

  await defaultCapabilityRegistryForGraph(box.graph);
  expect(readFileSync(marker, 'utf8')).toBe('provider-v1');

  writeProvider('provider-v2');
  const hashing: { digest(encoding: 'hex'): string } = Hash.prototype;
  const digest = hashing.digest;
  const swap = spyOn(hashing, 'digest').mockImplementationOnce(function (this: Hash) {
    const result = digest.call(this, 'hex');
    writeFileSync(providerFile, 'throw new Error("evaluated unverified replacement")');
    return result;
  });
  try {
    const second = await defaultCapabilityRegistryForGraph(box.graph);
    expect(swap).toHaveBeenCalled();
    expect(second.providers.map(provider => provider.id)).toEqual(['provider-v2']);
  } finally {
    swap.mockRestore();
  }
});

test('loads a .tsx provider containing JSX when digest is declared', async () => {
  const box = fixture();
  const providerDir = mkdtempSync(join(import.meta.dir, '.tmp-provider-tsx-'));
  dirs.push(providerDir);
  const providerFile = join(providerDir, 'provider.tsx');
  const source = `/** @jsxRuntime classic */
/** @jsx h */
const h = (tag: string, props: Record<string, unknown> | null) => ({ tag, props });
const view = <div data-ok="1" />;
export function createTestRegistry() {
  return { contracts: {}, providers: [{ id: view.tag === 'div' ? 'tsx-provider' : 'bad', provides: [], register() {} }] };
}
`;
  writeFileSync(providerFile, source);
  const sha256 = createHash('sha256').update(readFileSync(providerFile)).digest('hex');
  const manifestPath = join(box.plugin, 'plugin.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.extensions['ai.elanous'].graphProviders['graph/read.yaml'] = {
    module: relative(resolve(import.meta.dir, '../..'), providerFile).split(sep).join('/'),
    factory: 'createTestRegistry',
    sha256,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const registry = await defaultCapabilityRegistryForGraph(box.graph);
  expect(registry.providers.map(provider => provider.id)).toEqual(['tsx-provider']);
});

test('the same JSX .tsx provider loads identically with and without a declared digest', async () => {
  const providerDir = mkdtempSync(join(import.meta.dir, '.tmp-provider-tsx-same-'));
  dirs.push(providerDir);
  const providerFile = join(providerDir, 'provider.tsx');
  writeFileSync(providerFile, `/** @jsxRuntime classic */
/** @jsx h */
const h = (tag: string, props: Record<string, unknown> | null) => ({ tag, props });
const view = <section data-kind="jsx" />;
export function createTestRegistry() {
  return { contracts: {}, providers: [{ id: 'tsx-' + view.tag + '-' + String(view.props?.['data-kind']), provides: [], register() {} }] };
}
`);
  const sha256 = createHash('sha256').update(readFileSync(providerFile)).digest('hex');
  const module = relative(resolve(import.meta.dir, '../..'), providerFile).split(sep).join('/');
  const load = async (digest: string | undefined) => {
    const box = fixture();
    const manifestPath = join(box.plugin, 'plugin.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.extensions['ai.elanous'].graphProviders['graph/read.yaml'] = digest === undefined
      ? { module, factory: 'createTestRegistry' }
      : { module, factory: 'createTestRegistry', sha256: digest };
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const registry = await defaultCapabilityRegistryForGraph(box.graph);
    return registry.providers.map(provider => provider.id);
  };
  const withoutDigest = await load(undefined);
  const withDigest = await load(sha256);
  expect(withoutDigest).toEqual(['tsx-section-jsx']);
  expect(withDigest).toEqual(withoutDigest);
});
