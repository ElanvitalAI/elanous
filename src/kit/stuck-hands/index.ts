// kit/stuck-hands — STUCK-HAND-DETECTION (0.4.2 P0 · 대표 12-01 07:0x «다음 우선순위 바로 구현»).
//
// S: 12-01 06:3x — hands sat on ✋ DEPENDENCY_WAIT waiting for an «OP 결정» and nobody saw it: the DSP KPI
//    (idle_hands_with_ready_cells) read «met» because ready cells were 0; a codex/claude hand's pane read `idle` (its screen
//    said ✋ / «a person is needed»); the HQ could not read the remote panes (minim5 · msb1 «unknown pane»); the remote hands'
//    fuel line («codex … ✗») was on screen only, never an event.
// C: no new source of truth — the open ✋ mails (msg ledger · hand-raise-ladder openHands), the open work blocks
//    (steward/cell-blocks.jsonl), the pane status codes (els ls) and the hand's screen (els read · local or remote host).
// Q: how many hands are stuck right now, on whom, for how long — and which of them we could not even look at?
// A: {@link tallyStuckHands} merges the sources per hand seat (the owner it waits on = the ✋'s current rung, else the
//    block's awaited seat, else the status code's wait-on) · {@link stuckHandsLine} = one status-board line ·
//    {@link blockedHandsIncident} = the DSP incident past the policy minutes · {@link fuelLines} = the fuel-exhausted
//    events read off a hand's screen. A pane whose screen could not be read is «미관측» (counted apart, never as stuck).
// 세 얼굴: 관측 = the status-board line ⊕ DSP fact line / blocked-hands.json (KPI blocked_hands) · 판단 근거 = the pure
//          functions below (no LLM) · 수복과 인계 = the incident to the awaited owner (OP card by the incident ledger) ⊕ the
//          guardian incident fuel-exhausted:<host>:<provider>.

/** One stuck signal about a hand seat. */
export interface StuckSignal {
  readonly seat: string;
  /** Where the signal came from. */
  readonly source: 'hand' | 'block' | 'status' | 'screen';
  /** The seat the hand waits on (A) — undefined = not known. */
  readonly owner?: string;
  /** Epoch ms the wait began (undefined = unknown → age 0). */
  readonly sinceMs?: number;
  /** Short why (block reason · screen line). */
  readonly why?: string;
  /** False when a block/hand signal is already closed; omitted defaults to open. */
  readonly open?: boolean;
}

/** A hand pane as the tally reads it: observed (screen read or a status code) and whether it is working right now. */
export interface HandPaneView {
  readonly seat: string;
  readonly host?: string;
  /** false = the screen (and status) could not be read → «미관측». */
  readonly observed: boolean;
  readonly working?: boolean;
}

export interface StuckHand { readonly seat: string; readonly owner: string; readonly ageMs: number; readonly sources: readonly StuckSignal['source'][]; readonly why?: string }
export interface StuckHandsTally {
  readonly hands: readonly StuckHand[];
  readonly count: number;
  readonly oldest: StuckHand | null;
  /** owner → hands waiting on it (most first). */
  readonly owners: readonly (readonly [string, number])[];
  /** Hand panes that could not be observed (remote host down / read refused). */
  readonly unobserved: readonly string[];
}

const up = (s: string | undefined): string => (s ?? '').trim().toUpperCase();
const SOURCE_RANK: Record<StuckSignal['source'], number> = { hand: 0, block: 1, status: 2, screen: 3 };

/** Merge the signals per hand seat. A ✋ / work block on a hand whose pane is working right now is not a stuck hand (it
 *  parked the cell and pulled other work); a screen or status «blocked» always is. Unobserved panes are listed apart. */
