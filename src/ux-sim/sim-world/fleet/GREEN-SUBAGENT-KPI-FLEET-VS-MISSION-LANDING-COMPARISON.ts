import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { observe } from './GREEN-SUBAGENT-KPI-FLEET-VS-MISSION-LANDING.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-SUBAGENT-KPI-FLEET-VS-MISSION-LANDING-COMPARISON', title: 'Synthetic fleet versus hand-mission comparison', async run(ctx) {
  try {
    const now = Date.parse('2026-12-24T12:00:00Z');
    const row = await observe(ctx.universeRoot, 'comparison', [
      { at: now - 1800000, pr: 201, origin: 'capsule', body: 'pilot' },
      { at: now - 1800000, pr: 202, origin: 'mission' },
    ]);
    assert.deepEqual([row.hourly.byBody.pilot?.perHour, row.hourly.handMission.perHour, row.daily.byBody.pilot?.perHour, row.daily.handMission.perHour], [1, 1, 1 / 24, 1 / 24], 'U1.8 synthetic comparison');
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'synthetic comparison', diff: String(error instanceof Error ? error.stack : error).slice(0, 2000) }; }
} }];
