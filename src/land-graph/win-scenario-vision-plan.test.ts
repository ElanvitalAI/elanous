import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { parse } from 'yaml';
import { draftVisionPlan } from './win-scenario-vision-plan.js';

const snapshot = { origin: [0, 0], tree: { role: 'Window', children: [] }, masks: [] };
const frame = () => sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toBuffer();

test('sensitive actions require approval even if the adapter denies the risk', async () => {
  for (const action of ['send', 'delete', 'pay', 'credentials', 'install', 'click']) {
    const dir = mkdtempSync(join(tmpdir(), 'win-plan-'));
    try {
      const plan = await draftVisionPlan({ available: () => true, async *chat() {
        yield JSON.stringify({ action, irreversible: false, approved: true, x: 0, y: 1, text: 'private' });
      } }, dir, 'atelier', await frame(), snapshot, 1000);
      expect(plan).toMatchObject({ status: 'draft', irreversible: true });
      expect(parse(readFileSync(join(dir, 'vision-plan.draft.yaml'), 'utf8'))).toEqual({
        schema: 1, after: 'atelier', approved: false, dryRun: true, action, x: 0, y: 1, irreversible: true,
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('invalid coordinates, provider failures and late responses cannot write drafts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'win-plan-'));
  try {
    const png = await frame();
    for (const [x, y] of [[-1, 0], [0, -1], [2, 0], [0, 2], [0.5, 0], [0, '1']]) {
      expect(await draftVisionPlan({ available: () => true, async *chat() {
        yield JSON.stringify({ action: 'click', x, y });
      } }, dir, 'atelier', png, snapshot, 1000)).toEqual({ status: 'rejected' });
    }
    expect(await draftVisionPlan({ available: () => true, async *chat() { throw Error('private'); } },
      dir, 'atelier', png, snapshot, 1000)).toEqual({ status: 'unavailable' });
    expect(await draftVisionPlan({ available: () => true, async *chat() {
      await Bun.sleep(20);
      yield '{"action":"click","x":1,"y":1}';
    } }, dir, 'atelier', png, snapshot, 1)).toEqual({ status: 'unavailable' });
    await Bun.sleep(30);
    expect(readdirSync(dir)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
