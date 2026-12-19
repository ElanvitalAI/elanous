// kit/elan-resident/ladder — ELAN-BODYLESS-ORGAN-RUNTIME (OP 12-19 12:0x «구조적인 문제 · TC 몸없는 사건 다 고쳐지지 않았나»).
// S: 12-19 12:00 live — TC brain named scale-dispatch «missing» 98 min (acted 0) · DSP named conductor_feature_queue · RUN-DOCTOR
//    implement · GUARDIAN four organs · BRD read pickable_per_idle «?» and did 0/0. Each was patched one yaml at a time (#48192).
// C: the runtime showed the brain organs the contract names but this body cannot run (no action · no node), so the brain repeated
//    the name and the decision template rejected it; and a KPI with no value ended the tick quietly. L4 repeat · L5 lever = the
//    shared resident runtime, not one yaml per Elan.
// Q: what makes a bodyless organ or a blind KPI become an owned, climbing prescription instead of a repeated name or silence?
// A: the runtime (index.ts withElanOrgans) ① lints a bodyless organ once (card to COS · `contract-bodyless-organ`) ② keeps it off
//    the brain's «idle organ» list ③ routes its breached KPI to the shared prescription ladder (owner → GUARDIAN → OP · this file) ·
//    a blind KPI opens one «관측 결함» row to its measure producer (ownerless → FED-AUDITOR) and climbs one rung after N blind ticks.
// 세 얼굴: 관측 = <state>/elan/organs/elan-contract/prescriptions.jsonl (ids `elan-contract:<agent>:<kind>:<kpi>#<at>`) ⊕ the contract
//   file records (action via rx-ladder) / 판단 근거 = graphs/policies/elan-ledger.yaml elan_contract / 수복과 인계 = the Elan sweeps its own
//   rows each tick (verify holds → verified · due passed → next rung) · a blind row climbs at once after blind_escalate_ticks · the actor
//   reads the row through owedRx.
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow, sweepRx, type ElanLedgerPolicy, type RxRow } from '../elan-ledger/index.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const OPEN = new Set(['open', 'assigned', 'handoff']);
/** The ladder's own organ ledger (elan/organs/elan-contract/prescriptions.jsonl) — not the tc ledger (20 MB on 12-19: a read per KPI per
 *  tick there is too heavy) · owedRx reads it for the actor (rx-actor LADDER_ORGAN) · each Elan sweeps its own rows on its tick. */
export const LADDER_ORGAN = 'elan-contract';
/** The writer name on the row (never the actor · rxRow refuses a self row). */
export const LADDER_ELAN = 'ELAN-CONTRACT';

export type LadderKind = 'bodyless' | 'blind';
export interface LadderRequest {
  readonly kind: LadderKind; readonly agent: string; readonly kpi: string;
  /** bodyless: the Elan's own address (the KPI owner) · blind: the measure producer (null = unknown → policy ownerless) */
  readonly actor: string | null;
  readonly dir: 'at_most' | 'at_least'; readonly target: number;
  readonly symptom: string;
}
export interface LadderRow { readonly id: string; readonly actor: string; readonly step: number; readonly fresh: boolean }
/** The port the runtime calls (index.ts ElanOrganDeps.contract.ladder) — live = liveLadder(stateRoot) · scenes = the same on a temp root. */
export interface LadderPort {
  /** A live port without elan_contract cannot own a breach. Custom ports may supply their own policy. */
  readonly hasPolicy?: boolean;
  readonly blindEscalateTicks: number;
  /** the open row for (agent, kind, kpi) — written once when none is open. null = not written (policy absent · refused). */
  open(req: LadderRequest, now: Date): LadderRow | null;
  /** hand the open row to its next rung now (blind streak) · null = no open row or the chain is spent. */
  climb(id: string, why: string, now: Date): LadderRow | null;
  /** one sweep of this Elan's own rows on this tick's readings (verify holds → verified · due passed → next rung) — the climbs. */
  sweep(agent: string, read: (kpi: string) => number | null, now: Date, blindNow?: ReadonlySet<string>): Array<{ id: string; to: string; actor: string }>;
  /** close the open row of (agent, kind, kpi) (verified) when its KPI recovered · false = none open. */
  close(agent: string, kind: LadderKind, kpi: string, why: string, now: Date): boolean;
}

export const ladderPrefix = (agent: string, kind: LadderKind, kpi: string): string => `elan-contract:${agent}:${kind}:${kpi}`;

/** Pure: the row for a request on policy `p` (null = the policy has no elan_contract section). */
export function ladderRow(req: LadderRequest, now: Date, p: ElanLedgerPolicy): RxRow | null {
  const e = p.elanContract;
  if (!e) return null;
  const actor = (req.actor ?? '').trim() || (req.kind === 'blind' ? e.blindOwnerless : '');
  if (!actor) return null;
  const verify = req.kind === 'blind' ? `${req.kpi} measured` : `${req.kpi} ${req.dir === 'at_most' ? '<=' : '>='} ${req.target}`;
  return rxRow({ id: `${ladderPrefix(req.agent, req.kind, req.kpi)}#${now.toISOString()}`, elan: LADDER_ELAN, kpi: req.kpi, symptom: req.symptom.slice(0, 400),
    actor, door: req.kind === 'blind' ? e.blindDoor : e.bodylessDoor, due: new Date(now.getTime() + e.dueMin * MIN_MS).toISOString(), verify,
    succession: e.succession }, now, p);
}

