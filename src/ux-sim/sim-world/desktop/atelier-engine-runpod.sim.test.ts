import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './atelier-engine-runpod.js';

const WATCHED_REPO_PATHS = [
  'graphs/policies/runpod-mcp-gpu.yaml',
  'graphs/policies/compute-grant.yaml',
  'graphs/policies/studio-mcp.yaml',
  'graphs/policies/booth-studio-strings.yaml',
  'src/ux-sim/worlds/packs/desktop/atelier-engine-runpod.yaml',
  'src/ux-sim/worlds/expect/desktop/atelier-engine-runpod.json',
  'src/ux-sim/sim-world/desktop/atelier-engine-runpod.ts',
  'src/kit/atelier-gen3d/runpod.ts',
  'apps/desktop/src/booth-studio/gen3d-main.ts',
  'apps/desktop/src/booth-studio/gen3d-progress.ts',
  'apps/desktop/src/booth-studio/gen3d-props.ts',
  'apps/desktop/src/booth-studio/booth-model.ts',
] as const;

function hashPath(path: string): string {
  try {
    const stat = lstatSync(path);
    if (stat.isDirectory()) return 'dir';
    if (stat.isSymbolicLink()) return `symlink:${createHash('sha256').update(readlinkSync(path)).digest('hex')}`;
    return `file:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

function dirtyPathsFromPorcelainZ(porcelainZ: string): string[] {
  const tokens = porcelainZ.split('\0').filter(Boolean);
  const paths: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]!;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    if (path) paths.push(path);
    if (xy.includes('R') || xy.includes('C')) i++;
  }
  return paths;
}

function snapshotRepo(repoRoot: string, watchedRelPaths: readonly string[]): {
  porcelain: string;
  hashes: Record<string, string>;
} {
  const porcelain = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' });
  const porcelainZ = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' });
  const paths = [...new Set([...watchedRelPaths, ...dirtyPathsFromPorcelainZ(porcelainZ)])].sort();
  const hashes: Record<string, string> = {};
  for (const rel of paths) hashes[rel] = hashPath(join(repoRoot, rel));
  return { porcelain, hashes };
}

test('RunPod scenes match their shards and run for three seeds', async () => {
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/atelier-engine-runpod.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/atelier-engine-runpod.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map(s => s.id)).toEqual(['ATELIER-ENGINE-RUNPOD', 'ATELIER-ENGINE-RUNPOD-EDGES', 'ATELIER-GEN3D-SEAT-CEILING']);
  const before = snapshotRepo(root, WATCHED_REPO_PATHS);
  const universeRoot = mkdtempSync(join(tmpdir(), 'runpod-sim-'));
  try {
    for (const scene of simWorldScenarios) {
      expect(pack).toContain(`id: ${scene.id}`);
      expect(expected.entries[`desktop/${scene.id}`]?.expect).toBe('green');
      for (const seed of [1, 2, 3]) {
        const events: unknown[] = [];
        const result = await scene.run({ seed, universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
        expect(result).toEqual({ ok: true });
        expect(events.length).toBeGreaterThan(0);
      }
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
    const after = snapshotRepo(root, WATCHED_REPO_PATHS);
    expect(after.porcelain).toBe(before.porcelain);
    expect(after.hashes).toEqual(before.hashes);
  }
});

test('dirty tracked file rewrite with identical porcelain status is caught by repo snapshot', () => {
  const tempRepo = mkdtempSync(join(tmpdir(), 'runpod-dirty-rewrite-'));
  try {
    const git = (args: string[]) => execFileSync('git', args, { cwd: tempRepo, encoding: 'utf8', stdio: 'pipe' });
    git(['init']);
    const tracked = join(tempRepo, 'tracked.txt');
    writeFileSync(tracked, 'committed\n');
    git(['add', 'tracked.txt']);
    git(['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'init']);
    writeFileSync(tracked, 'dirty-v1\n');
    const before = snapshotRepo(tempRepo, ['tracked.txt']);
    writeFileSync(tracked, 'dirty-v2\n');
    const after = snapshotRepo(tempRepo, ['tracked.txt']);
    expect(after.porcelain).toBe(before.porcelain);
    expect(after.hashes).not.toEqual(before.hashes);
  } finally {
    rmSync(tempRepo, { recursive: true, force: true });
  }
});
