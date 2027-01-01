/**
 * INCIDENT-ONE-OWNER-CLOCK — land refusals (대표 11-29 15:5x «랜딩이 왜 4개밖에 안 되나» · 16:0x «착지 매니저 담당인데 왜 스스로
 * 분석이 안 되고 전파도 안 됐나»). 11-29 15:5x snapshot: 79 PRs stood refused/waiting in the land queue · every card went to
 * `OP` (the GitHub login is shared, `land.graph.authors` empty → author «OP») · no clock · no escalation · nobody acted.
 *
 * One refusal (PR · class) = ONE case in the shared case ledger (kit/case-ledger · domain `land-refusal`):
 *   - named owner = the PR's writer seat (PR body «작성: <SEAT>» line → branch rule → coordinator) — never «someone»
 *   - one `request` mail to the owner with the prescription for the class (policies.yaml `incident.fix` · else fixFor)
 *   - clock (policies.yaml `incident.clock_min`): expired → coordinator (the cell / seat family owner) → eln OP — one mail per step
 *   - the same PR · same class opens at most one case (re-refusals on every tick write nothing) · a new head after the
 *     owner's push re-opens only if the new head is refused again
 *   - resolved when the PR's head moves (owner pushed) · the class clears · the PR lands / closes
 *   - KPI `owner_action_ratio` = cases resolved inside the clock ÷ (those ⊕ cases whose clock ran out) — 24 h window
 *   - flood guard: at most `per_tick_max` new cases (mails) per tick; the rest open on the next tick
 *
 * Supervisor: train-manager (supervises land-graph — LOOP-AGENT-DEMOTE #40808 · the KPI is listed next to its
 * lands_per_hour / landable_ratio). Policy numbers live in graphs/loop-agents/land-steward/policies.yaml `incident:`; a
 * missing / malformed section → null → no incidents (the land graph's cards stay exactly as before).
 *
 * Ladder, clock, merge and flood rules are the shared kit/incident (INCIDENT-ONE-OWNER-CLOCK generalized · this file keeps
 * only what is land-specific: who the writer seat is, the prescription per class, the per-tick open cap and the KPI). The
 * land ladder is owner → coordinator → eln OP (no CEO rung: eln OP's own HITL card is its call) on the land clock.
 *
 * 세 얼굴: 관측 = `<stateRoot>/cases/land-refusal.jsonl` ⊕ last-tick.json `incidents` ⊕ `eln land graph status` /
 * 판단 근거 = the case's class · owner · clock (rows say which rule picked the owner) / 수복과 인계 = the owner's push resolves;
 * the ladder hands over to the coordinator, then eln OP (its own HITL card is its call).
 */
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { isOpen, moveCase, readCases, type Case } from '../kit/case-ledger/index.js';
import { coordinatorOf as kitCoordinatorOf, loadIncidentPolicy as loadKitPolicy, raise, reconcilePrHead, tick, type IncidentIo, type IncidentPolicy as KitPolicy } from '../kit/incident/index.js';
import { deliverOpIncidentNotice } from '../kit/incident/live.js';
import { parseWriterRules, resolveWriterSeat, type WriterBasis } from '../kit/writer-seat/index.js';

export const INCIDENT_DOMAIN = 'land-refusal';

export interface BranchRule { readonly re: RegExp; readonly seat: string }
export interface IncidentPolicy {
  readonly supervisor: string;
  readonly clockMin: number;
  readonly perTickMax: number;
  /** eln OP's address — the last ladder step. */
  readonly elnOp: string;
  /** Coordinator when neither the cell nor the seat family names one (the landing owner by default). */
  readonly coordinatorDefault: string;
  /** PR body line naming the writer seat; capture group 1 = the seat. */
  readonly writerLine: RegExp;
  /** Branch → seat, first match wins; `$1`… in `seat` are the capture groups (upper-cased). */
  readonly branchRules: readonly BranchRule[];
  /** AUTHOR-RESOLVE: the owner when neither the PR nor its cell names a writer (`owner_fallback` · the assigner DSP). */
  readonly ownerFallback: string;
  /** The owner of repairs: gets the last step of the clock too, and one mail per PR and day (absent = every step as its own mail). */
  readonly repairTo?: string;
  /** Prescription per refusal class: `{pr}` `{head}` `{extra}` are filled in. Missing class → the land graph's fixFor. */
  readonly fix: Readonly<Record<string, string>>;
  /** Classes that never open a case (transient · the land graph's own retries). */
  readonly skip: readonly string[];
  /** INCIDENT-MAIL-KIND-EVENT: refusal classes where the owner must act (mail kind=request + deadline); others go as `event`. */
  readonly actionRequiredClasses: readonly string[];
  readonly kpiWindowH: number;
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
const str = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d);

