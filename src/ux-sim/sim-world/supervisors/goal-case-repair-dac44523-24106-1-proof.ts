// Test discovery must ignore symlinks without concealing real filesystem errors.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listTestFiles } from '../../../../scripts/ratchets/test-interference-patterns.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-DAC44523-24106-1-PROOF',
  title: 'Dangling symlinks do not break test discovery',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'test-discovery');
    mkdirSync(root, { recursive: true });
    try {
      mkdirSync(join(root, 'nested'));
      writeFileSync(join(root, 'nested', 'ordinary.test.ts'), '');
      symlinkSync('missing', join(root, 'latest'));
      symlinkSync('.', join(root, 'cycle'));
      const files = listTestFiles(root);
      if (JSON.stringify(files) !== '["nested/ordinary.test.ts"]') return simWorldFailure('wrong test files', JSON.stringify(files));
      let failed = false;
      try { listTestFiles(join(root, 'missing')); } catch { failed = true; }
      if (!failed) return simWorldFailure('missing directory was accepted', 'expected filesystem error');
      ctx.recorder.event('test-discovery', { files, missingDirectoryRejected: failed });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
