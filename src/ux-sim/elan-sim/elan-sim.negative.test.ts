import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { MIN_MS, type ElanSimEvent } from './binder.js';
import { bindGateDeskScale, GATE_DESK_SCALE } from './gate-desk-scale.js';
import { exitCodeOf, runElanSimScene } from './run.js';
import { parseElanSimScene } from './scene.js';

const REPO = resolve(import.meta.dir, '../../..');
const scene = (text: string) => {
  const p = parseElanSimScene(text);
  if (!p.scene) throw new Error(p.errors.join('\n'));
  return p.scene;
};

describe('ELAN-SIM-M0 · negative and honest cases', () => {
  const brdText = readFileSync(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'utf8');

  test('a wrong expectation (cell-add acted · a card to OP) is a fail with the row named · exit 1', async () => {
    const wrong = brdText.replace('  - { tick: 1, kind: acted, row: ask-dsp }', '  - { tick: 1, kind: acted, row: cell-add }').replace('  - { kind: card, to: OP, none: true }', '  - { kind: card, to: OP }');
    const x = await runElanSimScene(scene(wrong));
    expect(x.verdict).toBe('fail');
    expect(x.expect.filter(r => !r.pass).map(r => r.why)).toEqual(['acted row=cell-add @1 없음 (같은 종류: @1 ask-dsp)', 'card to=OP 없음']);
    expect(exitCodeOf([{ file: 'x', receipt: x, errors: [] }])).toBe(1);
  });

  test('an unsupported kind (dsp.observe, lint clean) is «unsupported» with the kind named · exit 2 — never a pass', async () => {
    const x = await runElanSimScene(scene('schema: elan-sim-scene@1\nid: DSP-PLAIN\nagent: dsp\nstart: "2026-12-12T00:00:00Z"\nticks: [{}]\nexpect: [{ kind: acted }]\n'));
    expect(x.verdict).toBe('unsupported');
    expect(x.kind).toBe('dsp.observe');
    expect(x.reason).toBe('unsupported-kind dsp.observe — M0 바인더: bottleneck-doctor.diagnose, coord-homeostasis.observe, elan-organ.observe, gate-desk.scale, guardian.pulse, judge-butler.tick, rights-turn.observe, run-doctor.observe');
    expect(exitCodeOf([{ file: 'x', receipt: x, errors: [] }])).toBe(2);
  });

  test('brain replay (or live) is «unsupported» in M0 · exit 2', async () => {
    const x = await runElanSimScene(scene(brdText.replace('llm: stub', 'llm: replay')));
    expect(x.verdict).toBe('unsupported');
    expect(x.reason).toBe('brain replay — M0 는 stub 만 돈다(replay·live 미지원)');
  });

  test('a tick that throws (unsupported subgraph in the overlaid body) is «error» with the reason · exit 2 — even with only negative expectations', async () => {
    const x = await runElanSimScene(scene(brdText
      .replace('    rights_turn: { pull: null }', '  replace:\n    - { from: "{ node_id: risk-respond, kind: risk-report.respond", to: "{ node_id: risk-respond, kind: subgraph" }')
      .replace(/expect:[\s\S]*$/u, 'expect:\n  - { kind: card, to: CEO, none: true }\n')));
    expect(x.verdict).toBe('error');
    expect(x.reason).toBe('tick 1 threw: supervisor tick refused: subgraph execution is not supported');
    expect(exitCodeOf([{ file: 'x', receipt: x, errors: [] }])).toBe(2);
  });

  test('--ticks N: the trace stops at N (no future alarm in a prefix run)', async () => {
    const f = readFileSync(join(REPO, 'src/ux-sim/elan-sim/scenes/federation/HOLD-PINGPONG-SPLIT1-HAND04.yaml'), 'utf8');
    const s = scene(f);
    expect((await runElanSimScene(s, { ticks: 5 })).alarms).toEqual([]);
    expect((await runElanSimScene(s, { ticks: 6 })).alarms.length).toBe(2);
    // a ticked scene: its trace may not outrun its ticks (parse error) · --ticks N on a 6-tick world keeps rows t ≤ N
    expect(parseElanSimScene(f.replace('agent: federation', 'agent: brd').replace('trace:', 'ticks:\n  - { wake: false }\ntrace:')).errors[0]).toBe('scene: trace[2].t 2 > ticks 1 — a trace row after the last tick never runs');
    const sixTicks = scene(f.replace('agent: federation', 'agent: brd').replace('trace:', `ticks:\n${'  - { wake: false }\n'.repeat(6)}trace:`));
    expect((await runElanSimScene(sixTicks, { ticks: 5 })).alarms).toEqual([]);
    expect((await runElanSimScene(sixTicks, { ticks: 50 })).alarms.length).toBe(2);
  });

  test('expect count: exactly N matching events', async () => {
    const x = await runElanSimScene(scene(brdText.replace('  - { tick: 1, kind: mail, to: DSP }', '  - { tick: 1, kind: mail, to: DSP, count: 2 }')));
    expect(x.expect.filter(r => !r.pass).map(r => r.why.split(' — ')[0])).toEqual(['mail to=DSP @1 ×1 (기대 ×2)']);
  });

  test('a scene that does not parse / no scenes → exit 2', () => {
    expect(exitCodeOf([{ file: 'x', receipt: null, errors: ['bad'] }])).toBe(2);
    expect(exitCodeOf([])).toBe(2);
  });

  test('assumptions = one Weave Play set: seed · clock · llm read · other keys one warning · a <file>#<set> ref one warning', () => {
    const s = scene('schema: elan-sim-scene@1\nid: A-SET\nagent: brd\nassumptions: { seed: 7, clock: "2026-12-12T09:00:00+09:00", llm: stub, stubs: {}, grid: {}, budgetUsd: 0.5 }\nexpect: [{ kind: acted }]\n');
    expect(s.seed).toBe(7);
    expect(s.start).toBe('2026-12-12T00:00:00.000Z');
    expect(s.brain).toBe('stub');
    expect(s.warnings).toEqual(['assumptions: budgetUsd · grid · stubs — M0 는 seed·clock·llm 만 읽는다(나머지 무시)']);
    const r = parseElanSimScene('schema: elan-sim-scene@1\nid: A-REF\nagent: brd\nstart: "2026-12-12T00:00:00Z"\nassumptions: "feed.play.yaml#기본"\nexpect: [{ kind: acted }]\n');
    expect(r.scene).toBeNull();
    expect(r.errors).toContain('scene: assumptions reference requires the file runner');
  });

  test('scene parse refuses unknown keys · inbound mail (M0) · a scene with no expectations · live brain via assumptions', () => {
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\nhint: x\nexpect: [{ kind: acted }]\n').errors).toEqual(['scene: unknown key hint']);
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\nticks: [{ inbox: [] }]\nexpect: [{ kind: acted }]\n').errors).toEqual(['scene: ticks[0]: unknown key inbox']);   // inbound mail = the `mail` key (TC-ELAN-ACTS-ON-MAIL)
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\nexpect: []\n').errors).toEqual(['scene: expect needs at least one row (a scene without expectations proves nothing)']);
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\noverlay: { replace: [null] }\nexpect: [{ kind: acted }]\n').errors).toEqual(['scene: overlay.replace must be a list of {from, to} strings']);
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nassumptions: { llm: live, clock: "2026-12-12T00:00:00Z" }\nexpect: [{ kind: acted }]\n').errors).toEqual(['scene: assumptions.llm must be replay | stub (live 0)']);
  });

  test('gate-desk.scale budget refusal routes card through raiseCard from GUARDIAN to OP and rejects wrong from', async () => {
    const budgetText = readFileSync(join(REPO, 'graphs/loop-agents/gate-desk/GATE-DESK-BUDGET.yaml'), 'utf8');
    const passReceipt = await runElanSimScene(scene(budgetText));
    expect(passReceipt.verdict).toBe('pass');
    const cardEvent = passReceipt.ticks.flatMap(t => t.events).find(e => e.kind === 'card');
    expect(cardEvent?.from).toBe('GUARDIAN');
    // decision-routing.yaml budget-over assigns OP; GUARDIAN enforces the cap and sends the card.
    expect(cardEvent?.to).toBe('OP');
    expect(passReceipt.ticks.every(t => t.actions.length === 0)).toBe(true);

    const wrongFrom = await runElanSimScene(scene(budgetText.replace('from: GUARDIAN', 'from: OP')));
    expect(wrongFrom.verdict).toBe('fail');
    expect(wrongFrom.expect.filter(r => !r.pass).map(r => r.why)[0]).toContain('from=OP');
  });

  test('bindGateDeskScale evaluates plan.requests on the same tick and routes budget card from GUARDIAN to OP', async () => {
    const events: ElanSimEvent[] = [];
    let tick = 0;
    const { runners } = bindGateDeskScale(REPO, 'GATE-DESK', {
      job_kind: 'pregate-light',
      queued: 3,
      room: 0,
      guardian: { host: 'synthetic-preflight-host', rate_usd: 1, plan_cap_slots: 4, spend_krw: 10000, cap_krw: 10000, usd_krw: 1400 },
    }, ev => events.push({ ...ev, tick }));
    const stateRoot = mkdtempSync(join(tmpdir(), 'gate-desk-scale-test-'));
    try {
      const t0 = Date.parse('2026-12-12T03:00:00.000Z');
      tick = 1;
      await runners[GATE_DESK_SCALE]!({ stateRoot, nowMs: t0 } as Parameters<(typeof runners)[string]>[0]);
      tick = 2;
      await runners[GATE_DESK_SCALE]!({ stateRoot, nowMs: t0 + 3 * MIN_MS } as Parameters<(typeof runners)[string]>[0]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
    expect(events.filter(e => e.kind === 'acted')).toEqual([]);
    expect(events.filter(e => e.tick === 2 && e.kind === 'refused' && e.row === 'scale-up')).toHaveLength(1);
    const card = events.find(e => e.tick === 2 && e.kind === 'card' && e.row === 'scale-up');
    expect(card?.from).toBe('GUARDIAN');
    expect(card?.to).toBe('OP');
  });
});
