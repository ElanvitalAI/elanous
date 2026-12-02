// kit/tab-health accountability — CEO-HAND-NORMALIZATION-ACCOUNTABILITY (대표 12-02 #269787 [Claude OP 진단 → eln OP 조직
// 집행] «손탭 정상화 책임·감지·복구 경로 결속»).
//
// S: 손탭 정상화 기계는 이미 있다(탐지 tab-health.observe · 조치 재기동 사다리 · 복구 깨움/사건 — 모두 main). 그러나
//    «각 단계의 단일 책임자·인계·기한»은 그래프 주석·agent.yaml scattered — 누가 어디서부터 어디까지인지 한 장으로
//    결속된 원장이 없어 12-02 아침 «KPI 22~25 · 행동 0~1» 동안 아무도 끝까지 담당하지 않았다(#269787).
// C: 결속 원장은 graphs/policies/hand-tab-accountability.yaml 한 팩. 기계 검증 없으면 주석은 다시 흩어진다.
// A: 이 kit 은 팩과 실제 기계가 어긋나면 throw 한다 — 소유·인계·기한·③ 수호자 경계·사건 소유자·case-ledger 이행
//    검증(텍스트 아님). 합성 장애 주입(감지→조치→복구 영수)은 src/ux-sim/hand-tab-accountability-sim.test.ts.
//
// 세 얼굴: 관측 = the pack + the real graph YAML / 판단 근거 = the stage·handover schema below / 수복과 인계 =
//   throw — 결속이 깨진 채 조용히 지나가지 않는다(lint 와 같은 규칙: 이 kit 은 순수 검증만 한다).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

/** The pack path (graphs/policies/hand-tab-accountability.yaml). */
export const HAND_TAB_ACCOUNTABILITY_FILE = join(import.meta.dir, '../../../graphs/policies/hand-tab-accountability.yaml');

export type StageName = 'detect' | 'act' | 'recover';
export const STAGE_NAMES: readonly StageName[] = ['detect', 'act', 'recover'];

/** One stage binding from the pack — owner·handover-next·deadline policy names. */
export interface StageBinding {
  readonly stage: StageName;
  readonly owner: string;
  readonly next: StageName | 'done';
  readonly slaPolicies: readonly string[];
}

export interface HandoverBinding {
  readonly kind: 'incident' | 'provider_switch';
  readonly from: string;
  readonly to: string;
  readonly severity?: string;
  readonly decide?: string;
  readonly whenPolicies: readonly string[];
}

/** The parsed pack (validated shape — a malformed pack throws, no silent default). */
export interface AccountabilityPack {
  readonly schema: string;
  readonly graph: string;
  readonly ownerSeat: string;
  readonly ownerLoop: string;
  readonly escalationSeat: string;
  readonly kpi: string;
  readonly tickCron: string;
  readonly guardianBoundary: string;
  readonly guardianNotOwnerOf: readonly string[];
  readonly stages: Readonly<Record<StageName, StageBinding>>;
  readonly handover: Readonly<Record<'incident' | 'provider_switch', HandoverBinding>>;
  readonly deadlinesBind: readonly string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strArr = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'string' && x.trim())) throw new Error(`hand-tab-accountability: ${what} must be a non-empty list of strings`);
  return v as string[];
};
const seatRe = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const loopRe = /^loop:[a-z][a-z0-9-]*@[1-9]\d*$/u;

