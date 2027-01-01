import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './atelier-motion-script-input.js';

test('desktop/ATELIER-MOTION-SCRIPT-INPUT proves published-note screenplay intake', async () => {
  const root = join(import.meta.dir, '../../../..');
  const universe = await mkdtemp(join(tmpdir(), 'atelier-motion-script-input-'));
  try {
    const pack = await readFile(join(root, 'src/ux-sim/worlds/packs/desktop/ATELIER-MOTION-SCRIPT-INPUT.yaml'), 'utf8');
    const expected = JSON.parse(await readFile(join(root, 'src/ux-sim/worlds/expect/desktop/ATELIER-MOTION-SCRIPT-INPUT.json'), 'utf8'));
    expect(pack).toContain('id: ATELIER-MOTION-SCRIPT-INPUT');
    expect(expected.entries['desktop/ATELIER-MOTION-SCRIPT-INPUT'].expect).toBe('green');
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const result = await simWorldScenarios[0]!.run({
        seed,
        universeRoot: universe,
        recorder: { event: (_name: string, data: unknown) => events.push(data) },
      } as never);
      expect(result).toEqual({ ok: true });
      expect(events[0]).toMatchObject({ parse: 'PASS', shotlist: 'shotlist@1', promotedShots: 3, humanConfirmationRequired: true });
    }
  } finally {
    await rm(universe, { recursive: true, force: true });
  }
});