/** Live: the ladder on the shared tc organ ledger under `stateRoot`. */
export function liveLadder(stateRoot: string, p: ElanLedgerPolicy = loadElanLedgerPolicy()): LadderPort {
  const path = rxPath(stateRoot, 'organ', { organ: LADDER_ORGAN }, p);
  const extra = (r: RxRow) => ({ organ: LADDER_ORGAN, owner: r.actor, source: 'elan-resident' });
  const openOf = (prefix: string): RxRow | null => readRx(path).filter(r => r.id.startsWith(`${prefix}#`) && OPEN.has(r.status)).sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null;
  const byId = (id: string): RxRow | null => readRx(path).find(r => r.id === id && OPEN.has(r.status)) ?? null;
  return {
    hasPolicy: !!p.elanContract,
    blindEscalateTicks: p.elanContract?.blindEscalateTicks ?? 0,
    open(req, now) {
      const have = openOf(ladderPrefix(req.agent, req.kind, req.kpi));
      if (have) return { id: have.id, actor: have.actor, step: have.step, fresh: false };
      let row: RxRow | null = null;
      try { row = ladderRow(req, now, p); } catch { row = null; }
      if (!row) return null;
      appendRx(path, [row], extra);
      return { id: row.id, actor: row.actor, step: row.step, fresh: true };
    },
    climb(id, why, now) {
      const r = byId(id);
      if (!r) return null;
      const chain = r.succession.length ? r.succession : p.rx.successionTail.filter(a => a !== r.actor);
      const next = chain[r.step];
      if (!next) return null;
      const row: RxRow = { ...r, actor: next, succession: chain, step: r.step + 1, status: 'handoff', at: now.toISOString(),
        due: new Date(now.getTime() + (p.elanContract?.dueMin ?? p.rx.handoffDueMin) * MIN_MS).toISOString(), why: `${why} · ${r.actor} → ${next}` };
      appendRx(path, [row], extra);
      return { id, actor: next, step: row.step, fresh: true };
    },
    sweep(agent, read, now, blindNow) {
      const mine = readRx(path).filter(r => r.id.startsWith(`elan-contract:${agent}:`));
      // a «관측 결함» row never verifies on a KPI still blind this tick in some source (another source's value of the same name is not
      // the measure coming back) — it only climbs on its due
      const blindPrefix = `elan-contract:${agent}:blind:`;
      const steps = [...sweepRx(mine.filter(r => !r.id.startsWith(blindPrefix)), now, read, p),
        ...sweepRx(mine.filter(r => r.id.startsWith(blindPrefix)), now, k => (blindNow?.has(k) ? null : read(k)), p)];
      appendRx(path, steps.map(x => x.row), extra);
      return steps.map(x => ({ id: x.id, to: x.to, actor: x.row.actor }));
    },
    close(agent, kind, kpi, why, now) {
      const r = openOf(ladderPrefix(agent, kind, kpi));
      if (!r) return false;
      appendRx(path, [{ ...r, status: 'verified', at: now.toISOString(), why }], extra);
      return true;
    },
  };
}

/** One blind-KPI step on the ladder (shared by the resident organ pass and the BRD rights turn · the caller owns `marks` persistence):
 *  blind → streak + 1 · one open «관측 결함» row (ownerless → policy) · streak ≥ blind_escalate_ticks and the row still on its first
 *  rung → climb one rung (retried every tick until it lands — a failed write on the threshold tick is not lost) · a value again →
 *  the row closes (verified) and the streak resets. Returns the fact lines. */
export function blindKpiStep(port: LadderPort, marks: Record<string, string>, o: {
  readonly agent: string; readonly kpi: string; readonly dir: 'at_most' | 'at_least'; readonly target: number;
  readonly blind: boolean; readonly value: number | null; readonly owner: string | null; readonly why: string;
}, now: Date): string[] {
  const mk = `elan:blind:${o.kpi}`; const out: string[] = [];
  if (!o.blind) {
    if (marks[mk] && o.value !== null && port.close(o.agent, 'blind', o.kpi, `${o.kpi} measured again (${o.value})`, now)) out.push(`관측 결함 닫음 — ${o.kpi} 다시 잰다`);
    if (o.value !== null) delete marks[mk];
    return out;
  }
  const streak = Number(marks[mk] ?? 0) + 1;
  marks[mk] = String(streak);
  const row = port.open({ kind: 'blind', agent: o.agent, kpi: o.kpi, actor: o.owner, dir: o.dir, target: o.target, symptom: `관측 결함 — ${o.kpi} ${o.why} · ${streak}틱 연속 · ${o.agent}` }, now);
  if (row?.fresh) out.push(`관측 결함 처방 — ${o.kpi} → ${row.actor} (${row.id})`);
  if (row && port.blindEscalateTicks > 0 && streak >= port.blindEscalateTicks && row.step === 0) {
    const up = port.climb(row.id, `${o.kpi} blind ${streak} ticks in a row`, now);
    if (up) out.push(`관측 결함 상향 — ${o.kpi} → ${up.actor} (${streak}틱 연속)`);
  }
  return out;
}
