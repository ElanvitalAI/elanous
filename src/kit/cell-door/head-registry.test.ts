import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { headSceneRegistry, loadCellDoorPolicy, sceneRegistry } from './index.js';

const policy = loadCellDoorPolicy(resolve(import.meta.dir, '../../..'));
const pack = (world: string, id: string): string => `schema: 1\nworld: ${world}\nscenarios:\n  - { id: ${id}, module: src/ux-sim/sim-world/${world}/${id.toLowerCase()}.ts }\n`;
const said = (key: string, expected: string): string => JSON.stringify({ schema: 1, entries: { [key]: expected === 'green' ? { expect: 'green', greenSince: '2026-12-25 X', reason: 'x' } : { expect: 'red', reason: 'x', redReason: 'x' } } });

test('a PR head read in memory answers as its checkout does, and writes no file', () => {
  const root = mkdtempSync(join(tmpdir(), 'head-registry-')), repo = join(root, 'repo'), temp = join(root, 'temp'), was = process.env.TMPDIR;
  const git = (...args: string[]): string => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const files: Record<string, string> = {
    [`${policy.sceneRegistry}/sim-world-judge.yaml`]: pack('judge', 'ONE-FILE'),
    [`${policy.sceneRegistry}/packs/ops/OWN-SHARD.yaml`]: pack('ops', 'OWN-SHARD'),
    [`${policy.sceneRegistry}/expect/judge.json`]: said('judge/ONE-FILE', 'red'),
    [`${policy.sceneRegistry}/expect/ops/OWN-SHARD.json`]: said('ops/OWN-SHARD', 'green'),
    [`${policy.sceneRegistry}/expect/ops/PAIRED.json`]: said('ops/PAIRED', 'green'),
    [`${policy.sceneRegistry}/expect/ops/NO-MODULE.json`]: said('ops/NO-MODULE', 'green'),
    'src/ux-sim/sim-world/ops/PAIRED.ts': '// «한글» first, so a byte count is not a letter count\nexport {};\n',
    'src/other/readme.md': 'not read',
  };
  try {
    for (const dir of [repo, temp]) mkdirSync(dir);
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'no registry yet');
    const empty = git('rev-parse', 'HEAD');
    for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
    git('add', '-A'); git('commit', '-q', '-m', 'registry');
    process.env.TMPDIR = temp;
    const read = headSceneRegistry(repo, git('rev-parse', 'HEAD'), policy);
    expect([...read]).toEqual([...sceneRegistry(repo, policy)]);
    expect([read.get('judge/ONE-FILE'), read.get('ops/OWN-SHARD')?.expect, read.get('ops/PAIRED')?.expect, read.has('ops/NO-MODULE')])
      .toEqual([{ world: 'judge', expect: 'red' }, 'green', 'green', false]);
    expect(headSceneRegistry(repo, empty, policy).size).toBe(0);
    expect(() => headSceneRegistry(repo, 'f'.repeat(40), policy)).toThrow('PR head scene registry unavailable');
    expect(readdirSync(temp)).toEqual([]);
  } finally { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was; rmSync(root, { recursive: true, force: true }); }
});
