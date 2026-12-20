// GUARDIAN-POD-POOL-GATE-WIRE — 수호자 Pod 풀 게이트 장면. No shadow mode: the shipped act door (coordinator-authority organs.guardian
// harness-pod-pool-gate) through the shared runner (pullGuardianLever · undo first · cap · refusal memory) on a temp universe. Fakes:
// the probes, the engine verdicts, the config CAS (a real JSON file under a fake lock), the clock. Literal expectations.
//   REPLAY 12-17 20:52 (the retired wrapper's last sheet): mbp RED · aws1 RED · remote1 GREEN · minim5 RED with a pool of remote1 alone
//          → no change (only remote1 is in the pool and it is green)
//   EDGES  a RED member → :0 (cap remembered · only ever added) · GREEN at 0 → a restore PROPOSAL card, never an automatic restore
//          (#47623 r1d scope cut) · unmeasured → untouched · every member RED → the local member stays live · no local member → no write ·
//          a CAS mismatch → refused, nothing written · lever-undo = CAS back with the remembered caps untouched
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { credCallOf, gateSpecPlan, livePoolGatePorts, podPoolGateLever, probeMember, type GateState, type PoolGatePorts } from './guardian-pod-pool-gate.js';
import { pullGuardianLever, undoGuardianPull, readAppliedRecord } from './guardian-levers.js';
import { loadActDoors } from './act-doors.js';
import { agentDoors, matchDoor } from '../mail-act-door/index.js';
import { casUserConfigPath } from '../../user-config/cas.js';
import type { PoolGateMemberProbe } from '../res-ops/pool-gate.js';

const T0 = new Date('2026-12-17T16:30:00.000Z');
const LOCAL = 'k3d-elanous-pool-mshq:2#k3d-elanous-registry:5050';
const MSB1 = 'pool-remote1@remote1:3#k3d-elanous-registry:5050';
const MINIM5 = 'pool-minim5@minim5:4#k3d-elanous-registry:5050';

describe('gateSpecPlan (pure)', () => {
  test('REPLAY 12-17 20:52: pool = remote1 alone · remote1 green → no change', () => {
    expect(gateSpecPlan(MSB1, { remote1: 'green', mbp: 'red', minim5: 'red' }, {})).toMatchObject({ ok: false, proposals: [], why: expect.stringContaining('no member to take out') });
  });
  test('a RED member → :0 with its cap remembered · GREEN at 0 later → a proposal, never a restore (scope cut)', () => {
    const out = gateSpecPlan(`${MSB1},${MINIM5}`, { remote1: 'green', minim5: 'red' }, {});
    // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    expect(out).toEqual({ ok: true, next: `${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050`, memory: { 'pool-minim5@minim5': 4 }, proposals: [], why: 'out minim5' });
    const g = gateSpecPlan((out as { next: string }).next, { remote1: 'green', minim5: 'green' }, (out as { memory: Record<string, number> }).memory);
    expect(g).toMatchObject({ ok: false, proposals: [expect.stringContaining('minim5 GREEN at :0 — restore to :4 by hand')] });
  });
  test('unmeasured → untouched · a 0 member with no remembered cap stays 0 (an operator off-switch is not undone)', () => {
    expect(gateSpecPlan(`${MSB1},${MINIM5}`, { remote1: 'green' }, {})).toMatchObject({ ok: false });
    expect(gateSpecPlan('pool-minim5@minim5:0', { minim5: 'green' }, {})).toMatchObject({ ok: false });
  });
  test('r1 ③: a local member already at 0 (operator off-switch) or unmeasured is never turned on to keep the pool alive → not written', () => {
    expect(gateSpecPlan('k3d-elanous-pool-mshq:0,' + MSB1, { local: 'red', remote1: 'red' }, {})).toMatchObject({ ok: false, why: expect.stringContaining('no live local member') });
    // a live unmeasured local member keeps its own cap (untouched) while the RED remote goes to 0
    expect(gateSpecPlan(`${LOCAL},${MSB1}`, { remote1: 'red' }, {})).toEqual({ ok: true, next: `${LOCAL},pool-remote1@remote1:0#k3d-elanous-registry:5050`, memory: { 'pool-remote1@remote1': 3 }, proposals: [], why: 'out remote1' });
  });
  test('every member RED → the local member keeps its current cap even when its remembered cap is larger', () => {
    expect(gateSpecPlan(`${LOCAL},${MSB1}`, { local: 'red', remote1: 'red' }, { 'k3d-elanous-pool-mshq@local': 8 })).toEqual({ ok: true, next: `${LOCAL},pool-remote1@remote1:0#k3d-elanous-registry:5050`, memory: { 'pool-remote1@remote1': 3, 'k3d-elanous-pool-mshq@local': 8 }, proposals: [], why: 'out remote1' });
    expect(gateSpecPlan(`${LOCAL},${MSB1}`, { local: 'red', remote1: 'red' }, {})).toEqual({ ok: true, next: `${LOCAL},pool-remote1@remote1:0#k3d-elanous-registry:5050`, memory: { 'pool-remote1@remote1': 3, 'k3d-elanous-pool-mshq@local': 2 }, proposals: [], why: 'out remote1' });
    expect(gateSpecPlan(`${MSB1},${MINIM5}`, { remote1: 'red', minim5: 'red' }, {})).toMatchObject({ ok: false, why: expect.stringContaining('no live local member') });
  });
});

