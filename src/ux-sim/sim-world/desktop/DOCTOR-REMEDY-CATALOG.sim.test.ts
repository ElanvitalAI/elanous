import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './DOCTOR-REMEDY-CATALOG.js';

// 출처: 내부 문서 `DESKTOP-APP` — fake network (40 ms connect timeouts) and fake children; 30 s is a ceiling for slow gate hosts
const TIMEOUT_MS = 30_000;

test('DOCTOR-REMEDY-CATALOG: github mirror when registry+CDN blocked · kit file when all blocked · tampered/forged never reach the installer', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['DRC-INSTALLED-PARTS', 'DOCTOR-REMEDY-CATALOG']);
  for (const scenario of simWorldScenarios) {
    events.length = 0;
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder });
    expect(res).toEqual({ ok: true });
    expect(events).toEqual(['desktop.doctor-remedy.catalog', 'desktop.doctor-remedy.github-mirror', 'desktop.doctor-remedy.all-blocked', 'desktop.doctor-remedy.kit', 'desktop.doctor-remedy.fail-closed',
      'desktop.doctor-remedy.INSTALL_FAILED', 'desktop.doctor-remedy.UPDATE_FAILED', 'desktop.doctor-remedy.CODEX_APPLY_FAILED',
      'desktop.doctor-remedy.PERMISSION_FAILED', 'desktop.doctor-remedy.WSL_LINE_FAILED', 'desktop.doctor-remedy.BLACK_WINDOW']);
  }
}, TIMEOUT_MS);
