// SIM-WORLD supervisors · CLAUDE-SUBSCRIPTION-HANDS (대표 11-30 06:5x «서브에이전트도 섞어 달라 · 3번째 Claude 구독 … 구독 소진이
// 필요 · 자연스럽게 보드의 일을 배정받으려면?»). The shipped policy (graphs/policies/claude-hands.yaml) ⊕ the shipped seat roles
// (graphs/policies/seat-roles.yaml) over the product's kit (src/kit/claude-hands) and the product's work-event fold
// (src/fed-state/work-event.ts). Only the outside is faked (clock · board cells · CLI fuel lines).
//   CLAUDE-HANDS-PULL   L — a Claude hand's pane = `env CLAUDE_CONFIG_DIR=<home>/.claude-third claude … --model opus` · the
//                           coordinators' own account (default) is refused · the hand is an ordinary HAND-<nn> pool hand
//                       H — hard cells (hot file · RED/tsc ⊕ a prior attempt) are hinted to idle Claude hands in priority
//                           order · docs / held / decision cells are not · an id glob the BOARD declares routes an easy cell
//                       P — the claim row carries the fingerprint: runtime claude-code · model claude/opus · coordinator TC
//   CLAUDE-HANDS-FUEL   the guardian's pace over the CLI's own rate_limit_event (the 11-30 07:0x measured line, literal):
//                       no sample → 1 · under pace → +1 · over pace → −1 · near the limit → 0 · overage → 0 · window full → 0 ·
//                       five_hour hold · stale → hold (0 → resample) · a stop whose window reset → resample · max 4
// Literal expectations (OPS-RULES 11) · placeholder seats only · LLM 0 · no ssh · no mail. Seeds move only noise, never a verdict.
import { join, resolve } from 'node:path';
import type { Fact } from '../../../fed-state/ledger.js';
import { claimUsage, handUsageEvents, workEventFact } from '../../../fed-state/work-event.js';
import {
  claudeCellHints, claudeFingerprint, claudeHandLaunch, fuelLine, fuelSampleFromEvent, parseClaudeHandsPolicy, planClaudeHands,
  type ClaudeHandsPolicy, type FuelSample, type RouteCell,
} from '../../../kit/claude-hands/index.js';
import { loadSeatRoles, seatRuleOf } from '../../../kit/seat-area/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { llmPackView } from '../../../kit/resource-facts/llm-pack.js';

const repo = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
export const policy: ClaudeHandsPolicy = parseClaudeHandsPolicy(llmPackView('claude-hands'));
const MIN = 60_000; // not-policy: one minute in ms (scenario clock unit)
const H = 60 * MIN; // not-policy: one hour in ms (scenario clock unit)

/** The 11-30 07:0x measured `rate_limit_event` line (CLI 2.1.332 · ~/.claude · uuid/session dropped) — literal. */
export const MEASURED_1130 = '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1796342400,"rateLimitType":"seven_day","overageStatus":"allowed","overageResetsAt":1796083200,"isUsingOverage":true,"overageInUse":true,"unifiedWindows":{"seven_day":{"utilization":1,"resetsAt":1796342400,"status":"rejected","surpassedThreshold":1}}}}';

