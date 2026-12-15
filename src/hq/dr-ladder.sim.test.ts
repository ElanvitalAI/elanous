// DR-DETECT-DECIDE — the three synthetic scenes (대표 12-13 «지금은 합성 이벤트로 트리거») through the real graph
// graphs/hq/dr-detect-decide.yaml with the policy graphs/policies/hq-dr-ladder.yaml: HQ down ⊕ standby up → A_MSB1 ·
// HQ ⊕ standby down → B_CLOUD · a short outage → recovered, no promotion. Plus the guards: single-sided detection never
// promotes · a returning old HQ stays fenced · every automatic approval lands inside 60 minutes of the first bad tick.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyHq, decisionFile, loadDrLadderPolicy, runSyntheticScene, drLadderStep, syntheticObservation, type DrDecisionFile, type SyntheticScene } from './dr-ladder.js';

const policy = loadDrLadderPolicy();
const T0 = 1_797_130_000;

async function scene(s: SyntheticScene, o: { walkerOnly?: boolean; hold?: () => boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dr-ladder-'));
  const sent: string[] = [];
  const results = await runSyntheticScene(s, policy, {
    stateDir: join(dir, 'state'), decisionsDir: join(dir, 'decisions'), eventLedger: join(dir, 'loops', 'trigger-events.jsonl'),
    controlHost: 'control', startAt: T0, send: async (text, channel) => { sent.push(`${channel}|${text}`); return { sent: true, messageId: sent.length }; },
    ...(o.walkerOnly ? { walkerOnly: true } : {}), ...(o.hold ? { hold: o.hold } : {}),
  });
  const decisions = (() => { try { return readdirSync(join(dir, 'decisions')).sort().map((f) => JSON.parse(readFileSync(join(dir, 'decisions', f), 'utf8')) as DrDecisionFile); } catch { return []; } })();
  const events = (() => { try { return readFileSync(join(dir, 'loops', 'trigger-events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>); } catch { return []; } })();
  const ledger = readFileSync(join(dir, 'state', 'ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { action: string; runner: string });
  return { results, sent, decisions, events, ledger };
}

const minutesOf = (f: DrDecisionFile) => (Date.parse(f.decided_kst.replace(' KST', '+09:00').replace(' ', 'T')) / 1000 - T0) / 60;

describe('DR ladder — synthetic scenes through graphs/hq/dr-detect-decide.yaml', () => {
  test('scene 1 · HQ down ⊕ standby up → A_MSB1 decision, [SIM] cards, automatic start inside 60 min', async () => {
    const r = await scene({ scenario: 'A_MSB1', holder: 'hq-a', standby: 'sb-b', generation: 6, probes: { 'hq-a': 'down', 'sb-b': 'up' }, minutes: 70 });
    expect(r.results.every((x) => x.status === 'done')).toBe(true);
    expect(r.results[0]!.runner).toBe('graph');
    expect(r.sent).toHaveLength(3);
    expect(r.sent.every((s) => s.startsWith('test|[SIM] '))).toBe(true);
    const kinds = r.results.flatMap((x) => x.cards.map((c) => c.kind));
    expect(kinds).toEqual(['suspect', 'decision', 'start']);
    const final = r.decisions.at(-1)!;
    expect(final).toMatchObject({ scenario: 'A_MSB1', target: 'sb-b', source: 'synthetic', universe: 'test', dry_run: true,
      approval: { required: true, by: 'OP', state: 'auto' }, fence: { demote: 'hq-a', lease_generation: 6 } });
    expect(final.probes).toEqual({ 'hq-a': 'down', 'sb-b': 'up', control: 'up' });
    expect(final.approval.card_id).toMatch(/^tg:test:\d+$/);
    expect(minutesOf(final)).toBeLessThan(60);
    expect(r.events.map((e) => [e.topic, e.scenario, e.approval])).toEqual([['hq.dr.decision', 'A_MSB1', 'pending'], ['hq.dr.decision', 'A_MSB1', 'auto']]);
  });

  test('scene 2 · HQ ⊕ standby down → B_CLOUD (CROWN card, automatic inside 60 min)', async () => {
    const r = await scene({ scenario: 'B_CLOUD', holder: 'hq-a', standby: 'sb-b', probes: { 'hq-a': 'down', 'sb-b': 'down' }, minutes: 70 });
    const final = r.decisions.at(-1)!;
    expect(final).toMatchObject({ scenario: 'B_CLOUD', target: 'hq-cloud', approval: { by: 'CROWN', state: 'auto' }, dry_run: true });
    expect(final.probes['sb-b']).toBe('down');
    expect(minutesOf(final)).toBeLessThan(60);
  });

  test('scene 3 · a short outage recovers → NONE, no promotion (same YAML through the lean walker)', async () => {
    const r = await scene({ scenario: 'RECOVER', holder: 'hq-a', standby: 'sb-b', ticks: [
      { at_min: 0, hq: 'down', standby: 'up' }, { at_min: 5, hq: 'down', standby: 'up' }, { at_min: 10, hq: 'up', standby: 'up' },
      { at_min: 15, hq: 'up', standby: 'up' }, { at_min: 20, hq: 'up', standby: 'up' }] }, { walkerOnly: true });
    expect(r.results[0]!.runner).toBe('walker');
    expect(r.results.flatMap((x) => x.cards.map((c) => c.kind))).toEqual(['suspect', 'recovered']);
    expect(r.decisions.map((d) => d.scenario)).toEqual(['NONE']);
    expect(r.results.at(-1)!.action).toBe('healthy');
  });

  test('a one-tick blip closes silently — no card, no decision', async () => {
    const r = await scene({ holder: 'hq-a', standby: 'sb-b', ticks: [{ at_min: 0, hq: 'down', standby: 'up' }, { at_min: 5, hq: 'up', standby: 'up' }, { at_min: 10, hq: 'up', standby: 'up' }] });
    expect(r.sent).toEqual([]); expect(r.decisions).toEqual([]);
  });

  test('single-sided detection (the standby still sees the HQ) never promotes', async () => {
    const r = await scene({ holder: 'hq-a', standby: 'sb-b', probes: { 'hq-a': 'down', 'sb-b': 'partition' }, minutes: 70 });
    expect(r.decisions).toEqual([]);
    expect(r.results.flatMap((x) => x.cards.map((c) => c.kind))).toEqual(['suspect', 'partition']);
  });

  test('a degraded HQ that still renews its lease alerts but never promotes', async () => {
    const r = await scene({ holder: 'hq-a', standby: 'sb-b', probes: { 'hq-a': 'degraded', 'sb-b': 'up' }, minutes: 70 });
    expect(r.decisions).toEqual([]);
    expect(r.results.at(-1)!.action).toBe('observe-degraded');
  });

  test('the hold file keeps a pending decision pending (one hold card)', async () => {
    const r = await scene({ holder: 'hq-a', standby: 'sb-b', probes: { 'hq-a': 'down', 'sb-b': 'up' }, minutes: 70 }, { hold: () => true });
    expect(r.decisions.at(-1)!.approval.state).toBe('pending');
    expect(r.results.flatMap((x) => x.cards.map((c) => c.kind)).filter((k) => k === 'hold')).toHaveLength(1);
  });

  test('the standby dies after A_MSB1 → B_CLOUD; the old HQ returning stays fenced and gets an R_RETURN proposal, never auto', async () => {
    const ticks: SyntheticScene['ticks'] = [];
    for (let m = 0; m <= 35; m += 5) ticks.push({ at_min: m, hq: 'down', standby: 'up' });
    ticks.push({ at_min: 40, hq: 'down', standby: 'down' });
    for (let m = 45; m <= 120; m += 5) ticks.push({ at_min: m, hq: m < 90 ? 'down' : 'up', standby: 'down' });
    const r = await scene({ holder: 'hq-a', standby: 'sb-b', ticks });
    expect(r.decisions.map((d) => `${d.scenario}:${d.approval.state}`)).toEqual(['A_MSB1:auto', 'B_CLOUD:auto', 'R_RETURN:pending']);
    const kinds = r.results.flatMap((x) => x.cards.map((c) => c.kind));
    expect(kinds.filter((k) => k === 'fenced')).toHaveLength(1);
    expect(kinds.at(-1)).toBe('return');
  }, 30_000);

  test('after A_MSB1 the lease acquire empties the standby views (standby unknown) — no spurious B_CLOUD second promotion', () => {
    const sc: SyntheticScene = { holder: 'hq-a', standby: 'sb-b' };
    let st: ReturnType<typeof drLadderStep>['next'] = { version: 1, incident: null };
    let decided = false;
    for (let m = 0; m <= 60 && !decided; m += 5) { // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (5-min ticks · 60-min deadline)
      const step = drLadderStep(st, syntheticObservation(sc, T0 + m * 60, 'down', 'up'), policy, false);
      st = step.next; decided = step.next.incident?.decision?.scenario === 'A_MSB1';
    }
    expect(decided).toBe(true);
    // The promotion graph's acquire: the lease moves to sb-b and its views reset → ping ✓ · view age null → standby 'unknown'.
    const base = syntheticObservation(sc, T0 + 65 * 60, 'down', 'up'); // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (next tick)
    const moved = { ...base, lease: { holder: 'sb-b', generation: 2, renewAgeSec: 60 }, standby: { ...base.standby, viewAgeSec: null, viewsHqReachable: null } }; // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (acquire bumps generation)
    const step = drLadderStep(st, moved, policy, false);
    expect(step.standby).toBe('unknown');
    expect(step.decisions.map((d) => d.scenario)).not.toContain('B_CLOUD');
    expect(step.next.incident?.decision?.scenario).toBe('A_MSB1');
    // The standby's ping alone is not the new HQ's health once the lease sits on it — no cloud rung without the holder probe.
    const down = drLadderStep(step.next, { ...moved, at: moved.at + 300, standby: { ...moved.standby, ping: false } }, policy, false); // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (5-min tick)
    expect(down.decisions.map((d) => d.scenario)).not.toContain('B_CLOUD');
    // The new HQ (lease holder sb-b) itself is gone: health ✗ · ping ✗ · its renew stale → the cloud rung supersedes A_MSB1, once.
    const gone = { ...moved, at: moved.at + 600, lease: { holder: 'sb-b', generation: 2, renewAgeSec: policy.hq.renewStaleSec + 1 }, // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (5-min tick · renew stale)
      holder: { host: 'sb-b', health: false, ping: false } };
    const cloud = drLadderStep(down.next, gone, policy, false);
    expect(cloud.decisions.map((d) => d.scenario)).toEqual(['B_CLOUD']);
    expect(cloud.next.incident?.decision?.scenario).toBe('B_CLOUD');
    // The cloud rung fences the CURRENT lease holder (the promoted sb-b) at the CURRENT lease generation — never the old HQ's.
    const file = decisionFile(cloud.decisions[0]!, cloud, gone, policy, { synthetic: true, incidentId: cloud.next.incident!.id, controlHost: 'control', cardId: '' });
    expect(file.fence).toEqual({ demote: 'sb-b', lease_generation: gone.lease.generation });
    const autoAt = drLadderStep(cloud.next, { ...gone, at: T0 + 24 * 3600 }, policy, false); // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (past every auto-approval)
    expect(autoAt.decisions.map((d) => [d.scenario, d.approval, d.fence])).toEqual([['B_CLOUD', 'auto', { demote: 'sb-b', leaseGeneration: gone.lease.generation }]]);
    const again = drLadderStep(cloud.next, { ...gone, at: gone.at + 300 }, policy, false); // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (5-min tick)
    expect(again.next.incident?.decision?.id).toBe(cloud.next.incident?.decision?.id); // no second cloud decision (only its own approval)
    // A new HQ that still answers or still renews is never «gone».
    const alive = drLadderStep(down.next, { ...gone, holder: { host: 'sb-b', health: false, ping: true } }, policy, false);
    expect(alive.decisions).toEqual([]);
  });

  test('standby state unknown at decision time holds — no B_CLOUD without explicit standby-down evidence (one card)', () => {
    const sc: SyntheticScene = { holder: 'hq-a', standby: 'sb-b' };
    let st: ReturnType<typeof drLadderStep>['next'] = { version: 1, incident: null };
    const kinds: string[] = []; const scen: string[] = [];
    for (let m = 0; m <= 60; m += 5) { // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (5-min ticks · 60-min deadline)
      const b = syntheticObservation(sc, T0 + m * 60, 'down', 'down');
      const step = drLadderStep(st, { ...b, standby: { ...b.standby, ping: true, viewAgeSec: null } }, policy, false); // ping ✓ · stale heartbeat → unknown
      st = step.next; kinds.push(...step.cards.map((c) => c.kind)); scen.push(...step.decisions.map((d) => d.scenario));
    }
    expect(scen).toEqual([]);
    expect(kinds.filter((k) => k === 'standby-unknown')).toHaveLength(1);
  });

  test('classifyHq: an unreadable lease or a missing renew time is unknown, never down · a moved lease is judged by ping alone', () => {
    const b = syntheticObservation({ holder: 'hq-a', standby: 'sb-b' }, T0, 'down', 'up');
    expect(classifyHq(b, policy)).toBe('down');
    expect(classifyHq({ ...b, lease: null }, policy)).toBe('unknown');
    expect(classifyHq({ ...b, lease: { ...b.lease!, renewAgeSec: null } }, policy)).toBe('unknown');
    const moved = { ...b, lease: { holder: 'sb-b', generation: 2, renewAgeSec: 60 } }; // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (fresh renew of the new holder)
    expect(classifyHq({ ...moved, hq: { host: 'hq-a', health: false, ping: true } }, policy)).toBe('degraded');
    expect(classifyHq({ ...moved, hq: { host: 'hq-a', health: false, ping: false } }, policy)).toBe('down');
  });

  test('down → up → down is not two consecutive bad ticks — no suspect card', () => {
    const sc: SyntheticScene = { holder: 'hq-a', standby: 'sb-b' };
    let st: ReturnType<typeof drLadderStep>['next'] = { version: 1, incident: null };
    const kinds: string[] = [];
    for (const [m, w] of [[0, 'down'], [5, 'up'], [10, 'down']] as const) { // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (5-min ticks)
      const step = drLadderStep(st, syntheticObservation(sc, T0 + m * 60, w, 'up'), policy, false);
      st = step.next; kinds.push(...step.cards.map((c) => c.kind));
    }
    expect(st.incident?.consecutive).toBe(1);
    expect(kinds).not.toContain('suspect');
  });

  test('a failed Telegram send is retried on the next tick until delivered (graph and walker)', async () => {
    for (const walkerOnly of [false, true]) {
      const dir = mkdtempSync(join(tmpdir(), 'dr-ladder-retry-'));
      let calls = 0; const delivered: string[] = [];
      const results = await runSyntheticScene({ holder: 'hq-a', standby: 'sb-b', ticks: [
        { at_min: 0, hq: 'down', standby: 'up' }, { at_min: 5, hq: 'down', standby: 'up' }, { at_min: 10, hq: 'down', standby: 'up' }] }, policy, { // 출처: docs/goals/DR-DETECT-DECIDE.contract.yaml (5-min ticks)
        stateDir: join(dir, 'state'), decisionsDir: join(dir, 'decisions'), eventLedger: join(dir, 'ev.jsonl'), controlHost: 'control', startAt: T0, walkerOnly,
        send: async (text) => { calls += 1; if (calls === 1) return { sent: false, why: 'telegram 502' }; delivered.push(text); return { sent: true, messageId: calls }; },
      });
      const kinds = results.map((r) => r.cards.map((c) => `${c.kind}:${c.sent}`));
      expect(kinds[1]).toEqual(['suspect:false']);
      expect(kinds[2]).toEqual(['suspect:true']);
      expect(delivered.filter((t) => t.includes('Suspected HQ outage'))).toHaveLength(1);
      const state = JSON.parse(readFileSync(join(dir, 'state', 'state.json'), 'utf8')) as { unsent?: unknown[] };
      expect(state.unsent ?? []).toEqual([]);
    }
  }, 30_000);

  test('the control host\'s own tailnet outage is never an HQ outage', () => {
    const o = { ...syntheticObservation({ holder: 'hq-a', standby: 'sb-b' }, T0, 'down', 'down'), self: { tailnet: false } };
    expect(drLadderStep({ version: 1, incident: null }, o, policy, false).action).toBe('hold-unknown');
  });

  test('policy: every automatic approval sits inside the 60-minute deadline', () => {
    expect(policy.ladder.deadlineMin).toBe(60);
    for (const k of ['A_MSB1', 'B_CLOUD'] as const) expect(policy.approval[k].autoAfterMin!).toBeLessThan(policy.ladder.deadlineMin);
    expect(policy.approval.R_RETURN.autoAfterMin).toBeNull();
  });
});
