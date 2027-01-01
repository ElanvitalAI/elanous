import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { cloneForMutation } from './main-types-mutation-clone.js';

const repo = resolve(import.meta.dir, '../../../..');
const scene = 'supervisors/GOAL-FU-RECOVERY-943467F0F8320A251414-4164-PROOF';

test('the real file-lane scene fails when the overlap diagnostic repair is removed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'file-lane-mutation-'));
  const clone = join(root, 'repo');
  try {
    cloneForMutation(repo, clone);
    symlinkSync(realpathSync(join(repo, 'node_modules')), join(clone, 'node_modules'), 'dir');
    const sceneFile = 'src/ux-sim/sim-world/supervisors/GOAL-FU-RECOVERY-943467F0F8320A251414-4164-PROOF.ts';
    writeFileSync(join(clone, sceneFile), readFileSync(join(repo, sceneFile)));
    for (const path of ['src/ux-sim/worlds/packs/supervisors/goal-fu-recovery-943467f0f8320a251414-4164-proof.yaml', 'src/ux-sim/worlds/expect/supervisors/goal-fu-recovery-943467f0f8320a251414-4164-proof.json']) writeFileSync(join(clone, path), readFileSync(join(repo, path)));
    const run = async () => {
      const result = await simCli(['sim', 'run', scene, '--cell', 'SCENE-AUTHOR-214532A2099C5580065F484E', '--seeds', '1'], { mode: 'spawn', entrypoint: join(clone, 'bin', 'elanous.mjs'), cwd: clone, env: { HOME: root }, allowPaths: [['sim', 'run']] });
      return { exitCode: result.exitCode, output: result.stdout + result.stderr };
    };
    const file = join(clone, 'src/kit/fleet-conductor/graph-nodes.ts');
    const original = readFileSync(file, 'utf8');
    const fixed = "    if (file) event(d, { kind: 'file-lane-wait', cell: g.id, why: `${file} · ${owners.get(file) ?? 'overlap reservation (owner unknown)'}` });";
    expect(original.split(fixed)).toHaveLength(2);
    const green = await run();
    expect(green.exitCode).toBe(0);
    expect(green.output).toContain('GREEN supervisors:');
    try {
      writeFileSync(file, original.replace(fixed, '    if (file) void file;'));
      const red = await run();
      console.log('disabled overlap diagnostic:', red.output.trim());
      expect(red.exitCode).toBe(1);
      expect(red.output).toContain('RED supervisors:');
      expect(red.output).toContain('reservation: missing actionable file-lane diagnostic for FEATURE-HELD: undefined');
    } finally {
      writeFileSync(file, original);
    }
    const restored = await run();
    expect(restored.exitCode).toBe(0);
    expect(restored.output).toContain('GREEN supervisors:');
    const policyFile = join(clone, 'graphs/policies/fleet-conductor.yaml');
    const policy = readFileSync(policyFile, 'utf8');
    expect(policy.split('land or close the named PR')).toHaveLength(2);
    try {
      writeFileSync(policyFile, policy.replace('land or close the named PR', 'PR'));
      const missingAction = await run();
      expect(missingAction.exitCode).toBe(1);
      expect(missingAction.output).toContain('pr: emitted file-lane hold must explain inspection and clearing');
    } finally {
      writeFileSync(policyFile, policy);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
