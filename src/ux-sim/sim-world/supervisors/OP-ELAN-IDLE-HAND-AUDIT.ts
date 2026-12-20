// OP-ELAN-IDLE-HAND-AUDIT — the OP organ's flow audit (kit/op-mandate/flow-audit ⊕ flow-audit-live) on the shipped policy
// (graphs/policies/op-flow-audit.yaml) and the shipped act doors (coordinator-authority.yaml organs.op · kit/elan-organ/act-doors).
// Replay 12-20 22:00–01:00 KST: lands 3/h against the phase target · ~10 idle hands · a DSP merge missing from the HQ install.
// Ticks every 5 min for 75 min on a fresh state root per case · fakes = the eln door (records argv · «#n» msg id) and the two act ports.
//   lands  — red from t0 → ONE order to TC at t60 (top refusals on it · --intent request) · none after
//   idle   — 10 idle seats → DSP at t20 · TC ⊕ OP's stand-in assign door once at t30 (reason op-elan-fallback) · none after
//   install — two high-leverage merges not installed, lands red → one TC order per merge ⊕ rail.now once (an emit after a merge
//             covers it) · a transient emit failure retries next tick without a second order
//   claims-unread — the DSP claim ledger unread → idle unmeasured → nothing
//   normal — lands over target · 10 idle seats of which 6 hold a DSP claim (4 ≤ 5) · install current → 0 orders · 0 acts
// Mutants (the sim test): no streak memory · no sustain (orders at t0) → RED. No shadow mode.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFlowAudit, type FlowAuditPolicy, type FlowFacts } from '../../../kit/op-mandate/flow-audit.js';
import { runFlowAudit } from '../../../kit/op-mandate/flow-audit-live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-20T13:00:00Z'); // 22:00 KST
const MIN = 60_000;
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });
const SEATS = Array.from({ length: 10 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
const SHA = 'cb69f1ee255a'.padEnd(40, '0');
const SHA2 = 'c6801c14a035'.padEnd(40, '0');

export type FlowRunner = typeof runFlowAudit;
interface Tick { readonly min: number; readonly orders: readonly { to: string; key: string; argv: readonly string[] }[]; readonly acts: readonly { door: string; id: string; why: string }[] }

/** 16 ticks (t0 … t75 every 5 min) of one case on its own state root. */
function play(ctx: SimWorldScenarioContext, name: string, facts: (nowMs: number) => FlowFacts, run: FlowRunner, policy: FlowAuditPolicy,
  /** the act port's answer per call (default: done) */ answer: (n: number) => boolean | { ok: boolean; transient?: boolean } = () => true): Tick[] {
  const root = join(ctx.universeRoot, `op-flow-${name}-s${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const out: Tick[] = [];
  let msg = 900; let calls = 0;
  for (let min = 0; min <= 75; min += 5) {
    const nowMs = T0 + min * MIN;
    const acts: { door: string; id: string; why: string }[] = [];
    const port = (door: string) => ({ run: (_d: string, item: { id: string; why: string }) => { acts.push({ door, id: item.id, why: item.why }); return answer(calls++); } });
    const row = run({ root, nowMs, version: '0.4.22', facts: facts(nowMs), policy, door: () => ({ rc: 0, out: `#${++msg} OP → x [request]` }),
      ports: { [policy.idle.fallback.door]: port(policy.idle.fallback.door), [policy.install.door]: port(policy.install.door) } });
    out.push({ min, orders: row.orders.map(o => ({ to: o.to, key: o.key, argv: o.argv })), acts });
  }
  return out;
}
const base = (o: Partial<FlowFacts>): FlowFacts => ({ landsPerHour: 60, phaseLandTarget: 50, refusalTop: [], idleSeats: [], claims: [], uninstalled: [], ...o });
const at = (ticks: readonly Tick[]) => ticks.flatMap(t => t.orders.map(o => `${t.min}:${o.key}→${o.to}`).concat(t.acts.map(a => `${t.min}:act ${a.door} ${a.id}`)));

