// kit/stuck-hands/live — STUCK-HAND-DETECTION live wiring: the open ✋ mails ⊕ the open work blocks ⊕ every hand pane's status
// code ⊕ its screen (local or remote host through the els federation read) → one tally and the fuel hits. Every read fails
// soft: an unreadable ledger adds no signal · an unreadable pane is «미관측» (never counted as stuck, never as fine).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { fuelIncidentKey, optionLines, type HandQuestion, type HandReprompt, fuelLines, stuckHandsLine, tallyStuckHands, type HandPaneView, type StuckHandsTally, type StuckSignal } from './index.js';

/** A fuel hit read off a hand's screen. */
export interface FuelHit { readonly host: string; readonly provider: string; readonly seat: string; readonly key: string }
export interface LiveStuckHands {
  readonly tally: StuckHandsTally;
  readonly line: string;
  readonly fuel: readonly FuelHit[];
  readonly questions: readonly HandQuestion[];
  readonly reprompts: readonly HandReprompt[];
}

export const STUCK_HANDS_POLICY_FILE = join(import.meta.dir, '../../../graphs/policies/stuck-hands.yaml');
export interface StuckHandsPolicy {
  readonly blockLookbackH: number;
  readonly readConcurrency: number;
  readonly questionAutoContinueMin: number;
  readonly repromptAutoContinueMin: number;
  readonly repromptPhrases: readonly string[];
  readonly repromptScheduledExclusions: readonly string[];
}
/** The policy file (the only source of the numbers & declarative reprompt rules) — a missing or malformed entry is a loud error. */
export function readStuckHandsPolicy(file: string = STUCK_HANDS_POLICY_FILE): StuckHandsPolicy {
  const o = (parseYaml(readFileSync(file, 'utf8')) ?? {}) as Record<string, unknown>;
  const num = (k: string): number => { const v = o[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`stuck-hands.yaml: ${k} must be a number > 0`); return v; };
  const strList = (k: string, requiredNonEmpty: boolean): string[] => {
    const v = o[k];
    if (!Array.isArray(v) || !v.every((x): x is string => typeof x === 'string' && x.trim().length > 0)) {
      throw new Error(`stuck-hands.yaml: ${k} must be a string list`);
    }
    const items = v.map(x => x.trim());
    if (requiredNonEmpty && items.length === 0) throw new Error(`stuck-hands.yaml: ${k} must not be empty`);
    return items;
  };
  return {
    blockLookbackH: num('block_lookback_h'),
    readConcurrency: num('read_concurrency'),
    questionAutoContinueMin: num('question_auto_continue_min'),
    repromptAutoContinueMin: num('reprompt_auto_continue_min'),
    repromptPhrases: strList('reprompt_phrases', true),
    repromptScheduledExclusions: strList('reprompt_scheduled_exclusions', false),
  };
}

const up = (s: unknown): string => (typeof s === 'string' ? s.trim().toUpperCase() : '');

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  }));
  return out;
}

/** The live tally. `hands` = the hand seats to count (default: the federation hand pool). */
/** The els federation reads the tally makes (the pane list ⊕ pane screens) — one federation for both (DSP-OBSERVE-HOT-PATH). */
export type StuckHandsFederation = Pick<ReturnType<typeof import('../../els/federation-client.js').federation>, 'list' | 'read'>;

