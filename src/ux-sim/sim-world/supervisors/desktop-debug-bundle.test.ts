import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDesktopDebugBundle } from '../../../desktop/debug-bundle.js';

describe('desktop debug bundle', () => {
  test('emits red supervisors/DESKTOP-DEBUG-BUNDLE harness goal input from probe recording contract diff', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'desktop-debug-'));
    try {
      const recording = join(dir, 'recording.txt');
      await writeFile(recording, 'synthetic recording');
      const input = { probe: { ok: false, summary: 'element missing' }, recording, expected: { element: 'visible' }, actual: { element: 'missing' } };
      const result = await buildDesktopDebugBundle(input);
      expect(result.status).toBe('red');
      expect(result.redScene).toEqual({ world: 'supervisors', id: 'DESKTOP-DEBUG-BUNDLE' });
      expect(result.contractDiff).toEqual([{ key: 'element', expected: 'visible', actual: 'missing' }]);
      expect(result.harnessGoalInput?.recording).toBe(recording);
      for (const edge of [
        { ...input, actual: input.expected },
        { ...input, recording: null },
        { ...input, recording: join(dir, 'absent') },
        { ...input, probe: { ok: true, summary: 'healthy' } },
      ]) {
        const result = await buildDesktopDebugBundle(edge);
        expect(result.status).toBe('incomplete');
        expect(result.redScene).toBeNull();
        expect(result.harnessGoalInput).toBeNull();
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