/** Parse the `incident:` section of the land-steward policy pack. Missing section / bad YAML / bad regex → null. */
export function parseIncidentPolicy(text: string): IncidentPolicy | null {
  let j: { incident?: Record<string, unknown> } | null;
  try { j = parse(text) as typeof j; } catch { return null; }
  const s = j?.incident;
  if (!s || typeof s !== 'object' || s.enabled === false) return null;
  try {
    // AUTHOR-RESOLVE: the writer rules have one parser (kit/writer-seat) — a bad branch regex still refuses the whole section
    for (const r of Array.isArray(s.branch_owners) ? s.branch_owners : []) { const m = (r as { match?: unknown })?.match; if (typeof m === 'string') new RegExp(m, 'iu'); }
    if (typeof s.writer_line === 'string' && s.writer_line.trim()) new RegExp(s.writer_line.trim(), 'imu');
    const wr = parseWriterRules(s, str(s.coordinator_default, 'TC'));
    const fix: Record<string, string> = {};
    if (s.fix && typeof s.fix === 'object') for (const [k, v] of Object.entries(s.fix as Record<string, unknown>)) if (typeof v === 'string' && v.trim()) fix[k] = v.trim();
    return {
      supervisor: str(s.supervisor, 'train-manager'),
      clockMin: num(s.clock_min, 120),
      perTickMax: num(s.per_tick_max, 8),
      elnOp: str(s.eln_op, 'OP'),
      coordinatorDefault: str(s.coordinator_default, 'TC'),
      writerLine: wr.writerLine,
      branchRules: wr.branchRules,
      ownerFallback: wr.fallback,
      ...(typeof s.repair_to === 'string' && s.repair_to.trim() ? { repairTo: s.repair_to.trim() } : {}),
      fix,
      skip: Array.isArray(s.skip) ? s.skip.filter((x): x is string => typeof x === 'string') : [],
      actionRequiredClasses: Array.isArray(s.action_required_classes)
        ? s.action_required_classes.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [],
      kpiWindowH: num(s.kpi_window_h, 24),
    };
  } catch { return null; }
}

export function loadIncidentPolicy(path: string): IncidentPolicy | null {
  try { return existsSync(path) ? parseIncidentPolicy(readFileSync(path, 'utf8')) : null; } catch { return null; }
}

export interface OwnerPick { seat: string; basis: WriterBasis; path?: string }

/** The PR's writer seat (kit/writer-seat · AUTHOR-RESOLVE): PR body line → branch rule → the cell's writer → the cell's owner →
 *  `owner_fallback` (DSP). `cell` = the board cell the PR belongs to, when the caller knows it. */
export function resolveOwner(pr: { body?: string; headRef?: string }, p: IncidentPolicy, cell?: { writer?: string | null; owner?: string | null } | null): OwnerPick {
  const w = resolveWriterSeat({ pr, ...(cell ? { cell } : {}) }, { writerLine: p.writerLine, branchRules: p.branchRules, fallback: p.ownerFallback });
  return { seat: w.seat, basis: w.basis, path: w.path };
}

/** The coordinator above an owner: the cell's owner · the seat family («<FAMILY>-H-…» → FAMILY) · the default. Never the owner itself. */
export function coordinatorOf(owner: string, p: IncidentPolicy, cellOwner?: string | null): string {
  const k = landKitPolicy(p);
  return k ? kitCoordinatorOf(k, owner, cellOwner?.toUpperCase()) : p.elnOp;
}

/** The shared kit policy with the land pack's own numbers: the land coordinator default · eln OP · a ladder without the CEO
 *  rung · no per-detector roll-up (every refusal has its own PR and writer; the land graph caps opens per tick itself).
 *  Null when the kit policy does not parse (no incidents — the refusal cards stay as before). */
export function landKitPolicy(p: IncidentPolicy): KitPolicy | null {
  const { policy: k } = loadKitPolicy();
  if (!k) return null;
  return { ...k, coordinatorDefault: p.coordinatorDefault, elnOp: p.elnOp, ladder: ['owner', 'coordinator', 'eln_op'],
    flood: { ...k.flood, openPerDetectorMax: Number.POSITIVE_INFINITY, mailPerTickMax: Number.POSITIVE_INFINITY } };
}

export const caseId = (pr: number, cls: string) => `pr-${pr}-${cls}`;
const headOf = (c: Case): string | null => /@([0-9a-f]{12})/u.exec(c.subject)?.[1] ?? null;

/** One refusal this tick that a seat (not the land graph) must act on. */
export interface Refusal { pr: number; head: string; cls: string; title: string; fix: string; owner: OwnerPick; coordinator: string }
export interface IncidentTick {
  opened: string[]; resolved: string[]; escalated: string[]; deferred: number;
  open: number; overdue: number; ownerActedRatio: number | null; acted: number; expired: number;
}

