// LLM-CURVE-BYPASS-PATHS — the scene. The real usage curve (graphs/policies/llm/mix.yaml usage_curve) through the real selection
// code: Claude at 85 % is under every fixed cap (0.95 · 95 %) but past the curve's 0 point (claude 80 %).
// C1: the door says no for claude 85 % / grok 80 % / agy 96 % (member names map through mix.yaml payers) and yes for codex 85 %.
// C2: llm-route pickRoute skips the curve-off Claude route and picks codex — and with only Claude in the order it returns NO route
//     (the «nothing passed» fallback never revives a curve-off payer). Control: the same input with the curve forced to 1 picks
//     Claude — the fixed cap alone lets it through, the door is what blocks it.
// C3: the supply split (kit/llm-supply splitByPace — the review split's engine) gives the curve-off Claude member 0 %, not a floor share.
// C4: the static check (scripts/ratchets/llm-curve-door.ts) reports 0 bypass over every registered selection site.
import { checkSites, readRegistry } from '../../../../scripts/ratchets/llm-curve-door.js';
import { curveAllows } from '../../../kit/resource-facts/llm-mix.js';
import { splitByPace } from '../../../kit/llm-supply/index.js';
import { pickRoute, type RoutePolicy, type UsageRow } from '../../../llm-route/router.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const H = 3_600_000;
const routes: RoutePolicy['routes'] = {
  'claude-sub': { provider: 'claude', accounts: ['default'], engine: 'claude-acp', model: 'claude', cost: 'subscription' },
  'terra-sub': { provider: 'codex', accounts: ['default'], engine: 'codex', model: 'terra', cost: 'subscription' },
};
const policy = (order: string[]): RoutePolicy => ({ version: 1, capPct: 95, alarmTo: 'OP', routes, uses: { review: { order } } });
const usage: UsageRow[] = [
  { provider: 'claude', account: 'default', usedPercent: 85, status: 'ok' },
  { provider: 'codex', account: 'default', usedPercent: 50, status: 'ok' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LLM-CURVE-BYPASS-PATHS-PROOF',
  title: 'A payer the usage curve turned off is never chosen, though it is under every fixed cap',
  async run(ctx) {
    const nowMs = Date.UTC(2026, 11, 20, 0, 0);
    const door = {
      claude85: curveAllows('claude', 85), claudeAcpMember85: curveAllows('claude-acp', 85), grok80: curveAllows('grok', 80),
      agy96: curveAllows('agy', 96), codex85: curveAllows('codex', 85), unknown: curveAllows('claude', null),
    };
    const routed = pickRoute({ policy: policy(['claude-sub', 'terra-sub']), use: 'review', usage, health: {}, nowMs });
    const onlyClaude = pickRoute({ policy: policy(['claude-sub']), use: 'review', usage, health: {}, nowMs });
    const control = pickRoute({ policy: policy(['claude-sub', 'terra-sub']), use: 'review', usage, health: {}, nowMs, curve: () => 1 });
    const split = splitByPace({ base: { 'claude-acp': 50, terra: 50 }, now: nowMs,
      policy: { floorPercent: 5, ceilingPercent: 100, minHours: 1, unknownResetHours: 168 },
      supply: [
        { member: 'claude-acp', blocked: null, accounts: [{ account: 'default', used: 0.85, cap: 0.95, resetsAt: nowMs + 50 * H, blocked: null }] },
        { member: 'terra', blocked: null, accounts: [{ account: 'default', used: 0.5, cap: 1, resetsAt: nowMs + 50 * H, blocked: null }] },
      ] });
    const verdicts = checkSites(readRegistry());
    const seen = {
      door, route: routed.route, onlyClaude: onlyClaude.route, controlRoute: control.route,
      split: split.shares, staticBypass: verdicts.filter(v => v.state !== 'door').length, staticSites: verdicts.length >= 15,
    };
    ctx.recorder.event('llm.curve-door', seen);
    const expected = {
      door: { claude85: false, claudeAcpMember85: false, grok80: false, agy96: false, codex85: true, unknown: true },
      route: 'terra-sub', onlyClaude: null, controlRoute: 'claude-sub',
      split: { 'claude-acp': 0, terra: 100 }, staticBypass: 0, staticSites: true,
    };
    return JSON.stringify(seen) === JSON.stringify(expected) ? { ok: true }
      : simWorldFailure(JSON.stringify({ seen, expected }), 'usage-curve door');
  },
}];
