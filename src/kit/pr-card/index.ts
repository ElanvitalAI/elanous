export type Part = 'receipt' | 'review' | 'train' | 'proof' | 'goal';
export interface CardRow {
  kind: Part | 'land' | 'head';
  row: string;
  head?: string;
  odi?: string;
  at?: string;
  s?: string;
  grade?: string;
  base?: string;
  round?: number;
  core_open?: number;
  sec4_open?: number;
  edge_open?: number;
  by?: string;
  cls?: string;
  goal?: string;
  core?: string[];
  edges?: string[];
  contract_sha?: string;
  item?: string;
  pass?: boolean;
}
type Route = 'landed' | 'edgeFail' | 'reviewFail' | 'noReceipt' | 'red' | 'boarded' | 'reviewPending' | 'ready';
export interface CardPolicy {
  max_bytes: number;
  next_chars: number;
  head_chars: number;
  identity_chars: number;
  routes: Record<Route, { next: string; owner: string | null }>;
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const sameHead = (a?: string, b?: string) => Boolean(a && b && (a.startsWith(b) || b.startsWith(a)));

const CONFIRMED_GREEN: ReadonlySet<string> = new Set(['GREEN', 'LIGHT_PASS', 'DELTA']);

/** Fold observations for one PR in chronological order. Only receipt and review evidence can carry across a head change. */
export function foldCard(pr: number, rows: readonly CardRow[], policy: CardPolicy, observe?: (event: { pr: number; bytes: number; cap: number }) => void) {
  const newest = [...rows].reverse();
  const current = newest.find(row => row.head);
  const h = current?.head;
  const identityAt = (head?: string) => newest.find(row => row.odi && sameHead(head, row.head))?.odi;
  const odi = current?.odi ?? identityAt(h);
  const matches = (row: CardRow, carry: boolean) => {
    const identity = row.odi ?? (carry ? identityAt(row.head) : undefined);
    if (odi && identity && odi !== identity) return false;
    return !h || sameHead(h, row.head) || Boolean(carry && odi && identity === odi);
  };
  const latest = (kind: CardRow['kind'], carry = false) => newest.find(row => row.kind === kind && matches(row, carry));
  const receipt = latest('receipt', true);
  const review = latest('review', true);
  const land = latest('land');
  const train = land ?? latest('train');
  const goal = latest('goal', true);
  const proofs = new Map<string, CardRow>();
  for (const row of rows) if (row.kind === 'proof' && row.item && matches(row, true)) proofs.set(row.item, row);
  const route: Route = train?.s === 'done' ? 'landed'
    : review?.s === 'FAIL' ? review.core_open === 0 && review.sec4_open === 0 && (review.edge_open ?? 0) > 0 ? 'edgeFail' : 'reviewFail'
    // PR-CARD-SCHEMA (Terra must 2) — only a confirmed GREEN receipt (GREEN · LIGHT_PASS · DELTA) can lead to ready;
    // an unconfirmed state (NONE · pending · unknown) reads as no receipt.
    : !receipt ? 'noReceipt' : receipt.s === 'RED' ? 'red' : !CONFIRMED_GREEN.has(String(receipt.s)) ? 'noReceipt' : train?.s === 'boarded' ? 'boarded'
    : review?.s !== 'PASS' ? 'reviewPending' : 'ready';
  const { next, owner } = policy.routes[route];
  const card = {
    card: 'pr-card@1' as const, pr, h: h?.slice(0, policy.head_chars) ?? null, odi: odi?.slice(0, policy.identity_chars) ?? null,
    base: receipt?.base?.slice(0, policy.head_chars) ?? null,
    goal: { id: goal?.goal ?? newest.find(row => row.goal && matches(row, true))?.goal ?? null, core: goal?.core, edges: goal?.edges, contract_sha: goal?.contract_sha, row: goal?.row },
    receipt: { s: receipt?.s ?? 'NONE', grade: receipt?.grade, at: receipt?.at, row: receipt?.row },
    review: { s: review?.s ?? null, round: review?.round, core_open: review?.core_open, sec4_open: review?.sec4_open, edge_open: review?.edge_open, by: review?.by, row: review?.row },
    train: { s: train?.s ?? 'none', cls: train?.cls, row: train?.row },
    proof: { pass: [...proofs.values()].filter(row => row.pass === true).length,
      fail: [...proofs.values()].filter(row => row.pass === false).length,
      missing: [...(goal?.core ?? []), ...(goal?.edges ?? [])].filter(item => !proofs.has(item)),
      missing_trimmed: undefined as number | undefined },
    next: '', owner, updated: newest.find(row => row.at)?.at ?? null,
  };
  const line = next.replace(/[\r\n]+/gu, ' ');
  const chars = Array.from(line);
  const originalBytes = bytes({ ...card, next: line });
  if (originalBytes > policy.max_bytes) {
    // Preserve the fixed status fields and row pointers when optional detail alone exceeds the budget.
    if (bytes(card) >= policy.max_bytes) {
      card.goal.core = undefined;
      card.goal.edges = undefined;
      // PR-CARD-SCHEMA (Terra must 1) — the list is dropped for size, never the fact: the count stays on the card.
      if (card.proof.missing.length) card.proof.missing_trimmed = card.proof.missing.length;
      card.proof.missing = [];
    }
    if (bytes(card) >= policy.max_bytes) {
      card.goal.contract_sha = undefined;
      card.receipt.grade = undefined;
      card.review.by = undefined;
      card.train.cls = undefined;
    }
    observe?.({ pr, bytes: originalBytes, cap: policy.max_bytes });
  }
  const budget = Math.min(policy.next_chars, chars.length - Number(originalBytes > policy.max_bytes));
  for (const char of chars.slice(0, Math.max(0, budget))) {
    card.next += char;
    if (bytes(card) <= policy.max_bytes) continue;
    card.next = card.next.slice(0, -char.length);
    break;
  }
  if (bytes(card) > policy.max_bytes) throw new Error('PR card metadata exceeds its byte budget');
  return card;
}

export type PrCard = ReturnType<typeof foldCard>;
