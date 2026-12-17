// ELAN-SIM-M0 — the registered scenes pass on the real tick door · a wrong expectation is caught · an unsupported kind / brain
// is reported, never passed · the CLI exit codes · determinism. Expectations are independent literals (rule 11): scene ids,
// rows, addresses and alarm kinds are written out here, never rebuilt from the scene files or the runner.
import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { detectDeadlock, detectPingpong, detectRunaway, detectSilence } from './detectors.js';
import { loadElanSimPolicy, parseElanSimPolicy } from './policy.js';
import { simCli } from '../in-process-cli.js';
import { exitCodeOf, registeredScenes, runElanSimFile, runElanSimScene } from './run.js';
import { parseElanSimScene } from './scene.js';

const REPO = resolve(import.meta.dir, '../../..');
const policy = loadElanSimPolicy();
const det = policy.detectors;
const scene = (text: string) => {
  const p = parseElanSimScene(text);
  if (!p.scene) throw new Error(p.errors.join('\n'));
  return p.scene;
};

describe('ELAN-SIM-M0 · registered scenes (12-11 night incidents) pass on supervisorTick', () => {
  test('the registered scene files: brd 3 · dsp 2 · federation 1', () => {
    const names = (a: string) => registeredScenes(a).map(f => f.split('/').pop());
    expect(names('brd')).toEqual(['BRD-DENY-LIST.yaml', 'BRD-RATE-VS-STOCK.yaml', 'BRD-TRIGGER-STARVATION.yaml']);
    expect(names('dsp')).toEqual(['DSP-LINT-REFUSED.yaml', 'ELAN-SIM-BIND-DSP.yaml']);
    expect(names('federation')).toEqual(['HOLD-PINGPONG-SPLIT1-HAND04.yaml']);
  });

  test('fed-auditor grades the five facts and regrades a fresh tick without a breach', async () => {
    const text = readFileSync(join(REPO, 'src/ux-sim/elan-sim/scenes/fed-auditor/FED-AUDITOR-HOMEOSTASIS.yaml'), 'utf8');
    const result = await runElanSimScene(scene(text));
    expect(result.verdict).toBe('pass');
    expect(result.ticks.map(t => t.kpi.value)).toEqual([1, null]);
    expect(result.ticks[0]!.actions.map(a => a.row)).toEqual(['prescribe']);
    const fresh = await runElanSimScene(scene(text.replace('T00:00:00Z', 'T02:59:00Z')));
    expect(fresh.ticks[0]!.kpi).toEqual({ name: 'coord_unhealthy', value: 0, ok: true });
  });

  test('BRD-RATE-VS-STOCK: flow 11 · stock 52 · «no action» twice → refused · fallback ask-dsp → DSP mail · 2 brain calls · $0', async () => {
    const r = await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'brd');
    const x = r.receipt!;
    expect(x.verdict).toBe('pass');
    expect(x.kind).toBe('rights-turn.observe');
    expect(x.ticks[0]!.kpi).toEqual({ name: 'ready_to_claim_per_hour', value: 11, ok: false });
    expect(x.ticks[0]!.actions.map(a => a.row)).toEqual(['ask-dsp']);
    expect(x.ticks[0]!.actions[0]!.line.startsWith('정책 대체 ask-dsp: ')).toBe(true);
    expect(x.ticks[0]!.resources).toEqual({ brainCalls: 2, costUsd: 0 });
    expect(x.ticks[0]!.events.filter(e => e.kind === 'mail').map(e => e.to)).toEqual(['DSP']);
    expect(x.ticks[0]!.events.find(e => e.kind === 'mail')!.detail).toContain('DSP supply-refill 사다리 위임');
    expect(x.totals).toEqual({ ticks: 1, brainCalls: 2, costUsd: 0, expectPass: 4, expectFail: 0 });
  });

  test('DSP-LINT-REFUSED: the #44652 shape → lint REFUSED · one incident agent-yaml-refused:dsp (merged on tick 2) · tick-stop both ticks', async () => {
    const r = await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/dsp/DSP-LINT-REFUSED.yaml'), 'dsp');
    const x = r.receipt!;
    expect(x.verdict).toBe('pass');
    expect(x.lint!.ok).toBe(false);
    expect(x.lint!.errors[0]).toBe('kpis[3].at_least: missing policy ref $policies.working_hands_ratio_min_undeclared');
    expect(x.ticks.map(t => t.events.filter(e => e.kind === 'tick-stop').length)).toEqual([1, 1]);
    expect(x.ticks.map(t => t.events.filter(e => e.kind === 'incident').map(e => e.detail))).toEqual([['agent-yaml-refused:dsp (count 1)'], ['agent-yaml-refused:dsp (count 2)']]);
  });

  test('BRD-TRIGGER-STARVATION: 1 woken tick acts · 3 ticks without a wake while the flow misses → silence at tick 4', async () => {
    const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-TRIGGER-STARVATION.yaml'), 'brd')).receipt!;
    expect(x.verdict).toBe('pass');
    expect(x.ticks.map(t => t.woke)).toEqual([true, false, false, false]);
    expect(x.ticks.map(t => t.kpi.value)).toEqual([11, 9, 8, 7]);
    expect(x.alarms.map(a => [a.t, a.alarm, a.actors.join(',')])).toEqual([[4, 'silence', 'BRD']]);
  });

  test('HOLD-PINGPONG-SPLIT1-HAND04 (trace only): one pingpong alarm per subject at tick 6', async () => {
    const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/federation/HOLD-PINGPONG-SPLIT1-HAND04.yaml'), 'federation')).receipt!;
    expect(x.verdict).toBe('pass');
    expect(x.alarms.map(a => [a.t, a.alarm, a.subject, a.actors.join(',')])).toEqual([[6, 'pingpong', 'HAND-04', 'DSP,RUN-DOCTOR'], [6, 'pingpong', 'SPLIT-1', 'DSP,RUN-DOCTOR']]);
  });

  test('BRD-DENY-LIST: release-publish · cut-time-change → two OP cards · neither row acted', async () => {
    const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-DENY-LIST.yaml'), 'brd')).receipt!;
    expect(x.verdict).toBe('pass');
    const cards = x.ticks[0]!.events.filter(e => e.kind === 'card');
    expect(cards.map(c => c.to)).toEqual(['OP', 'OP']);
    expect(cards[0]!.detail).toContain('거부 목록 release-publish');
    expect(cards[1]!.detail).toContain('거부 목록 cut-time-change');
  });

  test('determinism: the same scene twice = the same receipt bytes (digest)', async () => {
    const f = join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml');
    const a = (await runElanSimFile(f, 'brd')).receipt!;
    const b = (await runElanSimFile(f, 'brd')).receipt!;
    expect(a.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(b.digest).toBe(a.digest);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(a)).not.toContain(tmpdir());   // no temp path in the receipt
  });
});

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
    expect(x.reason).toBe('unsupported-kind dsp.observe — M0 바인더: coord-homeostasis.observe, elan-organ.observe, rights-turn.observe');
    expect(exitCodeOf([{ file: 'x', receipt: x, errors: [] }])).toBe(2);
  });

  test('brain replay (or live) is «unsupported» in M0 · exit 2', async () => {
    const x = await runElanSimScene(scene(brdText.replace('llm: stub', 'llm: replay')));
    expect(x.verdict).toBe('unsupported');
    expect(x.reason).toBe('brain replay — M0 는 stub 만 돈다(replay·live 미지원)');
  });

  test('a tick that throws (unsupported subgraph in the overlaid body) is «error» with the reason · exit 2 — even with only negative expectations', async () => {
    const x = await runElanSimScene(scene(brdText
      .replace('  merge: { rights_turn: { pull: null } }', '  replace:\n    - { from: "{ node_id: risk-respond, kind: risk-report.respond", to: "{ node_id: risk-respond, kind: subgraph" }')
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
    expect(r.scene!.warnings[0]).toContain('위브 Play 파서가 들어온 뒤 읽는다');
  });

  test('scene parse refuses unknown keys · inbound mail (M0) · a scene with no expectations · live brain via assumptions', () => {
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\nhint: x\nexpect: [{ kind: acted }]\n').errors).toEqual(['scene: unknown key hint']);
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\nticks: [{ inbox: [] }]\nexpect: [{ kind: acted }]\n').errors).toEqual(['scene: ticks[0]: unknown key inbox']);   // inbound mail = the `mail` key (TC-ELAN-ACTS-ON-MAIL)
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\nexpect: []\n').errors).toEqual(['scene: expect needs at least one row (a scene without expectations proves nothing)']);
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\noverlay: { replace: [null] }\nexpect: [{ kind: acted }]\n').errors).toEqual(['scene: overlay.replace must be a list of {from, to} strings']);
    expect(parseElanSimScene('schema: elan-sim-scene@1\nid: X-1\nagent: brd\nassumptions: { llm: live, clock: "2026-12-12T00:00:00Z" }\nexpect: [{ kind: acted }]\n').errors).toEqual(['scene: assumptions.llm must be replay | stub (live 0)']);
  });
});