describe('probes (read-only)', () => {
  test('credCallOf: the retired wrapper\'s rule', () => {
    expect(credCallOf('PROBE_BUSY', 0)).toBe('busy');
    expect(credCallOf('error: 401 Unauthorized', 1)).toBe('unauthorized');
    expect(credCallOf('OK\ntokens used 12', 0)).toBe('ok');
    expect(credCallOf('something odd', 0)).toBe('failed');
    expect(credCallOf('', null)).toBe('failed');
  });
  test('probeMember: no repair command is ever sent (no rename · no image copy) · a warm cache skips the credential call', () => {
    const sent: string[] = [];
    const run = (_h: string | null, cmd: string) => { sent.push(cmd); return { rc: 0, out: cmd.startsWith('curl') ? 'docker-content-digest: sha256:x' : 'tokens used 3' }; };
    const p = probeMember({ host: 'remote1', spec: MSB1, pin: 'abcdef123456', run, credFresh: true, timeoutS: 80, staleMin: 10 });
    expect(p).toEqual({ name: 'remote1', spec: MSB1, registryOk: true, imageTagPresent: true, credCall: 'skipped' });
    expect(sent).toHaveLength(2);
    expect(sent.join('\n')).not.toMatch(/docker rename|docker save|docker load|docker push/u);
  });
  test('r1 ①: the link cut at the image or the credential call (after a good registry call) is unmeasured too · no pin = unmeasured', () => {
    const cutAt = (n: number, rc: number | null) => { let i = 0; return (_h: string | null, _c: string) => (++i === n ? { rc, out: 'ssh: Connection reset' } : { rc: 0, out: 'docker-content-digest: x tokens used 1' }); };
    expect(probeMember({ host: 'remote1', spec: MSB1, pin: 'abcdef123456', run: cutAt(2, 255), credFresh: true, timeoutS: 80, staleMin: 10 })).toBeNull();
    expect(probeMember({ host: 'remote1', spec: MSB1, pin: 'abcdef123456', run: cutAt(3, null), credFresh: false, timeoutS: 80, staleMin: 10 })).toBeNull();
    expect(probeMember({ host: 'remote1', spec: MSB1, pin: null, run: cutAt(99, 0), credFresh: true, timeoutS: 80, staleMin: 10 })).toBeNull();
  });
  test('an unreachable host (ssh 255 · timeout) is unmeasured — never RED (12-18 01:4x remote1 ssh timed out)', () => {
    const down = (rc: number | null) => probeMember({ host: 'remote1', spec: MSB1, pin: 'abcdef123456', run: () => ({ rc, out: 'ssh: connect to host remote1 port 22: Operation timed out' }), credFresh: true, timeoutS: 80, staleMin: 10 });
    expect(down(255)).toBeNull();
    expect(down(null)).toBeNull();
    expect(probeMember({ host: 'remote1', spec: MSB1, pin: 'abcdef123456', run: () => ({ rc: 1, out: '' }), credFresh: true, timeoutS: 80, staleMin: 10 })).toMatchObject({ registryOk: false });
    // a cold credential cache → one credential call (no model named in the command)
    const cmds: string[] = [];
    probeMember({ host: 'remote1', spec: MSB1, pin: 'abcdef123456', run: (_h, c) => { cmds.push(c); return { rc: 0, out: 'docker-content-digest: x tokens used 1' }; }, credFresh: false, timeoutS: 80, staleMin: 10 });
    expect(cmds).toHaveLength(3); expect(cmds[2]).not.toContain(' -m ');
  });
});

