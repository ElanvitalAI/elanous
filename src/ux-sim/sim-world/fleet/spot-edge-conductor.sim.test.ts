// SPOT-EDGE-SCENES — the conductor half pinned: what the real code does today at ⓐ ⓑ ⓒ ⓜ (gaps included, so a fix flips a test).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneA, sceneBTimeline, sceneC, sceneM } from './spot-edge-conductor.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'spot-edge-'));

describe('SPOT-EDGE conductor scenes', () => {
  test('ⓐ notice → parked and resumed on the next host', async () => {
    const o = await sceneA(tmp());
    expect(o.ok).toBe(true);
  });

  test('ⓑ vanish: lost at once only inside the going-away grace — otherwise after unreachable_ticks (gap SPOT-GOING-AWAY-FACT-TTL)', async () => {
    const inside = await sceneBTimeline(tmp(), 1, 1);
    const after = await sceneBTimeline(tmp(), 1, 5);
    // 출처: #45387 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    expect(inside).toMatchObject({ factWritten: true, goneByMinAfterWatch: 2, lostTick: 1, goal: { attempts: 0, status: 'verified' } });
    // 출처: #45387 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    expect(after).toMatchObject({ factWritten: true, lostTick: 2, goal: { attempts: 0, status: 'verified' } });
  });

  test('ⓒ torn notice checkpoint → pull fails, resume from the last intact checkpoint', async () => {
    const o = await sceneC(tmp());
    expect(o).toMatchObject({ pullFailed: true, placeErr: null, placedOn: 'hand-next', resumed: true, files: ['a.ts'] });
  });

  test('ⓜ requeue loop is bounded but never demoted to a fixed host (gap SPOT-REQUEUE-DEMOTE-FIXED)', () => {
    const o = sceneM(tmp(), 1);
    expect(o.end).toBe('card');
    expect(o.demotedToFixed).toBe(false);
    expect(o.spotPlacements).toBe(o.requeueMax + 1);
    // 출처: #45387 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    expect(o.goal).toMatchObject({ status: 'card', cls: 'infra-persistent', attempts: 0 });
  });
});