export async function liveStuckHands(input: { now?: number; hands?: readonly string[]; readScreens?: (addresses: readonly string[], concurrency: number) => Promise<ReadonlyMap<string, string | null>>;
  /** The federation to list panes and read screens through (default: the live els federation · built once per tally). */
  federation?: () => StuckHandsFederation } = {}): Promise<LiveStuckHands> {
  const now = input.now ?? Date.now();
  const policy = readStuckHandsPolicy();
  const signals: StuckSignal[] = [];
  let handSeats: Set<string> | undefined = input.hands ? new Set(input.hands.map(up)) : undefined;
  if (!handSeats) {
    try {
      const { liveHandPool } = await import('../../seat/hand-pool-live.js');
      handSeats = new Set((await liveHandPool({ now })).map(h => up(h.seat)));
    } catch { handSeats = undefined; }
  }
  // ① open ✋ (newest first → the current rung is the owner)
  try {
    const ladderModule = await import('../../msg/hand-raise-ladder.js');
    const { defaultMsgStorePath, openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
    const store = openMsgStoreReadOnly(defaultMsgStorePath());
    try {
      const ladder = ladderModule.loadFederationLadder();
      const opens = [...ladderModule.openHands(store, { now, ladder })].sort((a, b) => b.id - a.id);
      for (const h of opens) signals.push({ seat: h.blockedSeat, source: 'hand', owner: h.receiver, sinceMs: h.createdAtMs, ...(h.reason ? { why: `✋ #${h.id} ${h.reason}` } : { why: `✋ #${h.id}` }) });
    } finally { store.close(); }
  } catch { /* no ledger → no ✋ signal */ }
  // ② open work blocks (all boards · the last day, excluding answered blocks)
  try {
    const { openBlocksAllBoards } = await import('../../fed-state/block-clock.js');
    const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
    const { cellBlocksPath, readCellBlockRows } = await import('../../steward/space/cell-block.js');
    const { answersByBlock, blockAnswerKey, blockAnswersPath, readBlockAnswers } = await import('../work-pull/block-answers.js');
    const root = effectiveInstanceRoot();
    let answered: ReadonlyMap<string, unknown> | undefined;
    try { answered = answersByBlock(readBlockAnswers(blockAnswersPath(root))); } catch { answered = undefined; }
    for (const b of openBlocksAllBoards(readCellBlockRows(cellBlocksPath(root)))) {
      if (answered?.has(blockAnswerKey(b.version, b.cell, b.at))) continue;
      const at = Date.parse(b.at);
      if (!Number.isFinite(at) || now - at > policy.blockLookbackH * 3_600_000) continue;
      signals.push({ seat: b.by, source: 'block', owner: b.on, sinceMs: at, why: `block ${b.cell}${b.reason ? ` ${b.reason}` : ''}` });
    }
  } catch { /* no block ledger → no block signal */ }
  // ③ hand panes: status code, then the screen (local or remote) when the code does not say working
  const panes: HandPaneView[] = [];
  const fuel: FuelHit[] = [];
  const questions: HandQuestion[] = [];
  const reprompts: HandReprompt[] = [];
  const repromptRules = { phrases: policy.repromptPhrases, scheduledExclusions: policy.repromptScheduledExclusions };
  try {
    const cli = await import('../../els/federation-client.js');
    const { paneSeatOf } = await import('../../seat/hand-pool-live.js');
    const { parsePaneSeatStatus } = await import('../../els/seat-status.js');
    const { blockKindOf } = await import('../../els/seat-marks.js');
    const { paneStatus, turnQuestionLine, turnRepromptLine } = await import('../../els/pane-status.js');
    const { screenRulesFor } = await import('../../els/runtime-adapters/index.js');
    // DSP-OBSERVE-HOT-PATH: ONE federation for the pane list and every screen — each federation build re-derives the host registry
    // from the world ledger, and the tally used to build one for the list and one more per non-working hand pane.
    let fed: StuckHandsFederation | null = null;
    try { fed = input.federation ? input.federation() : cli.federation(); } catch { fed = null; }
    const rows = (fed ? await (async () => {
      try { const answer = await fed!.list(); return answer.exitCode === 0 ? cli.parseFederationPoolPanes(answer.message) as readonly Record<string, unknown>[] | null : null; } catch { return null; }
    })() : null) ?? [];
    const handRows = rows.flatMap(row => { const seat = paneSeatOf(row as { seat?: unknown; cwd?: unknown }); return seat && (!handSeats || handSeats.has(seat)) && typeof row.address === 'string' ? [{ row, seat }] : []; });
    // A WORKING pane's screen is never read (its status code says working — same as before the batch reader).
    const readScreens = input.readScreens ?? ((addresses: readonly string[], concurrency: number) =>
      cli.federationReadScreens(addresses, concurrency, () => { if (!fed) throw new Error('els federation unavailable'); return fed; }));
    const screens = await readScreens(handRows.filter(({ row }) => parsePaneSeatStatus(row.status)?.state !== 'WORKING')
      .map(({ row }) => String(row.address)), policy.readConcurrency);
    await mapLimit(handRows, policy.readConcurrency, async ({ row, seat }) => {
      const host = typeof row.host === 'string' ? row.host : '';
      const status = parsePaneSeatStatus(row.status);
      if (status?.state === 'WORKING') { panes.push({ seat, host, observed: true, working: true }); return; }
      if (status && (status.state === 'BLOCKED' || status.state === 'WAITING_APPROVAL')) {
        const kind = blockKindOf({ seatState: status.state, ...(status.reason ? { seatReason: status.reason } : {}), seatSource: status.source, ...(status.detail ? { seatDetail: status.detail } : {}) });
        signals.push({ seat, source: 'status', ...(kind.on ? { owner: kind.on } : {}), sinceMs: status.since, why: `${status.state}${status.reason ? ` ${status.reason}` : ''}` });
      }
      const screen = screens.get(String(row.address)) ?? null;
      if (screen === null) { panes.push({ seat, host, observed: status !== undefined }); return; }
      const kind = typeof row.kind === 'string' ? row.kind : undefined;
      const view = paneStatus({ pane: String(row.address), alive: true, exited: false, screen, lastOutputAt: undefined, now, repromptRules, ...(kind ? { kind } : {}) });
      panes.push({ seat, host, observed: true, working: view.state === 'working' });
      if (view.state === 'blocked') {
        const prefix = view.waitsFor === 'reprompt' ? 'reprompt: ' : '';
        signals.push({ seat, source: 'screen', why: `${prefix}${view.reason.replace(/^screen: /u, '')}`.slice(0, 100), ...(status ? { sinceMs: status.since } : {}) });
      }
      if (view.state === 'blocked' && view.waitsFor === 'reprompt') {
        const asked = turnRepromptLine(screen.split('\n'), screenRulesFor(kind).prompt, repromptRules);
        if (asked && view.reason.includes(asked.slice(0, 40))) {
          reprompts.push({ seat, address: String(row.address), line: asked, sinceMs: status?.since ?? now });
        }
      } else if (view.state === 'blocked' && view.waitsFor === 'question') {
        const asked = turnQuestionLine(screen.split('\n'), screenRulesFor(kind).prompt);
        if (asked && view.reason.includes(asked.slice(0, 40))) { const opts = optionLines(screen.split('\n')); questions.push({ seat, address: String(row.address), line: asked, sinceMs: status?.since ?? now, ...(opts.length ? { options: opts } : {}) }); }
      }
      for (const provider of fuelLines(screen, kind)) fuel.push({ host: host || 'local', provider, seat, key: fuelIncidentKey(host, provider) });
    });
  } catch { /* els not answering → no pane views */ }
  // hand list unknown → ✋/block rows could be any seat (TC · MK …): count only what the hand panes themselves show
  const counted = handSeats ? signals : signals.filter(x => x.source === 'status' || x.source === 'screen');
  const tally = tallyStuckHands({ signals: counted, panes, nowMs: now, ...(handSeats ? { hands: handSeats } : {}) });
  const seen = new Set<string>();
  return { tally, line: stuckHandsLine(tally), fuel: fuel.filter(f => !seen.has(f.key) && (seen.add(f.key), true)), questions, reprompts };
}