function universe(spec: string, green: Record<string, boolean | undefined>) {
  const dir = mkdtempSync(join(tmpdir(), 'pool-gate-'));
  const cfg = join(dir, 'config.json');
  writeFileSync(cfg, JSON.stringify({ harness: { podPool: spec } }, null, 2));
  let state: GateState = { memory: {}, cred: {} };
  const cards: string[] = [];
  const read = (): string => (JSON.parse(readFileSync(cfg, 'utf8')) as { harness: { podPool: string } }).harness.podPool;
  const ports: PoolGatePorts = {
    credCacheMin: 30,
    readSpec: read,
    probe: (host, s) => ({ name: host ?? 'local', spec: s, registryOk: true, imageTagPresent: true, credCall: 'ok' }) as PoolGateMemberProbe,
    evaluate: probes => ({ green: Object.fromEntries(probes.filter(p => green[p.name] !== undefined).map(p => [p.name, green[p.name]!])), cred: {} }),
    readState: () => state, writeState: s => { state = s; return true; },
    card: body => { cards.push(body); return true; },
    casSpec: (expected, next) => { const r = casUserConfigPath({ path: cfg, key: 'harness.podPool', expected, next, lock: fn => fn() }); const after = r.ok ? read() : null; return { wrote: r.ok, readbackMatch: r.ok && after === next, line: r.line }; },
  };
  return { dir, cfg, ports, read, state: () => state, cards };
}

