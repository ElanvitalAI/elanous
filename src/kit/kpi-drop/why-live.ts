// kit/kpi-drop why live ports — KPI-WHY «왜?» 카드 루프 (graphs/policies/kpi-why.yaml ⊕ why.ts). The throughput run's tick
// calls syncKpiWhy right after syncKpiDrop (same ledger rows · the same open incident). Fail-open everywhere: a broken
// policy / ledger / store read leaves the previous rows and returns 'none' (never invents a number, never blocks the run).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { kpiDropOpen, liveKpiDropPolicy, liveTargets, pipelineCheckBottleneckOwner, tpRowsNow } from './live.js';
import { kpiDropVerdict, type KpiDropPolicy, type Targets, type TpRow } from './index.js';
import { KPI_WHY_UPSTREAM_PREFIX, opEscalationBody, parseKpiWhyPolicy, parseWhyAnswer, upstreamDraft, whyAddressee, whyCardBody, whyCardKey, whyLoopKpiLine, whyLoopKpis, type KpiWhyPolicy, type WhyCardRow } from './why.js';
import { REPO_ROOT, SITUATION_FILE, loadLiaisonMap, type LiaisonMap, type Situation } from '../liaison/index.js';
import type { IncidentMailMeta } from '../incident/live.js';

const readJsonl = <T>(path: string): T[] => {
  try { return readFileSync(path, 'utf8').split('\n').flatMap((l) => { if (!l.trim()) return []; try { return [JSON.parse(l) as T]; } catch { return []; } }); } catch { return []; }
};

/** The shipped policy — graphs/policies/kpi-why.yaml (throws when missing or bad: the caller fails open to 'none'). */
export function liveKpiWhyPolicy(path: string = join(REPO_ROOT, 'graphs', 'policies', 'kpi-why.yaml')): KpiWhyPolicy {
  return parseKpiWhyPolicy(parse(readFileSync(path, 'utf8')));
}

const ledgerPath = (stateRoot: string, policy: KpiWhyPolicy): string => join(stateRoot, policy.snapshotLedger);

/** The why ledger rows ({stateRoot}/<policy.snapshotLedger>) · [] = none yet. */
export function readWhyCards(stateRoot: string, policy: KpiWhyPolicy): WhyCardRow[] {
  return readJsonl<WhyCardRow>(ledgerPath(stateRoot, policy)).filter((r) => typeof r.key === 'string' && typeof r.incident === 'string');
}

