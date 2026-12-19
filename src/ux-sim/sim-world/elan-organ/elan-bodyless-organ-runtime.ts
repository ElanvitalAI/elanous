// Exercise the shipped agent definitions with isolated board, brain, mail and measurement devices.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith, type KindRunner } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import { loadCard } from '../../../loop-agent/card.js';
import type { AgentBody } from '../../../loop-agent/runtime.js';
import { createRightsTurnBody, rightsTurnSpecOf, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { fileReceipt, unobservable, valueReading, withElanOrgans, type ContractKpi, type ElanContractFile, type ElanOrganDeps, type ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import { LADDER_ORGAN, liveLadder } from '../../../kit/elan-resident/ladder.js';

const T0 = new Date('2026-12-19T00:00:00.000Z');
const MIN = 60_000; // one minute in ms (the test clock unit)
const at = (m: number): Date => new Date(T0.getTime() + m * MIN);
const AGENTS = join(import.meta.dir, '../../../../graphs/loop-agents');
type Compiled = NonNullable<ReturnType<typeof lintAgentDir>['compiled']>;
const shipped = (agent: string): Compiled => {
  const c = lintAgentDir(join(AGENTS, agent), { triggersDir: join(import.meta.dir, '../../../../graphs/triggers') }).compiled;
  if (!c) throw new Error(`${agent} agent.yaml does not compile`);
  return c;
};
const specOf = (c: Compiled) => (c as Compiled & { elan: ElanResidentSpec }).elan;
const ladderRows = (root: string) => readRx(rxPath(root, 'organ', { organ: LADDER_ORGAN }, loadElanLedgerPolicy()));
interface Seen { users: string[]; contracts: ElanContractFile[]; lints: Array<{ key: string; to: string }> }
const fresh = (): Seen => ({ users: [], contracts: [], lints: [] });
const organDeps = (agent: string, root: string, seen: Seen, ladder = true): ElanOrganDeps => ({
  agentId: agent, existence: agent, build: () => null,
  brain: () => ({ async complete(_system: string, user: string) { seen.users.push(user); return { model: 'stub-apex', text: JSON.stringify({ picks: [], missing: agent === 'tc-super-agent' ? [{ organ: 'scale-dispatch', why: 'no action' }] : [] }) }; } }),
  contract: { write: f => { seen.contracts.push(f); }, missing: () => undefined, lint: (key, to) => { seen.lints.push({ key, to }); return seen.lints.length; },
    measureOwner: () => null, ...(ladder ? { ladder: liveLadder(root) } : {}) },
  receipt: fileReceipt(root, agent), repair: () => 1, owners: () => ['OP', 'TC', 'GUARDIAN', 'DSP', 'RUN-DOCTOR', 'COS', 'FED-AUDITOR'],
});
const idleSection = (user: string): string => { const i = user.indexOf('## 지금 대상이 없는 기관'); if (i < 0) return ''; const j = user.indexOf('\n## ', i + 3); return user.slice(i, j > 0 ? j : undefined); };

// ── TC through the real listed entry (the #48192 world: 230 TC yellow cells on an uncut board) ──
function tcWorld(root: string) {
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-20T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
  for (let i = 0; i < 230; i++) {
    const id = `TC-WAIT-${String(i).padStart(3, '0')}`; const since = at(-200 + i % 60).toISOString();
    db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, id, 'TC', since]);
    db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, ?)', [id, '0.4.20', 'yellow', since, 'sim', 'P1']);
  }
  db.close();
}
async function tcTick(root: string, now: Date, seen: Seen, compiled: Compiled, ladder = true) {
  const AGENT = 'tc-super-agent';
  const train = join(root, 'loop-agents', 'train-manager');
  mkdirSync(train, { recursive: true });
  writeFileSync(join(train, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpiOk: true, acted: 1 }));
  const organ = elanOrganObserveWith({ mail: () => undefined, organs: () => loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])), liveness: () => false });
  const runners: Record<string, KindRunner> = {
    'elan-organ.observe': organ, 'loop-scale-out.dispatch': async () => ({ summary: {}, text: 'stub' }), 'risk-report.respond': async () => ({ summary: {}, text: 'stub' }),
  };
  const deps = organDeps(AGENT, root, seen, ladder);
  return runListedTick({ agentId: AGENT, stateRoot: root, home: join(root, 'loop-agents', AGENT), compiled, level: 'live',
    wall: budget('none', {}), startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, runners, supervisor: 'OP', deps: async () => deps });
}
const toy = (actions: readonly string[], kpi: () => number | null, kpis: () => ContractKpi[] = () => [], choices: readonly string[] = []): AgentBody => ({
  observe: () => ({ kpi: kpi(), subjects: [], facts: ['toy'], elan: { demand: 0, demandLine: 'toy', choices: choices.map(a => ({ action: a, target: 'x', why: 'toy' })), kpis: kpis() } }) as never,
  plan: () => [],
  actions: Object.fromEntries(actions.map(a => [a, { describe: a, run: () => ({ ok: true, line: 'ok' }) }])),
});
const stagePort = (name: string, value: () => number, target: number) => () => {
  const v = value(); const breached = v < target;
  return { rows: [{ kpi: { name, dir: 'at_least' as const, target, reading: valueReading(v) }, breached }],
    breaches: breached ? [`contract-breach: stage — ${name} ${v} (target ≥${target})`] : [], line: `stage ${name} ${v}/${target}` };
};
/** guardian has no goal.yaml card — its card is the DSP card shape with its own address and contract KPI */
const cardOf = (agent: string) => agent === 'guardian' ? { ...loadCard('dsp'), id: 'guardian', address: 'GUARDIAN', kpi: { name: 'elan_contract_defects', dir: 'at_most' as const, target: 0 } } : loadCard(agent);
function resident(root: string, agent: string, mode: 'live' | 'off' | 'no-policy' = 'live') {
  const compiled = shipped(agent);
  const spec = specOf(compiled);
  const actions = [...compiled.actions.map(a => a.id), ...Object.keys(spec.contract?.graphOrgans ?? {})];
  const seen = fresh();
  const deps = organDeps(agent, root, seen, mode === 'live');
  const state = { acted: {}, marks: {} };
  const card = cardOf(agent);
  return {
    seen, spec, actions,
    rows: (name: string) => ladderRows(root).filter(r => r.kpi === name).map(r => [r.actor, r.status]),
    records: () => seen.contracts.flatMap(c => c.records),
    async tick(minute: number, body: AgentBody, overrides: Partial<ElanOrganDeps> = {}) {
      const contract = mode === 'no-policy'
        ? { ...deps.contract!, ladder: liveLadder(root, { ...loadElanLedgerPolicy(), elanContract: undefined }) }
        : deps.contract;
      return withElanOrgans(body, spec, { ...deps, contract, ...overrides }).observe({
        card, state, now: at(minute), recall: null, level: 'live',
      } as unknown as Parameters<AgentBody['observe']>[0]);
    },
    deps,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-BODYLESS-ORGAN-RUNTIME',
  title: 'Bodyless organs stay out of brain missing and blind KPIs get owned repairs',
  async run(ctx) {
    const dir = (name: string) => join(ctx.universeRoot, name);
    const passed: string[] = [];
    function pass(name: string, evidence: object) {
      passed.push(name);
      ctx.recorder.event(name, { ...evidence });
    }
    try {
      const root = dir('tc');
      tcWorld(root);
      const tc = shipped('tc-super-agent');
      const organs = specOf(tc).contract!.organs as Record<string, string[]>;
      organs.capsule_reassignments = ['scale-dispatch'];
      const seen = fresh();
      for (const minute of [0, 35, 40]) await tcTick(root, at(minute), seen, tc);
      assert.deepEqual(seen.lints, [{ key: 'contract-bodyless-organ:tc-super-agent:scale-dispatch', to: 'COS' }]);
      assert.ok(seen.users.length && seen.users.every(u => !idleSection(u).includes('scale-dispatch')), 'TC idle table');
      const receipts = readFileSync(join(root, 'loop-agents/tc-super-agent/elan-brain.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.equal(receipts.length, seen.users.length);
      assert.ok(receipts.every(r => r.model === 'stub-apex'));
      const missing = receipts.flatMap(r => r.missing ?? []).filter(m => m.organ === 'scale-dispatch');
      assert.deepEqual(missing, []);
      assert.ok(!seen.contracts.flatMap(c => c.records).some(r => r.kind === 'missing-organ' && r.organ === 'scale-dispatch'));
      pass('TC', { turns: receipts.length, missing: missing.length, cards: seen.lints });

      const dsp = resident(dir('dsp'), 'dsp');
      const stage = { stageContract: stagePort('conductor_feature_queue', () => 11, 15) };
      const queue = () => dsp.rows('conductor_feature_queue');
      for (const m of [0, 5]) await dsp.tick(m, toy(dsp.actions, () => 0), stage);
      assert.deepEqual(queue(), [['DSP', 'open']]);
      assert.ok(dsp.records().some(r => r.kind === 'action' && r.organ === 'rx-ladder' && r.kpi === 'conductor_feature_queue'));
      assert.ok(!dsp.records().some(r => r.kind === 'missing-organ' && r.kpi === 'conductor_feature_queue'));
      await dsp.tick(61, toy(dsp.actions, () => 0), stage);
      assert.deepEqual(queue(), [['GUARDIAN', 'handoff']]);
      await dsp.tick(122, toy(dsp.actions, () => 0), stage);
      assert.deepEqual(queue(), [['OP', 'handoff']]);
      pass('DSP', { queue: queue() });

      const rd = resident(dir('doctor'), 'run-doctor');
      const doctor = (m: number) => rd.tick(m, toy(rd.actions, () => 0, () => [], ['retry-other-host']),
        { stageContract: stagePort('capsules', () => 3, 6) });
      await doctor(0);
      assert.deepEqual(rd.rows('capsules'), [['RUN-DOCTOR', 'open']]);
      assert.ok(rd.seen.users.some(u => u.includes('capsules → RUN-DOCTOR')));
      await doctor(61);
      assert.deepEqual(rd.rows('capsules'), [['GUARDIAN', 'handoff']]);
      pass('RUN-DOCTOR', { capsules: rd.rows('capsules') });

      const gd = resident(dir('guardian'), 'guardian');
      await gd.tick(0, toy(gd.actions, () => 0, () => [
        { name: 'host_load_per_cpu', dir: 'at_most', target: 1.5, reading: valueReading(2.21) },
      ]));
      assert.deepEqual(ladderRows(dir('guardian')).filter(r => r.kpi === 'host_load_per_cpu').map(r => [r.actor, r.succession[0]]), [['GUARDIAN', 'OP']]);
      assert.deepEqual(gd.seen.lints, []);
      pass('GUARDIAN', { load: gd.rows('host_load_per_cpu') });

      const blind = resident(dir('blind'), 'dsp');
      const primary = () => blind.rows('idle_hands_with_ready_cells');
      for (const m of [0, 1, 2, 3]) {
        const body = toy(blind.actions, () => m < 3 ? null : 0, () => [{
          name: 'sensor', dir: 'at_most', target: 1, observationDefect: true,
          reading: m === 0 ? unobservable('sensor offline') : valueReading(0),
        }]);
        await blind.tick(m, body, { contract: { ...blind.deps.contract!, measureOwner: k => k === 'sensor' ? 'TC' : null } });
        if (m === 0) assert.deepEqual(blind.rows('sensor'), [['TC', 'open']]);
        if (m < 2) assert.deepEqual(primary(), [['FED-AUDITOR', 'open']]);
        if (m === 2) assert.deepEqual(primary(), [['GUARDIAN', 'handoff']]);
      }
      assert.deepEqual(primary(), [['GUARDIAN', 'verified']]);
      assert.deepEqual(blind.rows('sensor'), [['TC', 'verified']]);
      pass('BLIND', { primary: primary(), sensor: blind.rows('sensor') });

      const brd = dir('brd');
      const deps: RightsTurnDeps = {
        spec: () => rightsTurnSpecOf('brd'), table: ref => loadRights(ref), measure: () => 60, tabLive: () => false,
        boards: () => ({ current: '0.4.20', next: '0.4.21', later: [] }), readyOn: () => [], situation: () => '', context: () => null, llm: () => null,
        ports: { eln: () => ({ ok: true, out: '' }), record: () => 'case:1', receipt: () => true, mail: () => 1 }, post: () => 1, ladder: liveLadder(brd),
      };
      const card = loadCard('brd');
      const turn = (m: number) => createRightsTurnBody({ stateRoot: brd, card }, deps)
        .observe({ now: at(m), card } as unknown as Parameters<AgentBody['observe']>[0]);
      const reasons = (await turn(0)).facts.filter(f => f.startsWith('pickable_per_idle 모름 — fleet-conductor candidates.json unreadable'));
      assert.equal(reasons.length, 1);
      assert.deepEqual(ladderRows(brd).map(r => [r.kpi, r.actor, r.status]), [['pickable_per_idle', 'FED-AUDITOR', 'open']]);
      const fleet = join(brd, 'loop-agents/fleet-conductor');
      mkdirSync(fleet, { recursive: true });
      writeFileSync(join(fleet, 'candidates.json'), JSON.stringify({ at: at(1).toISOString(), eligible: { '0.4.20': 3 }, capacity: { freeHosts: 1 }, 'needs-contract': [] }));
      await turn(2);
      assert.deepEqual(ladderRows(brd).map(r => r.status), ['verified']);
      pass('BRD', { reasons });

      // The same brain answer must survive without repair, so an empty receipt cannot pass both cases.
      const off = fresh();
      tcWorld(dir('tc-off'));
      for (const minute of [0, 35, 40]) await tcTick(dir('tc-off'), at(minute), off, tc, false);
      assert.ok(off.users.some(u => idleSection(u).includes('scale-dispatch')), 'TC idle table');
      const raw = readFileSync(join(dir('tc-off'), 'loop-agents/tc-super-agent/elan-brain.jsonl'), 'utf8');
      assert.equal(JSON.parse(raw.trim().split('\n')[0]!).missing[0].organ, 'scale-dispatch');

      for (const mode of ['live', 'off', 'no-policy'] as const) {
        const probe = resident(dir(mode), 'dsp', mode);
        const mapping = probe.spec.contract!.organs as Record<string, string[]>;
        mapping.capsule_reassignments = ['scale-dispatch'];
        await probe.tick(0, toy(probe.actions, () => 0, () => [
          { name: 'capsule_reassignments', dir: 'at_most', target: 0, reading: valueReading(3) },
        ]), stage);
        const records = probe.records().filter(r => r.kpi === 'capsule_reassignments');
        if (mode === 'live') {
          assert.deepEqual(probe.rows('capsule_reassignments'), [['DSP', 'open']]);
          assert.ok(records.some(r => r.kind === 'action' && r.organ === 'rx-ladder'));
        } else {
          assert.ok(records.some(r => r.kind === 'missing-organ' && r.organ === 'scale-dispatch' && r.why.includes('not built')), mode + JSON.stringify(records));
          assert.ok(probe.records().some(r => r.kind === 'missing-organ' && r.organ === 'conductor_feature_queue:unassigned'), mode + ' stage fallback');
          assert.deepEqual(ladderRows(dir(mode)), []);
        }
      }
      pass('REPAIR-OFF', { passed: passed.length + 1 });
      return { ok: true };
    } catch (err) {
      return simWorldFailure(`After ${passed.join(', ')}: ${String(err)}`, 'resident contract');
    }
  },
}];