async function pull(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // L — the pane command and the account rule.
  const third = claudeHandLaunch('third', policy, '/home/u');
  if (!('command' in third) || third.command.join(' ') !== 'env CLAUDE_CONFIG_DIR=/home/u/.claude-third claude --dangerously-skip-permissions --model opus')
    return fail('L-launch', third);
  const own = claudeHandLaunch('default', policy, '/home/u');
  if (!('error' in own) || own.error !== 'account default is not a hands account (hands: false)') return fail('L-default-refused', own);
  const roles = loadSeatRoles(join(repo, 'graphs/policies/seat-roles.yaml'));
  const rule = seatRuleOf('HAND-31', roles);
  if (rule.key !== 'HAND-*' || rule.rule.kind !== 'hand' || rule.rule.pool !== true) return fail('L-pool-hand', rule);
  // H — the board: hard cells hinted first · noise = seeded easy docs cells that must never be hinted.
  const noise = Math.floor(ctx.random() * 6);
  const cells: RouteCell[] = [
    { id: 'ELS-SERVER-SPLIT', status: 'yellow', priority: 'P1', paths: ['src/els/server.ts'] },
    { id: 'GRAPH-RED-TSC', status: 'yellow', priority: 'P0', paths: ['src/kit/a/index.ts', 'src/kit/a/b.ts', 'src/kit/a/c.ts'], priorAttempts: 1 },
    { id: 'DOCS-NOTE', status: 'yellow', priority: 'P0', paths: ['docs/x.md'] },
    { id: 'HELD-HOT', status: 'yellow', priority: 'P0', paths: ['src/tui/entry.ts'], writer: 'HAND-02' },
    { id: 'DECIDE-HOT', status: 'yellow', priority: 'P0', dispatchKind: 'decision', paths: ['src/tui/entry.ts'] },
    { id: 'DONE-HOT', status: 'green', priority: 'P0', paths: ['src/tui/entry.ts'] },
    ...Array.from({ length: noise }, (_, i): RouteCell => ({ id: `DOC-${i}`, status: 'yellow', priority: 'P0', paths: [`docs/n${i}.md`] })),
  ];
  const one = claudeCellHints({ policy, cells, idleClaudeHands: ['HAND-31'] }).map((h) => `${h.cell}→${h.seat}`).join(',');
  if (one !== 'GRAPH-RED-TSC→HAND-31') return fail('H-one-hand', one);
  const two = claudeCellHints({ policy, cells, idleClaudeHands: ['HAND-31', 'HAND-32'] });
  if (two.map((h) => `${h.cell}→${h.seat} ${h.why}`).join(' | ') !== 'GRAPH-RED-TSC→HAND-31 hard (3 files, RED/tsc fix, 1 prior attempt(s)) | ELS-SERVER-SPLIT→HAND-32 hard (hot src/els/server.ts)')
    return fail('H-two-hands', two);
  if (claudeCellHints({ policy, cells, idleClaudeHands: [] }).length !== 0) return fail('H-no-hand', 'hinted with no idle Claude hand');
  // An id glob the BOARD declares Claude-first routes an easy cell too.
  const declared = { ...policy, route: { ...policy.route, cells: ['DESIGN-*'] } };
  const design = claudeCellHints({ policy: declared, cells: [{ id: 'DESIGN-GRAPH-API', status: 'yellow', priority: 'P2', paths: ['docs/design.md'] }], idleClaudeHands: ['HAND-31'] });
  if (design.map((h) => `${h.cell}→${h.seat} ${h.why}`).join(',') !== 'DESIGN-GRAPH-API→HAND-31 cell DESIGN-*') return fail('H-id-glob', design);
  // P — the claim row the hand's `eln work next` writes carries the fingerprint through the product's fold.
  const usage = claimUsage({ outcome: 'claimed', cell: 'GRAPH-RED-TSC', from: 'TC' }, claudeFingerprint(policy));
  const facts: Fact[] = [{ ...workEventFact({ seat: 'HAND-31', cell: 'GRAPH-RED-TSC', event: 'claimed', source: 'work-next', ...usage }), ts: '2026-11-30T00:00:00.000Z' } as Fact];
  const ev = handUsageEvents(facts).map((e) => `${e.seat} ${e.cell} ${e.event} ${e.runtime} ${e.model} ${e.coordinator}`).join(',');
  if (ev !== 'HAND-31 GRAPH-RED-TSC claimed claude-code claude/opus TC') return fail('P-fingerprint', ev);
  ctx.recorder.event('claude-hands-pull', {
    seed: ctx.seed,
    engine: ctx.engine,
    noise,
    one,
    two: two.map((h) => `${h.cell}→${h.seat}`),
    declared: design.map((h) => `${h.cell}→${h.seat}`),
    fingerprint: ev,
  });
  return { ok: true };
}

const T0 = Date.parse('2026-11-30T00:00:00.000Z');
const RESET = T0 + 72 * H;
const THIRD = 'third'; // the hands account of graphs/policies/claude-hands.yaml
const sample = (at: number, used: number, extra: Partial<FuelSample> & { five?: number } = {}): FuelSample => ({
  account: THIRD, at, overage: false, status: 'allowed',
  windows: { seven_day: { used, resetsAt: RESET, status: 'allowed' }, ...(extra.five !== undefined ? { five_hour: { used: extra.five, resetsAt: at + 2 * H, status: 'allowed' } } : {}) },
  ...(extra.overage !== undefined ? { overage: extra.overage } : {}), ...(extra.status ? { status: extra.status } : {}), ...(extra.windows ? { windows: extra.windows } : {}),
});
// The production policy intentionally pauses Claude hands (#45970). Exercise the pacing
// algorithm with an explicit simulated capacity without re-enabling the live pool.
const pacingPolicy: ClaudeHandsPolicy = { ...policy, scale: { min: 0, max: 4, step: 1, start: 1 } };
const planOf = (samples: FuelSample[], live: number, now: number) => {
  const p = planClaudeHands({ policy: pacingPolicy, samples, live: { third: live }, now });
  return p.accounts.map((a) => `${a.account} ${a.live}→${a.target} ${a.reason}`).join(',');
};

