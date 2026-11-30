// kit/seat-area/contract — HAND-TAB-ONE-CONTRACT (0.3.40 P0 · 대표 11-29 10:1x «손 탭 공용화 오늘 바로» · TA 전 선행).
//
// S: 손 탭(TC-H-CX-* · TC-H-POOL-* · TC-H-CC-* · HAND-TUI-D · MVP-B · UX · JUD*)마다 계약이 흩어져 있다 — 런타임·깨움 대상은
//    <seat-state>/seat-registry.json, 영역은 graphs/policies/seat-roles.yaml, 범위(어느 보드에서 당기나)는 els 작업공간 사다리,
//    부트 지시는 seats/<자리>/AGENTS.local.md 손 사본(sed 일괄 수정 .bak 7벌). 11-29 실측: UX 의 `eln work next` 가
//    «no READY cell in OP or the pool» — UX·MK·REL·RES 가 사다리 깊이 3(OP 밑 손)이고, 등록부 75 행 중 54 행이 OP 범위로 풀렸다
//    (TC 손 9 개는 pane 이 TC 작업공간 밖이라는 이유만으로).
// C: 등록부는 이미 둘 있다(seat-registry.json = 탭이 열릴 때 쓰는 살아 있는 결속 · seat-roles.yaml = 선언 정책). 새 등록부는 만들지 않는다.
// Q: 한 손의 계약 한 줄 = 무엇이고, 누가 그것을 읽나?
// A: `seatContract(seat, …)` — seat-roles.yaml 규칙(kind · pool · areas · scope · hand_raise · lease_min) ⊕ seat-registry.json 결속
//    (runtime · host · wake 대상) ⊕ 사다리(선언 없을 때의 범위)를 한 행으로 접는다. 부트 카드(`eln seat boot` · TUI 세션 부트),
//    `eln work next` 의 범위, 깨움 길, ✋ 경로가 모두 이 행을 읽는다(깨움·✋ 실배선 = 둘째 PR).
// 세 얼굴: 관측 = `eln seat contract`(결속된 자리 전부 · 이상 줄) ⊕ 부트 카드 «자리 계약» 절 · 판단 근거 = 선언 ⊕ 결속 행만(규칙 ·
//          LLM 0 · 텍스트 휴리스틱 0) · 수복과 인계 = 미등록 손(`unregistered`)·런타임 미선언(`no-runtime`)은 이상 줄로 OP 에 보인다 —
//          seat-roles.yaml 한 줄 또는 탭 재기동(`els seat`)이 고친다. 읽기 실패는 사다리 범위(옛 동작)로 내려간다.
import { dirname } from 'node:path';
import { liveSeatRoles, seatRuleOf, type SeatAreas, type SeatKind, type SeatRolesPolicy } from './index.js';

/** Agent body of a pane — the seat-registry.json `runtime` vocabulary (loops/seat-registry.ts SeatAgentRuntime). */
export type ContractRuntime = 'eln' | 'claude-code' | 'codex';

/** The live binding row (seat-registry.json v1 shape — only the fields the contract reads). */
export interface SeatBindingRow {
  readonly address: string;
  readonly host: string;
  readonly target?: string;
  readonly wake: string;
  readonly runtime?: ContractRuntime;
  /** HAND-NAME-GENERAL — old names a renamed row answers to (a tab still under one is this seat's pane). */
  readonly aliases?: readonly string[];
}

export interface ContractLadder {
  parentOf(seat: string): string;
  /** 0 CEO · 1 HQ · 2 space coordinator · 3 hand. */
  depthOf(seat: string): number;
}

/** How a mail reaches the seat's next turn.
 *  eln-queue    — an eln body watches its own inbox (#38164): the mail is its next turn, nothing is typed into the pane.
 *  els-input    — an external CLI (codex · claude-code) in an els pane: els types one line into its input when idle.
 *  mail-request — the mail waits in the box (the pane's herdr/tmux knock if it has one) — read at the seat's next turn.
 *  unknown      — no binding or no runtime: the path cannot be told (never shown as a known path). */
export type WakePath = 'eln-queue' | 'els-input' | 'mail-request' | 'unknown';

/** unregistered = no seat-roles.yaml row · no-runtime = the binding names no agent body · stale-target = the els binding is not a
 *  live els pane · runtime-mismatch = the live pane runs another body than the row says (3/3 ⓑ — the els sync fixes both). */
