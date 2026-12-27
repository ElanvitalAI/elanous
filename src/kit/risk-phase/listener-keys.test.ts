// RISK-PHASE-KEY (대표 12-03 17:3x «상황이 급변하면 위험관리 프로토콜이 돌게끔 설계해 놨는데 왜 동작이 안 되나요»).
// S: 12-03 07:04Z the KPI-drop detector opened incident `kpi-drop` (src/kit/kpi-drop KPI_DROP_KEY) — the risk-phase tick filtered on the
//    policy prefix `kpi-drop:` (with a colon) and never heard it: no phase, no snapshot, no fan-out, no OP card all day.
// C: the listener key lived in a YAML string and the producer key in a TS constant; nothing tied them together, and the sim's stand-in
//    raised a made-up `kpi-drop:throughput`, so every test was green.
// Q: what keeps a listener from drifting away from the producer again?
// A: (1) today replayed on the pure tick with the detector's own constant · (2) a ratchet: every incident listener declared in a policy
//    (risk-phase open.incident_key · liaison-map events.*.match) matches at least one key the producer actually builds.
// Expected values are independent literals.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { KPI_DROP_KEY } from '../kpi-drop/index.js';
import { caseId } from '../../land-graph/refusal-incident.js';
import { LIAISON_MAP_PATH, parseLiaisonMap } from '../liaison/index.js';
import { listensTo, parseRiskPolicy, riskTick, type IncidentView, type OutMail, type RiskPorts, type RiskRow } from './index.js';

const REPO = join(import.meta.dir, '../../..');
const POLICY_TEXT = readFileSync(join(REPO, 'graphs/policies/risk-phase.yaml'), 'utf8');
const policy = parseRiskPolicy(parseYaml(POLICY_TEXT));

test('the risk-phase listener is the detector key itself · sub-keys are heard · a trailing-colon prefix is refused', () => {
  expect(KPI_DROP_KEY).toBe('kpi-drop');
  expect(policy.open.incidentKey).toBe(KPI_DROP_KEY);
  expect(listensTo('kpi-drop', 'kpi-drop')).toBe(true);
  expect(listensTo('kpi-drop:greens', 'kpi-drop')).toBe(true);
  expect(listensTo('kpi-dropped', 'kpi-drop')).toBe(false);
  expect(listensTo('land-stall', 'kpi-drop')).toBe(false);
  // the 12-02 shape — a prefix with a colon — no longer parses (it is how the key drifted)
  const doc = parseYaml(POLICY_TEXT) as Record<string, Record<string, unknown>>;
  doc.open = { incident_key: 'kpi-drop:' };
  expect(() => parseRiskPolicy(doc)).toThrow('open.incident_key');
  doc.open = { incident_key_prefix: 'kpi-drop:' };
  expect(() => parseRiskPolicy(doc)).toThrow('open.incident_key');
});

/** In-memory ports: the incident ledger holds exactly what the detector wrote today. */
function ports(incidents: IncidentView[]) {
  const rows: RiskRow[] = []; const mails: OutMail[] = []; const files = new Map<string, string>(); let mailId = 100;
  const io: RiskPorts = {
    policy,
    rows: () => rows.slice(),
    append: (r) => { rows.push(r); },
    incidents: () => incidents,
    verdicts: () => [{ at: '2026-12-03T07:00:00.000Z', lands: 5, greens: 1 }, { at: '2026-12-03T08:00:00.000Z', lands: 4, greens: 1 }],
    targets: () => ({ landsPerHour: 20, greensPerHour: 10 }),
    runSource: (s) => (s.id === 'throughput'
      ? { ok: true, out: JSON.stringify({ verdict: { measured: { lands: 4, greens: 1, targets: { landsPerH: 20, greensPerH: 10 } }, binding: { kind: 'land-dead' }, lever: { id: 'L-LAND-TICK' },
        judgeReadiness: { verifiedSignable: 0, candidates: 3 }, judgeVerdictSummary: { notSigned: [{ reason: '증거 명령 없음' }, { reason: '증거 명령 없음' }], unverified: [{ reason: '판정 부재 — 미확인' }] } } }) }
      : { ok: true, out: '{}' }),
    write: (phase, name, text) => { const p = `/risk-phase/${phase}/${name}`; files.set(p, text); return p; },
    mail: (m) => { mails.push(m); return ++mailId; },
    replies: () => [],
    submitDryrun: () => ({ key: 'job-1' }),
    readJob: () => ({ status: 'done', result: { stages: [], refused: [], firstBlocked: null }, why: null }),
    snapshotOf: (p) => { const t = files.get(p.snapshot?.json ?? ''); return t ? JSON.parse(t) : null; },
  };
  return { io, rows, mails, files };
}

