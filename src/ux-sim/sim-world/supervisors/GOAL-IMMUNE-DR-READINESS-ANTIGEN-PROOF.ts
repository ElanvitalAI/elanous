import assert from 'node:assert/strict';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadBoardPolicy } from '../../../kit/res-organs/situation-board-live.js';
import type { DrIn } from '../../../kit/res-organs/situation-board.js';
import type { SimWorldScenario } from '../scenario.js';

const base = 'GOAL-IMMUNE-DR-READINESS-ANTIGEN-PROOF';
const cases = [
  { id: base, title: 'Report a failed snapshot before repair is due', target: 'cred-bundle' },
  { id: base + '-STALE', title: 'Detect an expired successful snapshot beside an unreachable probe', target: 'config-bundle' },
  { id: base + '-VERSION', title: 'Group image drift and a failed snapshot in one alert', target: 'golden-image:version, cred-bundle' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(({ id, title, target }) => ({
  id, title,
  async run(ctx) {
    try {
      const policy = loadBoardPolicy();
      const now = new Date('2026-12-22T00:00:00Z');
      const at = now.toISOString();
      const memory = fileMemory(ctx.universeRoot, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
      memory.setLevel('L1', 'OP', 'DR readiness scene', now);
      const tick = (dr: DrIn[]) => {
        const pulse = runResidentPulse({
          stateRoot: ctx.universeRoot, now, memory, probes: () => [], fuelSnapshot: () => null, refreshFuel() {},
          credentials: () => [], scanSecrets: () => [], supervisors: () => [], beat() {}, post: () => 1,
          heavy: () => { throw new Error('No heavy view'); },
          situation: () => ({ policy, input: { nowMs: now.getTime(), hosts: [], lanes: [], freezes: [], spots: [],
            llm: [], mail: [], dr, installed: '2.0.0', ruleValues: {}, seen: {} } }),
        });
        const board = pulse.elan?.situation;
        assert.ok(board && !board.error);
        return board.lines.filter(line => line.startsWith('Immune alert ledger:dr.readiness:'));
      };
      const failed = { id: 'cred-bundle', at, ok: false };
      const image = { id: 'golden-image', at, ok: true, version: '1.0.0' };
      const limit = policy.dr.find(item => item.id === 'config-bundle')?.maxAgeMin;
      assert.ok(limit);
      const config = (age: number) => ({ id: 'config-bundle', at: new Date(+now - age * 60_000).toISOString(), ok: true });
      const unknown: DrIn = { id: 'backup-rpo', at: null, status: 'unreachable', ok: null };
      const alerts = tick(id.endsWith('-STALE') ? [unknown, config(limit + 1)]
        : id.endsWith('-VERSION') ? [failed, image] : [failed]);
      assert.deepEqual(alerts, ['Immune alert ledger:dr.readiness:blocked — ' + target + ' · ' + at]);
      assert.deepEqual(tick([unknown, config(limit), { ...failed, ok: true }, { ...image, version: '2.0.0' }]), []);
      ctx.recorder.event('dr-readiness', { alerts });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: title, diff: String(error instanceof Error ? error.stack : error) };
    }
  },
}));