export type ContractAnomalyKind = 'unregistered' | 'no-runtime' | 'stale-target' | 'runtime-mismatch' | 'legacy-name';
export interface ContractAnomaly { readonly seat: string; readonly kind: ContractAnomalyKind; readonly reason: string }

export interface SeatContract {
  readonly seat: string;
  /** The seat-roles.yaml key that matched (`default` = no row: unregistered). */
  readonly ruleKey: string;
  readonly registered: boolean;
  readonly kind: SeatKind;
  readonly pool: boolean;
  readonly areas?: SeatAreas;
  /** WORK-STIMULUS-PULL — optional per-area response thresholds declared on this seat's contract row. */
  readonly thresholds?: Readonly<Record<string, number>>;
  readonly runtime: ContractRuntime | null;
  readonly host: string | null;
  readonly binding: { readonly wake: string; readonly target: string | null } | null;
  /** Convention (`<root>/seats/<SEAT>` — what detectSeat reads), not an observed pane cwd. */
  readonly cwd: string;
  readonly scope: string;
  readonly scopeSource: 'declared' | 'coordinator' | 'ladder';
  /** The ladder parent — where its ✋ (and a `work block` exception mail) goes. */
  readonly handRaise: string;
  /** work-pull.yaml writer.lease_min — one lease for every seat. */
  readonly leaseMin: number;
  readonly wake: WakePath;
  readonly anomalies: readonly ContractAnomaly[];
}

const up = (s: string): string => s.trim().toUpperCase();

/** The board a seat pulls from: declared `scope` → a coordinator (kind coordinator · ladder HQ/space coordinator) is its own
 *  board → its ladder parent. Pure; `eln work next` uses it for the caller's home scope. */
export function workScopeOf(seatRaw: string, policy: SeatRolesPolicy, ladder: ContractLadder): { readonly scope: string; readonly source: SeatContract['scopeSource'] } {
  const seat = up(seatRaw);
  const { rule } = seatRuleOf(seat, policy);
  // A ladder coordinator (an els workspace's coordinator · a declared kind coordinator) is its own board even when its row
  // declares a scope — the ✋ ladder says the same (MVP-B · Terra r1 #40809 should-fix: card scope TC vs ✋ OP).
  if (rule.kind === 'coordinator' || ladder.depthOf(seat) <= 2) return { scope: seat, source: 'coordinator' };
  if (rule.scope) return { scope: rule.scope, source: 'declared' };
  return { scope: up(ladder.parentOf(seat)), source: 'ladder' };
}

/** HAND-TAB-ONE-CONTRACT ⓐ — the contract's ladder declarations (msg/hand-raise-ladder.ts buildFederationLadder `declared`):
 *  a seat-roles row of kind coordinator, or one whose scope is itself (JUD under JUD*), is a coordinator; a declared scope
 *  naming another seat is the hand's coordinator. A `default` rule declares nothing. */
export function declaredSeatsOf(policy: SeatRolesPolicy): { coordinator(seat: string): boolean; scopeOf(seat: string): string | undefined } {
  return {
    coordinator: (raw) => { const seat = up(raw); const { key, rule } = seatRuleOf(seat, policy); return key !== 'default' && (rule.kind === 'coordinator' || rule.scope === seat); },
    scopeOf: (raw) => { const seat = up(raw); const { key, rule } = seatRuleOf(seat, policy); return key !== 'default' && rule.scope && rule.scope !== seat ? rule.scope : undefined; },
  };
}

/** A pool hand on the contract (kind hand · pool true · not a ladder coordinator) — the seats idle-with-work counts. */
export function isContractHand(seat: string, policy: SeatRolesPolicy, ladder: Pick<ContractLadder, 'depthOf'>): boolean {
  const { rule } = seatRuleOf(up(seat), policy);
  return rule.kind === 'hand' && rule.pool && ladder.depthOf(up(seat)) >= 3;
}

/** The wake path a binding row implies (runtime ⊕ wake transport). */
export function wakePathOf(binding: Pick<SeatBindingRow, 'wake' | 'runtime'> | null | undefined): WakePath {
  if (!binding?.runtime) return 'unknown';
  // The same rule msg-wake applies (wakeRecipient: runtime eln and not tmux → the seat's own mail watch, never typed into).
  if (binding.runtime === 'eln' && binding.wake !== 'tmux') return 'eln-queue';
  if ((binding?.runtime === 'codex' || binding?.runtime === 'claude-code') && binding.wake === 'els') return 'els-input';
  return 'mail-request';
}