/** Parse (and shape-validate) the accountability pack. Throws with the reason — fail-closed. */
export function accountabilityPackFrom(doc: unknown): AccountabilityPack {
  if (!isObj(doc)) throw new Error('hand-tab-accountability: the pack is not a map');
  if (doc.schema !== 'hand-tab-accountability/1') throw new Error(`hand-tab-accountability: schema must be hand-tab-accountability/1 (got ${JSON.stringify(doc.schema)})`);
  for (const k of ['graph', 'owner_seat', 'owner_loop', 'escalation_seat', 'kpi', 'tick_cron', 'guardian_boundary'] as const) {
    if (typeof doc[k] !== 'string' || !(doc[k] as string).trim()) throw new Error(`hand-tab-accountability: ${k} must be a non-empty string`);
  }
  if (!seatRe.test(String(doc.owner_seat))) throw new Error(`hand-tab-accountability: owner_seat ${JSON.stringify(doc.owner_seat)} is not a seat`);
  if (!seatRe.test(String(doc.escalation_seat))) throw new Error(`hand-tab-accountability: escalation_seat ${JSON.stringify(doc.escalation_seat)} is not a seat`);
  if (!loopRe.test(String(doc.owner_loop))) throw new Error(`hand-tab-accountability: owner_loop ${JSON.stringify(doc.owner_loop)} is not loop:<id>@N`);
  const guardianNotOwnerOf = strArr(doc.guardian_not_owner_of, 'guardian_not_owner_of');
  if (!isObj(doc.stages)) throw new Error('hand-tab-accountability: stages must be a map');
  const stages: Partial<Record<StageName, StageBinding>> = {};
  const NEXT_OK: Readonly<Record<StageName, ReadonlySet<StageName | 'done'>>> = {
    detect: new Set(['act']),
    act: new Set(['recover']),
    recover: new Set(['done']),
  };
  for (const s of STAGE_NAMES) {
    const raw = (doc.stages as Record<string, unknown>)[s];
    if (!isObj(raw)) throw new Error(`hand-tab-accountability: stages.${s} must be a map`);
    const next = String(raw.next ?? '');
    if (!NEXT_OK[s].has(next as StageName | 'done')) throw new Error(`hand-tab-accountability: stages.${s}.next must be ${[...NEXT_OK[s]].join(' | ')} (got ${JSON.stringify(next)})`);
    if (typeof raw.owner !== 'string' || !seatRe.test(raw.owner)) throw new Error(`hand-tab-accountability: stages.${s}.owner must be a seat`);
    const slaPolicies = [
      ...('sla_policy' in raw && raw.sla_policy !== undefined ? [String(raw.sla_policy)] : []),
      ...('settle_policy' in raw && raw.settle_policy !== undefined ? [String(raw.settle_policy)] : []),
      ...('max_policy' in raw && raw.max_policy !== undefined ? [String(raw.max_policy)] : []),
    ];
    stages[s] = { stage: s, owner: raw.owner, next: next as StageName | 'done', slaPolicies };
  }
  if (!isObj(doc.handover)) throw new Error('hand-tab-accountability: handover must be a map');
  const handover: Partial<Record<'incident' | 'provider_switch', HandoverBinding>> = {};
  for (const kind of ['incident', 'provider_switch'] as const) {
    const raw = (doc.handover as Record<string, unknown>)[kind];
    if (!isObj(raw)) throw new Error(`hand-tab-accountability: handover.${kind} must be a map`);
    for (const k of ['from', 'to'] as const) {
      if (typeof raw[k] !== 'string' || !seatRe.test(raw[k] as string)) throw new Error(`hand-tab-accountability: handover.${kind}.${k} must be a seat`);
    }
    if (raw.decide !== undefined && (typeof raw.decide !== 'string' || !seatRe.test(raw.decide as string))) throw new Error(`hand-tab-accountability: handover.${kind}.decide must be a seat`);
    const whenPolicies = strArr(raw.when_policies, `handover.${kind}.when_policies`);
    handover[kind] = { kind, from: raw.from as string, to: raw.to as string, ...(raw.severity !== undefined ? { severity: String(raw.severity) } : {}), ...(raw.decide !== undefined ? { decide: raw.decide as string } : {}), whenPolicies };
  }
  return {
    schema: String(doc.schema), graph: String(doc.graph), ownerSeat: String(doc.owner_seat), ownerLoop: String(doc.owner_loop),
    escalationSeat: String(doc.escalation_seat), kpi: String(doc.kpi), tickCron: String(doc.tick_cron),
    guardianBoundary: String(doc.guardian_boundary), guardianNotOwnerOf,
    stages: { detect: stages.detect!, act: stages.act!, recover: stages.recover! },
    handover: { incident: handover.incident!, provider_switch: handover.provider_switch! },
    deadlinesBind: strArr(doc.deadlines_bind, 'deadlines_bind'),
  };
}

export function readAccountabilityPack(file: string = HAND_TAB_ACCOUNTABILITY_FILE): AccountabilityPack {
  if (!existsSync(file)) throw new Error(`hand-tab-accountability: no ${file}`);
  return accountabilityPackFrom(parse(readFileSync(file, 'utf8')));
}

// ── machine verification: the pack must match the real graph YAML + the owner supervisor YAML (this is the binding) ──

interface GraphYaml {
  readonly supervisors: readonly { ref: string; role: string }[];
  readonly loop: { owner?: string; trigger?: { cron?: string } };
  readonly body: { address?: string; id?: string; kpi?: { name?: string }; policies?: Record<string, number>; rights?: { actions?: string[] } };
}