describe('the act door (shipped authority · shared runner)', () => {
  test('the authority holds harness-pod-pool-gate · the mail ref maps to the lever', () => {
    expect(loadActDoors('guardian').map(d => d.id)).toContain('harness-pod-pool-gate');
    expect(matchDoor(agentDoors('guardian'), { refs: ['lever:harness-pod-pool-gate'] })?.intent.run[0]!.argv.slice(0, 4)).toEqual(['eln', 'guardian', 'lever', 'harness-pod-pool-gate']);
  });
  test('all RED with a remembered local cap of 8 keeps the live :2 cap through the guardian lever', () => {
    const u = universe(`${LOCAL},${MSB1}`, { local: false, remote1: false });
    try {
      u.ports.writeState({ memory: { 'k3d-elanous-pool-mshq@local': 8 }, cred: {} });
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      expect(r.ok).toBe(true);
      expect(u.read()).toBe(`${LOCAL},pool-remote1@remote1:0#k3d-elanous-registry:5050`);
      expect(u.state().memory).toEqual({ 'k3d-elanous-pool-mshq@local': 8, 'pool-remote1@remote1': 3 });
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('unmeasured local at :0 and RED remote refuse the write even with remembered capacity', () => {
    const before = LOCAL.replace(':2#', ':0#') + ',' + MSB1;
    const u = universe(before, { remote1: false });
    try {
      u.ports.writeState({ memory: { 'k3d-elanous-pool-mshq@local': 8 }, cred: {} });
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      expect(r).toMatchObject({ ok: false, why: expect.stringContaining('no live local member') });
      expect(u.read()).toBe(before);
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('interruption immediately after CAS leaves a durable cap for the next GREEN proposal', () => {
    const green = { local: true, remote1: false };
    const u = universe(`${LOCAL},${MSB1}`, green);
    try {
      const restart = () => ({ ...livePoolGatePorts(u.dir, u.cfg), probe: u.ports.probe, evaluate: u.ports.evaluate, card: u.ports.card });
      const ports = restart();
      const lever = podPoolGateLever({ ...ports, casSpec: (before, next) => {
        if (!ports.casSpec(before, next).wrote) throw new Error('CAS refused');
        throw new Error('interrupted after CAS');
      } }, T0);
      lever.snapshot();
      expect(() => lever.pull({ record: () => true })).toThrow('interrupted after CAS');
      const after = restart();
      expect(after.readState().memory).toEqual({ 'pool-remote1@remote1': 3 });
      green.remote1 = true;
      const recovered = podPoolGateLever(after, T0);
      recovered.snapshot();
      recovered.pull();
      expect(u.cards).toEqual([expect.stringContaining('remote1 GREEN at :0 — restore to :3')]);
      expect(u.read()).toBe(`${LOCAL},pool-remote1@remote1:0#k3d-elanous-registry:5050`);
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('RED minim5 → CAS write :0 · applied record · write record (wrote ⊕ read-back) · lever-undo CAS back with the remembered cap untouched', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      expect(r.ok).toBe(true);
      // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      expect(u.read()).toBe(`${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050`);
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 4 });
      // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      expect(u.state().writes).toEqual([{ at: T0.toISOString(), before: `${MSB1},${MINIM5}`, wrote: `${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050`, readbackMatch: true }]);
      expect(readAppliedRecord(r.undo!)).toMatchObject({ ok: true, door: 'harness-pod-pool-gate', applied: { before: `${MSB1},${MINIM5}` } });
      expect(undoGuardianPull(r.undo!, { mix: () => { throw new Error('x'); }, gate: () => u.ports })).toMatchObject({ ok: true });
      expect(u.read()).toBe(`${MSB1},${MINIM5}`);
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 4 });            // never touched by an undo (only ever added)
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('scope cut: GREEN at 0 → ONE restore-proposal card (not repeated), never a write · the card again after the member is live then out again', () => {
    // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    const u = universe(`${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050`, { remote1: true, minim5: true });
    try {
      u.ports.writeState({ memory: { 'pool-minim5@minim5': 4 }, cred: {} });
      for (const m of [0, 61, 122]) {
        const t = new Date(T0.getTime() + m * 60_000);
        expect(pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, t), now: t, why: 'tick' }).ok).toBe(false);
      }
      // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      expect(u.read()).toBe(`${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050`); // the operator's / gate's 0 stands
      expect(u.cards).toEqual([expect.stringContaining('[GUARDIAN · Pod 풀 복구 제안] minim5 GREEN at :0 — restore to :4 by hand')]);
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 4 });
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('a writer changes the spec between the snapshot and the write → CAS refuses, nothing overwritten', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const lever = podPoolGateLever(u.ports, T0);
      const orig = u.ports.casSpec;
      u.ports.casSpec = (e, n) => { writeFileSync(u.cfg, JSON.stringify({ harness: { podPool: 'by-another-writer' } })); return orig(e, n); };
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever, now: T0, why: 'tick' });
      expect(r).toMatchObject({ ok: false, why: expect.stringContaining('not the expected') });
      expect(u.read()).toBe('by-another-writer');
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 4 });       // remembered caps only grow (harmless: no auto-restore)
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('the undo after another write → refused (CAS) · the other value kept', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      writeFileSync(u.cfg, JSON.stringify({ harness: { podPool: 'later' } }));
      expect(undoGuardianPull(r.undo!, { mix: () => { throw new Error('x'); }, gate: () => u.ports })).toMatchObject({ ok: false, why: expect.stringContaining('not the expected') });
      expect(u.read()).toBe('later');
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('r1 ②: the remembered caps are durable before the spec write · a save failure = act 0', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const order: string[] = [];
      const ws = u.ports.writeState; const cas = u.ports.casSpec;
      u.ports.writeState = st => { order.push(`state:${JSON.stringify(st.memory)}`); return ws(st); };
      u.ports.casSpec = (e, n) => { order.push('cas'); return cas(e, n); };
      expect(pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' }).ok).toBe(true);
      expect(order.indexOf('state:{"pool-minim5@minim5":4}')).toBeLessThan(order.indexOf('cas'));
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 4 });          // a crash right after the CAS still knows the cap (for the proposal)
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
    const v = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      let n = 0; const ws = v.ports.writeState;
      v.ports.writeState = st => (++n === 1 ? false : ws(st)); // the first write = the remembered caps
      const r = pullGuardianLever({ stateRoot: v.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(v.ports, T0), now: T0, why: 'tick' });
      expect(r).toMatchObject({ ok: false, why: expect.stringContaining('remembered caps could not be saved') });
      expect(v.read()).toBe(`${MSB1},${MINIM5}`);
    } finally { rmSync(v.dir, { recursive: true, force: true }); }
  });
  test('r1c ①② (kept): written but the read-back differs → «wrote» recorded apart from the read-back · the remembered cap kept', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const cas = u.ports.casSpec;
      u.ports.casSpec = (e, n) => { const r = cas(e, n); writeFileSync(u.cfg, JSON.stringify({ harness: { podPool: 'another-writer' } })); return { ...r, readbackMatch: false, line: 'read back differs' }; };
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      expect(r).toMatchObject({ ok: true, why: expect.stringContaining('read back differs') });
      expect(u.state().writes?.[0]).toMatchObject({ readbackMatch: false });
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 4 });
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('r1d ①: an operator writes the same :0 the gate meant to write → nothing revives it later (no auto-restore at all)', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const cas = u.ports.casSpec;
      // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      u.ports.casSpec = () => { writeFileSync(u.cfg, JSON.stringify({ harness: { podPool: `${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050` } })); throw new Error('killed before the CAS'); };
      expect(pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' }).ok).toBe(false);
      u.ports.casSpec = cas;
      const later = new Date(T0.getTime() + 61 * 60_000);
      pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever({ ...u.ports, evaluate: () => ({ green: { remote1: true, minim5: true }, cred: {} }) }, later), now: later, why: 'tick' });
      // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      expect(u.read()).toBe(`${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050`); // the off-switch stands
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('r1e ①: the undo CAS succeeds, then another writer sets :0 right after → the remembered cap is untouched', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      const cas = u.ports.casSpec;
      // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      const gate = { casSpec: (e: string, n: string) => { const w = cas(e, n); writeFileSync(u.cfg, JSON.stringify({ harness: { podPool: `${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050` } })); return { ...w, readbackMatch: false, line: 'read back differs' }; } };
      expect(undoGuardianPull(r.undo!, { mix: () => { throw new Error('x'); }, gate: () => gate })).toMatchObject({ ok: true, why: expect.stringContaining('read back differs') });
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 4 });
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('r1e ②: an existing remembered cap is never overwritten (remembered 8 · the operator revived it at 4 · RED again) — even when the CAS then fails', () => {
    expect(gateSpecPlan(MINIM5, { minim5: 'red' }, { 'pool-minim5@minim5': 8 })).toMatchObject({ ok: false });   // no local member → not written, memory untouched by the plan's refusal
    expect(gateSpecPlan(`${LOCAL},${MINIM5}`, { minim5: 'red' }, { 'pool-minim5@minim5': 8 })).toMatchObject({ ok: true, memory: { 'pool-minim5@minim5': 8 } });
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      u.ports.writeState({ memory: { 'pool-minim5@minim5': 8 }, cred: {} });
      u.ports.casSpec = () => ({ wrote: false, readbackMatch: false, line: 'not the expected' });
      expect(pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' }).ok).toBe(false);
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 8 });
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('r1e ③: the write record cannot be saved after a good CAS → the result names «기록 누락» (the spec was written)', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const ws = u.ports.writeState;
      u.ports.writeState = st => (st.writes && st.writes.length ? false : ws(st));
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      expect(r).toMatchObject({ ok: true, why: expect.stringContaining('⚠ 기록 누락') });
      // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      expect(u.read()).toBe(`${MSB1},pool-minim5@minim5:0#k3d-elanous-registry:5050`);
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('r1d ②: an undo after a later write took the member to 0 again → refused by CAS, and the remembered cap is never overwritten', () => {
    const u = universe(`${MSB1},${MINIM5}`, { remote1: true, minim5: false });
    try {
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      // 출처: #47623 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
      writeFileSync(u.cfg, JSON.stringify({ harness: { podPool: `${MSB1.replace(':3', ':5')},pool-minim5@minim5:0#k3d-elanous-registry:5050` } }));
      expect(undoGuardianPull(r.undo!, { mix: () => { throw new Error('x'); }, gate: () => u.ports })).toMatchObject({ ok: false });
      expect(u.state().memory).toEqual({ 'pool-minim5@minim5': 4 });
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
  test('all unmeasured → no write · the act row names the verdicts', () => {
    const u = universe(`${MSB1},${MINIM5}`, {});
    try {
      const r = pullGuardianLever({ stateRoot: u.dir, id: 'harness-pod-pool-gate', lever: podPoolGateLever(u.ports, T0), now: T0, why: 'tick' });
      expect(r).toMatchObject({ ok: false, why: expect.stringContaining('remote1=unknown minim5=unknown') });
      expect(u.read()).toBe(`${MSB1},${MINIM5}`);
    } finally { rmSync(u.dir, { recursive: true, force: true }); }
  });
});