// ── HAND-NAME-GENERAL — names that say where, not what runs ──────────────────────────────────────────────────────────

export type GeneralName = { readonly ok: true; readonly kind: 'hand' | 'judge'; readonly n: number } | { readonly ok: false; readonly reason: string };

const allDigits = (x: string): boolean => x.length > 0 && [...x].every((c) => c >= '0' && c <= '9');

/** Is `seat` a general name under seat-roles.yaml `naming` (`HAND-<nn>` · `JUD-<n>`)? Structured split, no pattern text.
 *  A hand's name carries no space and no runtime — the coordinator it works for is a tag (its row's `scope`). */
export function generalName(seatRaw: string, policy: SeatRolesPolicy): GeneralName {
  const naming = policy.naming;
  if (!naming) return { ok: false, reason: 'seat-roles.yaml declares no naming rule' };
  const parts = up(seatRaw).split('-');
  if (parts.length === 2 && parts[0] === naming.judge.prefix && allDigits(parts[1]!) && Number(parts[1]) > 0) return { ok: true, kind: 'judge', n: Number(parts[1]) };
  if (parts.length === 2 && parts[0] === naming.hand.prefix && parts[1]!.length === naming.hand.digits && allDigits(parts[1]!) && Number(parts[1]) > 0) return { ok: true, kind: 'hand', n: Number(parts[1]) };
  return { ok: false, reason: `not a general name (hand ${naming.hand.prefix}-${'n'.repeat(naming.hand.digits)} · judge ${naming.judge.prefix}-<n> — no space, runtime or use in a name)` };
}

/** BRD-RENAME (대표 11-30) — may `eln seat rename` give a seat this name? A general name, or a named seat seat-roles.yaml declares
 *  by its exact key (ADMIN · BRD — a non-pool seat with its own role card; never a glob row). Structured, no pattern text. */
export function renameTargetName(seatRaw: string, policy: SeatRolesPolicy): GeneralName | { readonly ok: true; readonly kind: 'declared' } {
  const general = generalName(seatRaw, policy);
  if (general.ok) return general;
  const seat = up(seatRaw);
  if (policy.seats.some((s) => s.key === seat && !s.key.includes('*'))) return { ok: true, kind: 'declared' };
  return { ok: false, reason: `${general.reason} · or a seat seat-roles.yaml declares by name` };
}

/** The smallest unused general hand name (`taken` = every registry address ⊕ alias ⊕ live pane seat, upper-case). */
export function nextGeneralHandName(taken: ReadonlySet<string>, policy: SeatRolesPolicy): string | null {
  const naming = policy.naming;
  if (!naming) return null;
  const end = 10 ** naming.hand.digits; // the declared digit width bounds the counter (two digits → 01…99)
  for (let n = 1; n < end; n++) {
    const name = `${naming.hand.prefix}-${String(n).padStart(naming.hand.digits, '0')}`;
    if (!taken.has(name)) return name;
  }
  return null;
}

/** HAND-NAME-GENERAL ② — which hands a burst opens: free general-named pool hands (no live els pane) first, then fresh
 *  names. Every hand opens in the home workspace (seat-roles.yaml `hands.home_workspace` — the pool's own space): the existing
 *  els workspace of that name or id, else that name (els creates it on the first open · `homeCreated`). Never another space. Pure. */
/** REMOTE-HAND-TABS (대표 11-29 16:3x «mshq 부하 · 증설분은 원격 탭»): where new hands go once this host holds `localMax`. */
export interface HandPlacement {
  /** Hands this host (the els server's) may hold · at or over it every new hand is a remote tab. */
  readonly localMax: number;
  /** Registered els hosts (els/hosts.json names), in order — each takes up to `remoteMax` hands. */
  readonly remoteHosts: readonly string[];
  readonly remoteMax: number;
}

export type BurstHandPick = { seat: string; ws: string; mint: boolean; host?: string };