const readYaml = (file: string): Record<string, unknown> => {
  if (!existsSync(file)) throw new Error(`hand-tab-accountability: no ${file} — cannot bind`);
  return parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
};

/** The repo root resolved from this kit (src/kit/tab-health → three levels up). */
const REPO_ROOT_FROM_KIT = join(import.meta.dir, '../../..');

/** The hand-tab-health graph YAML (resolved from this kit's repo root, or a caller-supplied root for tests). */
export const handTabHealthGraphFile = (repoRoot: string = REPO_ROOT_FROM_KIT): string => join(repoRoot, 'graphs', 'triggers', 'hand-tab-health.yaml');
/** The run-doctor supervisor agent.yaml. */
export const runDoctorAgentFile = (repoRoot: string = REPO_ROOT_FROM_KIT): string => join(repoRoot, 'graphs', 'loop-agents', 'run-doctor', 'agent.yaml');
/** The guardian supervisor agent.yaml. */
export const guardianAgentFile = (repoRoot: string = REPO_ROOT_FROM_KIT): string => join(repoRoot, 'graphs', 'loop-agents', 'guardian', 'agent.yaml');

const asGraph = (doc: Record<string, unknown>): GraphYaml => {
  const sups = Array.isArray(doc.supervisors) ? (doc.supervisors as Record<string, unknown>[]).filter(s => isObj(s)) : [];
  return {
    supervisors: sups.map(s => ({ ref: String(s.ref ?? ''), role: String(s.role ?? '') })),
    loop: isObj(doc.loop) ? (doc.loop as GraphYaml['loop']) : {},
    body: isObj(doc.body) ? (doc.body as GraphYaml['body']) : {},
  };
};

/**
 * Verify the accountability binding against the REAL machine files — throws one line per mismatch (fail-closed):
 * ① owner — pack.owner_seat = graph body.address · pack.owner_loop = graph supervisors primary = run-doctor agent.yaml
 *    supervises entry · pack.escalation_seat = graph loop.owner · pack.kpi = graph body.kpi.name · pack.tick_cron =
 *    graph loop.trigger.cron · every stage owner = owner seat.
 * ③ guardian boundary — pack.guardian_boundary = 'host-sanitize-only' and guardian agent.yaml supervises lists NONE of
 *    pack.guardian_not_owner_of (the hand-tab state owner is RUN-DOCTOR, not the guardian).
 * deadlines — every pack.deadlines_bind name exists in the graph body.policies (numbers stay in ONE place, the graph).
 * handover — graph body.rights.actions covers the incident path ('incident' present) and the llm ladder
 *    ('resume-llm' + 'propose-provider-switch'), and handover.decide (OP) is the graph's loop.owner when set.
 */