export function checkFlowAudit(ctx: SimWorldScenarioContext, run: FlowRunner = runFlowAudit, policy: FlowAuditPolicy = loadFlowAudit()): SimWorldScenarioOutcome {
  const refusalTop = [{ class: 'review-hold', count: 9 }, { class: 'shard-red', count: 4 }];
  const lands = play(ctx, 'lands', () => base({ landsPerHour: 3, refusalTop }), run, policy);
  if (JSON.stringify(at(lands)) !== JSON.stringify(['60:lands→TC'])) return fail('lands: one TC order at t60', at(lands));
  const la = lands.find(t => t.orders.length)!.orders[0]!.argv;
  if (!la.includes('--intent') || la[la.indexOf('--intent') + 1] !== 'request' || !la.includes('--needs-ack')) return fail('lands: order is an --intent request with --needs-ack', la);
  const body = la.at(-1) ?? '';
  if (!body.includes('착지 3/h < 목표 50/h') || !body.includes('review-hold 9 · shard-red 4')) return fail('lands: value · phase target · top refusals on the order', body);

  const idle = play(ctx, 'idle', () => base({ idleSeats: SEATS }), run, policy);
  const wantIdle = ['20:idle→DSP', '30:idle-escalate→TC', ...SEATS.slice(0, policy.idle.fallback.max_hands).map(s => `30:act ${policy.idle.fallback.door} ${s}`)];
  if (JSON.stringify(at(idle)) !== JSON.stringify(wantIdle)) return fail('idle: DSP at t20 · TC ⊕ stand-in assign once at t30', at(idle));
  if (!idle.flatMap(t => t.acts).every(a => a.why.startsWith(policy.idle.fallback.reason))) return fail('idle: act rows carry reason op-elan-fallback', idle.flatMap(t => t.acts));

  // two high-leverage merges, neither installed: the older (DSP · by subject) lags at t20, the newer (canary · by path only) at t30 →
  // one TC order per merge · rail.now once at t20 (an emit after the newer merge covers it — the rail installs main's tip)
  const merge = { sha: SHA, atMs: T0, subject: '[OP] P0 Protect DSP ticks at the think cap (DSP-TICK-STARVED-THINK-CAP-FU) (#48653)', paths: ['graphs/policies/tick-spawn.yaml', 'src/loops/trigger-registry.ts'] };
  const newer = { sha: SHA2, atMs: T0 + 10 * MIN, subject: '[OP] Allow verified drafts through PR steward (#48666)', paths: ['src/kit/pr-steward/fleet-canary.ts'] };
  const install = play(ctx, 'install', () => base({ landsPerHour: 3, uninstalled: [newer, merge] }), run, policy);
  const inst = at(install).filter(x => !x.endsWith('lands→TC'));
  const wantInst = [`20:install:${SHA}→TC`, `20:act ${policy.install.door} ${SHA}`, `30:install:${SHA2}→TC`];
  if (JSON.stringify(inst) !== JSON.stringify(wantInst)) return fail('install: one TC order per merge ⊕ rail.now once at t20', at(install));
  // the emit fails once (transient · the order went out): the act is tracked apart from the order → retried next tick, order not resent
  const retry = at(play(ctx, 'install-retry', () => base({ landsPerHour: 3, uninstalled: [merge] }), run, policy, n => (n === 0 ? { ok: false, transient: true } : true))).filter(x => !x.endsWith('lands→TC'));
  if (JSON.stringify(retry) !== JSON.stringify([`20:install:${SHA}→TC`, `20:act ${policy.install.door} ${SHA}`, `25:act ${policy.install.door} ${SHA}`])) return fail('install: a failed rail.now retries next tick · the order once', retry);
  // the DSP claim ledger unread → idle unmeasured: no order, no stand-in assign
  const unread = at(play(ctx, 'claims-unread', () => base({ idleSeats: SEATS, claims: null }), run, policy));
  if (unread.length) return fail('idle: claim ledger unread = unmeasured · 0 orders · 0 acts', unread);

  const normal = play(ctx, 'normal', (nowMs) => base({ idleSeats: SEATS, claims: SEATS.slice(0, 6).map(seat => ({ seat, atMs: nowMs - 5 * MIN, outcome: 'claimed' })),
    uninstalled: [{ ...merge, paths: ['docs/x.md'], subject: 'docs: note' }] }), run, policy);
  if (at(normal).length) return fail('normal: 0 orders · 0 acts', at(normal));

  ctx.recorder.event('op-elan-idle-hand-audit', { lands: at(lands), idle: at(idle).length, install: inst, retry });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'OP-ELAN-IDLE-HAND-AUDIT', title: 'OP 엘란 흐름 감사 — 착지 미달 1h → TC · 쉬는 손 20분 → DSP · 30분 → TC ⊕ 대행 배정 · 고승수 미설치 20분 → TC ⊕ rail.now', run: async (ctx) => checkFlowAudit(ctx) },
];
