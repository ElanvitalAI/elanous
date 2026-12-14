import { afterEach, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateIndexKeyPair, validateMarketplaceIndex, verifyIndex } from '../../market/signed-index.js';
import { bundleInstalledWizardPlugin } from './market-bundle.js';
import { makePlugin } from './plugin-maker.js';
import { listInstalledPlugins } from '../install/plugin-install.js';

const roots: string[] = [];
const priorState = process.env.ELANOUS_STATE_DIR;
const priorRedactions = process.env.ELANOUS_EXPORT_REDACTIONS;
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'wizard-market-'));
  roots.push(root);
  process.env.ELANOUS_STATE_DIR = root;
  const redactions = join(root, 'private.tsv');
  writeFileSync(redactions, '# empty local redaction table\n');
  process.env.ELANOUS_EXPORT_REDACTIONS = redactions;
  const plugin = join(root, 'plugin');
  mkdirSync(plugin);
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ name: 'demo-plugin', version: '0.1.0', description: 'Demo',
    extensions: { 'ai.elanous': { capabilities: ['fs:workdir'], connectors: [{ id: 'weather', fields: [{ name: 'API_KEY', secret: true }] }] } } }));
  writeFileSync(join(plugin, 'README.md'), '# Demo plugin\n');
  return { root, plugin, output: join(root, 'review-bundle') };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = priorState;
  if (priorRedactions === undefined) delete process.env.ELANOUS_EXPORT_REDACTIONS;
  else process.env.ELANOUS_EXPORT_REDACTIONS = priorRedactions;
});

test('fake installed plugin produces official market index and artifact path without publishing', () => {
  const { root, plugin, output } = fixture();
  const published = spyOn(globalThis, 'fetch');
  try {
    const result = bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json'));
    expect(result).toEqual({ path: output, artifact: join(output, 'demo-plugin-0.1.0.tgz'), signature: 'signing-required' });
    expect(readdirSync(output).sort()).toEqual(['demo-plugin-0.1.0.tgz', 'marketplace.json']);
    const index = JSON.parse(readFileSync(join(output, 'marketplace.json'), 'utf8'));
    expect(validateMarketplaceIndex(index)).toBeNull();
    expect(index.plugins[0]['ai.elanous'].connectors[0].userConfig).toEqual([{ key: 'API_KEY', label: 'API_KEY', secret: true }]);
    expect(index.plugins[0].artifact.sha256).toBe(createHash('sha256').update(readFileSync(result.artifact)).digest('hex'));
    const tar = Bun.spawnSync(['tar', '-tzf', result.artifact]);
    expect(tar.exitCode).toBe(0);
    expect(tar.stdout.toString().split('\n')).toContain('plugin.json');
    expect(published).toHaveBeenCalledTimes(0);
  } finally { published.mockRestore(); }
});

test('configured key signs the exact official index bytes; no key material is bundled', () => {
  const { root, plugin, output } = fixture();
  const key = generateIndexKeyPair();
  const config = join(root, 'config.json');
  writeFileSync(config, JSON.stringify({ market: { signing: { keyId: key.keyId, privateKey: key.privateKeyPem } } }));
  const result = bundleInstalledWizardPlugin(plugin, output, config);
  expect(result.signature).toBe('signed');
  const checked = verifyIndex({ marketplaceBytes: readFileSync(join(output, 'marketplace.json')),
    signatureText: readFileSync(join(output, 'index.sig'), 'utf8'), trustedKeys: [key] });
  expect(checked.ok).toBe(true);
  expect(readFileSync(join(output, 'marketplace.json'), 'utf8')).not.toContain(key.privateKeyPem);
});