export function appendWhyCard(stateRoot: string, policy: KpiWhyPolicy, row: WhyCardRow): void {
  const p = ledgerPath(stateRoot, policy);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(row)}\n`);
}

export function writeWhyCards(stateRoot: string, policy: KpiWhyPolicy, rows: readonly WhyCardRow[]): void {
  const p = ledgerPath(stateRoot, policy);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, rows.length ? `${rows.map((r) => JSON.stringify(r)).join('\n')}\n` : '');
}

/** The live answers: msg-store replies addressed back to the asker (THROUGHPUT) with replyTo = the card mail · null = store unreadable. */
export function readWhyReplies(card: WhyCardRow, _now: Date, path?: string): { at: string; from: string; body: string }[] | null {
  if (card.mailId === null) return null;
  try {
    const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
    const store = m.openMsgStoreReadOnly(path ?? m.defaultMsgStorePath());
    try {
      const replies: { at: string; from: string; body: string }[] = [];
      let after = card.mailId;
      while (true) {
        const page = store.list('THROUGHPUT', after, 200, { includeAcked: true });
        for (const r of page) {
          const at = r.createdAt;
          if (r.replyTo === card.mailId && typeof r.body === 'string' && typeof at === 'string')
            replies.push({ at, from: r.from, body: r.body });
        }
        if (page.length < 200) break;
        after = page[page.length - 1]!.id;
      }
      return replies;
    } finally { try { (store as { close(): void }).close(); } catch { /* closed */ } }
  } catch { return null; }
}

export type WhyMailPort = (input: { readonly from: string; readonly key: string; readonly to: string; readonly body: string; readonly meta?: IncidentMailMeta }) => unknown;

/** The why mails (deduped incident mails from THROUGHPUT) · absent = the live msg store. */
export function kpiWhyMail(port?: WhyMailPort): WhyMailPort {
  if (port) return port;
  return (input) => {
    try {
      const live = require('../incident/live.js') as typeof import('../incident/live.js');
      const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = m.openMsgStore(m.defaultMsgStorePath());
      try { return live.postIncidentMail(store, input); } finally { try { (store as { close(): void }).close(); } catch { /* closed */ } }
    } catch { return null; }
  };
}

const mailIdOf = (res: unknown): number | null => {
  const id = (res as { id?: unknown } | null)?.id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
};

const liveSituation = (): Situation | null => {
  try {
    const { situationDir } = require('../liaison/live.js') as typeof import('../liaison/live.js');
    return JSON.parse(readFileSync(join(situationDir(), SITUATION_FILE), 'utf8')) as Situation;
  } catch { return null; }
};

export type WhySyncOutcome = 'asked' | 'upstream' | 'escalated' | 'recorded' | 'recovered' | 'none';

/**
 * The «왜?» loop, one tick: ① record the newest open card's answer (a half answer is not an answer) → ② draft the upstream
 * structural cell when the same cause closes down here repeat_cause_cells times → ③ escalate the unanswered card to OP after
 * op_escalate_after_min → ④ ask the «왜?» card when the KPI drop is open with no card for its incident → ⑤ mark answered
 * cards recovered when the drop resolves. One mail per step (deduped by key); the ledger is the loop's memory.
 */
export function syncKpiWhy(stateRoot: string, now: Date, deps: {
  policy?: KpiWhyPolicy; dropPolicy?: KpiDropPolicy; targets?: Targets | null; rows?: TpRow[];
  kpiOpen?: { open: boolean; since: string | null } | null; situation?: Situation | null; map?: LiaisonMap | null;
  answers?: readonly { at: string; from: string; body: string }[] | null; cards?: WhyCardRow[]; mail?: WhyMailPort;
  readAnswers?: (card: WhyCardRow, now: Date) => readonly { at: string; from: string; body: string }[] | null;
} = {}): WhySyncOutcome {
  try {
    const policy = deps.policy ?? liveKpiWhyPolicy();
    const mail = kpiWhyMail(deps.mail);
    const dropPolicy = deps.dropPolicy ?? liveKpiDropPolicy();
    let cards = deps.cards ?? readWhyCards(stateRoot, policy);
    let outcome: WhySyncOutcome = 'none';
    const save = () => { if (deps.cards === undefined) writeWhyCards(stateRoot, policy, cards); };
    // postIncidentMail returns an id both for a fresh delivery and for an existing deduped mail.
    const deliver = (input: Parameters<WhyMailPort>[0]): number | null => {
      try { return mailIdOf(mail(input)); } catch { return null; }
    };

    // Read every open thread before escalation: a later incident must not hide an older reply.
    // The legacy injected answers fixture refers only to the newest card; real reads are per-thread.
    const open = cards.filter((c) => !c.answeredAt);
    const unreadable = new Set<string>();
    for (const card of open) {
      const answers = deps.answers !== undefined
        ? (card === open[open.length - 1] ? deps.answers : null)
        : (deps.readAnswers ?? readWhyReplies)(card, now);
      if (answers === null) { unreadable.add(card.key); continue; }
      const hit = [...answers].reverse().filter((a) => a.from === card.to).map((a) => ({ a, parsed: parseWhyAnswer(a.body) })).find((x) => x.parsed);
      if (hit?.parsed) {
        const i = cards.findIndex((c) => c.key === card.key);
        cards.splice(i, 1, { ...cards[i]!, answeredAt: hit.a.at, cause: hit.parsed.cause, action: hit.parsed.action });
        outcome = 'recorded'; save();
      }
    }

    // ④ Retry an eligible upstream draft on every tick, including after its answer was already saved.
    const causes = [...new Set(cards.flatMap((c) => c.answeredAt && c.cause ? [c.cause] : []))];
    for (const cause of causes) {
      const same = cards.filter((c) => c.answeredAt && c.cause === cause);
      if (cards.some((c) => c.upstreamDrafted === cause) || same.length < policy.repeatCauseCells) continue;
      const card = same[same.length - 1]!;
      const d = upstreamDraft(cause, same.length, same.map((c) => c.incident), policy);
      if (!d.ready) continue;
      const id = deliver({ from: 'THROUGHPUT', key: `${KPI_WHY_UPSTREAM_PREFIX}${cause}`, to: card.to, body: d.body,
        meta: { incidentKey: whyCardKey(card.incident), priority: dropPolicy.mailPriority } });
      if (id === null) continue;
      const i = cards.findIndex((c) => c.key === card.key);
      cards.splice(i, 1, { ...cards[i]!, upstreamDrafted: cause });
      outcome = 'upstream'; save();
    }

    // ② escalate the unanswered card to OP — the OP decision names the owner, the deadline or the upstream cell
    for (const c of cards.filter((c) => !c.answeredAt && !c.escalatedAt && !unreadable.has(c.key) && now.getTime() - Date.parse(c.askedAt) >= policy.opEscalateAfterMin * 60_000)) {
      const id = deliver({ from: 'THROUGHPUT', key: `kpi-why-escalated:${c.incident}`, to: 'OP', body: opEscalationBody(c, policy),
        meta: { mailKind: 'request', actionRequired: true, incidentKey: whyCardKey(c.incident), priority: dropPolicy.mailPriority } });
      if (id === null) continue;
      const i = cards.findIndex((x) => x.key === c.key);
      cards.splice(i, 1, { ...cards[i]!, escalatedAt: now.toISOString() });
      if (outcome === 'none' || outcome === 'recorded' || outcome === 'upstream') outcome = 'escalated';
      save();
    }

    // ③ the ask — the drop is open with no card for its incident: one «왜?» card to the weakest stage's owner
    const kpiOpen = deps.kpiOpen === undefined ? kpiDropOpen(stateRoot) : deps.kpiOpen;
    const targets = deps.targets === undefined ? liveTargets() : deps.targets;
    if (kpiOpen?.open && kpiOpen.since && targets && !cards.some((c) => c.incident === kpiOpen.since)) {
      const rows = deps.rows ?? tpRowsNow(stateRoot, Math.max(dropPolicy.consecutive * 4, 8), now.getTime());
      const v = kpiDropVerdict(rows, targets, dropPolicy);
      if (v.open && v.dropped.length) {
        const map = deps.map === undefined ? loadLiaisonMap() : deps.map;
        const situation = deps.situation === undefined ? liveSituation() : deps.situation;
        const pcOwner = pipelineCheckBottleneckOwner(stateRoot, map);
        const addr = pcOwner ? { to: pcOwner, stage: null }
          : map && situation ? whyAddressee(map, situation, 'OP')
          : { to: 'OP' as const, stage: null };
        const deadlineAt = new Date(now.getTime() + policy.whyReplyDeadlineMin * 60_000).toISOString();
        const id = deliver({ from: 'THROUGHPUT', key: whyCardKey(kpiOpen.since), to: addr.to,
          body: whyCardBody({ dropped: v.dropped, last: v.last, detectedAt: kpiOpen.since }, policy, addr),
          meta: { mailKind: 'request', actionRequired: true, deadlineAt,
            incidentKey: whyCardKey(kpiOpen.since), priority: dropPolicy.mailPriority } });
        if (id === null) return outcome;
        cards.push({ key: whyCardKey(kpiOpen.since), incident: kpiOpen.since, to: addr.to, stage: addr.stage,
          askedAt: now.toISOString(), deadlineAt, answeredAt: null, cause: null, action: null, escalatedAt: null, recoveredAt: null, upstreamDrafted: null, mailId: id });
        outcome = 'asked'; save();
      }
    }

    // ⑤ recovery — answered cards close themselves when the drop resolves (the loop KPI «답 뒤 회복»)
    if (kpiOpen && !kpiOpen.open && cards.some((c) => c.answeredAt && !c.recoveredAt)) {
      for (let i = 0; i < cards.length; i++) if (cards[i]!.answeredAt && !cards[i]!.recoveredAt) cards.splice(i, 1, { ...cards[i]!, recoveredAt: now.toISOString() });
      if (outcome === 'none') outcome = 'recovered';
      save();
    }
    return outcome;
  } catch { return 'none'; }
}

/** The loop KPI line from the live ledger ('' = unreadable — never an invented number). */
export function liveWhyKpiLine(stateRoot: string): string {
  try {
    const policy = liveKpiWhyPolicy();
    return whyLoopKpiLine(whyLoopKpis(readWhyCards(stateRoot, policy), policy), policy);
  } catch { return ''; }
}