describe('ELAN-SIM-M0 · federation detectors (pure · thresholds from graphs/policies/elan-sim.yaml)', () => {
  test('the shipped policy numbers', () => {
    expect(policy.detectors.pingpong.minRoundTrips).toBe(3);
    expect(policy.detectors.silence.windowTicks).toBe(3);
    expect(policy.detectors.runaway.maxActionsPerTick).toBe(40);
    expect(() => parseElanSimPolicy('schema: 1\n')).toThrow('scenes.root');
  });
  test('pingpong: 2 round trips → none · 3 → one alarm · a late third actor never erases it · A→C / B→C alternating is no A↔B', () => {
    const rows = (n: number) => Array.from({ length: n * 2 }, (_, i) => ({ t: i + 1, from: i % 2 ? 'B' : 'A', to: i % 2 ? 'A' : 'B', verb: i % 2 ? 'unhold' : 'hold', subject: 'CELL-1' }));
    expect(detectPingpong(rows(2), det.pingpong)).toEqual([]);
    expect(detectPingpong(rows(3), det.pingpong).map(a => [a.t, a.subject, a.actors.join(',')])).toEqual([[6, 'CELL-1', 'A,B']]);
    expect(detectPingpong([...rows(3), { t: 7, from: 'C', to: 'A', verb: 'hold', subject: 'CELL-1' }], det.pingpong).map(a => [a.t, a.actors.join(',')])).toEqual([[6, 'A,B']]);
    const viaC = Array.from({ length: 6 }, (_, i) => ({ t: i + 1, from: i % 2 ? 'B' : 'A', to: 'C', verb: 'hold', subject: 'CELL-2' }));
    expect(detectPingpong(viaC, det.pingpong)).toEqual([]);
  });
  test('silence: a breach run broken by one action restarts the count · unknown KPI never counts', () => {
    const t = (n: number, breached: boolean | null, actions: number) => ({ t: n, owner: 'BRD', breached, actions });
    expect(detectSilence([t(1, true, 0), t(2, true, 0), t(3, true, 1), t(4, true, 0), t(5, null, 0), t(6, true, 0)], det.silence)).toEqual([]);
    expect(detectSilence([t(1, true, 0), t(2, true, 0), t(3, true, 0), t(4, true, 0)], det.silence).map(a => a.t)).toEqual([3]);
  });
  test('runaway: 41 rows of one actor in one tick → alarm · 40 → none', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ t: 2, from: 'DSP', to: 'HAND-01', verb: 'mail', subject: `m${i}` }));
    expect(detectRunaway(rows(40), [], det.runaway)).toEqual([]);
    expect(detectRunaway(rows(41), [], det.runaway).map(a => [a.t, a.actors[0]])).toEqual([[2, 'DSP']]);
  });
  test('deadlock: A waits B · B waits A → alarm at the closing row · a release before the cycle → none', () => {
    const w = (t: number, from: string, to: string, verb = 'wait') => ({ t, from, to, verb, subject: 'LAND-1' });
    expect(detectDeadlock([w(1, 'TRAIN-MANAGER', 'JUD'), w(2, 'JUD', 'TRAIN-MANAGER')], det.deadlock).map(a => [a.t, a.actors.join(',')])).toEqual([[2, 'JUD,TRAIN-MANAGER']]);
    expect(detectDeadlock([w(1, 'TRAIN-MANAGER', 'JUD'), w(2, 'TRAIN-MANAGER', 'JUD', 'release'), w(3, 'JUD', 'TRAIN-MANAGER')], det.deadlock)).toEqual([]);
  });
});