export function tallyStuckHands(input: { readonly signals: readonly StuckSignal[]; readonly panes: readonly HandPaneView[]; readonly nowMs: number; readonly hands?: ReadonlySet<string> }): StuckHandsTally {
  const paneOf = new Map<string, HandPaneView>();
  for (const p of input.panes) {
    const seat = up(p.seat); const prev = paneOf.get(seat);
    // the busiest view wins (a seat with two panes: one working = working) · observed beats unobserved
    if (!prev || (p.working && !prev.working) || (p.observed && !prev.observed)) paneOf.set(seat, p);
  }
  const bySeat = new Map<string, StuckSignal[]>();
  for (const s of input.signals) {
    if (s.open === false) continue;
    const seat = up(s.seat);
    if (!seat || (input.hands && !input.hands.has(seat))) continue;
    const pane = paneOf.get(seat);
    if ((s.source === 'hand' || s.source === 'block') && pane?.working) continue;
    bySeat.set(seat, [...(bySeat.get(seat) ?? []), s]);
  }
  const hands: StuckHand[] = [...bySeat.entries()].map(([seat, list]) => {
    const ranked = [...list].sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source]);
    const owner = up(ranked.find(s => s.owner)?.owner) || '?';
    const since = list.map(s => s.sinceMs).filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
    const ageMs = since.length ? Math.max(0, input.nowMs - Math.min(...since)) : 0;
    const why = ranked.find(s => s.why)?.why;
    return { seat, owner, ageMs, sources: [...new Set(ranked.map(s => s.source))], ...(why ? { why } : {}) };
  }).sort((a, b) => b.ageMs - a.ageMs || a.seat.localeCompare(b.seat));
  const ownerCount = new Map<string, number>();
  for (const h of hands) ownerCount.set(h.owner, (ownerCount.get(h.owner) ?? 0) + 1);
  const owners = [...ownerCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const stuck = new Set(hands.map(h => h.seat));
  const unobserved = [...paneOf.values()].filter(p => !p.observed && !stuck.has(up(p.seat))).map(p => up(p.seat)).sort();
  return { hands, count: hands.length, oldest: hands[0] ?? null, owners, unobserved };
}

const minutes = (ms: number): number => Math.floor(ms / 60_000);

/** «✋ 막힌 손 5 · 주인 OP 4 · TC 1 · 최장 HAND-07 42분 · 미관측 2» · none → «✋ 막힌 손 0» (+ 미관측). */
export function stuckHandsLine(t: StuckHandsTally): string {
  const unobs = t.unobserved.length ? ` · 미관측 ${t.unobserved.length}` : '';
  if (t.count === 0) return `✋ 막힌 손 0${unobs}`;
  return `✋ 막힌 손 ${t.count} · 주인 ${t.owners.map(([o, n]) => `${o} ${n}`).join(' · ')}${t.oldest ? ` · 최장 ${t.oldest.seat} ${minutes(t.oldest.ageMs)}분` : ''}${unobs}`;
}

/** The DSP incident when the oldest stuck hand waited past `afterMin` (null = none). One key per owner so each owner's
 *  ledger card is its own (the incident ledger raises the OP card for an OP-owned key). */
export function blockedHandsIncidents(t: StuckHandsTally, afterMin: number): { key: string; owner: string; detail: string }[] {
  const late = t.hands.filter(h => h.ageMs >= afterMin * 60_000);
  const byOwner = new Map<string, StuckHand[]>();
  for (const h of late) byOwner.set(h.owner === '?' ? 'OP' : h.owner, [...(byOwner.get(h.owner === '?' ? 'OP' : h.owner) ?? []), h]);
  return [...byOwner.entries()].map(([owner, list]) => ({
    key: `blocked-hands:${owner}`, owner,
    detail: `막힌 손 ${list.length} 이 ${owner} 를 ${afterMin}분 넘게 기다림 — ${list.map(h => `${h.seat} ${minutes(h.ageMs)}분${h.why ? ` (${h.why.slice(0, 60)})` : ''}`).join(' · ')} · 답: eln msg hand <id> resolve|reject "<답>" 또는 결정 카드`,
  }));
}