test('run state inside the installed plugin is excluded from the archive and market index', () => {
  const { plugin, output, root } = fixture();
  writeFileSync(join(root, 'private.tsv'), 'owner-private-9087\t[redacted]\n');
  const runDir = join(plugin, '.elanous-local', 'graph-runs', 'demo-plugin');
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'run-1.json'), 'owner-private-9087\n');
  const nestedState = join(plugin, 'graphs', '.elanous-local');
  mkdirSync(nestedState, { recursive: true });
  writeFileSync(join(nestedState, 'output.json'), 'private source/' + 'pilot/ output\n');
  const directRuns = join(plugin, 'graph-runs');
  mkdirSync(directRuns);
  writeFileSync(join(directRuns, 'run-2.json'), 'private source/' + 'pilot/ input\n');
  const testState = join(plugin, '.elanous-test');
  mkdirSync(testState);
  writeFileSync(join(testState, 'session.json'), 'private source/' + 'pilot/ test\n');
  writeFileSync(join(plugin, 'graphs', 'demo.yaml'), 'graph_id: demo-plugin\n');

  const result = bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json'));
  const archive = Bun.spawnSync(['tar', '-tzf', result.artifact]);
  expect(archive.exitCode).toBe(0);
  const entries = archive.stdout.toString().trim().split('\n');
  expect(entries).toContain('README.md');
  expect(entries).toContain('graphs/demo.yaml');
  for (const runtimeDir of ['.elanous-local', '.elanous-test', 'graph-runs']) {
    expect(entries.some(entry => entry.split('/').includes(runtimeDir))).toBe(false);
    expect(readFileSync(join(output, 'marketplace.json'), 'utf8')).not.toContain(runtimeDir);
  }
});

test('public-export leak markers refuse a private-looking string before creating any bundle', () => {
  const { plugin, output, root } = fixture();
  writeFileSync(join(plugin, 'README.md'), 'private source/' + 'pilot/ note\n');
  expect(() => bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json'))).toThrow('pilot-tree');
  expect(existsSync(output)).toBe(false);
});

test('private identifier in an authored file still fails the leak gate when run state is excluded', () => {
  const { plugin, output, root } = fixture();
  writeFileSync(join(root, 'private.tsv'), 'owner-private-9087\t[redacted]\n');
  const runDir = join(plugin, '.elanous-local', 'graph-runs', 'demo-plugin');
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'run-1.json'), 'owner-private-9087\n');
  writeFileSync(join(plugin, 'README.md'), 'owner-private-9087\n');
  expect(() => bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json'))).toThrow('market bundle leak: README.md:1 private-identifier');
  expect(existsSync(output)).toBe(false);
});