test('12-03 replayed: the detector incident `kpi-drop` opens a phase → snapshot · seven requests · OP decision card', () => {
  const w = ports([{ key: KPI_DROP_KEY, state: 'open', detectedAt: '2026-12-03T07:04:00.000Z' }]);
  const t1 = riskTick(w.io, new Date('2026-12-03T08:30:00.000Z'));
  expect(t1.active).not.toBeNull();
  expect(w.rows.filter(r => r.type === 'open').map(r => (r as { incident: string }).incident)).toEqual(['kpi-drop']);
  expect(w.rows.filter(r => r.type === 'snapshot').length).toBe(1);
  expect([...w.files.keys()].some(p => p.endsWith('/snapshot.md'))).toBe(true);
  const asked = w.mails.filter(m => m.key.includes(':report:')).map(m => m.to);
  expect(asked).toEqual(['DSP', 'GUARDIAN', 'TRAIN-MANAGER', 'JUDGE-BUTLER', 'REL', 'TC', 'BRD']);
  expect(w.mails.some(m => m.to === 'OP')).toBe(false); // the card waits for the 10-minute deadline
  // past the deadline (nobody answered) — the dry-run is collected and the diagnosis card goes to OP once
  riskTick(w.io, new Date('2026-12-03T08:41:00.000Z'));
  const cards = w.mails.filter(m => m.to === 'OP');
  expect(cards.length).toBe(1);
  expect(cards[0]!.decision).toBe(true);
  expect(cards[0]!.body).toStartWith('[OP 일급 결정 · COS 위험 국면 진단 · ');
  expect(w.rows.filter(r => r.type === 'diagnosis').length).toBe(1);
  // one more tick: no second card, no re-ask
  riskTick(w.io, new Date('2026-12-03T08:50:00.000Z'));
  expect(w.mails.filter(m => m.to === 'OP').length).toBe(1);
  expect(w.mails.filter(m => m.key.includes(':report:')).length).toBe(7);
});

test('an unrelated incident opens nothing', () => {
  const w = ports([{ key: 'land-stall', state: 'open', detectedAt: '2026-12-03T07:04:00.000Z' }]);
  expect(riskTick(w.io, new Date('2026-12-03T08:30:00.000Z'))).toEqual({ lines: ['위험 국면 없음'], active: null });
  expect(w.rows).toEqual([]);
});

