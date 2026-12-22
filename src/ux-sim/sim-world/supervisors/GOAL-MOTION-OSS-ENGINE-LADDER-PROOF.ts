import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fakeEnv } from '../../simkit/fake-env.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { CAPABILITIES } from '../../../video-pipeline/capabilities.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MOTION-OSS-ENGINE-LADDER-PROOF',
  title: 'Live shot planning selects zero-cost MIT engines and refuses restricted licenses',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const config = join(ctx.universeRoot, 'video-tools.json');
    writeFileSync(config, JSON.stringify({ machines: { synthetic: {
      detect: false, have: ['manim', 'threejs', 'chatterbox'],
    } } }));
    const invoke = (shot: string, engine?: string, rights = 'owned', missing?: string) => {
      const args = ['scripts/video-pipeline.ts', 'plan', '--json', '--config', config,
        '--machine', 'synthetic', '--shot-kind', shot, '--content-rights', rights];
      if (engine) args.push('--engine', engine);
      if (missing) args.push('--assume-missing', missing);
      const result = spawnSync(process.execPath, args, {
        cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 15000,
        env: fakeEnv({ PATH: process.env.PATH, TMPDIR: ctx.universeRoot,
          ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(ctx.universeRoot) }),
      });
      if (result.error || !result.stdout.trim()) throw new Error(result.error?.message ?? result.stderr);
      return { code: result.status, body: JSON.parse(result.stdout) };
    };
    for (const [shot, id, capability] of [
      ['diagram', 'manim', 'motion-graphics'], ['3d', 'threejs', '3d-render'], ['voice', 'chatterbox', 'tts'],
    ]) {
      const registration = CAPABILITIES.find(cap => cap.id === capability)?.impls[0];
      const { code, body } = invoke(shot!);
      ctx.recorder.event('engine.selected', { shot, ...body });
      if (registration?.id !== id || code !== 0 || body.status !== 'selected' || body.engine !== id
        || body.tier !== 'free' || body.provenance?.license !== 'MIT' || body.provenance?.costUsd !== 0
        || !body.provenance?.licenseUrl?.startsWith('https://') || body.availability?.detected !== false) {
        return simWorldFailure(`OSS selection/provenance mismatch: ${JSON.stringify(body)}`);
      }
    }
    for (const [engine, reason] of [
      ['Remotion', 'Company license'], ['Fish Speech', 'No license'], ['AudioCraft weights', 'Non-commercial'],
      ['unknown-engine', 'No approved'],
    ]) {
      const { code, body } = invoke('diagram', engine);
      ctx.recorder.event('engine.refused', { engine, ...body });
      if (code !== 2 || body.status !== 'needs-human' || !body.reason?.includes(reason) || body.engine) {
        return simWorldFailure(`License refusal mismatch: ${JSON.stringify(body)}`);
      }
    }
    for (const result of [invoke('voice', undefined, 'unconsented'), invoke('3d', undefined, 'owned', 'threejs'),
      invoke('voice', 'manim'), invoke('unknown-shot')]) {
      if (result.code !== 2 || result.body.status !== 'needs-human') return simWorldFailure('Unsafe fallback selected');
    }
    if (invoke('3d', 'Three.js', 'consenting').body.engine !== 'threejs') return simWorldFailure('Alias selection failed');
    return { ok: true };
  },
}];