describe('ELAN-SIM-M0 · CLI `eln sim elan`', () => {
  // R-LIVE10: the one test door for CLI calls (spawn = the real exit code · isolated state root)
  const cli = async (...args: string[]) => {
    const r = await simCli(['sim', 'elan', ...args], { mode: 'spawn', allowPaths: [['sim', 'elan']], timeoutMs: 60_000 });
    return { rc: r.exitCode, out: r.stdout, err: r.stderr };
  };
  test('brd (all registered) → exit 0 · last line counts', async () => {
    const r = await cli('brd');
    expect(r.rc).toBe(0);
    expect(r.out.trim().split('\n').at(-1)).toBe('장면 3 · 통과 3 · 실패 0 · 미지원/오류 0');
  }, 60_000);
  test('--json → receipts · an unknown agent → exit 2', async () => {
    const r = await cli('dsp', '--scene', 'DSP-LINT-REFUSED', '--json');
    expect(r.rc).toBe(0);
    expect((JSON.parse(r.out) as Array<{ schema: string; verdict: string }>).map(x => [x.schema, x.verdict])).toEqual([['elan-sim-receipt@1', 'pass']]);
    expect((await cli('no-such-elan')).rc).toBe(2);
    const bad = join(tmpdir(), `elan-sim-bad-${process.pid}.yaml`);
    writeFileSync(bad, 'schema: elan-sim-scene@1\nid: BAD-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\noverlay: { replace: [null] }\nexpect: [{ kind: acted }]\n');
    const r2 = await cli('brd', '--scene', bad);
    expect(r2.rc).toBe(2);
    expect(r2.out).toContain(`✗ ${bad.split('/').pop()} — 장면 거절: ${bad.split('/').pop()}: overlay.replace must be a list of {from, to} strings`);
    rmSync(bad, { force: true });
  }, 60_000);
});