// ── screen readings ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Providers a hand's fuel line names (lower-case ids). */
const FUEL_PROVIDERS = ['codex', 'claude', 'grok', 'glm', 'openrouter', 'gemini', 'zai'] as const;
/** A provider's own message that it is dry (read on that provider's pane) — a bare «quota 42%» is not dry. */
const FUEL_DRY = /usage limit|quota (?:exceeded|exhausted)|rate limit exceeded|out of credits|insufficient (?:credits|balance)|limit reached/iu;
/** The fuel table row: «codex team ✗ · third ✗» — the provider word then up to a few account words then ✗ (not a file path). */
const FUEL_ROW = /(?:^|[\s│|·])(codex|claude|grok|glm|openrouter|gemini|zai)((?:\s+[A-Za-z0-9_-]{1,16}){0,2})\s+✗/giu;

/** The providers a screen says are exhausted («codex team ✗ third ✗» · «You've hit your usage limit» on a codex pane). */
export function fuelLines(screen: string, paneKind?: string): string[] {
  const out = new Set<string>();
  for (const line of screen.split('\n')) {
    for (const m of line.matchAll(FUEL_ROW)) out.add(m[1]!.toLowerCase());
    if (FUEL_DRY.test(line) && paneKind && (FUEL_PROVIDERS as readonly string[]).includes(paneKind)) out.add(paneKind);
  }
  return [...out].sort();
}

/** The guardian incident key for an exhausted provider seen on a host's hand screen. */
export const fuelIncidentKey = (host: string, provider: string): string => `fuel-exhausted:${host || 'local'}:${provider}`;

// ── hand-question-auto-continue (대표 12-01 07:4x «다음 선택지를 물어보면 agy 손들이 멈춰 있다») ──────────────────────────────

/** A hand whose turn ended on a question (pane-status turnQuestionLine), with where to type the answer. */
export interface HandQuestion { readonly seat: string; readonly address: string; readonly line: string; readonly sinceMs: number
  /** The numbered options above the question («1. …» · «1) …» · «A. …»), first = the recommended one when the hand marks none. */
  readonly options?: readonly string[] }

/** Work already in flight elsewhere (feature-overlap hot records not landed): its cell · PR · seat · files. */
export interface InFlightWork { readonly cell: string; readonly pr: number | null; readonly seat: string | null; readonly files: readonly string[] }

/** The option lines of a question screen: rows that start with «1.» «2)» «A.» «①» (above the question line). */
export function optionLines(lines: readonly string[]): string[] {
  return lines.map(l => l.replace(/^[│┃|\s❯›>]+/u, '').trim()).filter(l => /^(?:[1-9][.)]|[A-D][.)]|[①②③④])\s+\S/u.test(l));
}

/** The in-flight work option 1 would duplicate: it names another seat's cell id, PR number or one of its files. */
export function overlapOfOption(option: string, seat: string, inFlight: readonly InFlightWork[]): InFlightWork | null {
  const text = option.toLowerCase();
  return inFlight.find(w => (w.seat ?? '').toUpperCase() !== seat.toUpperCase()
    && ((w.cell && text.includes(w.cell.toLowerCase())) || (w.pr !== null && new RegExp(`#${w.pr}\\b`, 'u').test(option))
      || w.files.some(f => f.length > 3 && (text.includes(f.toLowerCase()) || text.includes(f.split('/').pop()!.toLowerCase()))))) ?? null;
}

/** Questions that must never be auto-continued: security / destructive approvals go to OP as a card. */
const DANGEROUS = /rm\s+-r|overwrite|wipe|truncate|\bkill\b|--force|\bforce\b|덮어쓰|초기화|force[- ]push|push\s+(?:-f|--force)|\bmerge\b|머지|reset\s+--hard|\bcredential|자격|토큰|token|secret|password|비밀번호|\bdelete\b|삭제|drop\s+table|prod(?:uction)?\b|발행|publish/iu;

/** The line typed into a hand stopped on a plain «which option?» question. */
export const AUTO_CONTINUE_TEXT = '추천 1안으로 진행하세요 · 끝나면 eln work next';

/** Option 1 duplicates work in flight → skip it and pull the next cell (07:0x: a hand picked «new fix PR» for a bug another PR fixed). */
export const overlapContinueText = (w: InFlightWork): string => `1안은 진행 중인 작업(${w.pr !== null ? `#${w.pr} · ` : ''}${w.cell}${w.seat ? ` · ${w.seat}` : ''})과 겹칩니다 — 그 안은 빼고 eln work next 로 다음 칸을 잡으세요`;