export function pickBurstHands(input: { bindings: readonly SeatBindingRow[]; policy: SeatRolesPolicy; live: readonly LivePane[]; taken: ReadonlySet<string>;
  workspaces: ReadonlyArray<{ readonly name: string; readonly id?: string; readonly coordinatorSeat?: string | null }>; count: number; placement?: HandPlacement;
  /** Seats with a live pane on any els host (the federated `els ls`) · absent = unknown (every remote row holds its place). */
  remoteLive?: ReadonlySet<string>;
  /** Seats quarantined now (hand pool first-turn-failed) — they hold no place on a host. */
  quarantined?: ReadonlySet<string> }): { readonly picks: ReadonlyArray<BurstHandPick>; readonly skipped: readonly string[]; readonly homeCreated?: boolean } {
  const home = input.policy.hands?.homeWorkspace;
  if (!home) return { picks: [], skipped: ['seat-roles.yaml declares no hands.home_workspace'] };
  const found = input.workspaces.find((w) => up(w.name) === home || (w.id && up(w.id) === home));
  const ws = found?.id ?? found?.name ?? home;
  // A tab still under a renamed seat's old name is that seat's live pane (HAND-NAME-GENERAL aliases) — never open a second
  // tab for it (11-29 16:2x: HAND-03~16 ran as TC-H-* tabs; the door would have opened 14 duplicates on mshq).
  const aliasOf = new Map<string, string>();
  for (const b of input.bindings) for (const a of b.aliases ?? []) aliasOf.set(up(a), up(b.address));
  const liveSeats = new Set(input.live.flatMap((p) => { const s = up(p.seat); return aliasOf.has(s) ? [s, aliasOf.get(s)!] : [s]; }));
  const isHand = (seat: string): boolean => { const n = generalName(seat, input.policy); return n.ok && n.kind === 'hand'; };
  // Placement: hands already on this host (live panes of general hand names) and per remote host (registry rows bound there).
  const place = input.placement;
  let localHands = [...liveSeats].filter((s) => isHand(s) && !aliasOf.has(s)).length;
  const remoteHands = new Map<string, number>();
  // A remote row holds a place only while its pane lives there and it is not quarantined (Terra #40851 ②: a closed or
  // quarantined remote hand kept its host «full» forever). Unknown liveness (no federated list) = it holds its place.
  const holdsPlace = (seat: string): boolean => !input.quarantined?.has(seat) && (!input.remoteLive || input.remoteLive.has(seat));
  for (const b of input.bindings) if (b.host !== 'local' && b.host !== 'unknown' && b.wake === 'els' && isHand(up(b.address)) && holdsPlace(up(b.address))) remoteHands.set(b.host, (remoteHands.get(b.host) ?? 0) + 1);
  const skipped: string[] = [];
  /** undefined = this host · a name = that remote host · null = nowhere left (local full, every remote full). */
  const where = (): string | undefined | null => {
    if (!place || localHands < place.localMax) return undefined;
    const host = place.remoteHosts.find((h) => (remoteHands.get(h) ?? 0) < place.remoteMax);
    return host ?? null;
  };
  const picks: BurstHandPick[] = [];
  for (const b of [...input.bindings].sort((x, y) => x.address.localeCompare(y.address))) {
    if (picks.length >= input.count) break;
    const seat = up(b.address);
    // A quarantined hand is never reopened (it used to reopen and be closed at once by the pool — FU HAND-POOL-DOOR-EXCLUDE).
    if (!isHand(seat) || liveSeats.has(seat) || input.quarantined?.has(seat)) continue;
    // A row bound to another host is that host's hand while its pane may live there (unknown liveness = it may) — never
    // reopened here. A dead remote row (the federated list knows every host and has no pane of it) is a free name for the
    // next remote place (HAND-NAME-REUSE · 11-30 05:3x: 82 closed minim5 rows held HAND-18…99 · the mint found no free name
    // and every scale step since 11-29 23:30 opened 0).
    const remoteRow = b.host !== 'local' && b.host !== 'unknown';
    if (remoteRow && (!input.remoteLive || input.remoteLive.has(seat))) continue;
    const { rule } = seatRuleOf(seat, input.policy);
    if (!(rule.kind === 'hand' && rule.pool)) continue;
    const host = where();
    if (host === null) { skipped.push('placement full (local_max · every remote host at remote_max)'); break; }
    if (remoteRow && host === undefined) continue; // a dead remote row reopens only as a remote tab (the remote door rebinds its row)
    picks.push({ seat, ws, mint: false, ...(host ? { host } : {}) });
    if (host) remoteHands.set(host, (remoteHands.get(host) ?? 0) + 1); else localHands++;
  }
  const taken = new Set([...input.taken, ...liveSeats]);
  while (picks.length < input.count) {
    const host = where();
    if (host === null) { if (!skipped.length) skipped.push('placement full (local_max · every remote host at remote_max)'); break; }
    const seat = nextGeneralHandName(taken, input.policy);
    if (!seat) { skipped.push('mint (no free general name)'); break; }
    taken.add(seat);
    picks.push({ seat, ws, mint: true, ...(host ? { host } : {}) });
    if (host) remoteHands.set(host, (remoteHands.get(host) ?? 0) + 1); else localHands++;
  }
  return { picks, skipped, ...(found ? {} : { homeCreated: true }) };
}

