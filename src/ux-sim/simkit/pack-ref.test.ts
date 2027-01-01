import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEvidenceRunCommand } from '../../release-loop/checklist-evidence-run.js';
import { SIM_WORLD_PACK_ROOT } from '../sim-world/kernel.js';
import { resolveSimKitPackRef } from './pack-ref.js';

const cellCount = 4_000; // Incident fixture
const shardCount = 32;

test('4,000 refs share world discovery and one pack read per world', () => {
  const packRoot = fs.mkdtempSync(join(tmpdir(), 'pack-ref-'));
  const reads = spyOn(fs, 'readFileSync');
  const lists = spyOn(fs, 'readdirSync');
  const shard = (world: string, slug: string, ids: string[]) => {
    const dir = join(packRoot, 'packs', world);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(join(dir, slug + '.yaml'), JSON.stringify({
      schema: 1, world, scenarios: ids.map(id => ({ id, module: 'src/ux-sim/sim-world/cache-fixture.ts' })),
    }));
  };
  try {
    shard('alpha', 'a-first', ['FIRST', 'SECOND']);
    for (let i = 0; i < shardCount; i++) shard('alpha', 'row-' + i, ['ROW-' + i]);
    shard('beta', 'b-start', ['START']);
    for (let i = 0; i < cellCount; i++) {
      resolveSimKitPackRef(i % 2 ? 'alpha/FIRST' : 'beta/START', { packRoot });
    }

    expect(reads.mock.calls.filter(([file]) => file === join(packRoot, 'packs/alpha/a-first.yaml'))).toHaveLength(1);
    expect(reads.mock.calls.filter(([file]) => file === join(packRoot, 'packs/beta/b-start.yaml'))).toHaveLength(1);
    expect(lists.mock.calls.filter(([dir]) => dir === join(packRoot, 'packs'))).toHaveLength(1);
    expect(resolveSimKitPackRef('alpha/FIRST', { packRoot })).toEqual({ ref: 'alpha/FIRST', world: 'alpha', scenes: ['FIRST'], kind: 'scene' });
    expect(resolveSimKitPackRef('beta', { packRoot })).toEqual({ ref: 'beta', world: 'beta', scenes: ['START'], kind: 'world' });
    expect(resolveSimKitPackRef('alpha', { packRoot }).scenes.slice(0, 4)).toEqual(['FIRST', 'SECOND', 'ROW-0', 'ROW-1']);

    reads.mockClear();
    const hit = resolveSimKitPackRef('alpha/a-first', { packRoot });
    expect(hit).toEqual({ ref: 'alpha/a-first', world: 'alpha', scenes: ['FIRST', 'SECOND'], kind: 'shard' });
    try { (hit.scenes as string[]).reverse(); } catch { /* frozen arrays also protect the memo */ }
    expect(resolveSimKitPackRef('alpha/a-first', { packRoot }).scenes).toEqual(['FIRST', 'SECOND']);
    expect(reads.mock.calls.filter(([file]) => file === join(packRoot, 'packs/alpha/a-first.yaml'))).toHaveLength(1);
    shard('alpha', 'a-first', ['FIRST', 'REPLACEMENT', 'THIRD']);
    expect(resolveSimKitPackRef('alpha/a-first', { packRoot }).scenes).toEqual(['FIRST', 'REPLACEMENT', 'THIRD']);

    shard('alpha', 'extra', ['ADDED']);
    expect(resolveSimKitPackRef('alpha/ADDED', { packRoot })).toEqual({ ref: 'alpha/ADDED', world: 'alpha', scenes: ['ADDED'], kind: 'scene' });
    fs.unlinkSync(join(packRoot, 'packs/alpha/extra.yaml'));
    expect(() => resolveSimKitPackRef('alpha/ADDED', { packRoot })).toThrow('simkit: alpha has no pack shard or scene named ADDED');
    shard('gamma', 'g-first', ['NEW']);
    expect(resolveSimKitPackRef('gamma/NEW', { packRoot })).toEqual({ ref: 'gamma/NEW', world: 'gamma', scenes: ['NEW'], kind: 'scene' });
    fs.rmSync(join(packRoot, 'packs/gamma'), { recursive: true });
    expect(() => resolveSimKitPackRef('gamma/NEW', { packRoot })).toThrow('simkit: gamma is not a registered sim world (worlds: alpha beta)');
  } finally {
    reads.mockRestore();
    lists.mockRestore();
    fs.rmSync(packRoot, { recursive: true, force: true });
  }
}, 60_000);

test('the evidence parser shares the pack across cells and still refuses unknown refs', () => {
  const reads = spyOn(fs, 'readFileSync');
  const file = join(SIM_WORLD_PACK_ROOT, 'packs/supervisors/judge-butler-tick-over-wall-2.yaml');
  const ref = 'supervisors/JUDGE-BUTLER-TICK-OVER-WALL-2';
  try {
    // Fail fast on the broken implementation before running the full fixture.
    const parse = () => parseEvidenceRunCommand('eln sim run ' + ref);
    expect(parse()).toEqual({ argv: ['eln', 'sim', 'run', ref] });
    parse();
    expect(reads.mock.calls.filter(([path]) => String(path).toLowerCase() === file.toLowerCase())).toHaveLength(1);
    for (let i = 2; i < cellCount; i++) parse();
    expect(reads.mock.calls.filter(([path]) => String(path).toLowerCase() === file.toLowerCase())).toHaveLength(1);
    expect(parseEvidenceRunCommand('eln sim run supervisors/UNREGISTERED-SIMKIT-FIXTURE')).toEqual({
      refused: '등록된 시뮬레이션 장면 또는 샤드가 아니다: supervisors/UNREGISTERED-SIMKIT-FIXTURE',
    });
  } finally { reads.mockRestore(); }
}, 60_000);

