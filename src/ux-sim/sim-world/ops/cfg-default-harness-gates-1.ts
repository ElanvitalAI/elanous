import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadRevertGuardPolicy } from '../../../self-implement/revert-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CFG-DEFAULT-HARNESS-GATES-1',
    title: 'Revert-guard depth lives in policy YAML',
    async run(ctx) {
      const path = join(ctx.universeRoot, 'revert-guard.yaml');
      copyFileSync(join(import.meta.dir, '../../../../graphs/policies/revert-guard.yaml'), path);
      // The loader validates the version but only returns the depth.
      const version = parse(readFileSync(path, 'utf8'))?.version;
      const { depth } = loadRevertGuardPolicy(path);
      ctx.recorder.event('policy.loaded', { version, depth });
      if (version !== 1 || depth !== 50) {
        return simWorldFailure(`Expected version 1 and depth 50, got ${version} and ${depth}`);
      }

      try {
        const result = loadRevertGuardPolicy(join(ctx.universeRoot, 'missing.yaml'));
        return simWorldFailure(`Missing policy returned depth ${result.depth}`);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        ctx.recorder.event('policy.read-failed', { code });
        if (code !== 'ENOENT') return simWorldFailure(`Expected ENOENT, got ${code}`);
      }

      writeFileSync(path, '');
      const empty = parse(readFileSync(path, 'utf8'));
      const versionVerified = empty?.version === 1;
      const depthVerified = empty?.revert_guard?.depth === 50;
      try {
        const result = loadRevertGuardPolicy(path);
        return simWorldFailure(`Empty policy returned depth ${result.depth}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.recorder.event('policy.empty-rejected', { versionVerified, depthVerified, message });
        if (versionVerified || depthVerified || message !== 'revert-guard policy: version must be 1') {
          return simWorldFailure(`Unexpected empty policy verification: ${versionVerified}, ${depthVerified}, ${message}`);
        }
      }
      return { ok: true };
    },
  },
];
