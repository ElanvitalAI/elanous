// kit/elan-organ/ask-desk — the organ asks the person ONCE per question (ELAN-ORGAN-ASK-DEDUPE · 12-04 real run: three department
// Elans asked the same card separately, one question became three asks).
// S: a live organ runs N department Elans; each Elan's approval card went to its own port — the person saw the same card N times.
// C: the question belongs to the organ (the captain speaks for it), not to whichever part reached it first.
// A: one desk per organ run. The question identity is structural — the organ run ⊕ the card the template DECLARED (`input.card` of a
//    `handler:elan-approval` node · else the node id) — never the wording of a goal. The first part raises one ask through the
//    decision path (the port); every later part with the same key joins that ask and gets its answer (fan-out). An answered ask
//    answers a later part at once (a rework Elan does not re-ask).
// 세 얼굴: 관측 = organ-event lines human.needed (once) · human.joined (joined count) · human.replied (answered count) ⊕ asks()
//          / 판단 근거 = the declared card id ⊕ the decision ledger row / 수복과 인계 = a refused raise answers every waiter null (the
//          card is listed in needsApproval and the Elan stops — the same as before) · close() at dissolution answers waiters null.
import type { ApprovalPort, ElanApprovalCard } from '../../loop-agent/v5/elan-life.js';
import type { RaisedOrganDecision } from './events.js';

export type OrganAnswer = { readonly answer: 'approved' | 'rejected'; readonly by: string };
/** The decision path the desk asks through (live = the decision ledger · a person answers with `eln decisions decide`). */
export interface OrganAskPort {
  raise(ask: { readonly key: string; readonly organ: string; readonly card: string; readonly node: string; readonly role: string; readonly elan: string }): Promise<RaisedOrganDecision | { readonly refused: string }>;
  /** null = not answered yet. */
  answer(id: string): Promise<OrganAnswer | null>;
}
export interface AskDeskEvent { readonly type: 'human.needed' | 'human.joined' | 'human.replied' | 'human.refused'; readonly say: string; readonly [k: string]: unknown }
export interface AskDeskDeps {
  readonly organ: string;
  /** The organ run's identity (one organ formation) — asks are never shared across runs. */
  readonly run: string;
  readonly port: OrganAskPort | null;
  /** Wait one poll period (the organ's tick period). */
  readonly sleep: () => Promise<void>;
  readonly event: (e: AskDeskEvent) => void;
}
export interface AskRow { key: string; card: string; node: string; decision: string | null; askedBy: string[]; joined: number; answer: OrganAnswer | null; refused: string | null }
export interface AskDesk {
  /** The approval port of one part Elan (its role · lease) — every card it reaches goes through the desk. */
  portFor(part: { readonly role: string }): ApprovalPort;
  asks(): readonly AskRow[];
  /** Answered asks (the person's touches) — one per question, however many parts waited on it. */
  touches(): number;
  close(): void;
}

export function askKey(run: string, card: Pick<ElanApprovalCard, 'card' | 'node'>): string {
  return `${run}|card:${card.card || card.node}`;
}

export function createAskDesk(deps: AskDeskDeps): AskDesk {
  const rows = new Map<string, { row: AskRow; settled: Promise<OrganAnswer | null> }>();
  let closed = false;
  const toApproval = (a: OrganAnswer | null): 'approved' | 'rejected' | null => a?.answer ?? null;

  const open = (key: string, card: ElanApprovalCard, role: string): Promise<OrganAnswer | null> => {
    const row: AskRow = { key, card: card.card, node: card.node, decision: null, askedBy: [card.elan], joined: 0, answer: null, refused: null };
    const settled = (async (): Promise<OrganAnswer | null> => {
      if (!deps.port) {
        row.refused = 'no decision path in this world';
        deps.event({ type: 'human.needed', say: `The organ asks the person once: ${card.card}`, node: card.node, dept: role, ask: card.card, key, decisionId: null });
        return null;
      }
      const raised = await deps.port.raise({ key, organ: deps.organ, card: card.card, node: card.node, role, elan: card.elan })
        .catch((e: unknown) => ({ refused: e instanceof Error ? e.message : String(e) }));
      if ('refused' in raised) {
        row.refused = raised.refused;
        deps.event({ type: 'human.refused', say: `The question could not be raised: ${raised.refused}`, node: card.node, dept: role, ask: card.card, key, why: raised.refused });
        return null;
      }
      row.decision = raised.id;
      deps.event({ type: 'human.needed', say: `The organ asks the person once: ${card.card}`, node: card.node, dept: role, ask: card.card, key, decisionId: raised.id,
        options: raised.options, default: raised.default });
      while (!closed) {
        const a = await deps.port.answer(raised.id).catch(() => null);
        if (a) {
          row.answer = a;
          deps.event({ type: 'human.replied', say: `The person answered ${a.answer} — ${row.askedBy.length} part(s) take the same answer`, node: card.node, dept: role,
            decisionId: raised.id, answer: a.answer, by: a.by, answered: row.askedBy.length, key });
          return a;
        }
        await deps.sleep();
      }
      return null;
    })();
    rows.set(key, { row, settled });
    return settled;
  };

  return {
    portFor(part) {
      return {
        async ask(card) {
          const key = askKey(deps.run, card);
          const have = rows.get(key);
          if (!have) return toApproval(await open(key, card, part.role));
          // the same question: join the open ask (or take its answer) — never a second ask
          if (!have.row.askedBy.includes(card.elan)) have.row.askedBy.push(card.elan);
          have.row.joined += 1;
          deps.event({ type: 'human.joined', say: `The ${part.role} Elan has the same question — it waits on the one ask`, node: card.node, dept: part.role,
            key, decisionId: have.row.decision, joined: have.row.joined, answered: have.row.answer !== null });
          return toApproval(await have.settled);
        },
      };
    },
    asks: () => [...rows.values()].map(r => r.row),
    touches: () => [...rows.values()].filter(r => r.row.answer !== null).length,
    close() { closed = true; },
  };
}