// ── the ratchet: every incident listener in a policy hears at least one key its producer really builds ─────────────────────
// Each row = the producer's own key builder (imported where cheap) or the literal key-building text in the producer file (checked
// to still be there) ⊕ one sample key it builds. A new liaison event without a row here fails — add its producer.
const PRODUCERS: Record<string, { file: string; text: string; sample: string }> = {
  'land-stall': { file: 'src/kit/liaison/live.ts', text: "LAND_STALL_KEY = 'land-stall'", sample: 'land-stall' },
  'kpi-drop': { file: 'src/kit/kpi-drop/index.ts', text: "KPI_DROP_KEY = 'kpi-drop'", sample: KPI_DROP_KEY },
  'loop-read-failure': { file: 'src/kit/incident/read-failure.ts', text: '`subject-lost:${agentId}:', sample: 'subject-lost:dsp:abc123' },
  'voice-folded': { file: 'src/loop-agent/runtime.ts', text: 'key: `voice-action-folded:${', sample: 'voice-action-folded:dsp' },
  'voice-refused': { file: 'src/loop-agent/runtime.ts', text: 'key: `voice-refused:${', sample: 'voice-refused:dsp' },
  'land-refusal': { file: 'src/land-graph/refusal-incident.ts', text: 'caseId = (pr: number, cls: string) => `pr-${pr}-${cls}`', sample: caseId(42233, 'ratchet-preflight') },
  'hand-switch-slow': { file: 'src/kit/work-pull/hand-switch-live.ts', text: "HAND_SWITCH_KEY = 'hand-switch-slow'", sample: 'hand-switch-slow:HAND-3' },
  'hq-standby-not-ready': { file: 'src/kit/hq-standby/baseline.ts', text: '`hq-standby-not-ready:${probe.host}`', sample: 'hq-standby-not-ready:msb1' },
  'rail-actor-missing': { file: 'graphs/policies/stage-ledger/rail.yaml', text: 'key_prefix: rail-actor-missing', sample: 'rail-actor-missing:mshq:install' },
  'els-update-all': { file: 'src/els/update-all-incident.ts', text: '`els-update-all:${reason}`', sample: 'els-update-all:no-target-count' },
  'baton-return-missed': { file: 'src/els/baton.ts', text: "BATON_RETURN_MISSED_KEY = 'els-baton-return-missed:OP'", sample: 'els-baton-return-missed:OP' },
  'remote-build-lag': { file: 'src/els/update-all.ts', text: "BUILD_LAG_INCIDENT_KIND = 'remote-build-lag'", sample: 'remote-build-lag:wM:p6' },
  'unregistered-ops-script': { file: 'graphs/policies/ops-work.yaml', text: "key_prefix: 'unregistered-ops-script:'", sample: 'unregistered-ops-script:scripts/x.sh' },
  'capsule-failing': { file: 'src/loop-agent/v3/scale-dispatch-health.ts', text: '`capsule-failing:${id}`', sample: 'capsule-failing:judge' },
  'land-lane-host-dropped': { file: 'src/kit/stage-slots/live.ts', text: '`land-lane-host-dropped:${host}`', sample: 'land-lane-host-dropped:aws1' },
  'fleet-spot-starved': { file: 'src/kit/fleet-spot-kpi/index.ts', text: "key:`${c.key}:${generation}`", sample: 'fleet-spot-starved:1' },
  'fleet-spot-idle': { file: 'src/kit/fleet-spot-kpi/index.ts', text: "key:'fleet-spot-idle'", sample: 'fleet-spot-idle:1' },
  'fleet-spot-advised-idle': { file: 'src/kit/fleet-spot-kpi/index.ts', text: "key:'fleet-spot-advised-idle'", sample: 'fleet-spot-advised-idle:1' },
  'hq-or-balance-low': { file: 'graphs/policies/llm/uses.yaml', text: 'incident_key: hq-or-balance-low', sample: 'hq-or-balance-low' },
  'hq-or-spend-unread': { file: 'src/kit/resource-facts/key-spend.ts', text: "SPEND_UNREAD_INCIDENT = 'hq-or-spend-unread'", sample: 'hq-or-spend-unread' },
};

test('ratchet: every liaison-map incident event matches a key its producer builds (and the producer still builds it)', () => {
  const map = parseLiaisonMap(readFileSync(LIAISON_MAP_PATH, 'utf8')).map!;
  const missing = map.events.map(e => e.kind).filter(k => !PRODUCERS[k]);
  expect(missing).toEqual([]);
  const dead: string[] = [];
  for (const e of map.events) {
    const p = PRODUCERS[e.kind]!;
    if (!readFileSync(join(REPO, p.file), 'utf8').includes(p.text)) dead.push(`${e.kind}: producer text gone from ${p.file}`);
    if (!e.match.test(p.sample)) dead.push(`${e.kind}: ${e.match} does not match the producer key ${p.sample}`);
  }
  expect(dead).toEqual([]);
});

test('ratchet: the risk-phase listener is the KPI-drop producer constant (not a hand-typed prefix)', () => {
  expect(readFileSync(join(REPO, PRODUCERS['kpi-drop']!.file), 'utf8')).toContain(PRODUCERS['kpi-drop']!.text);
  expect(listensTo(KPI_DROP_KEY, policy.open.incidentKey)).toBe(true);
});
