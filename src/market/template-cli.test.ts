import { createHash } from 'node:crypto';
import { afterEach, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { simCli } from '../ux-sim/in-process-cli.js';
import { signIndex } from './signed-index.js';
import { packDirDeterministic } from './tgz.js';
import { templateAgentYaml, writeTemplateDir } from './template-fixtures.js';

const dirs: string[] = [];
const tmp = (): string => { const dir = mkdtempSync(join(realpathSync(tmpdir()), 'template-cli-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

// simCli matches a 3-word prefix first, then the exact registered path.
const ALLOW = [['plugin', 'market', 'template'], ['plugin', 'market', 'template', 'publish'], ['plugin', 'market', 'template', 'install']] as const;
const run = (stateRoot: string, args: string[]) => simCli(['plugin', 'market', 'template', ...args, '--json'], { allowPaths: ALLOW, stateRoot });
const last = (stdout: string) => JSON.parse(stdout.trim().split('\n').pop()!) as Record<string, unknown>;

test('publish then install through the real CLI across two isolated config dirs, never overwriting', async () => {
  const [a, b, work] = [tmp(), tmp(), tmp()];
  const source = join(work, 'kanban');
  writeTemplateDir(source, { id: 'kanban', provider: 'office-sim' });
  writeFileSync(join(source, '.env'), 'SECRET=1');
  writeFileSync(join(source, 'stray.txt'), 'not part of the bundle');

  const published = await run(a, ['publish', source, '--name', 'kanban', '--version', '1.0.0']);
  expect(published.exitCode).toBe(0);
  const pub = last(published.stdout);
  expect(pub.event).toBe('published');
  const marketDir = join(a, 'market', 'templates');
  expect(existsSync(join(marketDir, 'templates.json'))).toBe(true);
  expect(statSync(join(a, 'market', 'template-signing-key.json')).mode & 0o777).toBe(0o600);
  expect(readdirSync(b)).toEqual([]); // universe B untouched by A's publish
  const keyBefore = readFileSync(join(a, 'market', 'template-signing-key.json'), 'utf8');

  // Re-publishing the same name@version with changed content is refused (version-immutable); key is not regenerated.
  writeFileSync(join(source, 'soul.md'), `${readFileSync(join(source, 'soul.md'), 'utf8')}\nchanged`);
  const changed = await run(a, ['publish', source, '--name', 'kanban', '--version', '1.0.0']);
  expect(changed.exitCode).toBe(1);
  expect(String(last(changed.stdout).cause)).toContain('version-immutable');
  expect(readFileSync(join(a, 'market', 'template-signing-key.json'), 'utf8')).toBe(keyBefore);

  const base = ['install', 'kanban', '--version', '1.0.0', '--market-dir', marketDir];
  const untrusted = await run(b, base); // a foreign signer is not trusted by default
  expect(untrusted.exitCode).toBe(1);
  expect(String(last(untrusted.stdout).cause)).toContain('rejected');

  const trust = ['--trust', `${pub.keyId}:${pub.publicKey}`];
  const noProvider = await run(b, [...base, ...trust]);
  expect(noProvider.exitCode).toBe(1);
  expect(last(noProvider.stdout).event).toBe('blocked');
  expect(existsSync(join(b, 'universe', '_templates', 'kanban'))).toBe(false);

  mkdirSync(join(b, 'universe'), { recursive: true });
  writeFileSync(join(b, 'universe', 'providers.yaml'), '- office-sim\n');
  const installed = await run(b, [...base, ...trust]);
  expect(installed.exitCode).toBe(0);
  expect(last(installed.stdout)).toMatchObject({ event: 'installed', alreadyInstalled: false, graphHash: pub.graphHash });
  const target = join(b, 'universe', '_templates', 'kanban');
  expect(readdirSync(target).sort()).toEqual(['agent.yaml', 'graph.layout.yaml', 'graph.yaml', 'knowhow.md', 'pack.yaml', 'soul.md']);
  expect(readFileSync(join(target, 'agent.yaml'), 'utf8')).toBe(templateAgentYaml('office-sim'));

  // Same content again = idempotent no-op; a locally edited copy is never overwritten.
  const again = await run(b, [...base, ...trust]);
  expect(last(again.stdout)).toMatchObject({ event: 'installed', alreadyInstalled: true });
  writeFileSync(join(target, 'soul.md'), 'my own edits');
  const conflict = await run(b, [...base, ...trust]);
  expect(conflict.exitCode).toBe(1);
  expect(String(last(conflict.stdout).cause)).toContain('template-exists');
  expect(readFileSync(join(target, 'soul.md'), 'utf8')).toBe('my own edits');
  expect(readdirSync(join(b, 'universe', '_templates'))).toEqual(['kanban']); // no staging residue

  const emptyRoot = tmp();
  const emptyTarget = join(emptyRoot, 'universe', '_templates', 'kanban');
  mkdirSync(emptyTarget, { recursive: true });
  writeFileSync(join(emptyRoot, 'universe', 'providers.yaml'), '- office-sim\n');
  const inode = statSync(emptyTarget).ino;
  const occupied = await run(emptyRoot, [...base, ...trust]);
  expect(occupied.exitCode).toBe(1);
  expect(String(last(occupied.stdout).cause)).toContain('template-exists');
  expect(statSync(emptyTarget).ino).toBe(inode);
  expect(readdirSync(emptyTarget)).toEqual([]);
}, 120_000);

test('publish refuses bundles the real graph v2 and agent validators reject, and ships no stray files', async () => {
  const [root, work] = [tmp(), tmp()];
  const badGraph = join(work, 'bad-graph');
  writeTemplateDir(badGraph, { id: 'bad', graphYaml: 'apiVersion: elanous.dev/graph/v2\ngraph: { id: bad, version: 1.0.0, layer: flow, purpose: x }\nentry: s\nnodes:\n  - id: s\n    kind: gate\nedges: []\n' });
  const graph = await run(root, ['publish', badGraph, '--name', 'bad', '--version', '1.0.0']);
  expect(graph.exitCode).toBe(1);
  expect(String(last(graph.stdout).cause)).toContain('graph.yaml:');

  const badAgent = join(work, 'bad-agent');
  writeTemplateDir(badAgent, { id: 'bad2', agentYaml: 'apiVersion: elanous/loop-agent@3\nmode: task\n' });
  const agent = await run(root, ['publish', badAgent, '--name', 'bad2', '--version', '1.0.0']);
  expect(agent.exitCode).toBe(1);
  expect(String(last(agent.stdout).cause)).toContain('agent.yaml:');
  expect(existsSync(join(root, 'market', 'templates', 'templates.json'))).toBe(false);

  const traversal = await run(root, ['publish', badAgent, '--name', '../x', '--version', '1.0.0']);
  expect(traversal.exitCode).toBe(1);
}, 60_000);


test('publish refuses an allowed sibling that links outside the template directory', async () => {
  const [root, work] = [tmp(), tmp()];
  const source = join(work, 'template');
  writeTemplateDir(source, { id: 'linked' });
  const external = join(work, 'external.md');
  writeFileSync(external, 'external content');
  rmSync(join(source, 'soul.md'));
  symlinkSync(external, join(source, 'soul.md'));

  const published = await run(root, ['publish', source, '--name', 'linked', '--version', '1.0.0']);
  expect(published.exitCode).toBe(1);
  expect(last(published.stdout).event).toBe('failed');
  expect(existsSync(join(root, 'market', 'templates', 'templates.json'))).toBe(false);
}, 60_000);


test('publish rejects a symlinked parent and enforces SemVer on both commands', async () => {
  const [root, work] = [tmp(), tmp()];
  const source = join(work, 'actual', 'template');
  writeTemplateDir(source, { id: 'versioned' });
  const alias = join(work, 'alias');
  symlinkSync(join(work, 'actual'), alias);
  const publish = (dir: string, version: string) => run(root, ['publish', dir, '--name', 'versioned', '--version', version]);
  const linked = await publish(join(alias, 'template'), '1.0.0');
  expect(linked.exitCode).toBe(1);
  expect(String(last(linked.stdout).cause)).toContain('Expected a real template directory');
  expect((await publish(source, '01.0.0')).exitCode).toBe(1);
  expect((await publish(source, '1.0.0-rc.1+build.2')).exitCode).toBe(0);
  const install = (version: string) => run(root, ['install', 'versioned', '--version', version]);
  const invalid = await install('01.0.0');
  expect(invalid.exitCode).toBe(1);
  expect(String(last(invalid.stdout).cause)).toContain('valid SemVer');
  expect((await install('1.0.0-rc.1+build.2')).exitCode).toBe(0);
}, 60_000);

test('install rejects unexpected entries and invalid components in signed archives', async () => {
  const [root, work] = [tmp(), tmp()];
  const source = join(work, 'template');
  writeTemplateDir(source, { id: 'signed' });
  expect((await run(root, ['publish', source, '--name', 'signed', '--version', '1.0.0'])).exitCode).toBe(0);
  const market = join(root, 'market', 'templates');
  const catalogPath = join(market, 'templates.json');
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const key = JSON.parse(readFileSync(join(root, 'market', 'template-signing-key.json'), 'utf8'));
  const install = async (cause: string, archive = packDirDeterministic(source)) => {
    const sha256 = createHash('sha256').update(archive).digest('hex');
    const artifactKey = join('templates', 'signed', '1.0.0', `${sha256}.tgz`);
    writeFileSync(join(market, artifactKey), archive);
    catalog.templates[0].artifact = { sha256, bytes: archive.length, key: artifactKey };
    catalog.templates[0].graphHash = createHash('sha256').update(readFileSync(join(source, 'graph.yaml'))).digest('hex');
    const bytes = Buffer.from(JSON.stringify(catalog));
    writeFileSync(catalogPath, bytes);
    writeFileSync(join(market, 'templates.sig'), signIndex(bytes, key.privateKeyPem, key.keyId));
    const result = await run(root, ['install', 'signed', '--version', '1.0.0']);
    expect(result.exitCode).toBe(1);
    expect(String(last(result.stdout).cause)).toContain(cause);
    expect(existsSync(join(root, 'universe', '_templates', 'signed'))).toBe(false);
  };

  writeFileSync(join(source, 'extra.txt'), 'unexpected');
  await install('unexpected entry: extra.txt');
  rmSync(join(source, 'extra.txt'));
  const firstEntry = (name: string, flag: number): Buffer => {
    const tar = gunzipSync(packDirDeterministic(source));
    tar.fill(0, 0, 100);
    tar.write(name, 0, 100);
    tar[156] = flag;
    const size = parseInt(tar.toString('ascii', 124, 135), 8);
    if (flag === 0x32) {
      tar.write('soul.md', 157, 100);
      tar.write('00000000000', 124, 11);
    }
    tar.fill(0x20, 148, 156);
    const checksum = tar.subarray(0, 512).reduce((sum, byte) => sum + byte, 0);
    tar.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8);
    if (flag !== 0x32) return gzipSync(tar);
    const rest = 512 + Math.ceil(size / 512) * 512;
    return gzipSync(Buffer.concat([tar.subarray(0, 512), tar.subarray(rest)]));
  };
  await install('unexpected entry: ../agent.yaml', firstEntry('../agent.yaml', 0x30));
  await install('unexpected entry: agent.yaml', firstEntry('agent.yaml', 0x32));

  const graph = readFileSync(join(source, 'graph.yaml'), 'utf8');
  writeFileSync(join(source, 'graph.yaml'), 'invalid: true');
  await install('graph.yaml:');
  writeFileSync(join(source, 'graph.yaml'), graph);
  writeFileSync(join(source, 'agent.yaml'), 'invalid: true');
  await install('agent.yaml:');
}, 60_000);


test('install publishes atomically and preserves an empty directory created during staging', async () => {
  const [root, work] = [tmp(), tmp()];
  writeTemplateDir(work, { id: 'race' });
  expect((await run(root, ['publish', work, '--name', 'race', '--version', '1.0.0'])).exitCode).toBe(0);
  const parent = join(root, 'universe', '_templates');
  const target = join(parent, 'race');
  const write = fs.writeFileSync;
  let arrival: number | undefined;
  let interrupt = true;
  const stagedWrite = spyOn(fs, 'writeFileSync').mockImplementation((path, data, options) => {
    if (typeof path === 'string' && dirname(dirname(path)) === parent && basename(dirname(path)).startsWith('.race-')) {
      expect(existsSync(target)).toBe(arrival !== undefined);
      if (basename(path) === 'pack.yaml') {
        if (interrupt) throw new Error('staging interrupted');
        mkdirSync(target);
        arrival = statSync(target).ino;
      }
    }
    return write(path, data, options);
  });
  const install = () => run(root, ['install', 'race', '--version', '1.0.0']);
  try {
    const interrupted = await install();
    expect(interrupted.exitCode).toBe(1);
    expect(String(last(interrupted.stdout).cause)).toContain('staging interrupted');
    expect(readdirSync(parent)).toEqual([]);
    interrupt = false;
    const result = await install();
    expect(result.exitCode).toBe(1);
    expect(String(last(result.stdout).cause)).toContain('template-exists');
    expect(arrival).toBeDefined();
    if (arrival === undefined) throw new Error('target was not created during staging');
    expect(statSync(target).ino).toBe(arrival);
    expect(readdirSync(target)).toEqual([]);
    expect(readdirSync(parent)).toEqual(['race']);
  } finally {
    stagedWrite.mockRestore();
  }
}, 60_000);