export function fillFix(tpl: string, pr: number, head: string, extra: string): string {
  return tpl.replaceAll('{pr}', String(pr)).replaceAll('{head}', head.slice(0, 12)).replaceAll('{extra}', extra);
}

/** True only when the refusal class requires the owner hand to fix/push code (mail kind=request + deadline). */
export const isActionRequiredRefusal = (cls: string, p: Pick<IncidentPolicy, 'actionRequiredClasses'>): boolean =>
  p.actionRequiredClasses.includes(cls);

export interface IncidentPostOpts {
  readonly kind: 'event' | 'request';
  readonly deadlineAt: string;
  readonly correlationId: string;
  readonly threadRef: string;
}

/**
 * Reconcile the case ledger with this tick's refusals. `openPrs` = every open PR's current head (absent = closed / merged).
 * `post(to, body, opts)` sends `request` for action-required refusals (with deadline) and `event` for informational notices.
 * Pure apart from the ledger and `post`.
 */
export function reconcileIncidents(o: {
  stateRoot: string; policy: IncidentPolicy; now: Date; refusals: readonly Refusal[];
  openPrs: ReadonlyMap<number, string>; post(to: string, body: string, opts: IncidentPostOpts): void;
  /** PRs not landable this tick (any refusal / wait class). A case clears only when its PR is out of this set. */
  stillBlocked: ReadonlySet<number>;
  /** `openPrs` is not the whole open set: an absent PR is unknown, not closed, and its case stays as it is. */
  openPrsPartial?: boolean;
  domain?: string;
}): IncidentTick {
  const { stateRoot, policy: p, now } = o;
  const domain = o.domain ?? INCIDENT_DOMAIN;
  const clockMs = p.clockMin * 60_000;
  const out: IncidentTick = { opened: [], resolved: [], escalated: [], deferred: 0, open: 0, overdue: 0, ownerActedRatio: null, acted: 0, expired: 0 };
  const cases = new Map(readCases(stateRoot, domain).map(c => [c.id, c] as const));
  const nowIds = new Set(o.refusals.map(r => caseId(r.pr, r.cls)));

  // The PRs whose repair owner has a mail, by day. The case ledger is the record: a case of that owner is mailed when it opens or moves.
  const dayOf = (at: string) => at.slice(0, 10), prOf = (id: string) => /^pr-\d+-/u.exec(id)?.[0] ?? `${id}-`;
  // the clock ran out on a case (a case that OPENS on eln OP stays its own: COS keeps that intake row)
  const ranOut = (c: Case | undefined, to: unknown): boolean => !!c && isOpen(c.state) && to === p.elnOp;
  const toRepair = (c: Case | undefined): boolean => !!p.repairTo && !!c && (c.owner === p.repairTo || (Number(c.meta.step) > 0 && c.meta.holder === p.elnOp));
  const told = new Set([...cases.values()].filter(toRepair).flatMap(c => [c.detectedAt, c.updatedAt].map(at => prOf(c.id) + dayOf(at))));
  const io: IncidentIo | null = (() => {
    const k = landKitPolicy(p);
    return k ? {
      stateRoot, policy: k, domain,
      notify: n => {
        if (n.kind !== 'mail' || !n.deadlineAt) return;
        if (p.repairTo && (n.to === p.repairTo || ranOut(cases.get(n.key), n.to) || cases.get(n.key)?.owner === p.repairTo)) {
          const today = prOf(n.key) + dayOf(now.toISOString());
          if (told.has(today)) return; // one mail per PR and day, whatever the class
          told.add(today);
          o.post(p.repairTo, n.body, { kind: n.mailKind, deadlineAt: n.deadlineAt, correlationId: n.key, threadRef: n.threadRef });
          return;
        }
        const { to, body } = deliverOpIncidentNotice(stateRoot, n, { intakeSender: 'LAND-GRAPH', now });
        // An intended-removal request must reach the repair-cell fallback, even when OP intake routes ordinary notices elsewhere.
        const fallbackRequest = n.role === 'owner' && n.mailKind === 'request' && o.refusals.some(r =>
          caseId(r.pr, r.cls) === n.key && r.cls === 'stale-base-revert' && r.owner.path === 'repair-cell policy');
        o.post(fallbackRequest ? n.to : to, fallbackRequest ? n.body : body, { kind: n.mailKind, deadlineAt: n.deadlineAt, correlationId: n.key, threadRef: n.threadRef });
      },
    } : null;
  })();

  // ① resolve: the owner pushed (head moved) · the class cleared on this head · the PR left the queue (landed / closed).
  for (const c of cases.values()) {
    if (c.state === 'resolved') continue;
    const pr = Number(/^pr-(\d+)-/u.exec(c.id)?.[1]);
    const cur = o.openPrs.get(pr);
    if (cur === undefined && o.openPrsPartial) continue;
    const head = headOf(c);
    if (cur !== undefined && head && !cur.startsWith(head) && nowIds.has(c.id) && c.id.endsWith('-baseline-failing-focused') && io) {
      const r = o.refusals.find(x => caseId(x.pr, x.cls) === c.id);
      const reset = reconcilePrHead(io, {
        key: c.id,
        head: cur,
        passed: false,
        by: 'land-graph',
        ...(r ? {
          author: r.owner.seat,
          detail: `#${r.pr}@${r.head.slice(0, 12)} ${r.cls} «${r.title.slice(0, 60)}» — ${r.fix} · owner by ${r.owner.basis} · supervisor ${p.supervisor}`,
        } : {}),
      }, now);
      if (reset.incident) {
        const updated = readCases(stateRoot, domain).find(x => x.id === c.id);
        if (updated) cases.set(c.id, updated);
      }
      continue;
    }
    const why = cur === undefined ? 'pr-left-queue (landed / closed)' : head && !cur.startsWith(head) ? `owner-acted: head → ${cur.slice(0, 12)}`
      : !o.stillBlocked.has(pr) && !nowIds.has(c.id) ? 'cleared: nothing refuses this head now' : null;
    if (!why) continue;
    const m = moveCase(stateRoot, domain, c.id, 'resolved', { by: 'land-graph', why }, now);
    if (m) { cases.set(c.id, m); out.resolved.push(c.id); }
  }

  // ② open: one case per (PR · class) through kit/incident — an unresolved case is never opened twice (no mail flood).
  for (const r of o.refusals) {
    if (!io) break;
    if (p.skip.includes(r.cls)) continue;
    const id = caseId(r.pr, r.cls);
    const cur = cases.get(id);
    // a case opened before the kit (no incident meta) moves onto the shared ladder: closed and reopened in the same step,
    // inside the per-tick cap (Terra #40850 r2: never closed without the reopen)
    const legacy = !!cur && cur.state !== 'resolved' && cur.meta?.kind !== 'incident';
    if (cur && cur.state !== 'resolved' && !legacy) continue;
    if (out.opened.length >= p.perTickMax) { out.deferred += 1; continue; }
    if (legacy && !moveCase(stateRoot, domain, id, 'resolved', { by: 'land-graph', why: 'migrated to kit/incident (opened before the kit · reopened now with the shared ladder)' }, now)) continue;
    // The incident kit otherwise replaces a named OP owner with the detector. Preserve this repair-cell
    // fallback, while retaining the actual coordinator as the ladder's next distinct recipient.
    const preserveFallback = r.cls === 'stale-base-revert' && r.owner.path === 'repair-cell policy' && r.owner.seat === p.elnOp;
    const raiseIo = preserveFallback ? { ...io, policy: { ...io.policy, coordinatorDefault: r.coordinator } } : io;
    const res = raise(raiseIo, { key: id, owner: r.owner.seat, coordinator: preserveFallback ? r.owner.seat : r.coordinator, by: 'land-graph', clockMin: p.clockMin, refs: [`#${r.pr}`, r.head],
      actionRequired: isActionRequiredRefusal(r.cls, p),
      why: `owner by ${r.owner.basis}${r.owner.path ? ` (${r.owner.path})` : ''} · coordinator ${r.coordinator} · supervisor ${p.supervisor}`,
      detail: `#${r.pr}@${r.head.slice(0, 12)} ${r.cls} «${r.title.slice(0, 60)}» — ${r.fix} · owner by ${r.owner.basis} · supervisor ${p.supervisor}` }, now);
    if (res.outcome !== 'opened') continue; // write failed — the next tick opens it (the refusal is still there)
    out.opened.push(id);
  }

  // ③ clock: kit/incident climbs every expired clock one step (owner → coordinator → eln OP) — one mail per step.
  if (io) for (const c of tick(io, now).climbed) out.escalated.push(c);
  for (const c of readCases(stateRoot, domain)) cases.set(c.id, c);

  // ④ KPI: owner action inside the clock, over cases detected in the window whose outcome is known.
  const since = now.getTime() - p.kpiWindowH * 3_600_000;
  for (const c of cases.values()) {
    const det = Date.parse(c.detectedAt);
    if (det < since) continue;
    const res = c.state === 'resolved' ? c.history.filter(h => h.state === 'resolved').pop() : undefined;
    if (res && Date.parse(res.at) - det <= clockMs) out.acted += 1;
    else if (res || now.getTime() - det > clockMs) out.expired += 1;
    if (c.state !== 'resolved') { out.open += 1; if (now.getTime() - Date.parse(c.updatedAt) > clockMs) out.overdue += 1; }
  }
  out.ownerActedRatio = out.acted + out.expired ? Math.round((out.acted / (out.acted + out.expired)) * 100) / 100 : null;
  return out;
}
