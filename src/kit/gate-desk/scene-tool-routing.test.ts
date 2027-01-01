import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from './index.js';
import { loadJobKinds } from './live.js';
import { headRepo, headSceneTools, sceneToolsAtPack } from './scene-tool-routing.js';

test('scene declaration routes to a host with every tool and refuses unread or missing tools', () => {
  const root = mkdtempSync(join(tmpdir(), 'scene-routing-'));
  try {
    mkdirSync(join(root, 'packs', 'sample'), { recursive: true });
    writeFileSync(join(root, 'packs', 'sample', 'scene.yaml'), 'schema: 1\nworld: sample\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/sample/scene.ts\n    tools: [typst, pwsh]\n');
    const now = 1700000000000, kinds = loadJobKinds(), store = fileDeskStore(join(root, 'desk'), () => now);
    submit(store, kinds, { kind: 'sim-scene', by: 'test', params: { world: 'sample', scene: 'SCENE', pr: '123', head: 'a'.repeat(40) } }, now);
    const runs: string[] = [];
    const basic = { nowMs: now, runnerHost: 'hq', launch: (j: any) => { runs.push(j.host); return 1; }, alive: () => true, kill: () => {} };
    const resolve = () => sceneToolsAtPack(root, 'sample', 'SCENE');
    const missing = dispatchOnce(store, kinds, { ...basic, sceneTools: resolve, room: () => [{ host: 'one', free: 8, tags: ['capability:userns'], toolchain: { typst: true, pwsh: false } }] });
    expect(runs).toEqual([]);
    expect(missing.waiting?.[0]?.why).toContain('missing tool: pwsh');
    const unread = dispatchOnce(store, kinds, { ...basic, sceneTools: () => { throw new Error('unreadable'); }, room: () => [{ host: 'all', free: 8, tags: ['capability:userns'], toolchain: { typst: true, pwsh: true } }] });
    expect(unread.waiting?.[0]?.why).toContain('scene tools unreadable');
    const placed = dispatchOnce(store, kinds, { ...basic, sceneTools: resolve, room: () => [ { host: 'one', free: 8, tags: ['capability:userns'], toolchain: { typst: true, pwsh: false } }, { host: 'all', free: 4, tags: ['capability:userns'], toolchain: { typst: true, pwsh: true } } ] });
    expect(placed.launched.map(j => j.host)).toEqual(['all']);
    expect(runs).toEqual(['all']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the desk of an installed program, a folder without git, reads the commit from the repository of HQ', () => {
  const root = mkdtempSync(join(tmpdir(), 'scene-head-repo-'));
  try {
    const hq = join(root, 'hq'), installed = join(root, 'installed'), dir = join(hq, 'src/ux-sim/worlds/packs/sample');
    mkdirSync(dir, { recursive: true }); mkdirSync(installed);
    writeFileSync(join(dir, 'scene.yaml'), 'schema: 1\nworld: sample\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/sample/scene.ts\n    tools: [typst]\n');
    const other = join(hq, 'src/ux-sim/worlds/packs/other');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'scene.yaml'), 'schema: 1\nworld: other\nscenarios:\n  - id: OTHER\n    module: src/ux-sim/sim-world/other/scene.ts\n    tools: [pwsh]\n');
    const git = (...args: string[]): string => {
      const r = Bun.spawnSync(['git', '-C', hq, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
      expect(r.exitCode).toBe(0);
      return r.stdout.toString().trim();
    };
    git('init', '-q'); git('add', '.'); git('commit', '-qm', 'scene');
    const job = { params: { world: 'sample', scene: 'SCENE', head: git('rev-parse', 'HEAD') } };
    expect(() => headSceneTools(installed)(job)).toThrow('PR head scene registry unavailable');
    const resolve = headSceneTools(headRepo(installed, hq));
    expect(resolve(job)).toEqual(['typst']);
    expect(resolve({ params: { ...job.params, world: 'other', scene: 'OTHER' } })).toEqual(['pwsh']);
    expect(resolve(job)).toEqual(['typst']);
    expect(() => resolve({ params: { ...job.params, world: '../other' } })).toThrow();
    expect(() => resolve({ params: { ...job.params, world: 'missing' } })).toThrow();
    expect(headRepo(hq, installed)).toBe(hq); // a checkout reads its own commits
  } finally { rmSync(root, { recursive: true, force: true }); }
});