/** HAND-TAB-ONE-CONTRACT 3/3 — registry rows safe to drop: unregistered (no seat-roles.yaml row) ∧ no live els pane ∧ not a
 *  live local herdr pane (an unreadable herdr census or a remote row = unknown → kept) ∧ holds no open board cell (owner or
 *  writer) ∧ no declared role file (seat-state/<SEAT>/ROLE.md — REL · RES · OP-SHADOW … stay until their mail route is
 *  decided). Pure; every kept row says why. */
export function pruneCandidates(bindings: readonly SeatBindingRow[], input: { policy: SeatRolesPolicy; live: readonly LivePane[]; herdrLive: ReadonlySet<string> | null; holders: ReadonlySet<string>; hasRole: (seat: string) => boolean; isLocalHost?: (host: string) => boolean }): { readonly prune: string[]; readonly kept: ReadonlyArray<{ seat: string; why: string }> } {
  const prune: string[] = [];
  const kept: Array<{ seat: string; why: string }> = [];
  const liveSeats = new Set(input.live.map((p) => up(p.seat)));
  for (const b of bindings) {
    const seat = up(b.address);
    const why = seatRuleOf(seat, input.policy).key !== 'default' ? 'registered'
      : liveSeats.has(seat) ? 'live els pane'
      : b.wake === 'herdr' && (!(input.isLocalHost ?? ((h: string) => h === 'local'))(b.host) || input.herdrLive === null) ? 'herdr pane unknown (remote host or census unreadable)'
      : b.wake === 'herdr' && b.target && input.herdrLive!.has(b.target) ? 'live herdr pane'
      : b.wake === 'tmux' ? 'remote tmux session unknown'
      : input.holders.has(seat) ? 'holds an open board cell'
      : input.hasRole(seat) ? 'declared role file (ROLE.md)'
      : null;
    if (why) kept.push({ seat, why }); else prune.push(seat);
  }
  return { prune, kept };
}

/** One seat's contract row (pure). `seatsRoot` = the folder holding `seats/<SEAT>` (the cwd convention detectSeat reads). */
/** A live els pane as `els ls` lists it (seat ⊕ local address ⊕ kind = eln · codex · claude). */
export interface LivePane { readonly seat: string; readonly address: string; readonly kind?: string }
const RUNTIME_OF_KIND: Readonly<Record<string, ContractRuntime>> = { eln: 'eln', codex: 'codex', claude: 'claude-code', 'claude-code': 'claude-code' };