export type QuestionVerdict = { readonly kind: 'wait' } | { readonly kind: 'continue'; readonly text: string; readonly overlap?: InFlightWork } | { readonly kind: 'card'; readonly why: string };

/** Pure: a question older than `afterMin` → continue with the recommended option, unless it asks to approve something
 *  dangerous (→ an OP card) · younger → wait. */
export function questionVerdict(q: Pick<HandQuestion, 'line' | 'sinceMs' | 'options'> & { readonly seat?: string }, nowMs: number, afterMin: number, inFlight: readonly InFlightWork[] = []): QuestionVerdict {
  if (nowMs - q.sinceMs < afterMin * 60_000) return { kind: 'wait' };
  const bad = DANGEROUS.exec([q.line, q.options?.[0] ?? ''].join(' '));
  if (bad) return { kind: 'card', why: `보안·파괴 승인 질문(${bad[0]}) — 자동 진행 금지` };
  const first = q.options?.[0];
  const dup = first ? overlapOfOption(first, q.seat ?? '', inFlight) : null;
  return dup ? { kind: 'continue', text: overlapContinueText(dup), overlap: dup } : { kind: 'continue', text: AUTO_CONTINUE_TEXT };
}

/** The incident key of one auto-continue (one per hand × question text, so the same question is answered once). */
export const questionIncidentKey = (seat: string, line: string): string => {
  let h = 0; for (const ch of line) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return `hand-question-auto-continue:${seat.toUpperCase()}:${h.toString(36)}`;
};

// ── stuck-hand-reprompt (0.4.2 P1 · msg:253930 · #41126) ──────────────────────────────────────────────────────────────

/** A hand whose turn ended asking the caller to re-prompt it (pane-status turnRepromptLine), distinct from plain questions. */
export interface HandReprompt {
  readonly seat: string;
  readonly address: string;
  readonly line: string;
  readonly sinceMs: number;
}

/** Sensitive reprompt requests that must never be auto-continued (approvals · secrets · human decisions). */
const REPROMPT_SENSITIVE = /\bapprov(?:e|al|ed)\b|승인|허가|결재|\bapi[_ -]?key\b|\bprivate[_ -]?key\b|비밀|시크릿|암호|인증키|\bhuman decision\b|사람\s*결정|대표\s*결정|OP\s*결정/iu;

/** The safe continuation line typed into a hand that stopped asking to be re-prompted. */
export const AUTO_REPROMPT_CONTINUE_TEXT = '다시 부르기를 기다리지 말고 지금 바로 이어서 진행하세요 · 기다릴 일이 있으면 eln work block 으로 주차하고 eln work next 로 다음 칸을 잡으세요';

export type RepromptVerdict =
  | { readonly kind: 'wait' }
  | { readonly kind: 'continue'; readonly text: string }
  | { readonly kind: 'card'; readonly why: string };

/** Pure: a reprompt-stopped hand older than `afterMin` → safe continuation, unless the line touches approvals/secrets/destructive
 *  actions (→ OP card, never auto-continued) · younger → wait. */
export function repromptVerdict(r: Pick<HandReprompt, 'line' | 'sinceMs'>, nowMs: number, afterMin: number): RepromptVerdict {
  if (nowMs - r.sinceMs < afterMin * 60_000) return { kind: 'wait' };
  const bad = DANGEROUS.exec(r.line) ?? REPROMPT_SENSITIVE.exec(r.line);
  if (bad) return { kind: 'card', why: `승인·비밀·파괴 재호출 요청(${bad[0]}) — 자동 이어가기 금지` };
  return { kind: 'continue', text: AUTO_REPROMPT_CONTINUE_TEXT };
}

/** Deduplication key for one stuck-hand reprompt recovery (one per seat × line). */
export const repromptIncidentKey = (seat: string, line: string): string => {
  let h = 0; for (const ch of line) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return `stuck-hand-reprompt:${seat.toUpperCase()}:${h.toString(36)}`;
};