export function verifyAccountabilityBinding(pack: AccountabilityPack, opts: {
  graphFile?: string; runDoctorFile?: string; guardianFile?: string;
} = {}): void {
  const graphFile = opts.graphFile ?? handTabHealthGraphFile();
  const runDoctorFile = opts.runDoctorFile ?? runDoctorAgentFile();
  const guardianFile = opts.guardianFile ?? guardianAgentFile();
  const g = asGraph(readYaml(graphFile));

  // ① single owner — the graph's own address, supervisor primary, escalation seat, KPI, tick cadence
  if (g.body.address !== pack.ownerSeat) throw new Error(`hand-tab-accountability: graph body.address ${JSON.stringify(g.body.address)} ≠ pack owner_seat ${JSON.stringify(pack.ownerSeat)}`);
  const primary = g.supervisors.filter(s => s.role === 'primary');
  if (primary.length !== 1 || primary[0]!.ref !== pack.ownerLoop) throw new Error(`hand-tab-accountability: graph supervisors primary ${JSON.stringify(primary.map(s => s.ref))} ≠ pack owner_loop ${JSON.stringify(pack.ownerLoop)}`);
  if ((g.loop.owner ?? '').toUpperCase() !== pack.escalationSeat) throw new Error(`hand-tab-accountability: graph loop.owner ${JSON.stringify(g.loop.owner)} ≠ pack escalation_seat ${JSON.stringify(pack.escalationSeat)}`);
  if (g.body.kpi?.name !== pack.kpi) throw new Error(`hand-tab-accountability: graph body.kpi.name ${JSON.stringify(g.body.kpi?.name)} ≠ pack kpi ${JSON.stringify(pack.kpi)}`);
  if (g.body.id !== pack.graph) throw new Error(`hand-tab-accountability: graph body.id ${JSON.stringify(g.body.id)} ≠ pack graph ${JSON.stringify(pack.graph)}`);
  if ((g.loop.trigger?.cron ?? '') !== pack.tickCron) throw new Error(`hand-tab-accountability: graph loop.trigger.cron ${JSON.stringify(g.loop.trigger?.cron)} ≠ pack tick_cron ${JSON.stringify(pack.tickCron)}`);
  for (const s of STAGE_NAMES) {
    if (pack.stages[s].owner !== pack.ownerSeat) throw new Error(`hand-tab-accountability: stages.${s}.owner ${JSON.stringify(pack.stages[s].owner)} ≠ owner_seat (single owner: RUN-DOCTOR)`);
  }
  // the owner supervisor actually claims this graph back (D18 pair)
  const rd = readYaml(runDoctorFile);
  const rdSupervises = Array.isArray(rd.supervises) ? (rd.supervises as Record<string, unknown>[]).filter(isObj) : [];
  if (!rdSupervises.some(x => String(x.graph ?? '') === pack.graph)) throw new Error(`hand-tab-accountability: ${pack.ownerLoop} agent.yaml supervises does not claim ${pack.graph} (the D18 pair is broken)`);
  // ③ guardian boundary — the guardian never owns the hand-tab state
  if (pack.guardianBoundary !== 'host-sanitize-only') throw new Error(`hand-tab-accountability: guardian_boundary must be host-sanitize-only (got ${JSON.stringify(pack.guardianBoundary)})`);
  const gd = readYaml(guardianFile);
  const gdSupervises = Array.isArray(gd.supervises) ? (gd.supervises as Record<string, unknown>[]).filter(isObj) : [];
  for (const graph of pack.guardianNotOwnerOf) {
    if (gdSupervises.some(x => String(x.graph ?? '') === graph)) throw new Error(`hand-tab-accountability: guardian agent.yaml supervises lists ${graph} — the guardian is host-sanitize-only, RUN-DOCTOR owns the hand-tab state (③ broken)`);
  }
  // deadlines — every bound name is a real policy in the graph (one number source)
  const policies = g.body.policies ?? {};
  for (const name of pack.deadlinesBind) {
    if (!(name in policies)) throw new Error(`hand-tab-accountability: deadlines_bind name ${JSON.stringify(name)} is not in the graph body.policies — the deadline is not bound to the machine`);
  }
  // handover doors exist in the graph's action rights
  const actions = new Set(g.body.rights?.actions ?? []);
  if (!actions.has('incident')) throw new Error('hand-tab-accountability: the graph has no incident action — the handover door is missing');
  if (!actions.has('resume-llm') || !actions.has('propose-provider-switch')) throw new Error('hand-tab-accountability: the graph has no resume-llm / propose-provider-switch — the provider-switch handover door is missing');
  const decide = pack.handover.provider_switch.decide;
  if (decide !== undefined && decide.toUpperCase() !== pack.escalationSeat) throw new Error(`hand-tab-accountability: handover.provider_switch.decide ${JSON.stringify(decide)} ≠ escalation_seat ${JSON.stringify(pack.escalationSeat)} (OP decides the switch)`);
  // incident.to may be OP with coordinator OP — the escalation seat is the terminal; severity P1 is the
  // declared default. The severity check holds regardless of `to` — a drifted severity is always a broken pack.
  if (pack.handover.incident.severity !== undefined && pack.handover.incident.severity !== 'P1') {
    throw new Error(`hand-tab-accountability: handover.incident.severity must be P1 (got ${JSON.stringify(pack.handover.incident.severity)})`);
  }
}

/** Read the pack and verify the binding in one call — the door `eln loop body` and the tests use. */
export function verifyHandTabAccountability(opts: { packFile?: string; repoRoot?: string } = {}): AccountabilityPack {
  const pack = readAccountabilityPack(opts.packFile ?? HAND_TAB_ACCOUNTABILITY_FILE);
  const root = opts.repoRoot ?? REPO_ROOT_FROM_KIT;
  verifyAccountabilityBinding(pack, {
    graphFile: handTabHealthGraphFile(root),
    runDoctorFile: runDoctorAgentFile(root),
    guardianFile: guardianAgentFile(root),
  });
  return pack;
}
