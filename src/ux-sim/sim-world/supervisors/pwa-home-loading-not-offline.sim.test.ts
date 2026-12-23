import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { healthStrip } from '../../../../apps/pwa/src/lib/desktop-home.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './pwa-home-loading-not-offline.js';

test('supervisors/PWA-HOME-LOADING-NOT-OFFLINE sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/pwa-home-loading-not-offline.yaml'), 'utf8')).toContain('id: PWA-HOME-LOADING-NOT-OFFLINE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/pwa-home-loading-not-offline.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/PWA-HOME-LOADING-NOT-OFFLINE']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['PWA-HOME-LOADING-NOT-OFFLINE']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pwa-home-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'PWA-HOME-LOADING-NOT-OFFLINE', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

// 수리 끄면 RED — DesktopHome 의 로딩 분기(!body && loadError === null && doctorState === 'healthy')를 지우면
// healthStrip(null, …) 이 첫 렌더부터 red 라인을 내보내므로 위 장면의 첫 단언들이 실패한다.
// 이 직접 단언은 red 라인의 출처가 healthStrip 임을 고정한다 — 수리는 미해결 동안 이 호출을 막는 것.
test('healthStrip — null body 가 red 라인의 출처 · 수리는 미해결 동안 이 호출을 막는다', () => {
  expect(healthStrip(null, null, 15).map((item) => `${item.label}:${item.status}`)).toEqual(["Can't reach Elanous:need"]);
});