export function seatContract(seatRaw: string, input: { policy: SeatRolesPolicy; binding?: SeatBindingRow | null; ladder: ContractLadder; defaultLeaseMin: number; seatsRoot: string; live?: readonly LivePane[] }): SeatContract {
  const seat = up(seatRaw);
  const { key, rule } = seatRuleOf(seat, input.policy);
  const { scope, source } = workScopeOf(seat, input.policy, input.ladder);
  const binding = input.binding ?? null;
  const runtime = binding?.runtime ?? null;
  const anomalies: ContractAnomaly[] = [];
  if (key === 'default') anomalies.push({ seat, kind: 'unregistered', reason: `${seat} has no seat-roles.yaml row (default rule) — declare its kind · scope (graphs/policies/seat-roles.yaml)` });
  // HAND-NAME-GENERAL — a hand / judge seat whose name is not the general form (it names a runtime or a use).
  const named = key !== 'default' && (rule.kind === 'hand' || rule.kind === 'judge') && input.ladder.depthOf(seat) >= 3 && input.policy.naming ? generalName(seat, input.policy) : null;
  if (named && !named.ok) anomalies.push({ seat, kind: 'legacy-name', reason: `${seat}: ${named.reason} — \`eln seat rename ${seat} <new>\` keeps ${seat} as an alias` });
  if (binding && !runtime) anomalies.push({ seat, kind: 'no-runtime', reason: `${seat} binding (${binding.wake}${binding.target ? ` ${binding.target}` : ''}) declares no runtime — \`els seat ${seat}\` (or any els tab open / close) writes the live pane's runtime into seat-registry.json` });
  if (input.live) {
    const mine = input.live.filter((p) => up(p.seat) === seat);
    if (binding?.wake === 'els' && !mine.some((p) => `els:${p.address}` === binding.target)) anomalies.push({ seat, kind: 'stale-target', reason: `${seat} binding ${binding.target ?? '(none)'} is not a live els pane${mine.length ? ` (live: els:${mine[0]!.address})` : ''} — the next els tab open / close rebinds it` });
    const liveRuntime = mine.length === 1 && mine[0]!.kind ? RUNTIME_OF_KIND[mine[0]!.kind] : undefined;
    if (liveRuntime && runtime && liveRuntime !== runtime) anomalies.push({ seat, kind: 'runtime-mismatch', reason: `${seat} row says ${runtime} but its live pane runs ${liveRuntime} — the next els tab open / close records ${liveRuntime}` });
  }
  return {
    seat, ruleKey: key, registered: key !== 'default', kind: rule.kind, pool: rule.pool, ...(rule.areas ? { areas: rule.areas } : {}),
    ...(rule.thresholds ? { thresholds: rule.thresholds } : {}),
    runtime, host: binding?.host ?? null, binding: binding ? { wake: binding.wake, target: binding.target ?? null } : null,
    cwd: `${input.seatsRoot.replace(/\/+$/u, '')}/seats/${seat}`,
    scope, scopeSource: source,
    handRaise: scope === seat ? up(input.ladder.parentOf(seat)) : scope, // a seat that is its own board raises ✋ up the ladder
    leaseMin: input.defaultLeaseMin,
    wake: wakePathOf(binding), anomalies,
  };
}

/** Every bound seat's contract ⊕ the anomalies, binding order. */
export function auditSeatContracts(bindings: readonly SeatBindingRow[], input: Omit<Parameters<typeof seatContract>[1], 'binding'>): { readonly contracts: readonly SeatContract[]; readonly anomalies: readonly ContractAnomaly[] } {
  const contracts = bindings.map((b) => seatContract(b.address, { ...input, binding: b }));
  return { contracts, anomalies: contracts.flatMap((c) => c.anomalies) };
}

const SCOPE_WHY: Record<SeatContract['scopeSource'], string> = {
  declared: 'seat-roles.yaml scope',
  coordinator: 'coordinator — its own board',
  ladder: 'ladder parent (els workspace) — no scope declared',
};
const WAKE_WHY: Record<WakePath, string> = {
  'eln-queue': 'eln body watches its own inbox — the mail is its next turn',
  'els-input': 'els types one line into the idle pane input',
  'mail-request': 'mail waits in the box — read at the next turn',
  unknown: '미관측 — no binding or no runtime in seat-registry.json',
};

/** The boot-card rows of a contract (the «자리 계약» section of `eln seat boot` and the TUI session boot). */
export function contractCardRows(c: SeatContract): string[] {
  const areas = c.areas ? `paths ${c.areas.paths.join(' · ') || '-'} · cells ${c.areas.cells.join(' · ') || '-'}` : 'any cell';
  return [
    `등록: seat-roles.yaml ${c.ruleKey} · kind ${c.kind} · pool ${c.pool}`,
    `runtime: ${c.runtime ?? '미선언'} · host ${c.host ?? '-'} · 결속 ${c.binding ? `${c.binding.wake}${c.binding.target ? ` ${c.binding.target}` : ''}` : '없음 (탭 미기동)'}`,
    `cwd (관례 · 관측 아님): ${c.cwd}`,
    c.kind === 'hand' && c.scopeSource !== 'declared'
      ? `범위(work next): 공용 풀 — 모든 조율자 판에서 영역·스킬로 당김 (집 보드 ${c.scope} 먼저 · 현재 판 먼저) — 일 받기 = \`eln work next\``
      : `범위(work next): ${c.scope} (${SCOPE_WHY[c.scopeSource]}) — 일 받기 = \`eln work next\``,
    `영역: ${areas}`,
    `점유: ${c.leaseMin} 분 (work-pull.yaml writer.lease_min)`,
    `깨움: ${c.wake} (${WAKE_WHY[c.wake]})`,
    c.kind === 'hand' && c.scopeSource !== 'declared'
      ? `✋: 그 칸 주인 조율자 (주인 없는 칸 = ${c.handRaise}) — 막힘 = \`eln work block <칸> --on <기다리는 자리> --reason "<한 줄>"\` (칸은 주인 보드로 돌아감)`
      : `✋: ${c.handRaise} (연방 사다리 부모) — 막힘 = \`eln work block <칸> --on <기다리는 자리> --reason "<한 줄>"\``,
    ...c.anomalies.map((a) => `⚠ ${a.kind}: ${a.reason}`),
  ];
}

