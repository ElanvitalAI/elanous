// Exercise the actual router and static ratchet with an isolated synthetic usage snapshot.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSites, readRegistry } from '../../../../scripts/ratchets/llm-curve-door.js';
import { pickRoute, type RoutePolicy, type UsageRow } from '../../../llm-route/router.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LLM-CURVE-BYPASS-PATHS',
  title: 'Brain selections honor the usage curve',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'usage.json');
    writeFileSync(path, JSON.stringify([
      { provider: 'claude', account: 'default', usedPercent: 85, status: 'ok' },
      { provider: 'codex', account: 'default', usedPercent: 50, status: 'ok' },
    ]));
    const usage = JSON.parse(readFileSync(path, 'utf8')) as UsageRow[];
    const policy: RoutePolicy = { version: 1, capPct: 95, alarmTo: 'OP', routes: {
      'claude-sub': { provider: 'claude', accounts: ['default'], engine: 'claude-acp', model: 'claude', cost: 'subscription' },
      'terra-sub': { provider: 'codex', accounts: ['default'], engine: 'codex', model: 'terra', cost: 'subscription' },
    }, uses: { review: { order: ['claude-sub', 'terra-sub'] } } };
    const input = { policy, use: 'review', usage, health: {}, nowMs: Date.UTC(2026, 11, 20) };
    const selected = pickRoute(input);
    const disabled = pickRoute({ ...input, curve: () => 1 });
    const sites = checkSites(readRegistry());
    const actual = { route: selected.route, skipped: selected.skipped, disabled: disabled.route,
      bypass: sites.filter(v => v.state === 'bypass').length, missing: sites.filter(v => v.state === 'missing').length,
      enoughSites: sites.length >= 15 };
    const expected = { route: 'terra-sub', skipped: [{ route: 'claude-sub', reason: '85% used — usage curve ×0 (mix.yaml usage_curve)' }],
      disabled: 'claude-sub', bypass: 0, missing: 0, enoughSites: true };
    ctx.recorder.event('llm.curve-selection', actual);
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
      : simWorldFailure(JSON.stringify({ actual, expected }), 'usage curve selection');
  },
}];