test('nexus build device compatibility reference resolves the registered device scene', () => {
  expect(resolveSimKitPackRef('nexus/BUILD-SIM-DEVICE')).toEqual({ ref: 'nexus/BUILD-SIM-DEVICE', world: 'nexus', scenes: ['NEXUS-BUILD-SIM-DEVICE'], kind: 'scene' });
});

test('qualified compatibility alias resolves the canonical scene without another owner', () => {
  const alias = 'supervisors/VM-LEASE-EXTEND-SAME-LOCK';
  const canonical = 'ops/VM-LEASE-EXTEND-SAME-LOCK';
  expect(resolveSimKitPackRef(alias)).toEqual({ ref: alias, world: 'ops', scenes: ['VM-LEASE-EXTEND-SAME-LOCK'], kind: 'scene' });
  expect(resolveSimKitPackRef(canonical).world).toBe('ops');
  expect(resolveSimKitPackRef('VM-LEASE-EXTEND-SAME-LOCK').world).toBe('ops');
  expect(parseEvidenceRunCommand('eln sim run ' + alias)).toEqual({ argv: ['eln', 'sim', 'run', alias] });
  expect(() => resolveSimKitPackRef(alias, { world: 'ops' })).toThrow('names world supervisors');
});

test('aliases reject missing canonical scenes and refresh after the alias file changes', () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'sim-alias-'));
  const aliasFile = join(root, 'simkit-aliases.json');
  try {
    for (const [world, id] of [['alpha', 'OWNER'], ['beta', 'OTHER']]) {
      const dir = join(root, 'packs', world!);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(join(dir, 'one.yaml'), JSON.stringify({ schema: 1, world, scenarios: [{ id, module: 'src/ux-sim/sim-world/fixture.ts' }] }));
    }
    fs.writeFileSync(aliasFile, JSON.stringify({ 'beta/OWNER': 'alpha/MISSING' }));
    expect(() => resolveSimKitPackRef('beta/OWNER', { packRoot: root })).toThrow('targets unregistered scene alpha/MISSING');
    fs.unlinkSync(aliasFile);
    fs.writeFileSync(aliasFile, JSON.stringify({ 'beta/OWNER': 'alpha/OWNER' }));
    expect(resolveSimKitPackRef('beta/OWNER', { packRoot: root })).toEqual({ ref: 'beta/OWNER', world: 'alpha', scenes: ['OWNER'], kind: 'scene' });
    expect(resolveSimKitPackRef('OWNER', { packRoot: root }).world).toBe('alpha');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a scene id runs its scene or its own family shard, never a same-name shard of other scenes', () => {
  const packRoot = fs.mkdtempSync(join(tmpdir(), 'pack-ref-bare-'));
  const shard = (world: string, slug: string, ids: string[]) => {
    const dir = join(packRoot, 'packs', world);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(join(dir, slug + '.yaml'), JSON.stringify({
      schema: 1, world, scenarios: ids.map(id => ({ id, module: 'src/ux-sim/sim-world/cache-fixture.ts' })),
    }));
  };
  try {
    // main 12-29: RTCU-UNEXPECTED-SCREEN-DRYRUN-LIVE is a scene of ops; supervisors has a shard file rtcu-unexpected-screen-dryrun-live.yaml
    shard('ops', 'rtcu-x', ['RTCU-X']);
    shard('supervisors', 'rtcu-x', ['GOAL-RTCU-X-PROOF']);
    // a family shard: named like its main scene, holding it and its edges
    shard('land', 'CLASH-A', ['CLASH-A', 'CLASH-B']);
    expect(resolveSimKitPackRef('RTCU-X', { packRoot })).toEqual({ ref: 'RTCU-X', world: 'ops', scenes: ['RTCU-X'], kind: 'scene' });
    expect(resolveSimKitPackRef('CLASH-A', { packRoot })).toEqual({ ref: 'CLASH-A', world: 'land', scenes: ['CLASH-A', 'CLASH-B'], kind: 'shard' });
    expect(resolveSimKitPackRef('land/CLASH-A', { packRoot }).scenes).toEqual(['CLASH-A', 'CLASH-B']);
    // a shard of that name holding other scenes only is somebody else's: the scene runs alone
    shard('fleet', 'other', ['LONE']); shard('fleet', 'LONE', ['NOT-LONE']);
    expect(resolveSimKitPackRef('fleet/LONE', { packRoot })).toEqual({ ref: 'fleet/LONE', world: 'fleet', scenes: ['LONE'], kind: 'scene' });
    expect(resolveSimKitPackRef('supervisors/rtcu-x', { packRoot }).scenes).toEqual(['GOAL-RTCU-X-PROOF']);
    // a name that is no scene id stays a shard name; a shard file name never matches another spelling
    expect(resolveSimKitPackRef('rtcu-x', { packRoot, world: 'supervisors' }).scenes).toEqual(['GOAL-RTCU-X-PROOF']);
    expect(() => resolveSimKitPackRef('Rtcu-X', { packRoot })).toThrow('simkit: no world, pack shard or scene named Rtcu-X');
    // one id registered as a scene in two worlds is still ambiguous
    shard('mail', 'twin', ['TWIN']); shard('op', 'twin', ['TWIN']);
    expect(() => resolveSimKitPackRef('TWIN', { packRoot })).toThrow('is ambiguous');
  } finally { fs.rmSync(packRoot, { recursive: true, force: true }); }
});