/** One line per seat for `eln seat contract`. */
export function contractLine(c: SeatContract): string {
  return `${c.seat} · ${c.ruleKey} ${c.kind} · scope ${c.scope} (${c.scopeSource}) · runtime ${c.runtime ?? '-'} · wake ${c.wake} · ✋ ${c.handRaise} · lease ${c.leaseMin}m${c.anomalies.length ? ` · ⚠ ${c.anomalies.map((a) => a.kind).join(',')}` : ''}`;
}

// ── live reads ───────────────────────────────────────────────────────────────────────────────────
// Loaded inside the call (the boot card sits on the TUI conversation start · kit/work-pull ⇄ steward load order).

export interface LiveContractInputs {
  readonly policy: SeatRolesPolicy;
  readonly bindings: readonly SeatBindingRow[];
  readonly ladder: ContractLadder;
  readonly defaultLeaseMin: number;
  readonly seatsRoot: string;
  /** Why the binding list is empty when it is (absent / invalid seat-registry.json) — named, never a silent zero. */
  readonly bindingError?: string;
  /** The live els panes (async `els ls` — the caller adds them) · absent = not checked (no stale-target / runtime-mismatch). */
  readonly live?: readonly LivePane[];
}

/** The live inputs: shipped seat-roles.yaml · <seat-state>/seat-registry.json · the federation ladder · work-pull.yaml lease. */
export function liveContractInputs(opts: { seatStateRoot?: string } = {}): LiveContractInputs {
  // The seat-state root (knowledge/docs-roots defaultSeatStateRoot — isolation first) · seats live beside it (`<root>/seats`).
  const stateRoot = opts.seatStateRoot ?? (require('../../knowledge/docs-roots.js') as typeof import('../../knowledge/docs-roots.js')).defaultSeatStateRoot();
  const reg = require('../../loops/seat-registry.js') as typeof import('../../loops/seat-registry.js');
  const read = reg.readSeatRegistry(reg.seatRegistryPath(stateRoot));
  const { loadFederationLadder } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
  let defaultLeaseMin = 45;
  try { defaultLeaseMin = (require('../work-pull/index.js') as typeof import('../work-pull/index.js')).livePullPolicy().policy.writerLeaseMin; } catch { /* the work-pull default */ }
  return {
    policy: liveSeatRoles().policy,
    bindings: read.status === 'ready' ? read.registry.seats : [],
    ...(read.status === 'ready' ? {} : { bindingError: read.status === 'absent' ? `seat-registry.json absent (${stateRoot})` : `seat-registry.json invalid: ${read.reason}` }),
    ladder: loadFederationLadder(),
    defaultLeaseMin,
    seatsRoot: dirname(stateRoot),
  };
}

/** The live «is a contract hand» predicate (shipped seat-roles.yaml ⊕ the contract-aware ladder) — fed KPI idle-with-work. */
export function liveIsContractHand(): (seat: string) => boolean {
  const policy = liveSeatRoles().policy;
  const { loadFederationLadder } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
  const ladder = loadFederationLadder();
  return (seat) => isContractHand(seat, policy, ladder);
}

/** One seat's live contract (its binding row, if any). */
export function liveSeatContract(seat: string, inputs: LiveContractInputs = liveContractInputs()): SeatContract {
  const binding = inputs.bindings.find((b) => b.address === up(seat)) ?? null;
  return seatContract(seat, { policy: inputs.policy, binding, ladder: inputs.ladder, defaultLeaseMin: inputs.defaultLeaseMin, seatsRoot: inputs.seatsRoot, ...(inputs.live ? { live: inputs.live } : {}) });
}