test.each([
  ['secret-value', 'API_KEY=exampleOnlyToken1234567890'],
  ['secret-value', '{"api_key":"exampleOnlyToken1234567890"}'],
  ['secret-value', 'password="p@ssw0rd!"'],
  ['secret-value', '{"client_secret": "x!9"}'],
  ['secret-value', "db passwd: hunter2"],
  ['secret-value', "secret: 'k'"],
  ['personal-information', '담당자 test.person@example.invalid'],
  ['internal-identifier', '사번: EMP-938475'],
  ['sales-confidential', '영업 기밀: 가짜 거래처 샘플의 할인율은 47%'],
])('knowledge-pack DLP refuses %s before creating output without echoing source text', (reason, planted) => {
  const { plugin, output, root } = fixture();
  writeFileSync(join(plugin, 'knowledge.md'), planted + '\n');
  let message = '';
  try { bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json')); }
  catch (error) { message = (error as Error).message; }
  expect(message).toContain(`market bundle DLP: knowledge.md: ${reason}`);
  expect(message).not.toContain(planted);
  expect(existsSync(output)).toBe(false);
});

test('NUL-containing included knowledge is rejected with reasons and no output', () => {
  const { plugin, output, root } = fixture();
  const knowledge = join(plugin, 'knowledge.md');
  writeFileSync(knowledge, '가짜 거래처\u0000영업 기밀: 할인율 47%');
  expect(() => bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json')))
    .toThrow('market bundle DLP: knowledge.md: sales-confidential, unscannable-content');
  expect(existsSync(output)).toBe(false);
  writeFileSync(knowledge, '공개\u0000자료');
  expect(() => bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json')))
    .toThrow('market bundle DLP: knowledge.md: unscannable-content');
  expect(existsSync(output)).toBe(false);
});

test('knowledge-pack DLP gives every reason but a clean pack bundles without publishing', () => {
  const { root, plugin, output } = fixture();
  const knowledge = join(plugin, 'knowledge.md');
  writeFileSync(knowledge, 'Bearer abcdefghijklmnopqrst\ncontact@example.invalid\ninternal_id: EMP-938475\nsales confidential\n');
  expect(() => bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json')))
    .toThrow('market bundle DLP: knowledge.md: secret-value, personal-information, internal-identifier, sales-confidential');
  expect(existsSync(output)).toBe(false);
  writeFileSync(knowledge, '# 공개 가능한 반도체 공정 지식\n공정 노트: 웨이퍼를 세정한 다음 건조합니다.\n');
  const published = spyOn(globalThis, 'fetch');
  try {
    const result = bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json'));
    expect(readdirSync(output).sort()).toEqual(['demo-plugin-0.1.0.tgz', 'marketplace.json']);
    expect(Bun.spawnSync(['tar', '-xOzf', result.artifact, 'knowledge.md']).stdout.toString())
      .toContain('웨이퍼를 세정한 다음 건조합니다.');
    expect(published).toHaveBeenCalledTimes(0);
  } finally { published.mockRestore(); }
});

test('malformed manifest and missing referenced asset are refused without output', () => {
  const { plugin, output, root } = fixture();
  writeFileSync(join(plugin, 'plugin.json'), '{bad json');
  expect(() => bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json'))).toThrow();
  expect(existsSync(output)).toBe(false);
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ name: 'demo-plugin', version: '0.1.0', main: './missing.ts' }));
  expect(() => bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json'))).toThrow('market manifest asset missing');
  expect(existsSync(output)).toBe(false);
});

test('missing private redaction table fails closed', () => {
  const { plugin, output, root } = fixture();
  process.env.ELANOUS_EXPORT_REDACTIONS = join(root, 'missing.tsv');
  expect(() => bundleInstalledWizardPlugin(plugin, output)).toThrow('redaction list unavailable');
  expect(existsSync(output)).toBe(false);
});

test('wizard bundles only after successful installation, without any publish dependency', async () => {
  const { root, output } = fixture();
  const result = await makePlugin({ request: 'test plugin', name: 'test-plugin', parentDir: join(root, 'local'), marketBundleDir: output,
    deps: { codex: async dir => {
      const graph = join(dir, 'graphs', 'test-plugin.yaml');
      writeFileSync(graph, readFileSync(graph, 'utf8')
        .replace('  - { node_id: done,', "  - { node_id: second, kind: agent, recipe: 'cmd:second', max_visits: 1 }\n  - { node_id: done,")
        .replace('map: { ok: done, fail: failed } }', 'map: { ok: second, fail: failed } }\n  - { from: second, on: outcome, map: { ok: done, fail: failed } }'));
      writeFileSync(join(dir, 'graphs', 'recipes.yaml'), 'main:\n  command: \'bun "$ELANOUS_GRAPH_DIR/run-step.ts" main\'\nsecond:\n  command: \'bun "$ELANOUS_GRAPH_DIR/run-step.ts" second\'\n');
      writeFileSync(join(dir, 'graphs', 'run-step.ts'), "console.log(JSON.stringify({ outcome: 'ok' }));\n");
    } },
  });
  expect(result.status).toBe('installed');
  expect(result.marketBundle?.path).toBe(output);
  expect(validateMarketplaceIndex(JSON.parse(readFileSync(join(output, 'marketplace.json'), 'utf8')))).toBeNull();
  expect(listInstalledPlugins(root).map(plugin => plugin.name)).toContain('test-plugin');
});

test.each(['bookforge', 'firecrawl'])('repository plugin %s can produce a signed market bundle', (slug) => {
  const { root } = fixture();
  const key = generateIndexKeyPair();
  const config = join(root, 'config.json');
  writeFileSync(config, JSON.stringify({ market: { signing: { keyId: key.keyId, privateKey: key.privateKeyPem } } }));
  const output = join(root, slug);
  const result = bundleInstalledWizardPlugin(join(process.cwd(), 'plugins', slug), output, config);
  expect(result.signature).toBe('signed');
  const bytes = readFileSync(join(output, 'marketplace.json'));
  expect(JSON.parse(bytes.toString()).plugins[0].name).toBe(slug);
  expect(verifyIndex({ marketplaceBytes: bytes, signatureText: readFileSync(join(output, 'index.sig'), 'utf8'), trustedKeys: [key] }).ok).toBe(true);
});

test('explicit invalid plugin id is rejected even with a valid name', () => {
  const { root, plugin, output } = fixture();
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ id: '../escape', name: 'valid-name', version: '0.1.0' }));
  expect(() => bundleInstalledWizardPlugin(plugin, output, join(root, 'no-config.json'))).toThrow('invalid market plugin manifest id');
  expect(existsSync(output)).toBe(false);
});