async function fuel(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const off = Math.floor(ctx.random() * 5) * MIN; // seeded: the tick lands 0–4 min after the newest sample
  const at1 = T0 + 60 * MIN; const now = at1 + off;
  // The paused operating policy still refuses to start a hand without a sample.
  const paused = planClaudeHands({ policy: { ...pacingPolicy, scale: { min: 0, max: 0, step: 1, start: 0 } }, samples: [], live: { third: 0 }, now });
  if (paused.accounts.map(a => `${a.account} ${a.live}→${a.target} ${a.reason}`).join(',') !== 'third 0→0 no-sample') return fail('F0-paused', paused);
  const rows: Array<[string, string, string]> = [
    ['F1-no-sample', planOf([], 0, now), 'third 0→1 no-sample'],
    ['F2-pace-under', planOf([sample(T0, 0.10), sample(at1, 0.105)], 1, now), 'third 1→2 pace-under'],
    ['F3-pace-over', planOf([sample(T0, 0.10), sample(at1, 0.13)], 3, now), 'third 3→2 pace-over'],
    ['F3b-pace-ok', planOf([sample(T0, 0.10), sample(at1, 0.112)], 2, now), 'third 2→2 pace-ok'],
    ['F4-near-limit', planOf([sample(T0, 0.90), sample(at1, 0.96)], 3, now), 'third 3→0 stop-at'],
    ['F5-overage', planOf([sample(at1, 0.5, { overage: true })], 2, now), 'third 2→0 overage'],
    ['F5b-window-full', planOf([sample(at1, 1, { status: 'rejected', windows: { seven_day: { used: 1, resetsAt: RESET, status: 'rejected' } } })], 2, now), 'third 2→0 window-full'],
    ['F6-five-hour-hold', planOf([sample(T0, 0.10), sample(at1, 0.105, { five: 0.92 })], 1, now), 'third 1→1 five-hour-hold'],
    ['F7-stale-hold', planOf([sample(T0, 0.10)], 2, T0 + 120 * MIN + off), 'third 2→2 stale'],
    ['F7b-stale-resample', planOf([sample(T0, 0.10)], 0, T0 + 120 * MIN + off), 'third 0→1 resample'],
    ['F8-stop-then-reset', planOf([{ ...sample(T0, 0.99), windows: { seven_day: { used: 0.99, resetsAt: T0 + H, status: 'allowed' } } }], 0, T0 + 2 * H + off), 'third 0→1 resample'],
    ['F9-max', planOf([sample(T0, 0.10), sample(at1, 0.105)], 4, now), 'third 4→4 pace-under'],
    ['F10-no-pace-yet', planOf([sample(at1, 0.10)], 2, now), 'third 2→2 no-pace'],
  ];
  for (const [id, got, want] of rows) if (got !== want) return fail(id, { got, want });
  // The plan names only hands accounts — the coordinators' own login (default) is never paced into hands.
  const accounts = planClaudeHands({ policy, samples: [], live: {}, now }).accounts.map((a) => `${a.account}:`).join('');
  if (accounts !== 'third:') return fail('F-accounts', accounts);
  // The measured line parses to a stop: overage on, seven_day 100 % — and a non-event line is unknown (null), never a guess.
  const measuredNow = Date.parse('2026-11-29T22:05:00.000Z');
  const s = fuelSampleFromEvent(JSON.parse(MEASURED_1130), 'third', measuredNow);
  if (!s || fuelLine(s) !== 'third · 7d 100% (reset 12-04T00:00Z) · 5h ? · rejected · OVERAGE') return fail('M-parse', s ? fuelLine(s) : null);
  if (planOf([s], 1, measuredNow + MIN) !== 'third 1→0 overage') return fail('M-plan', planOf([s], 1, measuredNow + MIN));
  if (fuelSampleFromEvent({ type: 'result', subtype: 'success' }, 'third', measuredNow) !== null) return fail('M-non-event', 'a result line became a sample');
  ctx.recorder.event('claude-hands-fuel', {
    seed: ctx.seed,
    engine: ctx.engine,
    offsetMin: off / MIN,
    checkedRows: rows.length,
    measured: fuelLine(s),
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'CLAUDE-HANDS-PULL', title: 'a Claude subscription hand = an ordinary HAND-<nn> pool hand: its account home pane (default refused) · hard cells hinted to idle Claude hands by facts · the claim row fingerprint runtime claude-code · model claude/opus', run: pull },
  { id: 'CLAUDE-HANDS-FUEL', title: 'the guardian paces Claude hands over the CLI rate_limit_event: no sample → 1 · under → +1 · over → −1 · near limit / overage / full → 0 · five_hour hold · stale hold · reset → resample · max 4', run: fuel },
];
